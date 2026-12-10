import { generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp2Server } from "node:http2";
import type { AddressInfo } from "node:net";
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
import { afterEach, describe, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { loadRelayConfig } from "../src/config.ts";
import { createRelayTokenVerifier, RelayJwksUnavailableError } from "../src/jwks-verifier.ts";
import { createApnsSender, createFcmSender } from "../src/push.ts";
import { PUSH_LIMIT, PUSH_WINDOW_MS } from "../src/relay.ts";
import { openRelayDatabase, RelayStore } from "../src/relay-db.ts";
import { startRelayServer } from "../src/server.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function encodeJsonB64u(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signEdDsaJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  kid: string,
  claims: Record<string, unknown>,
): string {
  const header = encodeJsonB64u({ alg: "EdDSA", typ: "JWT", kid });
  const payload = encodeJsonB64u(claims);
  const sig = sign(null, Buffer.from(`${header}.${payload}`, "utf8"), privateKey).toString(
    "base64url",
  );
  return `${header}.${payload}.${sig}`;
}

function signEs256Jwt(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  kid: string,
  claims: Record<string, unknown>,
): string {
  const header = encodeJsonB64u({ alg: "ES256", typ: "JWT", kid });
  const payload = encodeJsonB64u(claims);
  const sig = sign("sha256", Buffer.from(`${header}.${payload}`, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

async function startMockAuthServer(sessions: ReadonlyMap<string, string>) {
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
        const token = signEdDsaJwt(ed.privateKey, "ed-1", {
          iss: issuer,
          aud: ["https://id.laplace.live", "eidolon-relay"],
          sub: userId,
          iat: now,
          exp: now + 900,
        });
        return Response.json({ token });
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
    ed,
    ec,
    setFailJwks: (next: boolean) => {
      failJwks = next;
    },
    addJwk: (jwk: Record<string, unknown>) => {
      extraJwks.push(jwk);
    },
    jwksRequests: () => jwksRequests,
  };
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.on("error", () => {});
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1006, reason: "" });
      return;
    }
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
  });
}

