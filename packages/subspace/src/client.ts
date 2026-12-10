import { hostname } from "node:os";
import { errorText, logger } from "@eidolon/config";
import WebSocket from "ws";
import {
  deriveRelayDeviceToken,
  type RelayEndpoint,
  RelayEndpointSchema,
  type SubspacePairingOffer,
} from "./protocol/index.ts";
import { RELAY_CLOSE_CODE } from "./relay-contract.ts";
import type { SubspaceSavedServer } from "./store.ts";
import { dialServer, pairDevice, type Tunnel, type TunnelTarget } from "./tunnel/dial.ts";
import { SubspaceConnectError } from "./tunnel/errors.ts";
import type { SocketClose, TunnelSocket } from "./tunnel/socket.ts";
import { ClientCallBridgePool } from "./webrtc-bridge.ts";
import { guardWsErrors } from "./ws.ts";

export type SubspaceConnectionState = "disconnected" | "connecting" | "connected" | "error";

const PING_INTERVAL_MS = 15_000;
const STRIPPED_PROXY_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-eidolon-proof",
  "x-eidolon-expected-host",
  "host",
  "origin",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
]);

function hasErrnoCode(error: unknown, code: string): boolean {
  // Node 24's net.createConnection copies errors[0].code onto AggregateError; check nested first.
  const nested = (error as { errors?: unknown } | null)?.errors;
  if (Array.isArray(nested) && nested.length > 0) {
    return nested.every((item) => hasErrnoCode(item, code));
  }
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

/**
 * Returns true when macOS Local Network Privacy likely blocked a Direct LAN WebSocket connection
 * before packets left the host (`EHOSTUNREACH` against a LAN IP or `.local`/single-label host).
 */
export function isMacLocalNetworkBlocked(
  error: unknown,
  mode: "direct" | "relay",
  host?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "darwin" || mode !== "direct" || host === undefined) return false;
  if (!hasErrnoCode(error, "EHOSTUNREACH")) return false;
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .split("%", 1)[0]!
    .replace(/\.$/, "");
  if (!normalized) return false;
  if (normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.")) {
    return false;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  if (ipv4 !== null) {
    const octets = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if (octets.some((n) => n > 255)) return false;
    const [a, b] = octets as [number, number, number, number];
    return (
      a === 10 ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31)
    );
  }
  if (/^f[cd][0-9a-f]{2}:/.test(normalized) || /^fe[89ab][0-9a-f]:/.test(normalized)) {
    return true;
  }
  return normalized.endsWith(".local") || (!normalized.includes(".") && !normalized.includes(":"));
}

// `ws` emits `error` on a socket nobody listens to once the reader lets go (a dial that times out
// while connecting closes it), and an EventEmitter throws on that.
function createNodeSocket(url: string): TunnelSocket {
  const ws = new WebSocket(url);
  guardWsErrors(ws);
  return ws;
}

const localNetworkError = (close: SocketClose, target: TunnelTarget) =>
  isMacLocalNetworkBlocked(close.error, target.mode, target.endpoint?.host)
    ? new SubspaceConnectError(
        "local-network-blocked",
        "Could not reach the server on your local network; check that it is running and that Local Network access is enabled in macOS System Settings",
      )
    : undefined;

const nodeLog = (message: string, error?: unknown) =>
  logger.warning(error === undefined ? message : `${message}: ${errorText(error)}`);

const NODE_DIAL = { createSocket: createNodeSocket, log: nodeLog, mapError: localNetworkError };

export async function performPairingHandshake(
  offer: SubspacePairingOffer,
  options: { readonly clientName?: string; readonly directFallbackTimeoutMs?: number } = {},
): Promise<{
  readonly grantId: string;
  readonly hostName: string;
  readonly serverVersion: string;
  readonly deviceToken: string;
  readonly transport: "direct" | "relay";
  readonly relay?: RelayEndpoint;
  readonly tunnel: Tunnel;
}> {
  const paired = await pairDevice(offer, {
    ...NODE_DIAL,
    directFallbackTimeoutMs: options.directFallbackTimeoutMs,
    clientName: options.clientName?.trim() || hostname().replace(/\.local$/i, ""),
  });
  return {
    grantId: paired.server.grantId,
    hostName: paired.hostName,
    serverVersion: paired.serverVersion,
    deviceToken: paired.server.deviceToken,
    transport: paired.tunnel.transport,
    relay: paired.server.relay,
    tunnel: paired.tunnel,
  };
}

