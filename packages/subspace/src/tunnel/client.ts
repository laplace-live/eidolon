import {
  deriveRelayDeviceToken,
  type MuxCallChannelHandle,
  type MuxHttpResponse,
  type RelayEndpoint,
  RelayEndpointSchema,
} from "../protocol/index.ts";
import { RELAY_CLOSE_CODE } from "../relay-contract.ts";
import { type DialOptions, dialServer, type Tunnel, type TunnelServer } from "./dial.ts";
import { SubspaceConnectError } from "./errors.ts";

const PING_INTERVAL_MS = 15_000;
const BACKOFF_START_MS = 500;
const BACKOFF_MAX_MS = 15_000;

export interface TunnelClientState {
  readonly status: "stopped" | "connecting" | "connected" | "waiting";
  readonly transport: "direct" | "relay" | null;
  /** The host refused this device's grant; nothing redials it but an explicit `start`. */
  readonly revoked: boolean;
  readonly error: string | null;
  readonly errorCode: SubspaceConnectError["code"] | null;
  readonly latencyMs: number | null;
  readonly serverVersion: string | null;
}

export interface TunnelClientOptions extends Omit<DialOptions, "signal"> {
  readonly onState?: (state: TunnelClientState) => void;
  /** The host signed in to a Relay, or moved to another, since this device paired. */
  readonly onRelay?: (relay: RelayEndpoint) => void;
}

export interface TunnelRequest {
  readonly method: string;
  /** Path and query, as the host's own pages request it. */
  readonly path: string;
  readonly headers?: readonly [string, string][];
  readonly body?: Uint8Array | string | ReadableStream<Uint8Array> | null;
  readonly signal?: AbortSignal;
}

const encoder = new TextEncoder();

const sameRelay = (a?: RelayEndpoint, b?: RelayEndpoint) =>
  a?.url === b?.url && a?.relayHostId === b?.relayHostId;

