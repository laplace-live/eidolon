// Hosts, managers and a stand-in for the Relay. Each undoes itself once its test ends.
import "../../config/test/isolated-guard.ts";
import { createSocket, type SocketType, type Socket as Udp } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import {
  type AddressInfo,
  createServer as createTcpServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { onTestFinished, vi } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import {
  ClientAuthSchema,
  computeRelayControlProof,
  generateX25519KeyPair,
  HostDataAuthSchema,
  importX25519PrivateKey,
  RELAY_CLOSE_CODE,
  RELAY_PATHS,
  type RelayHostControlInbound,
  RelayHostControlInboundSchema,
  type RelayHostControlOutbound,
  SubspaceHost,
  type SubspaceHostDeps,
  SubspaceManager,
  type SubspaceManagerDeps,
  type SubspacePairingOffer,
  type SubspaceRelayAuthRecord,
  type SubspaceSavedServer,
  SubspaceStore,
  sha256Hex,
  utf8Encode,
} from "../src/index.ts";

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "subspace-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function stopLater<T extends { stop(): unknown }>(running: T): T {
  onTestFinished(async () => {
    await running.stop();
  });
  return running;
}

/** Waits for `check` to pass, which sockets and key exchanges can take a while to on a busy machine. */
export const soon = (check: () => unknown, timeout = 10_000) =>
  vi.waitFor(check, { interval: 5, timeout });

/** A wait a test releases: `reached` once something is stuck on `wait()`. */
export function hold() {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    release: () => released.resolve(),
    wait: () => {
      reached.resolve();
      return released.promise;
    },
  };
}

/** A client's redials: 500 ms at first, then 1.8 times the last wait. */
export const REDIALS = { 500: 20, 900: 20, 1620: 20, 2916: 20, 5249: 20, 9448: 20 };

/** Has timers of exactly these milliseconds run after others instead. */
export function cutWaits(waits: Readonly<Record<number, number>>): void {
  const real = globalThis.setTimeout;
  const cut = (run: () => void, ms = 0, ...args: []) => real(run, waits[ms] ?? ms, ...args);
  const spy = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(cut as unknown as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
}

export async function listen(server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return (server.address() as AddressInfo).port;
}

/** The port `server` gets, or null when it's taken. */
async function tryPort(port: number, address?: string): Promise<number | null> {
  const server = createTcpServer();
  return await new Promise((resolve) => {
    server.once("error", () => resolve(null));
    server.listen(port, address, () => {
      const got = (server.address() as AddressInfo).port;
      server.close(() => resolve(got));
    });
  });
}

/**
 * A port for a host to listen on. On macOS one that is free on `::` can be another program's on
 * 127.0.0.1, which then answers in the host's place, and the other way round.
 */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await tryPort(0, "127.0.0.1");
    if (port !== null && (await tryPort(port)) !== null) return port;
  }
}

export async function udpSocket(address = "127.0.0.1", type: SocketType = "udp4"): Promise<Udp> {
  const socket = createSocket(type);
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, address, () => resolve());
  });
  onTestFinished(() => {
    socket.close();
  });
  return socket;
}

export function serveSockets(path: string, onSocket: (ws: WebSocket) => void): Promise<number> {
  const server = createHttpServer();
  new WebSocketServer({ server, path }).on("connection", onSocket);
  return listen(server);
}

export function newHost(deps: Partial<SubspaceHostDeps> = {}): SubspaceHost {
  return stopLater(
    new SubspaceHost({
      serverVersion: () => "0.19.0",
      dispatch: async () => Response.json({ ok: true }),
      ...deps,
      store: deps.store ?? new SubspaceStore(tempDir()),
    }),
  );
}

/** A host up on Direct at 127.0.0.1. */
export async function directHost(deps: Partial<SubspaceHostDeps> = {}) {
  const host = newHost(deps);
  const port = await host.startDirect(await freePort());
  const offer = (options: { readonly mode?: "auto"; readonly rotate?: boolean } = {}) =>
    host.createPairingOffer({ mode: "direct", address: "127.0.0.1", port, ...options });
  return { host, port, offer };
}

/** A host signed in to `relay`. */
export function relayHost(relay: { readonly url: string }, deps: Partial<SubspaceHostDeps> = {}) {
  const store = new SubspaceStore(tempDir());
  store.saveRelayAuth(signedIn(relay.url));
  return { store, host: newHost({ relayUrl: () => relay.url, ...deps, store }) };
}