export interface SubspaceClientConnectedInfo {
  readonly version: string;
  readonly transport: "direct" | "relay";
  readonly relay?: RelayEndpoint;
}

export interface SubspaceClientEvents {
  readonly onConnected?: (info: SubspaceClientConnectedInfo) => void;
  readonly onRelayUpdated?: (relay: RelayEndpoint) => void;
  readonly onStateChange?: () => void;
}

export interface SubspaceClientOptions {
  readonly callBridgeIdleMs?: number;
  readonly callProbeIntervalMs?: number;
  readonly directFallbackTimeoutMs?: number;
}

/** Persistent E2EE WebSocket + Mux client for a paired remote Eidolon instance. */
export class SubspaceClient {
  #server: SubspaceSavedServer;
  readonly #events: SubspaceClientEvents;
  readonly #callProbeIntervalMs: number;
  readonly #directFallbackTimeoutMs: number | undefined;
  readonly #bridges: ClientCallBridgePool;
  readonly #activePcIds = new Map<string, "direct" | "relay">();

  #tunnel: Tunnel | null = null;
  #connecting: Promise<Tunnel> | null = null;
  #connectAbort: AbortController | null = null;
  #connectEpoch = 0;
  #state: SubspaceConnectionState = "disconnected";
  #lastError: string | null = null;
  #lastErrorCode: SubspaceConnectError["code"] | null = null;
  #latencyMs: number | null = null;
  #wanted = false;
  #revoked = false;
  #manuallyDisconnected = false;
  #pendingOffers = 0;
  #backoffMs = 500;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #callProbeTimer: ReturnType<typeof setInterval> | null = null;
  #callProbeTask: Promise<void> | null = null;

