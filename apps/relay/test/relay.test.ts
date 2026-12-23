import { generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp2Server } from "node:http2";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  base64ToBytes,
  computeRelayControlProof,
  deriveRelayDeviceToken,
  deriveRelayHostId,
  deriveRelayInviteToken,
  generateX25519KeyPair,
  importX25519PrivateKey,
  parsePairingInput,
  performPairingHandshake,
  SubspaceClient,
  SubspaceHost,
  SubspaceManager,
  type SubspaceSavedServer,
  SubspaceStore,
  sha256Hex,
  utf8Encode,
} from "@eidolon/subspace";
import { RELAY_CLOSE_CODE, RELAY_PATHS } from "@eidolon/subspace/relay-contract";
import { serve } from "srvx";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { loadRelayConfig } from "../src/config.ts";
import { createRelayTokenVerifier, RelayJwksUnavailableError } from "../src/jwks-verifier.ts";
import { createApnsSender, createFcmSender } from "../src/push.ts";
import { PUSH_LIMIT, PUSH_WINDOW_MS } from "../src/relay.ts";
import { openRelayDatabase, RelayStore } from "../src/relay-db.ts";
import { startRelayServer } from "../src/server.ts";

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  vi.unstubAllEnvs();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Waits for what comes over a socket, checking every 5 ms; faked timeouts move on as it waits. */
const soon = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { interval: 5, timeout: 10_000 });

/** Fakes timeouts, so a test says when hosts and clients redial what they lost. */
function holdRedials(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanups.push(() => vi.useRealTimers());
}

/** The first redial of a Relay its host lost, and of a host its client lost. */
const HOST_REDIAL_MS = 1_000;
const CLIENT_REDIAL_MS = 500;

