import {
  type DirectEndpoint,
  deriveRelayInviteToken,
  type E2eeAuthRequest,
  type E2eeAuthResponse,
  E2eeError,
  isAllowedRelayUrl,
  isPairingExpired,
  MuxEndpoint,
  type RelayEndpoint,
  type SubspacePairingOffer,
  startClientHandshake,
  toBufferBytes,
  utf8Decode,
  utf8Encode,
} from "../protocol/index.ts";
import { RELAY_CLOSE_CODE, RELAY_PATHS, type RelayReadyMessage } from "../relay-contract.ts";
import { SubspaceConnectError } from "./errors.ts";
import {
  dropSocket,
  isOpen,
  type SocketClose,
  SocketClosedError,
  type SocketData,
  SocketReader,
  SocketTimeoutError,
  type TunnelSocket,
  type TunnelSocketFactory,
} from "./socket.ts";

const CONNECT_TIMEOUT_MS = 15_000;
const DIRECT_FALLBACK_TIMEOUT_MS = 2_500;

export interface TunnelTarget {
  readonly mode: "direct" | "relay";
  readonly endpoint?: DirectEndpoint;
  readonly relay?: RelayEndpoint;
}

type RelayCredential =
  | { readonly kind: "invite"; readonly relayTicket: string }
  | { readonly kind: "device"; readonly grantId: string; readonly relayToken: string };

export interface Tunnel {
  readonly transport: "direct" | "relay";
  readonly mux: MuxEndpoint;
  /** Down, or its socket has started closing, which can come before `onDown` hears of it. */
  readonly closed: boolean;
  /** Starts feeding the mux; `onDown` runs once, when the socket closes or a frame fails. */
  run(onDown: (reason: SocketClose) => void): void;
  close(reason?: string): void;
}