  constructor(
    server: SubspaceSavedServer,
    events: SubspaceClientEvents = {},
    initialTunnel?: Tunnel,
    options: SubspaceClientOptions = {},
  ) {
    this.#server = server;
    this.#events = events;
    this.#callProbeIntervalMs = options.callProbeIntervalMs ?? 5_000;
    this.#directFallbackTimeoutMs = options.directFallbackTimeoutMs;
    this.#bridges = new ClientCallBridgePool({
      idleTimeoutMs: options.callBridgeIdleMs,
      onCallOpened: (pcId) => {
        const transport = this.activeTransport ?? "direct";
        this.#activePcIds.set(pcId, transport);
        if (transport === "direct") this.#ensureCallProbeTimer();
      },
      onBridgeClosed: (pcId, closedByAlert) => {
        const openedTransport = this.#activePcIds.get(pcId);
        if (closedByAlert || openedTransport === "relay") {
          this.#activePcIds.delete(pcId);
          if (!this.#hasDirectActiveCalls()) this.#stopCallProbeTimer();
        } else if (openedTransport === "direct") {
          void this.refreshActiveCallCount();
        }
      },
    });
    if (initialTunnel !== undefined) {
      this.#wanted = true;
      this.#attachTunnel(initialTunnel);
    }
  }

  #hasDirectActiveCalls(): boolean {
    for (const transport of this.#activePcIds.values()) {
      if (transport === "direct") return true;
    }
    return false;
  }

  get server(): SubspaceSavedServer {
    return this.#server;
  }

  get activeTransport(): "direct" | "relay" | null {
    return this.#tunnel?.transport ?? null;
  }

  get state(): SubspaceConnectionState {
    return this.#state;
  }

  get lastError(): string | null {
    return this.#lastError;
  }

  get lastErrorCode(): SubspaceConnectError["code"] | null {
    return this.#lastErrorCode;
  }

  get latencyMs(): number | null {
    return this.#latencyMs;
  }

  get manuallyDisconnected(): boolean {
    return this.#manuallyDisconnected;
  }

  get activeCallCount(): number {
    let calls = this.#activePcIds.size;
    for (const pcId of this.#bridges.activePcIds()) {
      if (!this.#activePcIds.has(pcId)) calls += 1;
    }
    return this.#pendingOffers + calls;
  }

  async refreshActiveCallCount(): Promise<number> {
    const directPcIds = [...this.#activePcIds.entries()]
      .filter(([, transport]) => transport === "direct")
      .map(([pcId]) => pcId);
    if (directPcIds.length === 0) {
      return this.activeCallCount;
    }
    if (!this.#wanted || this.#revoked) {
      this.#activePcIds.clear();
      this.#bridges.closeAll();
      this.#stopCallProbeTimer();
      return this.activeCallCount;
    }
    if (this.#tunnel === null || this.#tunnel.mux.closed) {
      // Direct LAN WebRTC calls outlive temporary tunnel drops; wait until reconnect
      // can probe PATCH /api/offer rather than clearing active calls while offline.
      return this.activeCallCount;
    }
    if (this.#callProbeTask !== null) {
      await this.#callProbeTask;
      return this.activeCallCount;
    }
    const tunnel = this.#tunnel;
    const task = (async () => {
      for (const pcId of directPcIds) {
        if (!this.#wanted || this.#revoked) {
          this.#activePcIds.clear();
          this.#bridges.closeAll();
          break;
        }
        if (this.#tunnel !== tunnel || tunnel.mux.closed) {
          break;
        }
        try {
          const res = await tunnel.mux.request({
            method: "PATCH",
            path: "/api/offer",
            headers: [["content-type", "application/json"]],
            body: new Response(JSON.stringify({ pc_id: pcId, candidates: [] })).body,
          });
          if (res.body !== null && !res.body.locked) void res.body.cancel().catch(() => {});
          if (res.status === 404 || res.status === 400 || res.status === 410) {
            this.#activePcIds.delete(pcId);
            this.#bridges.closeBridge(pcId);
          }
        } catch {
          if (!this.#wanted || this.#revoked) {
            this.#activePcIds.clear();
            this.#bridges.closeAll();
            break;
          }
          if (this.#tunnel !== tunnel || tunnel.mux.closed) {
            break;
          }
        }
      }
    })().finally(() => {
      if (this.#callProbeTask === task) this.#callProbeTask = null;
      if (!this.#hasDirectActiveCalls()) this.#stopCallProbeTimer();
    });
    this.#callProbeTask = task;
    await task;
    return this.activeCallCount;
  }

  updateServer(server: SubspaceSavedServer): void {
    const directChanged =
      server.endpoint?.host !== this.#server.endpoint?.host ||
      server.endpoint?.port !== this.#server.endpoint?.port;
    const relayChanged =
      server.relay?.url !== this.#server.relay?.url ||
      server.relay?.relayHostId !== this.#server.relay?.relayHostId;
    const activeTransport = this.activeTransport;
    const endpointChanged =
      directChanged ||
      (activeTransport !== "direct" && relayChanged) ||
      (activeTransport === null && server.mode !== this.#server.mode);
    this.#server = server;
    if (endpointChanged && this.#wanted) {
      this.#cancelConnecting();
      this.#dropTunnel("Server settings updated");
      void this.connect().catch(() => {});
    }
  }

  start(): void {
    this.#wanted = true;
    this.#revoked = false;
    this.#manuallyDisconnected = false;
    if (this.#tunnel === null && this.#connecting === null) {
      void this.connect().catch(() => {});
    }
  }

  stop(): void {
    this.#wanted = false;
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    this.#cancelConnecting();
    this.#dropTunnel("Disconnected");
    this.#setState("disconnected", null);
  }

  disconnectManually(): void {
    this.#manuallyDisconnected = true;
    this.stop();
  }

  async connect(): Promise<Tunnel> {
    if (this.#tunnel !== null) {
      if (!this.#tunnel.closed) return this.#tunnel;
      this.#failActiveTunnel(this.#tunnel, "Disconnected", null);
    }
    if (this.#connecting !== null) return this.#connecting;
    this.#wanted = true;
    this.#revoked = false;
    this.#manuallyDisconnected = false;
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    const epoch = ++this.#connectEpoch;
    const abort = new AbortController();
    this.#connectAbort = abort;
    const task = this.#openTunnel(epoch, abort.signal).finally(() => {
      if (this.#connecting === task) this.#connecting = null;
      if (this.#connectAbort === abort) this.#connectAbort = null;
    });
    this.#connecting = task;
    return task;
  }

  async proxyFetch(request: Request, targetPathWithSearch: string): Promise<Response> {
    const isOfferRequest =
      request.method === "POST" &&
      new URL(targetPathWithSearch, "http://subspace.local").pathname === "/api/offer";
    if (isOfferRequest) this.#pendingOffers += 1;
    try {
      let renegotiatedPcId: string | null = null;
      let offerReqBuf: ArrayBuffer | null = null;
      if (isOfferRequest && request.body !== null) {
        offerReqBuf = await request.arrayBuffer();
        try {
          const parsedReq = JSON.parse(new TextDecoder().decode(offerReqBuf)) as {
            pc_id?: unknown;
          } | null;
          if (typeof parsedReq?.pc_id === "string" && parsedReq.pc_id.length > 0) {
            renegotiatedPcId = parsedReq.pc_id;
          }
        } catch {
          // Ignore non-JSON /api/offer payloads.
        }
      }
      let tunnel: Tunnel;
      try {
        tunnel = await this.connect();
      } catch (error) {
        if (error instanceof SubspaceConnectError) throw error;
        logger.warning(
          `[subspace] Proxy connect failed for ${this.#server.id}: ${errorText(error)}`,
        );
        throw new SubspaceConnectError(
          "subspace-unreachable",
          "Could not connect to remote server",
        );
      }
      const headers: [string, string][] = [];
      request.headers.forEach((value, name) => {
        if (!STRIPPED_PROXY_HEADERS.has(name.toLowerCase())) headers.push([name, value]);
      });
      const bodiless = request.method === "GET" || request.method === "HEAD";
      const res = await tunnel.mux.request({
        method: request.method,
        path: targetPathWithSearch,
        headers,
        body: isOfferRequest
          ? offerReqBuf === null
            ? null
            : new Response(offerReqBuf).body
          : bodiless
            ? null
            : request.body,
        signal: request.signal,
      });
      const outHeaders = new Headers();
      for (const [name, value] of res.headers) outHeaders.append(name, value);
      const response = new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: outHeaders,
      });
      if (isOfferRequest) {
        const adapted = await this.#bridges.adaptOfferResponse(response, tunnel.mux, {
          mode: tunnel.transport,
          directHost: tunnel.transport === "direct" ? this.#server.endpoint?.host : undefined,
        });
        if (adapted.ok && renegotiatedPcId !== null) {
          try {
            const parsedRes = (await adapted.clone().json()) as { pc_id?: unknown } | null;
            if (typeof parsedRes?.pc_id === "string" && parsedRes.pc_id !== renegotiatedPcId) {
              this.#activePcIds.delete(renegotiatedPcId);
              this.#bridges.closeBridge(renegotiatedPcId);
            }
          } catch {
            // Ignore non-JSON /api/offer answers.
          }
        }
        return adapted;
      }
      return response;
    } finally {
      if (isOfferRequest) this.#pendingOffers -= 1;
    }
  }

  #cancelConnecting(): void {
    this.#connectEpoch += 1;
    this.#connectAbort?.abort();
    this.#connectAbort = null;
    this.#connecting = null;
  }

  async #openTunnel(epoch: number, signal: AbortSignal): Promise<Tunnel> {
    this.#setState("connecting", null);
    try {
      const relayToken = await deriveRelayDeviceToken(this.#server.deviceToken);
      const { tunnel, authRes } = await dialServer(this.#server, relayToken, {
        ...NODE_DIAL,
        log: (message, error) => nodeLog(`${message} (${this.#server.id})`, error),
        directFallbackTimeoutMs: this.#directFallbackTimeoutMs,
        signal,
      });
      if (signal.aborted || !this.#wanted || epoch !== this.#connectEpoch) {
        tunnel.close();
        throw new SubspaceConnectError("subspace-unreachable", "Disconnected");
      }
      if (!authRes.ok) {
        tunnel.close();
        if (authRes.code === "invalid-token" || authRes.code === "unauthorized") {
          this.#revoked = true;
        }
        throw new SubspaceConnectError("pairing-failed", authRes.message);
      }
      this.#backoffMs = 500;
      this.#attachTunnel(tunnel);
      this.#events.onConnected?.({
        version: authRes.serverVersion,
        transport: tunnel.transport,
        relay: authRes.relay,
      });
      return tunnel;
    } catch (error) {
      if (signal.aborted || !this.#wanted || epoch !== this.#connectEpoch) throw error;
      const connectError =
        error instanceof SubspaceConnectError
          ? error
          : new SubspaceConnectError("subspace-unreachable", "Could not connect to remote server");
      if (connectError.code === "pairing-failed") {
        this.#revoked = true;
      } else if (!(error instanceof SubspaceConnectError)) {
        logger.warning(
          `[subspace] Client connection error for ${this.#server.id}: ${errorText(error)}`,
        );
      }
      this.#setState("error", connectError.message, connectError.code);
      if (this.#wanted && !this.#revoked) this.#scheduleReconnect();
      throw connectError;
    }
  }

  #failActiveTunnel(
    tunnel: Tunnel,
    dropReason: string,
    errorReason: string | null = dropReason,
    errorCode: SubspaceConnectError["code"] = "subspace-unreachable",
  ): void {
    if (this.#tunnel !== tunnel) return;
    this.#dropTunnel(dropReason);
    this.#setState(
      this.#wanted ? "error" : "disconnected",
      this.#wanted ? errorReason : null,
      this.#wanted ? errorCode : null,
    );
    if (this.#wanted && !this.#revoked) this.#scheduleReconnect();
  }

  #attachTunnel(tunnel: Tunnel): void {
    this.#dropTunnel("Replaced by new connection");
    this.#tunnel = tunnel;
    tunnel.mux.setOnRelayUpdate((raw) => {
      const parsed = RelayEndpointSchema.safeParse(raw);
      if (parsed.success) this.#events.onRelayUpdated?.(parsed.data);
    });
    this.#setState("connected", null);
    this.#pingTimer = setInterval(() => {
      void tunnel.mux
        .ping()
        .then((ms) => {
          if (this.#tunnel === tunnel) this.#latencyMs = ms;
        })
        .catch(() => {
          this.#failActiveTunnel(tunnel, "Keepalive timeout");
        });
    }, PING_INTERVAL_MS);
    this.#pingTimer.unref?.();

    tunnel.run((close) => {
      if (close.code === RELAY_CLOSE_CODE.UNAUTHORIZED) {
        this.#revoked = true;
        this.#failActiveTunnel(
          tunnel,
          "Device access was revoked",
          "Device access was revoked",
          "pairing-failed",
        );
        return;
      }
      const error =
        close.error !== undefined ? "Could not connect to remote server" : close.reason || null;
      this.#failActiveTunnel(tunnel, close.reason || "Disconnected", error);
    });
    if (tunnel.closed) {
      this.#failActiveTunnel(tunnel, "Disconnected");
      return;
    }

    if (this.#hasDirectActiveCalls()) {
      this.#ensureCallProbeTimer();
      void this.refreshActiveCallCount();
    }
  }

  #dropTunnel(reason: string): void {
    if (this.#pingTimer !== null) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
    this.#stopCallProbeTimer();
    this.#callProbeTask = null;
    const current = this.#tunnel;
    const droppedTransport = current?.transport ?? this.#server.mode;
    this.#tunnel = null;
    this.#latencyMs = null;
    if (!this.#wanted || this.#revoked) {
      this.#activePcIds.clear();
    } else if (droppedTransport === "relay") {
      for (const [pcId, transport] of this.#activePcIds) {
        if (transport === "relay") this.#activePcIds.delete(pcId);
      }
    }
    this.#bridges.closeAll();
    current?.close(reason);
  }

  #ensureCallProbeTimer(): void {
    if (this.#callProbeTimer !== null) return;
    this.#callProbeTimer = setInterval(() => {
      void this.refreshActiveCallCount();
    }, this.#callProbeIntervalMs);
    this.#callProbeTimer.unref?.();
  }

  #stopCallProbeTimer(): void {
    if (this.#callProbeTimer === null) return;
    clearInterval(this.#callProbeTimer);
    this.#callProbeTimer = null;
  }

  #scheduleReconnect(): void {
    if (!this.#wanted || this.#revoked || this.#reconnectTimer !== null) return;
    const delay = this.#backoffMs;
    this.#backoffMs = Math.min(15_000, Math.round(this.#backoffMs * 1.8));
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (this.#wanted && !this.#revoked) void this.connect().catch(() => {});
    }, delay);
    this.#reconnectTimer.unref?.();
  }

  #setState(
    state: SubspaceConnectionState,
    error: string | null,
    errorCode: SubspaceConnectError["code"] | null = null,
  ): void {
    if (this.#state === state && this.#lastError === error && this.#lastErrorCode === errorCode) {
      return;
    }
    this.#state = state;
    this.#lastError = error;
    this.#lastErrorCode = errorCode;
    this.#events.onStateChange?.();
  }
}