function encodeJsonB64u(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signEdDsaJwt(privateKey: KeyObject, kid: string, claims: Record<string, unknown>): string {
  const header = encodeJsonB64u({ alg: "EdDSA", typ: "JWT", kid });
  const payload = encodeJsonB64u(claims);
  const sig = sign(null, Buffer.from(`${header}.${payload}`, "utf8"), privateKey).toString(
    "base64url",
  );
  return `${header}.${payload}.${sig}`;
}

function signEs256Jwt(privateKey: KeyObject, kid: string, claims: Record<string, unknown>): string {
  const header = encodeJsonB64u({ alg: "ES256", typ: "JWT", kid });
  const payload = encodeJsonB64u(claims);
  const sig = sign("sha256", Buffer.from(`${header}.${payload}`, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

type MockAuth = Awaited<ReturnType<typeof startMockAuthServer>>;

/** The auth server, with Alice and Bob signed in as sess-alice and sess-bob. */
async function startMockAuthServer() {
  const sessions = new Map([
    ["sess-alice", "alice"],
    ["sess-bob", "bob"],
  ]);
  const ed = generateKeyPairSync("ed25519");
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const edJwk = {
    ...(ed.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "ed-1",
    alg: "EdDSA",
    use: "sig",
  };
  const ecJwk = {
    ...(ec.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "ec-1",
    alg: "ES256",
    use: "sig",
  };

  let failJwks = false;
  let jwksRequests = 0;
  const extraJwks: Record<string, unknown>[] = [];
  const issuer = "https://id.laplace.live";
  /** A token for `userId`, good for five minutes unless `claims` says otherwise. */
  const jwt = (userId: string, claims: Record<string, unknown> = {}) =>
    signEdDsaJwt(ed.privateKey, "ed-1", {
      iss: issuer,
      aud: "eidolon-relay",
      sub: userId,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    });
  const srvx = serve({
    hostname: "127.0.0.1",
    port: 0,
    reusePort: false,
    silent: true,
    gracefulShutdown: false,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/.well-known/jwks.json") {
        jwksRequests += 1;
        if (failJwks) return new Response("unavailable", { status: 503 });
        return Response.json({ keys: [edJwk, ecJwk, ...extraJwks] });
      }
      if (pathname === "/api/auth/token") {
        const auth = request.headers.get("authorization") ?? "";
        const sessionToken = auth.replace(/^Bearer\s+/i, "");
        const userId = sessions.get(sessionToken);
        if (userId === undefined) return Response.json({ error: "unauthorized" }, { status: 401 });
        const now = Math.floor(Date.now() / 1000);
        return Response.json({
          token: jwt(userId, {
            aud: ["https://id.laplace.live", "eidolon-relay"],
            iat: now,
            exp: now + 900,
          }),
        });
      }
      return Response.json({ error: "not-found" }, { status: 404 });
    },
  });

  await srvx.ready();
  const address = srvx.node?.server?.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const url = `http://127.0.0.1:${port}`;
  cleanups.push(() => srvx.close(true));

  return {
    url,
    issuer,
    jwt,
    ec,
    /** What a Relay needs to check this server's tokens. */
    trust: {
      authIssuer: issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${url}/.well-known/jwks.json`,
    },
    /** What Alice's computer keeps once it is signed in to the Relay at `relayUrl`. */
    signedIn: (relayUrl: string) => ({
      authUrl: url,
      relayUrl,
      token: "sess-alice",
      user: { id: "alice", name: "Alice", email: "alice@example.com", image: null },
      savedAt: Date.now(),
    }),
    setFailJwks: (next: boolean) => {
      failJwks = next;
    },
    /** Publishes a new Ed25519 key as `kid`; returns its private half. */
    rotateIn: (kid: string) => {
      const added = generateKeyPairSync("ed25519");
      extraJwks.push({
        ...added.publicKey.export({ format: "jwk" }),
        kid,
        alg: "EdDSA",
        use: "sig",
      });
      return added.privateKey;
    },
    jwksRequests: () => jwksRequests,
  };
}

/** A Relay that takes `auth`'s tokens, with a database in memory unless `options` names a file. */
async function startTestRelay(
  auth: MockAuth,
  options: Parameters<typeof startRelayServer>[0] = {},
): Promise<Awaited<ReturnType<typeof startRelayServer>>> {
  const relay = await startRelayServer({
    host: "127.0.0.1",
    port: 0,
    dbPath: ":memory:",
    ...auth.trust,
    ...options,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => {
    stopped ??= relay.stop();
    return stopped;
  };
  cleanups.push(stop);
  return { ...relay, stop };
}

/** An open socket to the Relay, a host's when `jwt` is given, and how it ends. */
async function openSocket(
  relay: { readonly url: string },
  path: string,
  jwt?: string,
  options: WebSocket.ClientOptions = {},
) {
  const ws = new WebSocket(`${relay.url.replace("http", "ws")}${path}`, {
    ...options,
    ...(jwt === undefined ? {} : { headers: { authorization: `Bearer ${jwt}` } }),
  });
  ws.on("error", () => {});
  cleanups.push(() => ws.terminate());
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
  });
  await once(ws, "open");
  const send = (message: Record<string, unknown>) => ws.send(JSON.stringify(message));
  return { ws, closed, send };
}

type RelayMessage = Record<string, unknown>;

/** A host on the Relay's control socket, past its handshake, that answers nothing by itself. */
async function connectRawRelayHost(
  relay: { readonly url: string },
  jwt: string,
  options: {
    readonly autoPong?: boolean;
    readonly keys?: Awaited<ReturnType<typeof generateX25519KeyPair>>;
    readonly devices?: readonly {
      readonly grantId: string;
      readonly tokenHash: string;
      readonly clientName: string;
    }[];
    readonly revokedGrantIds?: readonly string[];
    readonly hasMoreDevices?: boolean;
  } = {},
) {
  const { autoPong = true, keys = await generateX25519KeyPair(), ...hello } = options;
  const privateKey = await importX25519PrivateKey(keys.privateKeyPkcs8B64);
  const relayHostId = await deriveRelayHostId(base64ToBytes(keys.publicKeyB64));
  const { ws, closed, send } = await openSocket(relay, RELAY_PATHS.HOST_CONTROL, jwt, { autoPong });

  const messages: RelayMessage[] = [];
  const waiters: {
    readonly wants: (msg: RelayMessage) => boolean;
    readonly resolve: (msg: RelayMessage) => void;
    readonly reject: (err: Error) => void;
  }[] = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString()) as RelayMessage;
    const idx = waiters.findIndex((waiter) => waiter.wants(parsed));
    if (idx === -1) messages.push(parsed);
    else waiters.splice(idx, 1)[0]!.resolve(parsed);
  });
  void closed.then(() => {
    for (const waiter of waiters.splice(0)) {
      waiter.reject(new Error("Host control socket closed"));
    }
  });
  /** The next message of `type` whose fields are `fields`. */
  const next = (type: string, fields: RelayMessage = {}): Promise<RelayMessage> => {
    const wants = (msg: RelayMessage) =>
      msg.type === type && Object.entries(fields).every(([key, value]) => msg[key] === value);
    const idx = messages.findIndex(wants);
    if (idx !== -1) return Promise.resolve(messages.splice(idx, 1)[0]!);
    return new Promise((resolve, reject) => {
      waiters.push({ wants, resolve, reject });
    });
  };

  send({
    type: "host_hello",
    v: 1,
    relayHostId,
    hostPublicKeyB64: keys.publicKeyB64,
    hostName: "RawTestHost",
    ...hello,
  });
  const challenge = await next("host_challenge");
  const proofB64 = await computeRelayControlProof(
    privateKey,
    String(challenge.relayEphPubB64),
    String(challenge.challengeB64),
    String(challenge.userId),
  );
  send({ type: "host_challenge_ack", proofB64 });
  await next("host_hello_ack");
  return { ws, relayHostId, closed, send, next };
}

type RawHost = Awaited<ReturnType<typeof connectRawRelayHost>>;

/** Asks the Relay for `host` with `credential`, as a phone does. */
async function connectClient(
  relay: { readonly url: string },
  host: RawHost,
  credential: Record<string, unknown>,
) {
  const client = await openSocket(relay, RELAY_PATHS.CLIENT_CONNECT);
  client.send({ type: "client_auth", v: 1, relayHostId: host.relayHostId, credential });
  return client;
}

/** What the Relay tells `host` of a client it lets through, else how it closed the client's socket. */
const outcomeOf = (host: RawHost, client: Awaited<ReturnType<typeof connectClient>>) =>
  Promise.race([host.next("connection_open"), client.closed]);

/** Has a client that lost its host's Direct listener redial, which then finds the Relay. */
async function clientRedials(client: SubspaceManager): Promise<void> {
  const transport = async () => (await client.getState()).servers[0]?.activeTransport;
  await soon(async () => expect(await transport()).not.toBe("direct"));
  vi.advanceTimersByTime(CLIENT_REDIAL_MS);
  await soon(async () => expect(await transport()).toBe("relay"));
}

describe("Eidolon Subspace Relay (@eidolon/relay)", () => {
  test("verifies EdDSA and ES256 JWTs against JWKS, rejects invalid claims, and uses bounded stale cache", async () => {
    const auth = await startMockAuthServer();
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(auth.trust, {
      now: () => nowMs,
      maxStaleMs: 12 * 60_000,
    });

    const nowSec = Math.floor(nowMs / 1000);
    const validEd = auth.jwt("user-ed", { aud: ["eidolon-relay", "laplace"] });
    const validEc = signEs256Jwt(auth.ec.privateKey, "ec-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ec",
      exp: nowSec + 300,
    });
    const wrongAud = auth.jwt("user-ed", { aud: "other-app" });
    const wrongIss = auth.jwt("user-ed", { iss: "https://evil.example" });
    const expired = auth.jwt("user-ed", { exp: nowSec - 120 });

    expect(await verifier(`Bearer ${validEd}`)).toEqual({ userId: "user-ed" });
    expect(await verifier(`Bearer ${validEc}`)).toEqual({ userId: "user-ec" });
    expect(await verifier(`Bearer ${wrongAud}`)).toBeNull();
    expect(await verifier(`Bearer ${wrongIss}`)).toBeNull();
    expect(await verifier(`Bearer ${expired}`)).toBeNull();
    expect(await verifier("Bearer not-a-jwt")).toBeNull();

    // Advance past maxStaleMs (12m) while JWKS fails -> throws RelayJwksUnavailableError (503-equivalent retryable outage)
    // while expired/invalid claims still return null (4401 UNAUTHORIZED).
    auth.setFailJwks(true);
    nowMs += 13 * 60_000;
    expect(await verifier(`Bearer ${validEd}`)).toBeNull();
    const freshToken = auth.jwt("user-ed", { exp: Math.floor(nowMs / 1000) + 300 });
    await expect(verifier(`Bearer ${freshToken}`)).rejects.toBeInstanceOf(
      RelayJwksUnavailableError,
    );
    expect(await verifier(`Bearer ${wrongIss}`)).toBeNull();

    // Re-seed cache after cooldown when auth recovers, then advance past CACHE_TTL_MS into stale window inside maxStaleMs.
    auth.setFailJwks(false);
    nowMs += 31_000;
    const recoveredToken = auth.jwt("user-ed", { exp: Math.floor(nowMs / 1000) + 1200 });
    expect(await verifier(`Bearer ${recoveredToken}`)).toEqual({ userId: "user-ed" });
    auth.setFailJwks(true);
    nowMs += 11 * 60_000;
    const fetchesBeforeOutage = auth.jwksRequests();
    expect(await verifier(`Bearer ${recoveredToken}`)).toEqual({ userId: "user-ed" });
    expect(auth.jwksRequests()).toBe(fetchesBeforeOutage + 1);
    nowMs += 10_000;
    expect(await verifier(`Bearer ${recoveredToken}`)).toEqual({ userId: "user-ed" });
    expect(auth.jwksRequests()).toBe(fetchesBeforeOutage + 1);
  });

  test("throws RelayJwksUnavailableError during retry cooldown without hammering JWKS when cache is empty, and closes host sockets with 4503", async () => {
    const auth = await startMockAuthServer();
    auth.setFailJwks(true);
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(auth.trust, { now: () => nowMs });
    const token = auth.jwt("user-ed");

    await expect(verifier(`Bearer ${token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);
    expect(auth.jwksRequests()).toBe(1);

    nowMs += 10_000;
    await expect(verifier(`Bearer ${token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);
    expect(auth.jwksRequests()).toBe(1);

    // Invalid JWT still returns null without triggering JWKS fetch or 4503.
    expect(await verifier("Bearer bad")).toBeNull();

    nowMs += 21_000;
    auth.setFailJwks(false);
    expect(await verifier(`Bearer ${token}`)).toEqual({ userId: "user-ed" });
    expect(auth.jwksRequests()).toBe(2);

    // End-to-end relay WebSocket close code: 4503 during JWKS outage vs 4401 on invalid token.
    auth.setFailJwks(true);
    const relay = await startTestRelay(auth);
    const outage = await openSocket(relay, RELAY_PATHS.HOST_CONTROL, auth.jwt("user-ed"));
    expect((await outage.closed).code).toBe(RELAY_CLOSE_CODE.AUTH_UNAVAILABLE);
    const bad = await openSocket(relay, RELAY_PATHS.HOST_CONTROL, "not-a-jwt");
    expect((await bad.closed).code).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);
  });

  test("treats uncached kid during 30s cooldown or outage fallback as RelayJwksUnavailableError (4503) instead of 4401", async () => {
    const auth = await startMockAuthServer();
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(auth.trust, { now: () => nowMs });
    const tokenOf = (key: KeyObject, kid: string, userId: string) =>
      signEdDsaJwt(key, kid, {
        iss: auth.issuer,
        aud: "eidolon-relay",
        sub: userId,
        exp: Math.floor(nowMs / 1000) + 1800,
      });

    expect(await verifier(`Bearer ${auth.jwt("user-ed1")}`)).toEqual({ userId: "user-ed1" });
    expect(auth.jwksRequests()).toBe(1);

    const ed2 = auth.rotateIn("ed-2");

    // Within 30s cooldown after initial JWKS fetch, new kid triggers retryable RelayJwksUnavailableError (4503).
    nowMs += 5_000;
    const ed2Token = tokenOf(ed2, "ed-2", "user-ed2");
    await expect(verifier(`Bearer ${ed2Token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);
    expect(auth.jwksRequests()).toBe(1);

    // Once past 30s cooldown, verifier refreshes JWKS and accepts the rotated kid.
    nowMs += 26_000;
    expect(await verifier(`Bearer ${ed2Token}`)).toEqual({ userId: "user-ed2" });
    expect(auth.jwksRequests()).toBe(2);

    // After cooldown expires again, a genuinely unknown kid triggers a fresh fetch and returns null (4401).
    nowMs += 31_000;
    const unknownToken = tokenOf(ed2, "unknown-kid", "user-unknown");
    expect(await verifier(`Bearer ${unknownToken}`)).toBeNull();
    expect(auth.jwksRequests()).toBe(3);

    // During a later JWKS outage, cached kid ed-2 still verifies from stale cache while an uncached kid yields 4503.
    auth.setFailJwks(true);
    nowMs += 11 * 60_000;
    const ed3Token = tokenOf(ed2, "ed-3", "user-ed3");
    expect(await verifier(`Bearer ${ed2Token}`)).toEqual({ userId: "user-ed2" });
    await expect(verifier(`Bearer ${ed3Token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);

    // Live relay server E2E: warm cache with ed-1, add key ed-4 during cooldown -> host socket closes 4503 instead of 4401.
    auth.setFailJwks(false);
    nowMs = Date.now();
    const relay = await startTestRelay(auth);
    await connectRawRelayHost(relay, auth.jwt("user-ed1"));
    const ed4 = auth.rotateIn("ed-4");
    const rotated = await openSocket(
      relay,
      RELAY_PATHS.HOST_CONTROL,
      tokenOf(ed4, "ed-4", "user-ed4"),
    );
    expect((await rotated.closed).code).toBe(RELAY_CLOSE_CODE.AUTH_UNAVAILABLE);
  });

  test("serves /healthz, validates JWT + X25519 challenge, blocks hijack, splices E2EE, and enforces revocation", async () => {
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth, { publicUrl: "https://relay.example.test" });

    const health = await fetch(`${relay.url}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      onlineHosts: 0,
      publicUrl: "https://relay.example.test",
      auth: { issuer: auth.issuer, audience: "eidolon-relay" },
      push: { ios: false, android: false },
    });

    const hostStore = new SubspaceStore(tempDir("eidolon-relay-test-"));
    hostStore.saveRelayAuth(auth.signedIn(relay.url));
    const host = new SubspaceHost({
      store: hostStore,
      serverVersion: () => "0.17.0-relay-test",
      relayUrl: () => relay.url,
      dispatch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/api/local/status") {
          return Response.json({ version: "0.17.0-relay-test", proxiedVia: "relay" });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    cleanups.push(() => host.stop());

    const offer = await host.createPairingOffer({ mode: "relay" });
    expect(relay.hub.onlineHostCount).toBe(1);

    // Bob cannot hijack Alice's relayHostId even with a valid JWT.
    const bobKeys = await generateX25519KeyPair();
    const hijack = await openSocket(relay, RELAY_PATHS.HOST_CONTROL, auth.jwt("bob"));
    hijack.send({
      type: "host_hello",
      v: 1,
      relayHostId: offer.relay!.relayHostId,
      hostPublicKeyB64: bobKeys.publicKeyB64,
      hostName: "EvilHost",
    });
    expect((await hijack.closed).code).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);

    // Pair legitimate client through the blind E2EE relay.
    const paired = await performPairingHandshake(offer, { clientName: "Relay Client" });
    const saved: SubspaceSavedServer = {
      id: "srv-relay",
      name: "Alice Relay Host",
      hostPublicKeyB64: offer.hostPublicKeyB64,
      grantId: paired.grantId,
      deviceToken: paired.deviceToken,
      mode: "relay",
      relay: offer.relay,
      addedAt: Date.now(),
      lastConnectedAt: Date.now(),
      lastVersion: paired.serverVersion,
    };
    const client = new SubspaceClient(saved, {}, paired);
    const res1 = await client.proxyFetch(
      new Request("http://127.0.0.1/api/local/status"),
      "/api/local/status",
    );
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ version: "0.17.0-relay-test", proxiedVia: "relay" });
    client.stop();

    // Reconnect using deviceToken over relay.
    const client2 = new SubspaceClient(saved);
    await client2.connect();
    const res2 = await client2.proxyFetch(
      new Request("http://127.0.0.1/api/local/status"),
      "/api/local/status",
    );
    expect(await res2.json()).toEqual({ version: "0.17.0-relay-test", proxiedVia: "relay" });
    client2.stop();

    // Revoke grant on host -> relay rejects subsequent client connection with deviceToken. The host
    // keeps the revocation until the Relay answers it; its own refusal reads otherwise.
    expect(host.revokeGrant(paired.grantId)).toBe(true);
    await soon(() => expect(hostStore.readRevokedRelayGrantIds()).toEqual([]));
    const client3 = new SubspaceClient(saved);
    await expect(client3.connect()).rejects.toThrow("Device access was revoked");
    client3.stop();
  });

  test("putInvite replaces prior host invites and clamps TTL to 11 minutes", async () => {
    const db = openRelayDatabase(":memory:");
    cleanups.push(() => db.close());
    const store = new RelayStore(db);

    const now = 1_700_000_000_000;
    const hashA = await sha256Hex(utf8Encode("ticket-a"));
    const hashB = await sha256Hex(utf8Encode("ticket-b"));
    const hashOther = await sha256Hex(utf8Encode("ticket-other"));

    store.putInvite(
      {
        inviteId: "inv-a",
        relayHostId: "host-alpha",
        ticketSha256: hashA,
        expiresAt: now + 60 * 60_000,
      },
      now,
    );
    expect(store.consumeInvite("host-alpha", hashA, now + 11 * 60_000)).toBe(false);

    store.putInvite(
      {
        inviteId: "inv-a-2",
        relayHostId: "host-alpha",
        ticketSha256: hashA,
        expiresAt: now + 60 * 60_000,
      },
      now,
    );
    store.putInvite(
      {
        inviteId: "inv-b",
        relayHostId: "host-alpha",
        ticketSha256: hashB,
        expiresAt: now + 60 * 60_000,
      },
      now,
    );
    store.putInvite(
      {
        inviteId: "inv-other",
        relayHostId: "host-beta",
        ticketSha256: hashOther,
        expiresAt: now + 60 * 60_000,
      },
      now,
    );

    expect(store.consumeInvite("host-alpha", hashA, now + 1000)).toBe(false);
    expect(store.consumeInvite("host-alpha", hashB, now + 10 * 60_000)).toBe(true);
    expect(store.consumeInvite("host-alpha", hashB, now + 10 * 60_000)).toBe(false);
    expect(store.consumeInvite("host-beta", hashOther, now + 1000)).toBe(true);
  });

  test("closes sockets that exceed the 64 KiB pre-auth frame limit", async () => {
    const auth = await startMockAuthServer();
    const held = Promise.withResolvers<void>();
    const relay = await startTestRelay(auth, {
      fetch: async (input, init) => {
        await held.promise;
        return fetch(input, init);
      },
    });

    const client = await openSocket(relay, RELAY_PATHS.CLIENT_CONNECT);
    client.ws.send("x".repeat(65 * 1024));
    await client.closed;

    const jwt = auth.jwt("alice");
    const host = await openSocket(relay, RELAY_PATHS.HOST_CONTROL, jwt);
    host.ws.send("a".repeat(40 * 1024));
    host.ws.send("b".repeat(40 * 1024));
    await host.closed;

    // The host's token checks out only once its socket is gone.
    held.resolve();
    expect(await relay.verifyToken(`Bearer ${jwt}`)).toEqual({ userId: "alice" });
    expect((await fetch(`${relay.url}/healthz`)).status).toBe(200);
    expect(relay.hub.onlineHostCount).toBe(0);
  });

  test("handles errors on authenticated host control sockets without crashing", async () => {
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth);
    const host = await connectRawRelayHost(relay, auth.jwt("alice"));
    expect(relay.hub.onlineHostCount).toBe(1);

    // Exceeds WebSocketServer maxPayload (16 MiB), triggering Receiver error after queue detachment.
    host.ws.send(Buffer.alloc(16 * 1024 * 1024 + 1024));
    await host.closed;

    expect(relay.hub.onlineHostCount).toBe(0);
    expect((await fetch(`${relay.url}/healthz`)).status).toBe(200);
  });

  test("evicts hosts that miss heartbeat pongs and retains responsive hosts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    cleanups.push(() => vi.useRealTimers());
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth, { heartbeatMs: 1_000 });
    const alive = await connectRawRelayHost(relay, auth.jwt("alice"));
    const silent = await connectRawRelayHost(relay, auth.jwt("bob"), { autoPong: false });

    // A beat pings every host. The Relay has the pong once it answers a message sent after it.
    const beat = async () => {
      const pinged = once(alive.ws, "ping");
      vi.advanceTimersByTime(1_000);
      await pinged;
      alive.send({ type: "invite_revoke", inviteId: "none" });
      await alive.next("invite_revoked");
    };
    await beat();
    expect(relay.hub.onlineHostCount).toBe(2);
    await beat();
    await silent.closed;
    await beat();
    expect(relay.hub.onlineHostCount).toBe(1);
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
  });

  test("validates client_auth relayTicket and relayToken credentials", async () => {
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth);
    const host = await connectRawRelayHost(relay, auth.jwt("alice"));

    const relayTicket = await deriveRelayInviteToken("good-ticket");
    const relayToken = await deriveRelayDeviceToken("good-token");
    host.send({
      type: "invite_create",
      inviteId: "inv-1",
      ticketHash: await sha256Hex(utf8Encode(relayTicket)),
      expiresAt: Date.now() + 60_000,
    });
    host.send({
      type: "device_install",
      grantId: "grant-1",
      tokenHash: await sha256Hex(utf8Encode(relayToken)),
      clientName: "Phone",
    });
    await host.next("invite_created");
    await host.next("device_installed");

    for (const wrong of [
      { kind: "invite", relayTicket: await deriveRelayInviteToken("wrong-ticket") },
      {
        kind: "device",
        grantId: "grant-1",
        relayToken: await deriveRelayDeviceToken("wrong-token"),
      },
    ]) {
      const refused = await connectClient(relay, host, wrong);
      expect((await refused.closed).code, wrong.kind).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);
    }

    const invited = await connectClient(relay, host, { kind: "invite", relayTicket });
    expect(await outcomeOf(host, invited)).toMatchObject({
      type: "connection_open",
      grantId: null,
    });
    const paired = await connectClient(relay, host, {
      kind: "device",
      grantId: "grant-1",
      relayToken,
    });
    expect(await outcomeOf(host, paired)).toMatchObject({
      type: "connection_open",
      grantId: "grant-1",
    });
  });

  test("loadRelayConfig trims surrounding spaces and rejects trailing backslashes or whitespace", () => {
    const setOnly = (values: Record<string, string>) => {
      for (const key of [
        "EIDOLON_RELAY_PUBLIC_URL",
        "EIDOLON_RELAY_AUTH_ISSUER",
        "EIDOLON_RELAY_AUTH_AUDIENCE",
        "EIDOLON_RELAY_JWKS_URL",
      ]) {
        vi.stubEnv(key, values[key]);
      }
    };
    setOnly({
      EIDOLON_RELAY_PUBLIC_URL: " https://Relay.Example.com/ ",
      EIDOLON_RELAY_AUTH_ISSUER: " https://ID.Example.com:443/ ",
      EIDOLON_RELAY_AUTH_AUDIENCE: " eidolon-relay ",
    });
    expect(loadRelayConfig()).toMatchObject({
      publicUrl: "https://relay.example.com",
      authIssuer: "https://ID.Example.com:443",
      authAudience: "eidolon-relay",
      jwksUrl: "https://ID.Example.com:443/.well-known/jwks.json",
    });

    for (const [key, badValue] of [
      ["EIDOLON_RELAY_AUTH_ISSUER", "https://id.laplace.live \\"],
      ["EIDOLON_RELAY_AUTH_ISSUER", "https:/id.example.com"],
      ["EIDOLON_RELAY_AUTH_ISSUER", "https://user:secret-pass@example.com"],
      ["EIDOLON_RELAY_PUBLIC_URL", "https://eidolon-relay.vrp.moe \\"],
      ["EIDOLON_RELAY_PUBLIC_URL", "https://user:secret-pass@example.com"],
      ["EIDOLON_RELAY_AUTH_AUDIENCE", "eidolon-relay \\"],
      ["EIDOLON_RELAY_JWKS_URL", "https://id.laplace.live/.well-known/jwks.json \\"],
    ] as const) {
      setOnly({ [key]: badValue });
      expect(() => loadRelayConfig()).toThrow(key);
      try {
        loadRelayConfig();
      } catch (err) {
        expect(String(err)).not.toContain("secret-pass");
      }
    }
  });

  test("unified mode=auto offer falls back to Relay during pairing and reconnect, and revokes Relay invite when redeemed directly", async () => {
    holdRedials();
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth);

    const hostMgr = new SubspaceManager({
      dataHome: tempDir("relay-unified-host-"),
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async (req) => Response.json({ path: new URL(req.url).pathname }),
      relayUrl: () => relay.url,
    });
    cleanups.push(() => hostMgr.stop());
    hostMgr.store.saveRelayAuth(auth.signedIn(relay.url));

    // 1. Unified offer carries both direct endpoint and relay fallback.
    const offer1 = await hostMgr.createShareOffer({ mode: "auto", address: "127.0.0.1", port: 0 });
    expect(offer1.hasRelayFallback).toBe(true);
    const parsed1 = parsePairingInput(offer1.pairingUrl);
    expect(parsed1.ok).toBe(true);
    if (!parsed1.ok) return;
    expect(parsed1.offer.endpoint?.host).toBe("127.0.0.1");
    expect(parsed1.offer.relay?.url).toBe(relay.url);

    // 2. Client A pairs directly and single-use Relay invite is revoked so a Relay copy fails.
    const clientAMgr = new SubspaceManager({
      dataHome: tempDir("relay-unified-client-a-"),
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
    });
    cleanups.push(() => clientAMgr.stop());
    const pairedA = await clientAMgr.pairServer({ code: offer1.pairingUrl, activate: true });
    expect(pairedA.servers[0]?.relay?.url).toBe(relay.url);
    expect(pairedA.servers[0]?.activeTransport).toBe("direct");

    await expect(
      performPairingHandshake({
        ...parsed1.offer,
        mode: "relay",
        endpoint: undefined,
      }),
    ).rejects.toMatchObject({ code: "pairing-failed" });

    // 3. Roaming: stop Direct listener -> Client A reconnects automatically via Relay and proxies requests.
    await hostMgr.host.stopDirect();
    await clientRedials(clientAMgr);
    const resThroughRelay = await clientAMgr.proxyToActive(
      new Request("http://local/ping"),
      "/ping",
    );
    expect(resThroughRelay.status).toBe(200);
    expect(await resThroughRelay.json()).toEqual({ path: "/ping" });
    const afterRoam = await clientAMgr.getState();
    expect(afterRoam.servers[0]?.activeTransport).toBe("relay");

    // 4. Pairing fallback: restart Direct, create offer2, then point Client B at a dead Direct port -> falls back to Relay.
    await hostMgr.host.startDirect(0);
    const offer2 = await hostMgr.createShareOffer({
      mode: "auto",
      address: "127.0.0.1",
      rotate: true,
    });
    const parsed2 = parsePairingInput(offer2.pairingUrl);
    expect(parsed2.ok).toBe(true);
    if (!parsed2.ok || !parsed2.offer.endpoint || !parsed2.offer.relay) return;

    const closed = createServer().listen(0, "127.0.0.1");
    await once(closed, "listening");
    const { port: deadDirect } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    const fallbackHand = await performPairingHandshake(
      {
        ...parsed2.offer,
        endpoint: { host: "127.0.0.1", port: deadDirect },
      },
      { clientName: "Fallback Client" },
    );
    expect(fallbackHand.transport).toBe("relay");
    fallbackHand.tunnel.close();
  });

  test("queued invite_revoke blocks copied Relay tickets after Relay reconnect and host_hello installs devices atomically", async () => {
    holdRedials();
    const auth = await startMockAuthServer();
    const dbPath = join(tempDir("relay-revoke-db-"), "relay.sqlite");
    let relay = await startTestRelay(auth, { dbPath });
    const { port, url } = relay;

    const hostMgr = new SubspaceManager({
      dataHome: tempDir("relay-revoke-host-"),
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
      relayUrl: () => url,
    });
    cleanups.push(() => hostMgr.stop());
    hostMgr.store.saveRelayAuth(auth.signedIn(url));
    /** Starts the Relay the host lost where it was, which the host then redials. */
    const bringRelayBack = async (path: string) => {
      relay = await startTestRelay(auth, { port, dbPath: path });
      await soon(() => expect(hostMgr.host.relayConnected).toBe(false));
      vi.advanceTimersByTime(HOST_REDIAL_MS);
      await soon(() => expect(hostMgr.host.relayConnected).toBe(true));
    };

    const dualOffer = await hostMgr.createShareOffer({
      mode: "auto",
      address: "127.0.0.1",
      port: 0,
    });
    const dualParsed = parsePairingInput(dualOffer.pairingUrl);
    expect(dualParsed.ok).toBe(true);
    if (!dualParsed.ok) return;

    // Stop Relay while Direct consumes the dual invite, then bring it back up.
    await relay.stop();
    const clientMgr = new SubspaceManager({
      dataHome: tempDir("relay-revoke-client-"),
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
    });
    cleanups.push(() => clientMgr.stop());
    await clientMgr.pairServer({ code: dualOffer.pairingUrl, activate: true });
    await bringRelayBack(dbPath);

    // Copied Relay invite must fail even though Relay was offline when Direct consumed it. It is
    // the Relay that says so: the host's own refusal is worded otherwise.
    await expect(
      performPairingHandshake({
        ...dualParsed.offer,
        mode: "relay",
        endpoint: undefined,
      }),
    ).rejects.toMatchObject({
      code: "pairing-failed",
      message: "Invalid or expired pairing ticket",
    });

    // Paired device must authenticate immediately on fresh Relay even with brand-new ephemeral DB via host_hello.devices.
    await relay.stop();
    await bringRelayBack(":memory:");
    await hostMgr.host.stopDirect();
    await clientRedials(clientMgr);
    const ping = await clientMgr.proxyToActive(new Request("http://local/ping"), "/ping");
    expect(ping.status).toBe(200);

    // Offline grant revocation stays persisted and revokes device on Relay before host registration.
    await relay.stop();
    const revokedGrantId = hostMgr.store.readGrants()[0]!.id;
    expect(hostMgr.host.revokeGrant(revokedGrantId)).toBe(true);
    expect(hostMgr.store.readRevokedRelayGrantIds()).toContain(revokedGrantId);
    await bringRelayBack(dbPath);
    await soon(() => expect(hostMgr.store.readRevokedRelayGrantIds()).toEqual([]));
    await expect(
      clientMgr.proxyToActive(new Request("http://local/after-revoke"), "/after-revoke"),
    ).rejects.toMatchObject({ code: "pairing-failed", message: "Device access was revoked" });

    // Direct host_hello.revokedGrantIds check without device_revoke: Relay must close with 4401 before forwarding.
    const jwt = auth.jwt("alice");
    const keys = await generateX25519KeyPair();
    const relayToken = "a".repeat(64);
    const tokenHash = await sha256Hex(utf8Encode(relayToken));
    await connectRawRelayHost(relay, jwt, {
      keys,
      devices: [{ grantId: "raw-g1", tokenHash, clientName: "RawClient" }],
    });
    const rawHost = await connectRawRelayHost(relay, jwt, { keys, revokedGrantIds: ["raw-g1"] });
    const revoked = await connectClient(relay, rawHost, {
      kind: "device",
      grantId: "raw-g1",
      relayToken,
    });
    expect(await outcomeOf(rawHost, revoked)).toEqual({
      code: RELAY_CLOSE_CODE.UNAUTHORIZED,
      reason: "Revoked or invalid device token",
    });
  });

  test("host_hello hasMoreDevices holds client connections at retryable 4404 until host_sync_ready installs overflow devices", async () => {
    const auth = await startMockAuthServer();
    const relay = await startTestRelay(auth);
    const jwt = auth.jwt("alice");
    const keys = await generateX25519KeyPair();
    const relayToken = "b".repeat(64);
    const credential = { kind: "device", grantId: "overflow-g1", relayToken };

    // Client connecting during overflow sync must get retryable 4404 HOST_NOT_FOUND, never fatal 4401.
    const host = await connectRawRelayHost(relay, jwt, { keys, hasMoreDevices: true });
    const early = await connectClient(relay, host, credential);
    expect((await early.closed).code).toBe(RELAY_CLOSE_CODE.HOST_NOT_FOUND);

    // After installing the overflow device and signaling host_sync_ready, the same client reaches the host.
    host.send({
      type: "device_install",
      grantId: "overflow-g1",
      tokenHash: await sha256Hex(utf8Encode(relayToken)),
      clientName: "OverflowClient",
    });
    host.send({ type: "host_sync_ready" });
    await host.next("device_installed");
    const ready = await connectClient(relay, host, credential);
    expect(await outcomeOf(host, ready)).toMatchObject({ type: "connection_open" });

    // Connecting a newer host for the same relayHostId closes the older socket (code 1000), one
    // still syncing too.
    const syncing = await connectRawRelayHost(relay, jwt, { keys, hasMoreDevices: true });
    expect((await host.closed).code).toBe(1000);
    await connectRawRelayHost(relay, jwt, { keys });
    expect((await syncing.closed).code).toBe(1000);
    expect(relay.hub.onlineHostCount).toBe(1);

    // Stalling before host_sync_ready terminates the socket on syncTimeoutMs.
    const impatient = await startTestRelay(auth, { syncTimeoutMs: 20 });
    const stalled = await connectRawRelayHost(impatient, jwt, { keys, hasMoreDevices: true });
    expect((await stalled.closed).code).toBe(RELAY_CLOSE_CODE.TIMEOUT);
  });
});