export function newManager(deps: Partial<SubspaceManagerDeps> = {}): SubspaceManager {
  return stopLater(
    new SubspaceManager({
      serverVersion: () => "0.19.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
      ...deps,
      dataHome: deps.dataHome ?? tempDir(),
    }),
  );
}

export function savedServer(fields: Partial<SubspaceSavedServer>): SubspaceSavedServer {
  return {
    id: "srv-1",
    name: "Host",
    hostPublicKeyB64: Buffer.alloc(32, 9).toString("base64"),
    grantId: "g-1",
    deviceToken: "tok-1",
    mode: "direct",
    addedAt: Date.now(),
    lastConnectedAt: null,
    lastVersion: null,
    ...fields,
  };
}

/** What a device saves of a host once `offer` has paired it. */
export const pairedServer = (
  offer: SubspacePairingOffer,
  paired: { readonly grantId: string; readonly deviceToken: string },
  fields: Partial<SubspaceSavedServer> = {},
) =>
  savedServer({
    hostPublicKeyB64: offer.hostPublicKeyB64,
    grantId: paired.grantId,
    deviceToken: paired.deviceToken,
    endpoint: offer.endpoint,
    relay: offer.relay,
    ...fields,
  });

/** Alice's sign-in, on a Relay whose auth server is at the same address. */
export function signedIn(relayUrl: string, token = "sess-alice"): SubspaceRelayAuthRecord {
  return {
    authUrl: relayUrl.replace(/^ws/, "http"),
    relayUrl,
    token,
    user: { id: "alice", name: "Alice", email: "alice@example.com", image: null },
    savedAt: Date.now(),
  };
}

/** An `/api/offer` answer's SDP, with one UDP candidate. */
export const answerSdp = (port: number, address = "127.0.0.1") =>
  [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    `c=IN IP4 ${address}`,
    `a=candidate:1 1 udp 2122260223 ${address} ${port} typ host generation 0`,
    "a=end-of-candidates",
    "",
  ].join("\r\n");

type Sent<T> = Extract<RelayHostControlInbound, { readonly type: T }>;

/** One control connection from a host to the stand-in Relay. */
export interface ControlLine {
  readonly ws: WebSocket;
  /** Under `ws`, for a test to cork. */
  readonly socket: Duplex;
  readonly authorization: string | undefined;
  readonly received: RelayHostControlInbound[];
  hello: Sent<"host_hello"> | null;
  state: "new" | "online" | "closed";
  send(message: RelayHostControlOutbound): void;
}