export interface DialOptions {
  readonly createSocket: TunnelSocketFactory;
  /** Turns a platform's connect failure into a clearer error, e.g. a blocked local network. */
  readonly mapError?: (
    close: SocketClose,
    target: TunnelTarget,
  ) => SubspaceConnectError | undefined;
  /** `error` comes as thrown: `String()` of Node's connect failure is only "AggregateError". */
  readonly log?: (message: string, error?: unknown) => void;
  readonly directFallbackTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

interface DialInput extends DialOptions {
  readonly target: TunnelTarget;
  readonly hostPublicKeyB64: string;
  readonly relayCredential: RelayCredential;
  readonly relayUnexpectedErrorCode: SubspaceConnectError["code"];
  readonly buildE2eeAuth: (authBinding: string) => E2eeAuthRequest;
  readonly handshakeTimeoutMs?: number;
}

function tunnelUrl(target: TunnelTarget): string {
  if (target.mode === "direct") {
    if (!target.endpoint) throw new Error("Direct Subspace server lacks endpoint");
    const { host, port, tls } = target.endpoint;
    const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `${tls ? "wss" : "ws"}://${bracketed}:${port}/v1/subspace`;
  }
  if (!target.relay) throw new Error("Relay Subspace server lacks relay details");
  // Cut by hand, as @eidolon/config's withoutTrailingSlashes does, which the phone can't import:
  // /\/+$/ is quadratic on a long run of slashes.
  const url = target.relay.url.trim();
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  const base = url.slice(0, end);
  if (!isAllowedRelayUrl(base)) {
    throw new Error(`Subspace Relay URL must use https/wss or loopback http/ws: ${base}`);
  }
  return `${base.replace(/^http/i, "ws")}${RELAY_PATHS.CLIENT_CONNECT}`;
}

function closeError(
  close: SocketClose,
  fallback: string,
  credentialKind: RelayCredential["kind"],
): SubspaceConnectError {
  if (close.code === RELAY_CLOSE_CODE.UNAUTHORIZED) {
    return new SubspaceConnectError(
      "pairing-failed",
      credentialKind === "device" ? "Device access was revoked" : close.reason || "Unauthorized",
    );
  }
  if (close.code === RELAY_CLOSE_CODE.HOST_NOT_FOUND) {
    return new SubspaceConnectError(
      "subspace-unreachable",
      close.reason || "Remote Eidolon server is offline",
    );
  }
  return new SubspaceConnectError(
    "subspace-unreachable",
    close.reason || `${fallback} (${close.code})`,
  );
}

function textOf(data: SocketData): string {
  return typeof data === "string" ? data : utf8Decode(data);
}

function bytesOf(data: SocketData): Uint8Array {
  return typeof data === "string" ? utf8Encode(data) : data;
}

function send(socket: TunnelSocket, data: string | Uint8Array): void {
  if (!isOpen(socket)) throw new Error("WebSocket is not open");
  socket.send(typeof data === "string" ? data : toBufferBytes(data));
}

async function dialOne(
  input: DialInput,
): Promise<{ readonly tunnel: Tunnel; readonly authRes: E2eeAuthResponse }> {
  const { target, relayCredential, signal } = input;
  if (signal?.aborted) throw new SubspaceConnectError("subspace-unreachable", "Disconnected");
  const deadline =
    input.handshakeTimeoutMs !== undefined ? Date.now() + input.handshakeTimeoutMs : null;
  const remaining = (): number => {
    if (deadline === null) return CONNECT_TIMEOUT_MS;
    const left = deadline - Date.now();
    if (left <= 0) throw new SubspaceConnectError("subspace-unreachable", "Connection timed out");
    return left;
  };
  const fail = (error: unknown, closedAs: string): Error => {
    if (error instanceof SocketTimeoutError) {
      return new SubspaceConnectError("subspace-unreachable", "Handshake timed out");
    }
    if (error instanceof SocketClosedError) {
      const { close } = error;
      if (close.error !== undefined) {
        input.log?.("[subspace] WebSocket error", close.error);
        const mapped = input.mapError?.(close, target);
        if (mapped !== undefined) return mapped;
        if (close.code === 1006) {
          return new SubspaceConnectError(
            "subspace-unreachable",
            "Could not connect to remote server",
          );
        }
      }
      return closeError(close, closedAs, relayCredential.kind);
    }
    return error instanceof Error ? error : new Error(String(error));
  };

  const socket = input.createSocket(tunnelUrl(target));
  const reader = new SocketReader(socket);
  const onAbort = () => dropSocket(socket, "Disconnected");
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await reader.opened(remaining()).catch((error) => {
      throw error instanceof SocketTimeoutError
        ? new SubspaceConnectError("subspace-unreachable", "Connection timed out")
        : fail(error, "Closed");
    });
    const next = (timeoutMs: number) =>
      reader.next(timeoutMs).catch((error) => {
        throw fail(error, "Connection closed");
      });
    if (target.mode === "relay") {
      send(
        socket,
        JSON.stringify({
          type: "client_auth",
          v: 1,
          relayHostId: target.relay!.relayHostId,
          credential: relayCredential,
        }),
      );
      const relayReady = JSON.parse(textOf(await next(remaining()))) as RelayReadyMessage;
      if (relayReady.type !== "relay_ready") {
        throw new SubspaceConnectError(
          input.relayUnexpectedErrorCode,
          "Unexpected Relay handshake response",
        );
      }
    }
    const handshake = await startClientHandshake(input.hostPublicKeyB64);
    send(socket, handshake.helloRaw);
    const session = await handshake.finish(textOf(await next(remaining())));
    await session.sendJson(input.buildE2eeAuth(session.authBinding), (sealed) =>
      send(socket, sealed),
    );
    const authRes = await session.openJson<E2eeAuthResponse>(
      bytesOf(
        // A single-use invite, once sent, gets the full wait: giving up early would burn it.
        await next(relayCredential.kind === "invite" ? CONNECT_TIMEOUT_MS : remaining()),
      ),
    );
    const mux = new MuxEndpoint({
      sendFrame: (frame) => session.send(frame, (sealed) => send(socket, sealed)),
    });
    let down = false;
    const tunnel: Tunnel = {
      transport: target.mode,
      mux,
      get closed() {
        return down || !isOpen(socket) || mux.closed;
      },
      run(onDown) {
        const goDown = (reason: SocketClose) => {
          if (down) return;
          down = true;
          onDown(reason);
        };
        reader.attach(
          (data) => {
            void session
              .open(bytesOf(data))
              .then((plain) => mux.handleFrame(plain))
              .catch((error) => {
                input.log?.("[subspace] Tunnel frame error", error);
                goDown({ code: 1006, reason: "Tunnel error", error });
              });
          },
          (close) => {
            if (close.error !== undefined) input.log?.("[subspace] WebSocket error", close.error);
            goDown(close);
          },
        );
      },
      close(reason = "Disconnected") {
        down = true;
        mux.close(reason);
        reader.release();
        dropSocket(socket, reason);
      },
    };
    return { tunnel, authRes };
  } catch (error) {
    reader.release();
    dropSocket(socket);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Direct first, on a short deadline, then the Relay, when the server has both. */
async function dial(
  input: DialInput,
): Promise<{ readonly tunnel: Tunnel; readonly authRes: E2eeAuthResponse }> {
  const { endpoint, relay } = input.target;
  if (endpoint === undefined || relay === undefined) {
    const mode =
      endpoint !== undefined ? "direct" : relay !== undefined ? "relay" : input.target.mode;
    return await dialOne({ ...input, target: { mode, endpoint, relay } });
  }
  try {
    return await dialOne({
      ...input,
      target: { mode: "direct", endpoint },
      handshakeTimeoutMs: input.directFallbackTimeoutMs ?? DIRECT_FALLBACK_TIMEOUT_MS,
    });
  } catch (directError) {
    if (input.signal?.aborted) throw directError;
    input.log?.(
      `[subspace] Falling back to Subspace Relay; Direct connection to ${endpoint.host}:${endpoint.port} failed`,
      directError,
    );
    try {
      return await dialOne({ ...input, target: { mode: "relay", relay } });
    } catch (relayError) {
      // A blocked local network says more than the Relay being unreachable too.
      if (
        directError instanceof SubspaceConnectError &&
        directError.code === "local-network-blocked" &&
        relayError instanceof SubspaceConnectError &&
        relayError.code === "subspace-unreachable"
      ) {
        throw directError;
      }
      throw relayError;
    }
  }
}

/** What a client keeps of a paired server: where it is, its pinned key, and this device's grant. */
export interface TunnelServer extends TunnelTarget {
  readonly hostPublicKeyB64: string;
  readonly grantId: string;
  readonly deviceToken: string;
}

export function dialServer(
  server: TunnelServer,
  relayToken: string,
  options: DialOptions,
): Promise<{ readonly tunnel: Tunnel; readonly authRes: E2eeAuthResponse }> {
  return dial({
    ...options,
    target: server,
    hostPublicKeyB64: server.hostPublicKeyB64,
    relayCredential: { kind: "device", grantId: server.grantId, relayToken },
    relayUnexpectedErrorCode: "subspace-unreachable",
    buildE2eeAuth: (authBinding) => ({
      type: "e2ee_auth",
      kind: "token",
      grantId: server.grantId,
      deviceToken: server.deviceToken,
      authBinding,
    }),
  });
}

export interface PairedDevice {
  readonly server: TunnelServer;
  readonly hostName: string;
  readonly serverVersion: string;
  /** The tunnel pairing ran on, not yet running: `run` it or `close` it. */
  readonly tunnel: Tunnel;
}

/** Redeems a pairing offer's single-use ticket for this device's grant. */
export async function pairDevice(
  offer: SubspacePairingOffer,
  options: DialOptions & { readonly clientName: string },
): Promise<PairedDevice> {
  if (isPairingExpired(offer)) {
    throw new SubspaceConnectError("pairing-expired", "This pairing link has expired");
  }
  const clientName = (options.clientName.trim() || "Eidolon Client").slice(0, 120);
  try {
    const relayTicket = await deriveRelayInviteToken(offer.ticket);
    const { tunnel, authRes } = await dial({
      ...options,
      target: { mode: offer.mode, endpoint: offer.endpoint, relay: offer.relay },
      hostPublicKeyB64: offer.hostPublicKeyB64,
      relayCredential: { kind: "invite", relayTicket },
      relayUnexpectedErrorCode: "pairing-failed",
      buildE2eeAuth: (authBinding) => ({
        type: "e2ee_auth",
        kind: "pair",
        ticket: offer.ticket,
        clientName,
        authBinding,
      }),
    });
    if (!authRes.ok || typeof authRes.deviceToken !== "string") {
      tunnel.close();
      throw new SubspaceConnectError(
        "pairing-failed",
        authRes.ok ? "Missing device token" : authRes.message,
      );
    }
    const relay = authRes.relay ?? offer.relay;
    return {
      server: {
        mode: tunnel.transport,
        endpoint: offer.endpoint,
        relay,
        hostPublicKeyB64: offer.hostPublicKeyB64,
        grantId: authRes.grantId,
        deviceToken: authRes.deviceToken,
      },
      hostName: authRes.hostName,
      serverVersion: authRes.serverVersion,
      tunnel,
    };
  } catch (error) {
    if (error instanceof SubspaceConnectError) throw error;
    if (error instanceof E2eeError) throw new SubspaceConnectError("pairing-failed", error.message);
    options.log?.("[subspace] Pairing handshake failed", error);
    throw new SubspaceConnectError("pairing-failed", "Could not connect to remote server");
  }
}