interface FakeApnsRequest {
  readonly path: string;
  readonly headers: Record<string, unknown>;
  readonly body: unknown;
}

/** APNs as a host on 127.0.0.1: HTTP/2 without TLS, answering each device token as `answer` says. */
async function startFakeApns(
  answer: (token: string) => { status: number; reason?: string } = () => ({ status: 200 }),
) {
  const requests: FakeApnsRequest[] = [];
  const server = createHttp2Server();
  server.on("stream", (stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const path = String(headers[":path"]);
      requests.push({
        path,
        headers: { ...headers },
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      const { status, reason } = answer(path.split("/").at(-1) ?? "");
      stream.respond({ ":status": status });
      stream.end(reason === undefined ? "" : JSON.stringify({ reason }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

interface FakeGoogle {
  readonly origin: string;
  readonly grants: URLSearchParams[];
  readonly sends: { readonly authorization: string | null; readonly body: unknown }[];
}

/** Google's token endpoint and FCM's send route as one host on 127.0.0.1. */
async function startFakeGoogle(
  answer: (token: string) => { status: number; errorCode?: string } = () => ({ status: 200 }),
): Promise<FakeGoogle> {
  const grants: URLSearchParams[] = [];
  const sends: FakeGoogle["sends"][number][] = [];
  const srvx = serve({
    hostname: "127.0.0.1",
    port: 0,
    reusePort: false,
    silent: true,
    gracefulShutdown: false,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method === "POST" && pathname === "/token") {
        grants.push(new URLSearchParams(await request.text()));
        return Response.json({
          access_token: `access-${grants.length}`,
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      if (request.method === "POST" && pathname === "/v1/projects/eidolon-test/messages:send") {
        const body = (await request.json()) as { message: { token: string } };
        sends.push({ authorization: request.headers.get("authorization"), body });
        const { status, errorCode } = answer(body.message.token);
        if (status === 200) return Response.json({ name: "projects/eidolon-test/messages/1" });
        const details = [
          { "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode },
        ];
        return Response.json({ error: { code: status, details } }, { status });
      }
      return Response.json({ error: "not-found" }, { status: 404 });
    },
  });
  await srvx.ready();
  cleanups.push(() => srvx.close(true));
  const address = srvx.node?.server?.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${address.port}`, grants, sends };
}

/** A JWT's header and claims, once `key` is seen to have signed it. */
function verifiedJwt(token: string, key: KeyObject, algorithm: "ES256" | "RS256") {
  const [header, claims, signature] = token.split(".") as [string, string, string];
  const data = Buffer.from(`${header}.${claims}`);
  const signed = Buffer.from(signature, "base64url");
  const valid =
    algorithm === "ES256"
      ? verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signed)
      : verify("RSA-SHA256", data, key, signed);
  if (!valid) throw new Error("the JWT's signature doesn't verify");
  const part = (text: string) => JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  return { header: part(header), claims: part(claims) };
}

describe("the Relay's push gateway", () => {
  const IOS_TOKEN = "0123456789abcdef".repeat(4);
  const SEALED = Buffer.from("only the phone opens this").toString("base64");
  const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }) as string;
  let rsa: { readonly publicKey: KeyObject; readonly privateKey: KeyObject };
  beforeAll(() => {
    rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  });

  test("hands a host's sealed notice to APNs or FCM as each takes it, for a device that host paired", async () => {
    const apnsKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const gone = (token: string) =>
      token.startsWith("dead")
        ? { status: 410, reason: "Unregistered" }
        : token.startsWith("bad0")
          ? { status: 400, reason: "BadDeviceToken" }
          : token.startsWith("feed")
            ? { status: 400, reason: "DeviceTokenNotForTopic" }
            : token.startsWith("5005")
              ? { status: 500, reason: "InternalServerError" }
              : { status: 200 };
    const production = await startFakeApns(gone);
    const sandbox = await startFakeApns();
    const google = await startFakeGoogle((token) =>
      token === "gone"
        ? { status: 404, errorCode: "UNREGISTERED" }
        : token === "wrong"
          ? { status: 400, errorCode: "INVALID_ARGUMENT" }
          : { status: 200 },
    );
    const auth = await startMockAuthServer();
    let clock = 1_800_000_000_000;
    const relay = await startTestRelay(auth, {
      pushSenders: {
        ios: createApnsSender(
          {
            keyPem: pem(apnsKey.privateKey),
            keyId: "KEY1234567",
            teamId: "TEAM123456",
            topic: "live.laplace.eidolon.mobile",
          },
          {
            origins: { production: production.origin, sandbox: sandbox.origin },
            now: () => clock,
          },
        ),
        android: createFcmSender(
          {
            projectId: "eidolon-test",
            clientEmail: "push@eidolon-test.iam.gserviceaccount.com",
            privateKey: pem(rsa.privateKey),
            tokenUri: `${google.origin}/token`,
          },
          { origin: google.origin, now: () => clock },
        ),
      },
    });
    const health = (await (await fetch(`${relay.url}/healthz`)).json()) as { push: unknown };
    expect(health.push).toEqual({ ios: true, android: true });

    const hostStore = new SubspaceStore(tempDir("eidolon-relay-push-"));
    hostStore.saveRelayAuth(auth.signedIn(relay.url));
    const host = new SubspaceHost({
      store: hostStore,
      serverVersion: () => "0.17.0-push-test",
      relayUrl: () => relay.url,
      dispatch: async () => new Response("Not Found", { status: 404 }),
    });
    cleanups.push(() => host.stop());
    const push = { platform: "ios", token: IOS_TOKEN, e: SEALED } as const;
    // No Relay connection yet: nothing is asked of anyone.
    expect(await host.sendPush({ ...push, grantId: "any" })).toBe("offline");

    const offer = await host.createPairingOffer({ mode: "relay" });
    const paired = await performPairingHandshake(offer, { clientName: "Phone" });
    cleanups.push(() => paired.tunnel.close());
    const { grantId } = paired;

    // iOS: the sandbox host when the phone says so, else production, with a provider token.
    expect(await host.sendPush({ ...push, grantId, environment: "sandbox" })).toBe("sent");
    expect(await host.sendPush({ ...push, grantId })).toBe("sent");
    expect(production.requests).toHaveLength(1);
    expect(sandbox.requests).toHaveLength(1);
    const [apns] = sandbox.requests as [FakeApnsRequest];
    expect(apns).toMatchObject({
      path: `/3/device/${IOS_TOKEN}`,
      headers: {
        ":method": "POST",
        "apns-topic": "live.laplace.eidolon.mobile",
        "apns-push-type": "alert",
        "apns-priority": "10",
      },
    });
    expect(apns.body).toEqual({
      aps: {
        alert: { title: "LAPLACE Eidolon", body: "New activity" },
        "mutable-content": 1,
        sound: "default",
      },
      e: SEALED,
    });
    const bearer = String(apns.headers.authorization);
    expect(bearer.startsWith("bearer ")).toBe(true);
    expect(verifiedJwt(bearer.slice("bearer ".length), apnsKey.publicKey, "ES256")).toEqual({
      header: { alg: "ES256", kid: "KEY1234567" },
      claims: { iss: "TEAM123456", iat: Math.floor(clock / 1000) },
    });
    // One provider token for 50 minutes, then a new one.
    expect(production.requests[0]?.headers.authorization).toBe(bearer);
    clock += 50 * 60_000;
    expect(await host.sendPush({ ...push, grantId })).toBe("sent");
    expect(production.requests[1]?.headers.authorization).not.toBe(bearer);

    // Android: data alone, under a service account's access token, kept until it nears its end.
    const android = { platform: "android", token: "fcm:APA91b-token", e: SEALED } as const;
    expect(await host.sendPush({ ...android, grantId })).toBe("sent");
    expect(await host.sendPush({ ...android, grantId })).toBe("sent");
    expect(google.sends).toEqual([
      {
        authorization: "Bearer access-1",
        body: {
          message: {
            token: "fcm:APA91b-token",
            data: { e: SEALED },
            android: { priority: "HIGH" },
          },
        },
      },
      expect.objectContaining({ authorization: "Bearer access-1" }),
    ]);
    expect(google.grants).toHaveLength(1);
    const [grant] = google.grants as [URLSearchParams];
    expect(grant.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const issued = Math.floor(clock / 1000);
    expect(verifiedJwt(grant.get("assertion") ?? "", rsa.publicKey, "RS256")).toEqual({
      header: { alg: "RS256", typ: "JWT" },
      claims: {
        iss: "push@eidolon-test.iam.gserviceaccount.com",
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: `${google.origin}/token`,
        iat: issued,
        exp: issued + 3600,
      },
    });
    clock += 59 * 60_000 + 1;
    expect(await host.sendPush({ ...android, grantId })).toBe("sent");
    expect(google.sends.at(-1)?.authorization).toBe("Bearer access-2");

    // A token Apple or Google no longer knows, one they refuse, and their own trouble.
    const outcomes: [string, string][] = [];
    for (const [platform, token] of [
      ["ios", `dead${IOS_TOKEN}`],
      ["ios", `bad0${IOS_TOKEN}`],
      ["android", "gone"],
      ["ios", `feed${IOS_TOKEN}`],
      ["ios", "not hex/../x"],
      ["android", "wrong"],
      ["ios", `5005${IOS_TOKEN}`],
    ] as const) {
      outcomes.push([
        token.slice(0, 5),
        await host.sendPush({ platform, token, e: SEALED, grantId }),
      ]);
    }
    expect(outcomes).toEqual([
      ["dead0", "unregistered"],
      ["bad00", "unregistered"],
      ["gone", "unregistered"],
      ["feed0", "rejected"],
      ["not h", "rejected"],
      ["wrong", "rejected"],
      ["50050", "failed"],
    ]);

    // Another host's device, or none: refused before anything leaves the Relay.
    const before = [production.requests.length, sandbox.requests.length, google.sends.length];
    expect(await host.sendPush({ ...push, grantId: "someone-elses" })).toBe("rejected");
    expect(host.revokeGrant(grantId)).toBe(true);
    expect(await host.sendPush({ ...push, grantId })).toBe("rejected");
    expect([production.requests.length, sandbox.requests.length, google.sends.length]).toEqual(
      before,
    );
  });

  test("answers unconfigured with no credentials, and holds each host to its limit", async () => {
    const auth = await startMockAuthServer();
    const device = { grantId: "grant-1", tokenHash: "a".repeat(64), clientName: "Phone" };
    const result = async (host: RawHost, id: string, fields: RelayMessage = {}) => {
      host.send({
        type: "push_send",
        id,
        grantId: "grant-1",
        platform: "ios",
        token: IOS_TOKEN,
        e: SEALED,
        ...fields,
      });
      const { type: _type, id: _id, ...answer } = await host.next("push_result", { id });
      return answer;
    };

    const bare = await startTestRelay(auth);
    const health = (await (await fetch(`${bare.url}/healthz`)).json()) as { push: unknown };
    expect(health.push).toEqual({ ios: false, android: false });
    const unserved = await connectRawRelayHost(bare, auth.jwt("alice"), { devices: [device] });
    expect(await result(unserved, "u1")).toEqual({ ok: false, reason: "unconfigured" });
    expect(await result(unserved, "u2", { platform: "android" })).toEqual({
      ok: false,
      reason: "unconfigured",
    });

    let clock = 1_800_000_000_000;
    const pushed: string[] = [];
    const relay = await startTestRelay(auth, {
      now: () => clock,
      pushSenders: {
        ios: {
          send: async ({ token }) => {
            pushed.push(token);
            return "ok";
          },
          close: () => {},
        },
      },
    });
    const alice = await connectRawRelayHost(relay, auth.jwt("alice"), { devices: [device] });
    const bob = await connectRawRelayHost(relay, auth.jwt("bob"), { devices: [device] });
    // A push that never leaves the Relay counts for nothing.
    expect(await result(alice, "x", { grantId: "unknown" })).toEqual({
      ok: false,
      reason: "rejected",
    });
    expect(await result(alice, "y", { platform: "android" })).toEqual({
      ok: false,
      reason: "unconfigured",
    });
    const burst = async (tag: string) => {
      const answers: Record<string, unknown>[] = [];
      for (let n = 0; n < PUSH_LIMIT / 2; n++) answers.push(await result(alice, `${tag}${n}`));
      return answers.every((answer) => answer.ok === true);
    };
    expect(await burst("a")).toBe(true);
    clock += PUSH_WINDOW_MS / 2;
    expect(await burst("b")).toBe(true);
    expect(await result(alice, "over")).toEqual({ ok: false, reason: "rate-limited" });
    expect(pushed).toHaveLength(PUSH_LIMIT);
    // Another host has its own count.
    expect(await result(bob, "b1")).toEqual({ ok: true });
    // The window rolls: the first half's pushes are past it, the second half's still count.
    clock += PUSH_WINDOW_MS / 2;
    expect(await burst("c")).toBe(true);
    expect(await result(alice, "over-again")).toEqual({ ok: false, reason: "rate-limited" });
  });

  test("loadRelayConfig reads the push credentials, whole or not at all", () => {
    for (const name of [
      "EIDOLON_RELAY_APNS_KEY",
      "EIDOLON_RELAY_APNS_KEY_ID",
      "EIDOLON_RELAY_APNS_TEAM_ID",
      "EIDOLON_RELAY_APNS_TOPIC",
      "EIDOLON_RELAY_FCM_SERVICE_ACCOUNT",
    ]) {
      vi.stubEnv(name, undefined);
    }
    expect(loadRelayConfig().push).toEqual({ apns: null, fcm: null });

    const p8 = pem(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey);
    const rsaPem = pem(rsa.privateKey);
    // As an env file holds it: on one line.
    vi.stubEnv("EIDOLON_RELAY_APNS_KEY", p8.replaceAll("\n", String.raw`\n`));
    vi.stubEnv("EIDOLON_RELAY_APNS_KEY_ID", " KEY1234567 ");
    vi.stubEnv("EIDOLON_RELAY_APNS_TEAM_ID", "TEAM123456");
    vi.stubEnv(
      "EIDOLON_RELAY_FCM_SERVICE_ACCOUNT",
      JSON.stringify({
        type: "service_account",
        project_id: "eidolon-test",
        client_email: "push@eidolon-test.iam.gserviceaccount.com",
        private_key: rsaPem,
        token_uri: "https://oauth2.googleapis.com/token",
      }),
    );
    expect(loadRelayConfig().push).toEqual({
      apns: {
        keyPem: p8,
        keyId: "KEY1234567",
        teamId: "TEAM123456",
        topic: "live.laplace.eidolon.mobile",
      },
      fcm: {
        projectId: "eidolon-test",
        clientEmail: "push@eidolon-test.iam.gserviceaccount.com",
        privateKey: rsaPem,
        tokenUri: "https://oauth2.googleapis.com/token",
      },
    });
    vi.stubEnv("EIDOLON_RELAY_APNS_TOPIC", "live.laplace.eidolon.dev");
    expect(loadRelayConfig().push.apns?.topic).toBe("live.laplace.eidolon.dev");

    vi.stubEnv("EIDOLON_RELAY_APNS_KEY_ID", undefined);
    expect(() => loadRelayConfig()).toThrow("EIDOLON_RELAY_APNS_KEY_ID");
    vi.stubEnv("EIDOLON_RELAY_APNS_KEY_ID", "KEY1234567");
    // Neither refusal quotes the key it was given. ES256 signs with P-256 alone.
    const p384 = pem(generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey);
    for (const key of [rsaPem, p384]) {
      vi.stubEnv("EIDOLON_RELAY_APNS_KEY", key);
      expect(() => loadRelayConfig()).toThrow(/^EIDOLON_RELAY_APNS_KEY must be the PEM/);
    }
    vi.stubEnv("EIDOLON_RELAY_APNS_KEY", p8);
    for (const account of [
      { private_key: rsaPem },
      {
        project_id: " ",
        client_email: "push@eidolon-test.iam.gserviceaccount.com",
        private_key: rsaPem,
      },
    ]) {
      vi.stubEnv("EIDOLON_RELAY_FCM_SERVICE_ACCOUNT", JSON.stringify(account));
      expect(() => loadRelayConfig()).toThrow(/^EIDOLON_RELAY_FCM_SERVICE_ACCOUNT must be/);
    }
  });
});