async function connectRawRelayHost(
  relayUrl: string,
  jwt: string,
  options: {
    readonly autoPong?: boolean;
    readonly hostName?: string;
    readonly keys?: Awaited<ReturnType<typeof generateX25519KeyPair>>;
    readonly devices?: readonly {
      readonly grantId: string;
      readonly tokenHash: string;
      readonly clientName: string;
    }[];
    readonly revokedGrantIds?: readonly string[];
  } = {},
): Promise<{
  readonly ws: WebSocket;
  readonly relayHostId: string;
  readonly closed: Promise<{ code: number; reason: string }>;
  waitMessage(
    predicate: (msg: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>>;
}> {
  const keys = options.keys ?? (await generateX25519KeyPair());
  const privateKey = await importX25519PrivateKey(keys.privateKeyPkcs8B64);
  const relayHostId = await deriveRelayHostId(base64ToBytes(keys.publicKeyB64));
  const ws = new WebSocket(`${relayUrl.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`, {
    autoPong: options.autoPong ?? true,
    headers: { authorization: `Bearer ${jwt}` },
  });
  cleanups.push(() => {
    if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  });

  const closed = waitForClose(ws);
  const messages: Record<string, unknown>[] = [];
  const waiters: {
    readonly predicate: (msg: Record<string, unknown>) => boolean;
    readonly resolve: (msg: Record<string, unknown>) => void;
    readonly reject: (err: Error) => void;
  }[] = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
    const idx = waiters.findIndex((w) => w.predicate(parsed));
    if (idx !== -1) {
      waiters.splice(idx, 1)[0]!.resolve(parsed);
    } else {
      messages.push(parsed);
    }
  });
  void closed.then(() => {
    for (const waiter of waiters.splice(0)) {
      waiter.reject(new Error("Host control socket closed"));
    }
  });
  const waitMessage = (
    predicate: (msg: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>> => {
    const idx = messages.findIndex(predicate);
    if (idx !== -1) return Promise.resolve(messages.splice(idx, 1)[0]!);
    return new Promise((resolve, reject) => {
      waiters.push({ predicate, resolve, reject });
    });
  };

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(
    JSON.stringify({
      type: "host_hello",
      v: 1,
      relayHostId,
      hostPublicKeyB64: keys.publicKeyB64,
      hostName: options.hostName ?? "RawTestHost",
      ...(options.devices ? { devices: options.devices } : {}),
      ...(options.revokedGrantIds ? { revokedGrantIds: options.revokedGrantIds } : {}),
    }),
  );

  const challenge = await waitMessage((m) => m.type === "host_challenge");
  const proofB64 = await computeRelayControlProof(
    privateKey,
    String(challenge.relayEphPubB64),
    String(challenge.challengeB64),
    String(challenge.userId),
  );
  ws.send(JSON.stringify({ type: "host_challenge_ack", proofB64 }));

  await waitMessage((m) => m.type === "host_hello_ack");
  return { ws, relayHostId, closed, waitMessage };
}

describe("Eidolon Subspace Relay (@eidolon/relay)", () => {
  test("verifies EdDSA and ES256 JWTs against JWKS, rejects invalid claims, and uses bounded stale cache", async () => {
    const auth = await startMockAuthServer(new Map());
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(
      {
        authIssuer: auth.issuer,
        authAudience: "eidolon-relay",
        jwksUrl: `${auth.url}/.well-known/jwks.json`,
      },
      { now: () => nowMs, maxStaleMs: 12 * 60_000 },
    );

    const nowSec = Math.floor(nowMs / 1000);
    const validEd = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: ["eidolon-relay", "laplace"],
      sub: "user-ed",
      exp: nowSec + 300,
    });
    const validEc = signEs256Jwt(auth.ec.privateKey, "ec-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ec",
      exp: nowSec + 300,
    });
    const wrongAud = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "other-app",
      sub: "user-ed",
      exp: nowSec + 300,
    });
    const wrongIss = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: "https://evil.example",
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: nowSec + 300,
    });
    const expired = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: nowSec - 120,
    });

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
    const freshToken = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: Math.floor(nowMs / 1000) + 300,
    });
    await expect(verifier(`Bearer ${freshToken}`)).rejects.toBeInstanceOf(
      RelayJwksUnavailableError,
    );
    expect(await verifier(`Bearer ${wrongIss}`)).toBeNull();

    // Re-seed cache after cooldown when auth recovers, then advance past CACHE_TTL_MS into stale window inside maxStaleMs.
    auth.setFailJwks(false);
    nowMs += 31_000;
    const recoveredToken = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: Math.floor(nowMs / 1000) + 1200,
    });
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
    const auth = await startMockAuthServer(new Map());
    auth.setFailJwks(true);
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(
      {
        authIssuer: auth.issuer,
        authAudience: "eidolon-relay",
        jwksUrl: `${auth.url}/.well-known/jwks.json`,
      },
      { now: () => nowMs },
    );

    const token = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: Math.floor(nowMs / 1000) + 300,
    });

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
    const dir = mkdtempSync(join(tmpdir(), "eidolon-relay-4503-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const relay = await startRelayServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: join(dir, "relay.sqlite"),
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      publicUrl: "http://127.0.0.1:0",
    });
    cleanups.push(() => relay.stop());

    const outageToken = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const wsOutage = new WebSocket(
      `${relay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`,
      { headers: { authorization: `Bearer ${outageToken}` } },
    );
    cleanups.push(() => wsOutage.terminate());
    expect((await waitForClose(wsOutage)).code).toBe(RELAY_CLOSE_CODE.AUTH_UNAVAILABLE);

    const wsBad = new WebSocket(`${relay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`, {
      headers: { authorization: "Bearer not-a-jwt" },
    });
    cleanups.push(() => wsBad.terminate());
    expect((await waitForClose(wsBad)).code).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);
  });

  test("treats uncached kid during 30s cooldown or outage fallback as RelayJwksUnavailableError (4503) instead of 4401", async () => {
    const auth = await startMockAuthServer(new Map());
    let nowMs = Date.now();
    const verifier = createRelayTokenVerifier(
      {
        authIssuer: auth.issuer,
        authAudience: "eidolon-relay",
        jwksUrl: `${auth.url}/.well-known/jwks.json`,
      },
      { now: () => nowMs },
    );

    const ed1Token = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed1",
      exp: Math.floor(nowMs / 1000) + 1800,
    });
    expect(await verifier(`Bearer ${ed1Token}`)).toEqual({ userId: "user-ed1" });
    expect(auth.jwksRequests()).toBe(1);

    const ed2 = generateKeyPairSync("ed25519");
    const ed2Jwk = {
      ...(ed2.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "ed-2",
      alg: "EdDSA",
      use: "sig",
    };
    auth.addJwk(ed2Jwk);

    // Within 30s cooldown after initial JWKS fetch, new kid triggers retryable RelayJwksUnavailableError (4503).
    nowMs += 5_000;
    const ed2Token = signEdDsaJwt(ed2.privateKey, "ed-2", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed2",
      exp: Math.floor(nowMs / 1000) + 1800,
    });
    await expect(verifier(`Bearer ${ed2Token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);
    expect(auth.jwksRequests()).toBe(1);

    // Once past 30s cooldown, verifier refreshes JWKS and accepts the rotated kid.
    nowMs += 26_000;
    expect(await verifier(`Bearer ${ed2Token}`)).toEqual({ userId: "user-ed2" });
    expect(auth.jwksRequests()).toBe(2);

    // After cooldown expires again, a genuinely unknown kid triggers a fresh fetch and returns null (4401).
    nowMs += 31_000;
    const unknownToken = signEdDsaJwt(ed2.privateKey, "unknown-kid", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-unknown",
      exp: Math.floor(nowMs / 1000) + 1800,
    });
    expect(await verifier(`Bearer ${unknownToken}`)).toBeNull();
    expect(auth.jwksRequests()).toBe(3);

    // During a later JWKS outage, cached kid ed-2 still verifies from stale cache while an uncached kid yields 4503.
    auth.setFailJwks(true);
    nowMs += 11 * 60_000;
    const ed3Token = signEdDsaJwt(ed2.privateKey, "ed-3", {
      iss: auth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed3",
      exp: Math.floor(nowMs / 1000) + 1800,
    });
    expect(await verifier(`Bearer ${ed2Token}`)).toEqual({ userId: "user-ed2" });
    await expect(verifier(`Bearer ${ed3Token}`)).rejects.toBeInstanceOf(RelayJwksUnavailableError);

    // Live relay server E2E: warm cache with ed-1, add key ed-4 during cooldown -> host socket closes 4503 instead of 4401.
    const liveAuth = await startMockAuthServer(new Map());
    const liveDir = mkdtempSync(join(tmpdir(), "eidolon-relay-kid-cooldown-"));
    cleanups.push(() => rmSync(liveDir, { recursive: true, force: true }));
    const relay = await startRelayServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: join(liveDir, "relay.sqlite"),
      authIssuer: liveAuth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${liveAuth.url}/.well-known/jwks.json`,
      publicUrl: "http://127.0.0.1:0",
    });
    cleanups.push(() => relay.stop());

    const liveEd1 = signEdDsaJwt(liveAuth.ed.privateKey, "ed-1", {
      iss: liveAuth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed1",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const warm = await connectRawRelayHost(relay.url, liveEd1);
    warm.ws.close(1000, "done");
    await warm.closed;

    const ed4 = generateKeyPairSync("ed25519");
    liveAuth.addJwk({
      ...(ed4.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "ed-4",
      alg: "EdDSA",
      use: "sig",
    });
    const liveEd4 = signEdDsaJwt(ed4.privateKey, "ed-4", {
      iss: liveAuth.issuer,
      aud: "eidolon-relay",
      sub: "user-ed4",
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const wsRotated = new WebSocket(
      `${relay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`,
      {
        headers: { authorization: `Bearer ${liveEd4}` },
      },
    );
    cleanups.push(() => wsRotated.terminate());
    expect((await waitForClose(wsRotated)).code).toBe(RELAY_CLOSE_CODE.AUTH_UNAVAILABLE);
  });

  test("serves /healthz, validates JWT + X25519 challenge, blocks hijack, splices E2EE, and enforces revocation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eidolon-relay-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const sessions = new Map([
      ["sess-alice", "alice"],
      ["sess-bob", "bob"],
    ]);
    const auth = await startMockAuthServer(sessions);
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      publicUrl: "https://relay.example.test",
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.stop());
    const relayUrl = `http://127.0.0.1:${relay.port}`;

    const health = await fetch(`${relay.url}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      onlineHosts: 0,
      publicUrl: "https://relay.example.test",
      auth: { issuer: auth.issuer, audience: "eidolon-relay" },
      push: { ios: false, android: false },
    });

    const hostStore = new SubspaceStore(join(dir, "host"));
    hostStore.saveRelayAuth({
      authUrl: auth.url,
      relayUrl,
      token: "sess-alice",
      user: { id: "alice", name: "Alice", email: "alice@laplace.live", image: null },
      savedAt: Date.now(),
    });
    const host = new SubspaceHost({
      store: hostStore,
      serverVersion: () => "0.17.0-relay-test",
      relayUrl: () => relayUrl,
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
    const bobJwtRes = await fetch(`${auth.url}/api/auth/token`, {
      headers: { authorization: "Bearer sess-bob" },
    });
    const { token: bobJwt } = (await bobJwtRes.json()) as { token: string };
    const bobKeys = await generateX25519KeyPair();
    const hijackWs = new WebSocket(`${relayUrl.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`, {
      headers: { authorization: `Bearer ${bobJwt}` },
    });
    const hijackClose = new Promise<number>((resolve) => {
      hijackWs.on("open", () => {
        hijackWs.send(
          JSON.stringify({
            type: "host_hello",
            v: 1,
            relayHostId: offer.relay!.relayHostId,
            hostPublicKeyB64: bobKeys.publicKeyB64,
            hostName: "EvilHost",
          }),
        );
      });
      hijackWs.on("close", (code) => resolve(code));
    });
    expect(await hijackClose).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);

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
    const client = new SubspaceClient(saved, {}, paired.tunnel);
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

    // Revoke grant on host -> relay rejects subsequent client connection with deviceToken.
    expect(host.revokeGrant(paired.grantId)).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    const client3 = new SubspaceClient(saved);
    await expect(client3.connect()).rejects.toThrow();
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
    const auth = await startMockAuthServer(new Map([["sess-alice", "alice"]]));
    let releaseJwks!: () => void;
    let holdJwks = true;
    const gate = new Promise<void>((resolve) => {
      releaseJwks = resolve;
    });
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
      fetch: async (input, init) => {
        if (holdJwks) await gate;
        return fetch(input, init);
      },
    });
    cleanups.push(() => {
      holdJwks = false;
      releaseJwks();
      return relay.stop();
    });

    const clientWs = new WebSocket(
      `${relay.url.replace("http", "ws")}${RELAY_PATHS.CLIENT_CONNECT}`,
    );
    const clientClosed = waitForClose(clientWs);
    await new Promise<void>((resolve, reject) => {
      clientWs.once("open", () => resolve());
      clientWs.once("error", reject);
    });
    clientWs.send("x".repeat(65 * 1024));
    await clientClosed;

    const jwtRes = await fetch(`${auth.url}/api/auth/token`, {
      headers: { authorization: "Bearer sess-alice" },
    });
    const { token: jwt } = (await jwtRes.json()) as { token: string };
    const hostWs = new WebSocket(`${relay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    const hostClosed = waitForClose(hostWs);
    await new Promise<void>((resolve, reject) => {
      hostWs.once("open", () => resolve());
      hostWs.once("error", reject);
    });
    hostWs.send("a".repeat(40 * 1024));
    hostWs.send("b".repeat(40 * 1024));
    await hostClosed;

    holdJwks = false;
    releaseJwks();
    await new Promise((r) => setTimeout(r, 30));
    expect(relay.hub.onlineHostCount).toBe(0);
    expect((await fetch(`${relay.url}/healthz`)).status).toBe(200);
  });

  test("handles errors on authenticated host control sockets without crashing", async () => {
    const auth = await startMockAuthServer(new Map([["sess-alice", "alice"]]));
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.stop());

    const { token: jwt } = (await (
      await fetch(`${auth.url}/api/auth/token`, {
        headers: { authorization: "Bearer sess-alice" },
      })
    ).json()) as { token: string };

    const host = await connectRawRelayHost(relay.url, jwt);
    expect(relay.hub.onlineHostCount).toBe(1);

    // Exceeds WebSocketServer maxPayload (16 MiB), triggering Receiver error after queue detachment.
    host.ws.send(Buffer.alloc(16 * 1024 * 1024 + 1024));
    await host.closed;

    expect(relay.hub.onlineHostCount).toBe(0);
    expect((await fetch(`${relay.url}/healthz`)).status).toBe(200);
  });

  test("evicts hosts that miss heartbeat pongs and retains responsive hosts", async () => {
    const auth = await startMockAuthServer(
      new Map([
        ["sess-alice", "alice"],
        ["sess-bob", "bob"],
      ]),
    );
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
      heartbeatMs: 25,
    });
    cleanups.push(() => relay.stop());

    const { token: aliceJwt } = (await (
      await fetch(`${auth.url}/api/auth/token`, {
        headers: { authorization: "Bearer sess-alice" },
      })
    ).json()) as { token: string };
    const { token: bobJwt } = (await (
      await fetch(`${auth.url}/api/auth/token`, {
        headers: { authorization: "Bearer sess-bob" },
      })
    ).json()) as { token: string };

    const aliveHost = await connectRawRelayHost(relay.url, aliceJwt, { autoPong: true });
    const silentHost = await connectRawRelayHost(relay.url, bobJwt, { autoPong: false });
    expect(relay.hub.onlineHostCount).toBe(2);

    await silentHost.closed;
    await new Promise((r) => setTimeout(r, 80));

    expect(relay.hub.onlineHostCount).toBe(1);
    expect(aliveHost.ws.readyState).toBe(WebSocket.OPEN);
  });

  test("validates client_auth relayTicket and relayToken credentials", async () => {
    const auth = await startMockAuthServer(new Map([["sess-alice", "alice"]]));
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.stop());

    const { token: jwt } = (await (
      await fetch(`${auth.url}/api/auth/token`, {
        headers: { authorization: "Bearer sess-alice" },
      })
    ).json()) as { token: string };
    const host = await connectRawRelayHost(relay.url, jwt);

    const goodRelayTicket = await deriveRelayInviteToken("good-ticket");
    const wrongRelayTicket = await deriveRelayInviteToken("wrong-ticket");
    const goodRelayToken = await deriveRelayDeviceToken("good-token");
    const wrongRelayToken = await deriveRelayDeviceToken("wrong-token");
    const inviteHash = await sha256Hex(utf8Encode(goodRelayTicket));
    const deviceHash = await sha256Hex(utf8Encode(goodRelayToken));
    host.ws.send(
      JSON.stringify({
        type: "invite_create",
        inviteId: "inv-1",
        ticketHash: inviteHash,
        expiresAt: Date.now() + 60_000,
      }),
    );
    host.ws.send(
      JSON.stringify({
        type: "device_install",
        grantId: "grant-1",
        tokenHash: deviceHash,
        clientName: "Phone",
      }),
    );

    const sendClientAuth = async (credential: Record<string, unknown>) => {
      const ws = new WebSocket(`${relay.url.replace("http", "ws")}${RELAY_PATHS.CLIENT_CONNECT}`);
      cleanups.push(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
      });
      const closed = waitForClose(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.send(
        JSON.stringify({
          type: "client_auth",
          v: 1,
          relayHostId: host.relayHostId,
          credential,
        }),
      );
      return { ws, closed };
    };

    await host.waitMessage((m) => m.type === "invite_created");
    await host.waitMessage((m) => m.type === "device_installed");

    const badInvite = await sendClientAuth({ kind: "invite", relayTicket: wrongRelayTicket });
    expect((await badInvite.closed).code).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);

    const badDevice = await sendClientAuth({
      kind: "device",
      grantId: "grant-1",
      relayToken: wrongRelayToken,
    });
    expect((await badDevice.closed).code).toBe(RELAY_CLOSE_CODE.UNAUTHORIZED);

    const openInvitePromise = host.waitMessage(
      (m) => m.type === "connection_open" && m.grantId === null,
    );
    const goodInvite = await sendClientAuth({ kind: "invite", relayTicket: goodRelayTicket });
    const inviteOpen = await Promise.race([
      openInvitePromise,
      goodInvite.closed.then((c) => {
        throw new Error(`Invite auth closed early (${c.code}): ${c.reason}`);
      }),
    ]);
    expect(inviteOpen.grantId).toBeNull();

    const openDevicePromise = host.waitMessage(
      (m) => m.type === "connection_open" && m.grantId === "grant-1",
    );
    const goodDevice = await sendClientAuth({
      kind: "device",
      grantId: "grant-1",
      relayToken: goodRelayToken,
    });
    const deviceOpen = await Promise.race([
      openDevicePromise,
      goodDevice.closed.then((c) => {
        throw new Error(`Device auth closed early (${c.code}): ${c.reason}`);
      }),
    ]);
    expect(deviceOpen.grantId).toBe("grant-1");
  });

  test("loadRelayConfig trims surrounding spaces and rejects trailing backslashes or whitespace", () => {
    const keys = [
      "EIDOLON_RELAY_PUBLIC_URL",
      "EIDOLON_RELAY_AUTH_ISSUER",
      "EIDOLON_RELAY_AUTH_AUDIENCE",
      "EIDOLON_RELAY_JWKS_URL",
    ] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    const restore = () => {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    };
    try {
      process.env.EIDOLON_RELAY_PUBLIC_URL = " https://Relay.Example.com/ ";
      process.env.EIDOLON_RELAY_AUTH_ISSUER = " https://ID.Example.com:443/ ";
      process.env.EIDOLON_RELAY_AUTH_AUDIENCE = " eidolon-relay ";
      delete process.env.EIDOLON_RELAY_JWKS_URL;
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
        for (const k of keys) delete process.env[k];
        process.env[key] = badValue;
        expect(() => loadRelayConfig()).toThrow(key);
        try {
          loadRelayConfig();
        } catch (err) {
          expect(String(err)).not.toContain("secret-pass");
        }
      }
    } finally {
      restore();
    }
  });

  test("unified mode=auto offer falls back to Relay during pairing and reconnect, and revokes Relay invite when redeemed directly", async () => {
    const auth = await startMockAuthServer(new Map([["sess-auto", "alice"]]));
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.stop());

    const hostDir = mkdtempSync(join(tmpdir(), "relay-unified-host-"));
    const clientADir = mkdtempSync(join(tmpdir(), "relay-unified-client-a-"));
    const clientBDir = mkdtempSync(join(tmpdir(), "relay-unified-client-b-"));
    cleanups.push(() => rmSync(hostDir, { recursive: true, force: true }));
    cleanups.push(() => rmSync(clientADir, { recursive: true, force: true }));
    cleanups.push(() => rmSync(clientBDir, { recursive: true, force: true }));

    const hostMgr = new SubspaceManager({
      dataHome: hostDir,
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async (req) => Response.json({ path: new URL(req.url).pathname }),
      relayUrl: () => relay.url,
    });
    cleanups.push(() => hostMgr.stop());
    hostMgr.store.saveRelayAuth({
      authUrl: auth.url,
      relayUrl: relay.url,
      token: "sess-auto",
      user: { id: "alice", name: "Alice", email: "alice@example.com", image: null },
      savedAt: Date.now(),
    });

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
      dataHome: clientADir,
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
    await vi.waitFor(
      async () => {
        expect((await clientAMgr.getState()).servers[0]?.activeTransport).toBe("relay");
      },
      { timeout: 10_000 },
    );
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

    const deadDirect = await import("node:net").then((net) => {
      const s = net.createServer();
      return new Promise<number>((resolve) => {
        s.listen(0, "127.0.0.1", () => {
          const port = (s.address() as { port: number }).port;
          s.close(() => resolve(port));
        });
      });
    });
    const fallbackHand = await performPairingHandshake(
      {
        ...parsed2.offer,
        endpoint: { host: "127.0.0.1", port: deadDirect },
      },
      { clientName: "Fallback Client" },
    );
    expect(fallbackHand.transport).toBe("relay");
    fallbackHand.tunnel.mux.close();
    fallbackHand.tunnel.ws.close();
  });

  test("queued invite_revoke blocks copied Relay tickets after Relay reconnect and host_hello installs devices atomically", async () => {
    const auth = await startMockAuthServer(new Map([["sess-revoke", "alice"]]));
    const dbFile = join(mkdtempSync(join(tmpdir(), "relay-revoke-db-")), "relay.sqlite");
    cleanups.push(() => rmSync(join(dbFile, ".."), { recursive: true, force: true }));
    const relayPort = await import("node:net").then((net) => {
      const s = net.createServer();
      return new Promise<number>((resolve) => {
        s.listen(0, "127.0.0.1", () => {
          const p = (s.address() as { port: number }).port;
          s.close(() => resolve(p));
        });
      });
    });

    let currentRelay: Awaited<ReturnType<typeof startRelayServer>> | null = await startRelayServer({
      host: "127.0.0.1",
      port: relayPort,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: dbFile,
    });
    cleanups.push(async () => {
      await currentRelay?.stop();
      currentRelay = null;
    });
    const revokeHostDir = mkdtempSync(join(tmpdir(), "relay-revoke-host-"));
    const revokeClientDir = mkdtempSync(join(tmpdir(), "relay-revoke-client-"));
    cleanups.push(() => rmSync(revokeHostDir, { recursive: true, force: true }));
    cleanups.push(() => rmSync(revokeClientDir, { recursive: true, force: true }));

    const revokeHostMgr = new SubspaceManager({
      dataHome: revokeHostDir,
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
      relayUrl: () => `http://127.0.0.1:${relayPort}`,
    });
    cleanups.push(() => revokeHostMgr.stop());
    revokeHostMgr.store.saveRelayAuth({
      authUrl: auth.url,
      relayUrl: `http://127.0.0.1:${relayPort}`,
      token: "sess-revoke",
      user: { id: "alice", name: "Alice", email: "alice@example.com", image: null },
      savedAt: Date.now(),
    });

    const dualOffer = await revokeHostMgr.createShareOffer({
      mode: "auto",
      address: "127.0.0.1",
      port: 0,
    });
    const dualParsed = parsePairingInput(dualOffer.pairingUrl);
    expect(dualParsed.ok).toBe(true);
    if (!dualParsed.ok) return;

    // Stop Relay while Direct consumes the dual invite, then bring Relay back up (clean memory DB too).
    await currentRelay.stop();
    currentRelay = null;
    const revokeClientMgr = new SubspaceManager({
      dataHome: revokeClientDir,
      serverVersion: () => "0.22.0",
      activeCalls: () => 0,
      dispatchLocal: async () => Response.json({ ok: true }),
    });
    cleanups.push(() => revokeClientMgr.stop());
    await revokeClientMgr.pairServer({ code: dualOffer.pairingUrl, activate: true });

    currentRelay = await startRelayServer({
      host: "127.0.0.1",
      port: relayPort,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: dbFile,
    });

    await vi.waitFor(() => expect(revokeHostMgr.host.relayConnected).toBe(true), {
      timeout: 10_000,
    });
    // Copied Relay invite must fail even though Relay was offline when Direct consumed it.
    await expect(
      performPairingHandshake({
        ...dualParsed.offer,
        mode: "relay",
        endpoint: undefined,
      }),
    ).rejects.toMatchObject({ code: "pairing-failed" });

    // Paired device must authenticate immediately on fresh Relay even with brand-new ephemeral DB via host_hello.devices.
    await currentRelay.stop();
    currentRelay = null;
    currentRelay = await startRelayServer({
      host: "127.0.0.1",
      port: relayPort,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    await vi.waitFor(() => expect(revokeHostMgr.host.relayConnected).toBe(true), {
      timeout: 10_000,
    });
    await revokeHostMgr.host.stopDirect();
    await vi.waitFor(
      async () => {
        expect((await revokeClientMgr.getState()).servers[0]?.activeTransport).toBe("relay");
      },
      { timeout: 10_000 },
    );
    const revokePing = await revokeClientMgr.proxyToActive(
      new Request("http://local/ping"),
      "/ping",
    );
    expect(revokePing.status).toBe(200);

    // Offline grant revocation stays persisted and revokes device on Relay before host registration.
    await currentRelay.stop();
    currentRelay = null;
    const revokedGrantId = revokeHostMgr.store.readGrants()[0]!.id;
    expect(revokeHostMgr.host.revokeGrant(revokedGrantId)).toBe(true);
    expect(revokeHostMgr.store.readRevokedRelayGrantIds()).toContain(revokedGrantId);
    currentRelay = await startRelayServer({
      host: "127.0.0.1",
      port: relayPort,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: dbFile,
    });
    await vi.waitFor(() => expect(revokeHostMgr.host.relayConnected).toBe(true), {
      timeout: 10_000,
    });
    await vi.waitFor(() => expect(revokeHostMgr.store.readRevokedRelayGrantIds()).toEqual([]), {
      timeout: 5_000,
    });
    await expect(
      revokeClientMgr.proxyToActive(new Request("http://local/after-revoke"), "/after-revoke"),
    ).rejects.toMatchObject({ code: "pairing-failed" });

    // Direct host_hello.revokedGrantIds check without device_revoke: Relay must close with 4401 before forwarding.
    const rawHostKeys = await generateX25519KeyPair();
    const rawNow = Math.floor(Date.now() / 1000);
    const rawJwt = signEdDsaJwt(auth.ed.privateKey, "ed-1", {
      iss: auth.issuer,
      aud: ["eidolon-relay"],
      sub: "alice",
      iat: rawNow,
      exp: rawNow + 900,
    });
    const rawToken = "a".repeat(64);
    const rawTokHash = await sha256Hex(utf8Encode(rawToken));
    const rawHost1 = await connectRawRelayHost(`http://127.0.0.1:${relayPort}`, rawJwt, {
      keys: rawHostKeys,
      devices: [{ grantId: "raw-g1", tokenHash: rawTokHash, clientName: "RawClient" }],
    });
    rawHost1.ws.close();
    await rawHost1.closed;

    const rawHost2 = await connectRawRelayHost(`http://127.0.0.1:${relayPort}`, rawJwt, {
      keys: rawHostKeys,
      revokedGrantIds: ["raw-g1"],
    });
    const rawClientWs = new WebSocket(`ws://127.0.0.1:${relayPort}${RELAY_PATHS.CLIENT_CONNECT}`);
    cleanups.push(() => {
      if (rawClientWs.readyState !== WebSocket.CLOSED) rawClientWs.terminate();
    });
    await new Promise<void>((resolve, reject) => {
      rawClientWs.once("open", () => resolve());
      rawClientWs.once("error", reject);
    });
    const rawClientClosed = waitForClose(rawClientWs);
    rawClientWs.send(
      JSON.stringify({
        type: "client_auth",
        v: 1,
        relayHostId: rawHost2.relayHostId,
        credential: { kind: "device", grantId: "raw-g1", relayToken: rawToken },
      }),
    );
    const rawOutcome = await Promise.race([
      rawClientClosed,
      rawHost2
        .waitMessage((m) => m.type === "connection_open")
        .then(
          () => ({ code: -1, reason: "unexpected connection_open" }),
          (err) => ({ code: -2, reason: String(err) }),
        ),
    ]);
    expect(rawOutcome).toEqual({
      code: RELAY_CLOSE_CODE.UNAUTHORIZED,
      reason: "Revoked or invalid device token",
    });
  });

  test("host_hello hasMoreDevices holds client connections at retryable 4404 until host_sync_ready installs overflow devices", async () => {
    const syncAuth = await startMockAuthServer(new Map([["sess-sync", "alice"]]));
    const syncRelay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: syncAuth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${syncAuth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    });
    cleanups.push(() => syncRelay.stop());

    const syncNow = Math.floor(Date.now() / 1000);
    const syncJwt = signEdDsaJwt(syncAuth.ed.privateKey, "ed-1", {
      iss: syncAuth.issuer,
      aud: ["eidolon-relay"],
      sub: "alice",
      iat: syncNow,
      exp: syncNow + 900,
    });
    const syncHostKeys = await generateX25519KeyPair();
    const syncPrivKey = await importX25519PrivateKey(syncHostKeys.privateKeyPkcs8B64);
    const syncHostId = await deriveRelayHostId(base64ToBytes(syncHostKeys.publicKeyB64));
    const syncToken = "b".repeat(64);
    const syncTokenHash = await sha256Hex(utf8Encode(syncToken));

    const syncHostWs = new WebSocket(
      `${syncRelay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`,
      {
        headers: { authorization: `Bearer ${syncJwt}` },
      },
    );
    cleanups.push(() => {
      if (syncHostWs.readyState !== WebSocket.CLOSED) syncHostWs.terminate();
    });
    const syncMessages: Record<string, unknown>[] = [];
    syncHostWs.on("message", (raw) => {
      syncMessages.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    await new Promise<void>((resolve, reject) => {
      syncHostWs.once("open", () => resolve());
      syncHostWs.once("error", reject);
    });
    syncHostWs.send(
      JSON.stringify({
        type: "host_hello",
        v: 1,
        relayHostId: syncHostId,
        hostPublicKeyB64: syncHostKeys.publicKeyB64,
        hostName: "OverflowHost",
        hasMoreDevices: true,
      }),
    );
    await vi.waitFor(() =>
      expect(syncMessages.some((m) => m.type === "host_challenge")).toBe(true),
    );
    const syncChallenge = syncMessages.find((m) => m.type === "host_challenge")!;
    const syncProof = await computeRelayControlProof(
      syncPrivKey,
      String(syncChallenge.relayEphPubB64),
      String(syncChallenge.challengeB64),
      String(syncChallenge.userId),
    );
    syncHostWs.send(JSON.stringify({ type: "host_challenge_ack", proofB64: syncProof }));
    await vi.waitFor(() =>
      expect(syncMessages.some((m) => m.type === "host_hello_ack")).toBe(true),
    );

    // Client connecting during overflow sync must get retryable 4404 HOST_NOT_FOUND, never fatal 4401.
    const earlyClientWs = new WebSocket(
      `${syncRelay.url.replace("http", "ws")}${RELAY_PATHS.CLIENT_CONNECT}`,
    );
    cleanups.push(() => {
      if (earlyClientWs.readyState !== WebSocket.CLOSED) earlyClientWs.terminate();
    });
    const earlyClosed = waitForClose(earlyClientWs);
    await new Promise<void>((resolve, reject) => {
      earlyClientWs.once("open", () => resolve());
      earlyClientWs.once("error", reject);
    });
    earlyClientWs.send(
      JSON.stringify({
        type: "client_auth",
        v: 1,
        relayHostId: syncHostId,
        credential: { kind: "device", grantId: "overflow-g1", relayToken: syncToken },
      }),
    );
    expect((await earlyClosed).code).toBe(RELAY_CLOSE_CODE.HOST_NOT_FOUND);

    // After installing the overflow device and signaling host_sync_ready, the same client reaches the host.
    syncHostWs.send(
      JSON.stringify({
        type: "device_install",
        grantId: "overflow-g1",
        tokenHash: syncTokenHash,
        clientName: "OverflowClient",
      }),
    );
    syncHostWs.send(JSON.stringify({ type: "host_sync_ready" }));
    await vi.waitFor(() =>
      expect(syncMessages.some((m) => m.type === "device_installed")).toBe(true),
    );

    const readyClientWs = new WebSocket(
      `${syncRelay.url.replace("http", "ws")}${RELAY_PATHS.CLIENT_CONNECT}`,
    );
    cleanups.push(() => {
      if (readyClientWs.readyState !== WebSocket.CLOSED) readyClientWs.terminate();
    });
    const readyClosed = waitForClose(readyClientWs);
    await new Promise<void>((resolve, reject) => {
      readyClientWs.once("open", () => resolve());
      readyClientWs.once("error", reject);
    });
    readyClientWs.send(
      JSON.stringify({
        type: "client_auth",
        v: 1,
        relayHostId: syncHostId,
        credential: { kind: "device", grantId: "overflow-g1", relayToken: syncToken },
      }),
    );
    const opened = await Promise.race([
      vi
        .waitFor(() => {
          const msg = syncMessages.find((m) => m.type === "connection_open");
          if (!msg) throw new Error("waiting");
          return msg;
        })
        .then(() => "connection_open"),
      readyClosed.then((c) => `closed:${c.code}`),
    ]);
    expect(opened).toBe("connection_open");

    // A newer host connection replaces an older pending overflow connection, and stalled sync times out separately.
    const replaceRelay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: syncAuth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${syncAuth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
      syncTimeoutMs: 10_000,
    });
    cleanups.push(() => replaceRelay.stop());
    const staleHostWs = await connectRawRelayHost(replaceRelay.url, syncJwt, {
      keys: syncHostKeys,
      hostName: "StaleSync",
    });
    staleHostWs.ws.close();
    await staleHostWs.closed;

    const pendingSlowWs = new WebSocket(
      `${replaceRelay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`,
      { headers: { authorization: `Bearer ${syncJwt}` } },
    );
    cleanups.push(() => {
      if (pendingSlowWs.readyState !== WebSocket.CLOSED) pendingSlowWs.terminate();
    });
    const pendingSlowClosed = waitForClose(pendingSlowWs);
    await new Promise<void>((resolve, reject) => {
      pendingSlowWs.once("open", () => resolve());
      pendingSlowWs.once("error", reject);
    });
    pendingSlowWs.send(
      JSON.stringify({
        type: "host_hello",
        v: 1,
        relayHostId: syncHostId,
        hostPublicKeyB64: syncHostKeys.publicKeyB64,
        hostName: "StalePending",
        hasMoreDevices: true,
      }),
    );
    const pendingMsgs: Record<string, unknown>[] = [];
    pendingSlowWs.on("message", (raw) => {
      pendingMsgs.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    await vi.waitFor(() => expect(pendingMsgs.some((m) => m.type === "host_challenge")).toBe(true));
    const slowCh = pendingMsgs.find((m) => m.type === "host_challenge")!;
    pendingSlowWs.send(
      JSON.stringify({
        type: "host_challenge_ack",
        proofB64: await computeRelayControlProof(
          syncPrivKey,
          String(slowCh.relayEphPubB64),
          String(slowCh.challengeB64),
          String(slowCh.userId),
        ),
      }),
    );
    await vi.waitFor(() => expect(pendingMsgs.some((m) => m.type === "host_hello_ack")).toBe(true));

    // Connecting a newer host for the same relayHostId closes the stale pending socket (code 1000).
    const replacementHost = await connectRawRelayHost(replaceRelay.url, syncJwt, {
      keys: syncHostKeys,
      hostName: "NewHost",
    });
    expect((await pendingSlowClosed).code).toBe(1000);
    expect(replaceRelay.hub.onlineHostCount).toBe(1);
    replacementHost.ws.close();
    await replacementHost.closed;

    // Stalling before host_sync_ready terminates the socket on syncTimeoutMs.
    const stallRelay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: syncAuth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${syncAuth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
      syncTimeoutMs: 120,
    });
    cleanups.push(() => stallRelay.stop());
    const stallPendingWs = new WebSocket(
      `${stallRelay.url.replace("http", "ws")}${RELAY_PATHS.HOST_CONTROL}`,
      { headers: { authorization: `Bearer ${syncJwt}` } },
    );
    cleanups.push(() => {
      if (stallPendingWs.readyState !== WebSocket.CLOSED) stallPendingWs.terminate();
    });
    const stallClosed = waitForClose(stallPendingWs);
    await new Promise<void>((resolve, reject) => {
      stallPendingWs.once("open", () => resolve());
      stallPendingWs.once("error", reject);
    });
    stallPendingWs.send(
      JSON.stringify({
        type: "host_hello",
        v: 1,
        relayHostId: syncHostId,
        hostPublicKeyB64: syncHostKeys.publicKeyB64,
        hostName: "StalledSync",
        hasMoreDevices: true,
      }),
    );
    const stallMsgs: Record<string, unknown>[] = [];
    stallPendingWs.on("message", (raw) => {
      stallMsgs.push(JSON.parse(raw.toString("utf8")) as Record<string, unknown>);
    });
    await vi.waitFor(() => expect(stallMsgs.some((m) => m.type === "host_challenge")).toBe(true));
    const stCh = stallMsgs.find((m) => m.type === "host_challenge")!;
    stallPendingWs.send(
      JSON.stringify({
        type: "host_challenge_ack",
        proofB64: await computeRelayControlProof(
          syncPrivKey,
          String(stCh.relayEphPubB64),
          String(stCh.challengeB64),
          String(stCh.userId),
        ),
      }),
    );
    expect((await stallClosed).code).toBe(RELAY_CLOSE_CODE.TIMEOUT);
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

  test("hands a host's sealed notice to APNs or FCM as each takes it, for a device that host paired", async () => {
    const apnsKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const fcmKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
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
    const auth = await startMockAuthServer(new Map([["sess-alice", "alice"]]));
    let clock = 1_800_000_000_000;
    const relay = await startRelayServer({
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
      pushSenders: {
        ios: createApnsSender(
          {
            keyPem: apnsKey.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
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
            privateKey: fcmKey.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
            tokenUri: `${google.origin}/token`,
          },
          { origin: google.origin, now: () => clock },
        ),
      },
    });
    cleanups.push(() => relay.stop());
    const health = (await (await fetch(`${relay.url}/healthz`)).json()) as { push: unknown };
    expect(health.push).toEqual({ ios: true, android: true });

    const dir = mkdtempSync(join(tmpdir(), "eidolon-relay-push-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const hostStore = new SubspaceStore(join(dir, "host"));
    hostStore.saveRelayAuth({
      authUrl: auth.url,
      relayUrl: relay.url,
      token: "sess-alice",
      user: { id: "alice", name: "Alice", email: "alice@laplace.live", image: null },
      savedAt: Date.now(),
    });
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
    cleanups.push(() => {
      paired.tunnel.mux.close();
      paired.tunnel.ws.close();
    });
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
    expect(verifiedJwt(grant.get("assertion") ?? "", fcmKey.publicKey, "RS256")).toEqual({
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
    await vi.waitFor(async () => {
      expect(await host.sendPush({ ...push, grantId })).toBe("rejected");
    });
    expect([production.requests.length, sandbox.requests.length, google.sends.length]).toEqual(
      before,
    );
  });

  test("answers unconfigured with no credentials, and holds each host to its limit", async () => {
    const auth = await startMockAuthServer(
      new Map([
        ["sess-alice", "alice"],
        ["sess-bob", "bob"],
      ]),
    );
    const jwtFor = async (session: string) => {
      const res = await fetch(`${auth.url}/api/auth/token`, {
        headers: { authorization: `Bearer ${session}` },
      });
      return ((await res.json()) as { token: string }).token;
    };
    const base = {
      host: "127.0.0.1",
      port: 0,
      authIssuer: auth.issuer,
      authAudience: "eidolon-relay",
      jwksUrl: `${auth.url}/.well-known/jwks.json`,
      dbPath: ":memory:",
    };
    const device = { grantId: "grant-1", tokenHash: "a".repeat(64), clientName: "Phone" };
    const result = async (
      host: Awaited<ReturnType<typeof connectRawRelayHost>>,
      id: string,
      fields: Record<string, unknown> = {},
    ) => {
      host.ws.send(
        JSON.stringify({
          type: "push_send",
          id,
          grantId: "grant-1",
          platform: "ios",
          token: IOS_TOKEN,
          e: SEALED,
          ...fields,
        }),
      );
      const {
        type: _type,
        id: _id,
        ...answer
      } = await host.waitMessage((m) => m.type === "push_result" && m.id === id);
      return answer;
    };

    const bare = await startRelayServer(base);
    cleanups.push(() => bare.stop());
    const health = (await (await fetch(`${bare.url}/healthz`)).json()) as { push: unknown };
    expect(health.push).toEqual({ ios: false, android: false });
    const unserved = await connectRawRelayHost(bare.url, await jwtFor("sess-alice"), {
      devices: [device],
    });
    expect(await result(unserved, "u1")).toEqual({ ok: false, reason: "unconfigured" });
    expect(await result(unserved, "u2", { platform: "android" })).toEqual({
      ok: false,
      reason: "unconfigured",
    });

    let clock = 1_800_000_000_000;
    const pushed: string[] = [];
    const relay = await startRelayServer({
      ...base,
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
    cleanups.push(() => relay.stop());
    const alice = await connectRawRelayHost(relay.url, await jwtFor("sess-alice"), {
      devices: [device],
    });
    const bob = await connectRawRelayHost(relay.url, await jwtFor("sess-bob"), {
      devices: [device],
    });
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
    const names = [
      "EIDOLON_RELAY_APNS_KEY",
      "EIDOLON_RELAY_APNS_KEY_ID",
      "EIDOLON_RELAY_APNS_TEAM_ID",
      "EIDOLON_RELAY_APNS_TOPIC",
      "EIDOLON_RELAY_FCM_SERVICE_ACCOUNT",
    ] as const;
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const clear = () => {
      for (const name of names) delete process.env[name];
    };
    try {
      clear();
      expect(loadRelayConfig().push).toEqual({ apns: null, fcm: null });

      const p8 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
        type: "pkcs8",
        format: "pem",
      }) as string;
      const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
        type: "pkcs8",
        format: "pem",
      }) as string;
      // As an env file holds it: on one line.
      process.env.EIDOLON_RELAY_APNS_KEY = p8.replaceAll("\n", String.raw`\n`);
      process.env.EIDOLON_RELAY_APNS_KEY_ID = " KEY1234567 ";
      process.env.EIDOLON_RELAY_APNS_TEAM_ID = "TEAM123456";
      process.env.EIDOLON_RELAY_FCM_SERVICE_ACCOUNT = JSON.stringify({
        type: "service_account",
        project_id: "eidolon-test",
        client_email: "push@eidolon-test.iam.gserviceaccount.com",
        private_key: rsa,
        token_uri: "https://oauth2.googleapis.com/token",
      });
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
          privateKey: rsa,
          tokenUri: "https://oauth2.googleapis.com/token",
        },
      });
      process.env.EIDOLON_RELAY_APNS_TOPIC = "live.laplace.eidolon.dev";
      expect(loadRelayConfig().push.apns?.topic).toBe("live.laplace.eidolon.dev");

      delete process.env.EIDOLON_RELAY_APNS_KEY_ID;
      expect(() => loadRelayConfig()).toThrow("EIDOLON_RELAY_APNS_KEY_ID");
      process.env.EIDOLON_RELAY_APNS_KEY_ID = "KEY1234567";
      // Neither refusal quotes the key it was given. ES256 signs with P-256 alone.
      const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({
        type: "pkcs8",
        format: "pem",
      }) as string;
      for (const key of [rsa, p384]) {
        process.env.EIDOLON_RELAY_APNS_KEY = key;
        expect(() => loadRelayConfig()).toThrow(/^EIDOLON_RELAY_APNS_KEY must be the PEM/);
      }
      process.env.EIDOLON_RELAY_APNS_KEY = p8;
      for (const account of [
        { private_key: rsa },
        {
          project_id: " ",
          client_email: "push@eidolon-test.iam.gserviceaccount.com",
          private_key: rsa,
        },
      ]) {
        process.env.EIDOLON_RELAY_FCM_SERVICE_ACCOUNT = JSON.stringify(account);
        expect(() => loadRelayConfig()).toThrow(/^EIDOLON_RELAY_FCM_SERVICE_ACCOUNT must be/);
      }
    } finally {
      clear();
      for (const name of names) {
        if (before[name] !== undefined) process.env[name] = before[name];
      }
    }
  });
});
