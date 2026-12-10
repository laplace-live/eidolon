import { hostname } from "node:os";
import { errorText, logger } from "@eidolon/config";
import WebSocket from "ws";
import type { RelayEndpoint, SubspacePairingOffer } from "./protocol/index.ts";
import type { SubspaceSavedServer } from "./store.ts";
import { TunnelClient, type TunnelClientState } from "./tunnel/client.ts";
import { pairDevice, type Tunnel, type TunnelTarget } from "./tunnel/dial.ts";
import { SubspaceConnectError } from "./tunnel/errors.ts";
import type { SocketClose, TunnelSocket } from "./tunnel/socket.ts";
import { ClientCallBridgePool } from "./webrtc-bridge.ts";
import { guardWsErrors } from "./ws.ts";

export type SubspaceConnectionState = "disconnected" | "connecting" | "connected" | "error";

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
}

export interface SubspaceClientEvents {
  readonly onConnected?: (info: SubspaceClientConnectedInfo) => void;
  readonly onRelayUpdated?: (relay: RelayEndpoint) => void;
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
  readonly #bridges: ClientCallBridgePool;
  readonly #activePcIds = new Map<string, "direct" | "relay">();
  readonly #link: TunnelClient;

  #status: TunnelClientState["status"] = "stopped";
  #transport: TunnelClientState["transport"] = null;
  #manuallyDisconnected = false;
  #pendingOffers = 0;
  #callProbeTimer: ReturnType<typeof setInterval> | null = null;
  #callProbeTask: Promise<void> | null = null;

  constructor(
    server: SubspaceSavedServer,
    events: SubspaceClientEvents = {},
    paired?: { readonly tunnel: Tunnel; readonly serverVersion: string },
    options: SubspaceClientOptions = {},
  ) {
    this.#server = server;
    this.#events = events;
    this.#callProbeIntervalMs = options.callProbeIntervalMs ?? 5_000;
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
    this.#link = new TunnelClient(server, {
      ...NODE_DIAL,
      log: (message, error) => nodeLog(`${message} (${server.id})`, error),
      directFallbackTimeoutMs: options.directFallbackTimeoutMs,
      onState: (state) => this.#onState(state),
      onRelay: (relay) => this.#events.onRelayUpdated?.(relay),
    });
    if (paired !== undefined) this.#link.adopt(paired.tunnel, paired.serverVersion);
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
    return this.#link.tunnel?.transport ?? null;
  }

  get state(): SubspaceConnectionState {
    const { status, error } = this.#link.state;
    if (status === "connected" || status === "connecting") return status;
    return status === "waiting" || error !== null ? "error" : "disconnected";
  }

  get lastError(): string | null {
    return this.#link.state.error;
  }

  get lastErrorCode(): SubspaceConnectError["code"] | null {
    return this.#link.state.errorCode;
  }

  get latencyMs(): number | null {
    return this.#link.tunnel === null ? null : this.#link.state.latencyMs;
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
    const stopped = () => this.#link.state.status === "stopped";
    if (stopped()) {
      this.#activePcIds.clear();
      this.#bridges.closeAll();
      this.#stopCallProbeTimer();
      return this.activeCallCount;
    }
    const tunnel = this.#link.tunnel;
    if (tunnel === null || tunnel.closed) {
      // Direct LAN WebRTC calls outlive temporary tunnel drops; wait until reconnect
      // can probe PATCH /api/offer rather than clearing active calls while offline.
      return this.activeCallCount;
    }
    if (this.#callProbeTask !== null) {
      await this.#callProbeTask;
      return this.activeCallCount;
    }
    const task = (async () => {
      for (const pcId of directPcIds) {
        if (stopped()) {
          this.#activePcIds.clear();
          this.#bridges.closeAll();
          break;
        }
        if (this.#link.tunnel !== tunnel || tunnel.closed) {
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
          if (stopped()) {
            this.#activePcIds.clear();
            this.#bridges.closeAll();
            break;
          }
          if (this.#link.tunnel !== tunnel || tunnel.closed) {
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
    this.#server = server;
    this.#link.updateServer(server);
  }

  start(): void {
    this.#manuallyDisconnected = false;
    this.#link.start();
  }

  stop(): void {
    this.#link.stop();
    // `#onState` clears calls only on leaving "connected"; a Direct call kept through a drop isn't.
    this.#activePcIds.clear();
    this.#bridges.closeAll();
    this.#stopCallProbeTimer();
    this.#callProbeTask = null;
  }

  disconnectManually(): void {
    this.#manuallyDisconnected = true;
    this.stop();
  }

  async connect(): Promise<Tunnel> {
    this.#manuallyDisconnected = false;
    // The link refuses a revoked grant; Connect and a proxied request ask it once more.
    if (this.#link.state.revoked) this.#link.start();
    return await this.#link.connect();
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

  #onState(state: TunnelClientState): void {
    const was = this.#status;
    const transport = this.#transport;
    this.#status = state.status;
    this.#transport = state.transport;
    if (state.status === "connected") {
      if (was === "connected") return;
      if (this.#hasDirectActiveCalls()) {
        this.#ensureCallProbeTimer();
        void this.refreshActiveCallCount();
      }
      // Only a dial reports a connect: the tunnel pairing ran on comes in from "stopped".
      if (was === "connecting") {
        this.#events.onConnected?.({ version: state.serverVersion!, transport: state.transport! });
      }
      return;
    }
    if (was !== "connected") return;
    this.#stopCallProbeTimer();
    this.#callProbeTask = null;
    if (state.status === "stopped") {
      this.#activePcIds.clear();
    } else if (transport === "relay") {
      for (const [pcId, callTransport] of this.#activePcIds) {
        if (callTransport === "relay") this.#activePcIds.delete(pcId);
      }
    }
    this.#bridges.closeAll();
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
}