function bodyStream(body: TunnelRequest["body"]): ReadableStream<Uint8Array> | null {
  if (body === undefined || body === null) return null;
  if (typeof body !== "string" && !(body instanceof Uint8Array)) return body;
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  return new ReadableStream({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * A paired server's tunnel, kept up: it redials with backoff, pings, and stops redialing once the
 * host revokes the device. It carries requests; on a computer, `SubspaceClient` holds one to proxy
 * HTTP and bridge UDP calls.
 */
export class TunnelClient {
  #server: TunnelServer;
  readonly #options: TunnelClientOptions;
  #tunnel: Tunnel | null = null;
  #connecting: Promise<Tunnel> | null = null;
  #abort: AbortController | null = null;
  #wanted = false;
  #backoffMs = BACKOFF_START_MS;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #state: TunnelClientState = {
    status: "stopped",
    transport: null,
    revoked: false,
    error: null,
    errorCode: null,
    latencyMs: null,
    serverVersion: null,
  };

  constructor(server: TunnelServer, options: TunnelClientOptions) {
    this.#server = server;
    this.#options = options;
  }

  get state(): TunnelClientState {
    return this.#state;
  }

  get tunnel(): Tunnel | null {
    return this.#tunnel;
  }

  /** Takes a tunnel that is already authenticated, the one pairing ran on. */
  adopt(tunnel: Tunnel, serverVersion: string): void {
    this.#wanted = true;
    this.#attach(tunnel, serverVersion);
  }

  /** Keeps the tunnel up from now on; a grant the host revoked gets asked once more. */
  start(): void {
    this.#wanted = true;
    if (this.#tunnel === null && this.#connecting === null) void this.#dial().catch(() => {});
  }

  stop(): void {
    this.#wanted = false;
    this.#cancelRetry();
    this.#cancelConnecting();
    this.#drop("Disconnected");
    this.#set({
      status: "stopped",
      transport: null,
      error: null,
      errorCode: null,
      latencyMs: null,
    });
  }

  /** Redials now instead of waiting out the backoff: the app came forward, or the network changed. */
  retryNow(): void {
    if (!this.#wanted || this.#state.revoked) return;
    this.#backoffMs = BACKOFF_START_MS;
    this.#cancelRetry();
    if (this.#tunnel === null && this.#connecting === null) void this.connect().catch(() => {});
  }

  /**
   * Pings now and redials if no answer comes: a socket the OS froze in the background still reads
   * as open, and what it is sent goes nowhere.
   */
  async check(timeoutMs = 4_000): Promise<void> {
    const tunnel = this.#tunnel;
    if (tunnel === null) {
      this.retryNow();
      return;
    }
    try {
      const latencyMs = await tunnel.mux.ping(timeoutMs);
      if (this.#tunnel === tunnel) this.#set({ latencyMs });
    } catch {
      if (this.#tunnel !== tunnel) return;
      this.#lost(tunnel, "Keepalive timeout", false);
      this.retryNow();
    }
  }

  updateServer(server: TunnelServer): void {
    const moved =
      server.endpoint?.host !== this.#server.endpoint?.host ||
      server.endpoint?.port !== this.#server.endpoint?.port ||
      (this.#tunnel?.transport !== "direct" && !sameRelay(server.relay, this.#server.relay));
    this.#server = server;
    if (!moved || !this.#wanted || this.#state.revoked) return;
    this.#cancelConnecting();
    this.#drop("Reconnecting");
    this.retryNow();
  }

  async connect(): Promise<Tunnel> {
    const tunnel = this.#tunnel;
    if (tunnel !== null) {
      if (!tunnel.closed) return tunnel;
      this.#lost(tunnel, "Disconnected", false);
    }
    if (this.#connecting !== null) return this.#connecting;
    if (this.#state.revoked) {
      throw new SubspaceConnectError("pairing-failed", "Device access was revoked");
    }
    return this.#dial();
  }

  #dial(): Promise<Tunnel> {
    this.#wanted = true;
    this.#cancelRetry();
    const abort = new AbortController();
    this.#abort = abort;
    const task = this.#open(abort.signal).finally(() => {
      if (this.#connecting === task) this.#connecting = null;
      if (this.#abort === abort) this.#abort = null;
    });
    this.#connecting = task;
    return task;
  }

  async request(input: TunnelRequest): Promise<MuxHttpResponse> {
    const tunnel = await this.connect();
    return await tunnel.mux.request({
      method: input.method,
      path: input.path,
      headers: [...(input.headers ?? [])],
      body: bodyStream(input.body),
      signal: input.signal,
    });
  }

  /** A call's datagrams to one of the host's UDP ports, which its last offer answer named. */
  async openCallChannel(hostPort: number, hostAddress?: string): Promise<MuxCallChannelHandle> {
    const tunnel = await this.connect();
    return tunnel.mux.openCallChannel(hostPort, hostAddress);
  }

  async #open(signal: AbortSignal): Promise<Tunnel> {
    // A server move drops a live tunnel straight into a dial, past `#lost`, which clears these.
    this.#set({
      status: "connecting",
      transport: null,
      error: null,
      errorCode: null,
      latencyMs: null,
    });
    const current = () => !signal.aborted && this.#wanted;
    try {
      const relayToken = await deriveRelayDeviceToken(this.#server.deviceToken);
      const { tunnel, authRes } = await dialServer(this.#server, relayToken, {
        ...this.#options,
        signal,
      });
      if (!current()) {
        tunnel.close();
        throw new SubspaceConnectError("subspace-unreachable", "Disconnected");
      }
      if (!authRes.ok) {
        tunnel.close();
        throw new SubspaceConnectError("pairing-failed", authRes.message);
      }
      this.#backoffMs = BACKOFF_START_MS;
      this.#attach(tunnel, authRes.serverVersion);
      // The host names its Relay in every reply; `onRelay` hears only of a change.
      if (authRes.relay !== undefined && !sameRelay(authRes.relay, this.#server.relay)) {
        this.#options.onRelay?.(authRes.relay);
      }
      return tunnel;
    } catch (error) {
      if (!current()) throw error;
      const failure =
        error instanceof SubspaceConnectError
          ? error
          : new SubspaceConnectError("subspace-unreachable", "Could not connect to remote server");
      if (!(error instanceof SubspaceConnectError)) {
        this.#options.log?.("[subspace] Connection error", error);
      }
      // The host refuses a grant it no longer has; dialing again would only be refused again.
      const revoked = failure.code === "pairing-failed";
      this.#set({
        status: revoked ? "stopped" : "waiting",
        transport: null,
        revoked,
        error: failure.message,
        errorCode: failure.code,
      });
      if (!revoked) this.#scheduleRetry();
      throw failure;
    }
  }

  #attach(tunnel: Tunnel, serverVersion: string): void {
    this.#drop("Replaced by new connection");
    this.#tunnel = tunnel;
    tunnel.mux.setOnRelayUpdate((raw) => {
      const parsed = RelayEndpointSchema.safeParse(raw);
      if (parsed.success) this.#options.onRelay?.(parsed.data);
    });
    // Before `onState`: a listener that moves the server from there drops this tunnel, timer too.
    this.#pingTimer = setInterval(() => {
      tunnel.mux.ping().then(
        (latencyMs) => {
          if (this.#tunnel === tunnel) this.#set({ latencyMs });
        },
        () => this.#lost(tunnel, "Keepalive timeout", false),
      );
    }, PING_INTERVAL_MS);
    (this.#pingTimer as { unref?(): void }).unref?.();
    this.#set({
      status: "connected",
      transport: tunnel.transport,
      revoked: false,
      error: null,
      errorCode: null,
      serverVersion,
    });
    tunnel.run((close) => {
      this.#lost(
        tunnel,
        close.error !== undefined
          ? "Could not connect to remote server"
          : close.reason || "Disconnected",
        close.code === RELAY_CLOSE_CODE.UNAUTHORIZED,
      );
    });
  }

  #lost(tunnel: Tunnel, reason: string, revoked: boolean): void {
    if (this.#tunnel !== tunnel) return;
    this.#drop(reason);
    if (revoked) {
      this.#set({
        status: "stopped",
        transport: null,
        revoked: true,
        error: "Device access was revoked",
        errorCode: "pairing-failed",
        latencyMs: null,
      });
      return;
    }
    if (!this.#wanted) return;
    this.#set({
      status: "waiting",
      transport: null,
      error: reason,
      errorCode: "subspace-unreachable",
      latencyMs: null,
    });
    this.#scheduleRetry();
  }

  #drop(reason: string): void {
    if (this.#pingTimer !== null) {
      clearInterval(this.#pingTimer);
      this.#pingTimer = null;
    }
    const tunnel = this.#tunnel;
    this.#tunnel = null;
    tunnel?.close(reason);
  }

  #cancelConnecting(): void {
    this.#abort?.abort();
    this.#abort = null;
    this.#connecting = null;
  }

  #cancelRetry(): void {
    if (this.#retryTimer === null) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  #scheduleRetry(): void {
    if (!this.#wanted || this.#state.revoked || this.#retryTimer !== null) return;
    const delay = this.#backoffMs;
    this.#backoffMs = Math.min(BACKOFF_MAX_MS, Math.round(this.#backoffMs * 1.8));
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (this.#wanted && !this.#state.revoked) void this.connect().catch(() => {});
    }, delay);
    (this.#retryTimer as { unref?(): void }).unref?.();
  }

  #set(patch: Partial<TunnelClientState>): void {
    const next = { ...this.#state, ...patch };
    const keys = Object.keys(next) as (keyof TunnelClientState)[];
    if (keys.every((key) => next[key] === this.#state[key])) return;
    this.#state = next;
    this.#options.onState?.(next);
  }
}