/** The auth server and the Relay as a host and its devices see them, for Alice alone. */
export async function startRelay(
  options: {
    /** The JWT to mint, in place of a new one each time. */
    readonly token?: string;
    /** Has each control connection first; `false` keeps the Relay off it. */
    readonly onControl?: (line: ControlLine, nth: number) => unknown;
    /** Has each message first, and the Relay waits for it; `false` leaves the message unanswered. */
    readonly onMessage?: (
      message: RelayHostControlInbound,
      line: ControlLine,
      text: string,
    ) => unknown;
  } = {},
) {
  const { publicKeyB64, privateKeyPkcs8B64 } = await generateX25519KeyPair();
  const privateKey = await importX25519PrivateKey(privateKeyPkcs8B64);
  const challengeB64 = Buffer.from("challenge-32-bytes-0123456789abc").toString("base64");
  const invites = new Map<string, string>();
  const devices = new Map<string, string>();
  const waiting = new Map<string, WebSocket>();
  const lines: ControlLine[] = [];
  const relay = {
    url: "",
    tokenStatus: 200,
    tokenCalls: 0,
    lines,
    credentials: [] as unknown[],
    dataSessions: [] as string[],
    /** What hosts sent of one type, on every line or on some. */
    sent: <T extends RelayHostControlInbound["type"]>(type: T, on = lines) =>
      on.flatMap((line) => line.received).filter((message) => message.type === type) as Sent<T>[],
  };

  const encoded = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const server = createHttpServer(async (req, res) => {
    if (req.url !== "/api/auth/token") {
      res.writeHead(404).end();
      return;
    }
    relay.tokenCalls += 1;
    const claims = { sub: "alice", exp: Math.floor(Date.now() / 1000) + 300 };
    const jwt = `${encoded({ alg: "EdDSA", nth: relay.tokenCalls })}.${encoded(claims)}.sig`;
    res.writeHead(relay.tokenStatus, { "content-type": "application/json" });
    res.end(JSON.stringify({ token: options.token ?? jwt }));
  });

  const answer = async (line: ControlLine, text: string) => {
    const message = RelayHostControlInboundSchema.parse(JSON.parse(text));
    line.received.push(message);
    if ((await options.onMessage?.(message, line, text)) === false) return;
    switch (message.type) {
      case "host_hello":
        line.hello = message;
        for (const device of message.devices ?? []) devices.set(device.grantId, device.tokenHash);
        line.send({
          type: "host_challenge",
          challengeB64,
          relayEphPubB64: publicKeyB64,
          userId: "alice",
        });
        return;
      case "host_challenge_ack": {
        const { relayHostId, hostPublicKeyB64 } = line.hello!;
        if (
          message.proofB64 !==
          (await computeRelayControlProof(privateKey, hostPublicKeyB64, challengeB64, "alice"))
        ) {
          line.ws.close(RELAY_CLOSE_CODE.UNAUTHORIZED, "Invalid host proof");
          return;
        }
        line.state = "online";
        line.send({ type: "host_hello_ack", relayHostId, userId: "alice" });
        return;
      }
      case "invite_create":
        invites.set(message.inviteId, message.ticketHash);
        line.send({ type: "invite_created", inviteId: message.inviteId });
        return;
      case "invite_revoke":
        invites.delete(message.inviteId);
        line.send({ type: "invite_revoked", inviteId: message.inviteId });
        return;
      case "device_install":
        devices.set(message.grantId, message.tokenHash);
        line.send({ type: "device_installed", grantId: message.grantId });
        return;
      case "device_revoke":
        devices.delete(message.grantId);
        line.send({ type: "device_revoked", grantId: message.grantId });
        return;
    }
  };

  const admit = async (ws: WebSocket, text: string) => {
    const { relayHostId, credential } = ClientAuthSchema.parse(JSON.parse(text));
    relay.credentials.push(credential);
    const secret = credential.kind === "invite" ? credential.relayTicket : credential.relayToken;
    const hash = await sha256Hex(utf8Encode(secret));
    const grantId = credential.kind === "device" ? credential.grantId : null;
    if (grantId === null ? ![...invites.values()].includes(hash) : devices.get(grantId) !== hash) {
      ws.close(RELAY_CLOSE_CODE.UNAUTHORIZED, "Revoked or invalid device token");
      return;
    }
    const line = relay.lines.findLast(
      (each) => each.state === "online" && each.hello?.relayHostId === relayHostId,
    );
    if (line === undefined) {
      ws.close(RELAY_CLOSE_CODE.HOST_NOT_FOUND, "Remote Eidolon server is offline");
      return;
    }
    const sessionId = `session-${relay.credentials.length}`;
    waiting.set(sessionId, ws);
    line.send({ type: "connection_open", sessionId, grantId });
  };

  const pipe = (ws: WebSocket, text: string) => {
    const { sessionId } = HostDataAuthSchema.parse(JSON.parse(text));
    relay.dataSessions.push(sessionId);
    const client = waiting.get(sessionId);
    if (client === undefined) return;
    client.on("message", (data, binary) => ws.send(data, { binary }));
    ws.on("message", (data, binary) => client.send(data, { binary }));
    client.send(JSON.stringify({ type: "relay_ready", sessionId }));
  };

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (req.url === RELAY_PATHS.CLIENT_CONNECT) {
        ws.once("message", (raw) => void admit(ws, String(raw)));
      } else if (req.url === RELAY_PATHS.HOST_DATA) {
        ws.once("message", (raw) => pipe(ws, String(raw)));
      } else if (req.url === RELAY_PATHS.HOST_CONTROL) {
        const line: ControlLine = {
          ws,
          socket,
          authorization: req.headers.authorization,
          received: [],
          hello: null,
          state: "new",
          send: (message) => ws.send(JSON.stringify(message)),
        };
        relay.lines.push(line);
        ws.on("close", () => {
          line.state = "closed";
        });
        if (options.onControl?.(line, relay.lines.length) === false) return;
        ws.on("message", (raw) => void answer(line, String(raw)));
      } else ws.terminate();
    });
  });
  relay.url = `http://127.0.0.1:${await listen(server)}`;
  return relay;
}
