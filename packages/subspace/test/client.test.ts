import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import type { WebSocket as WsSocket } from "ws";
import {
  acceptHostHandshake,
  DIRECT_WS_PATH,
  type E2eeSession,
  generateX25519KeyPair,
  importX25519PrivateKey,
  isMacLocalNetworkBlocked,
  MuxEndpoint,
  performPairingHandshake,
  RELAY_CLOSE_CODE,
  RELAY_PATHS,
  type RelayEndpoint,
  SubspaceClient,
  type SubspacePairingOffer,
} from "../src/index.ts";
import { pairDevice, type TunnelSocket } from "../src/tunnel/index.ts";
import {
  cutWaits,
  directHost,
  freePort,
  listen,
  relayHost,
  savedServer,
  serveSockets,
  soon,
  startRelay,
  stopLater,
} from "./harness.ts";

/** Pairs on Node's own WebSocket and keeps the socket, for a test to act on underneath its tunnel. */
async function pairRecorded(offer: SubspacePairingOffer) {
  const sockets: WebSocket[] = [];
  const createSocket = (url: string): TunnelSocket => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    return socket;
  };
  const paired = await pairDevice(offer, { createSocket, clientName: "Test Client" });
  return { ...paired, socket: sockets.at(-1)! };
}

/** A device paired with a host it can reach on Direct and through a Relay. */
async function pairedOnBoth() {
  const { host } = relayHost(await startRelay());
  return await pairRecorded(
    await host.createPairingOffer({ mode: "auto", address: "127.0.0.1", port: await freePort() }),
  );
}

/** The offer of a host that hands the pairing to `onAuth`, once it has the ticket. */
async function standInHost(
  onAuth: (session: E2eeSession, ws: WsSocket) => Promise<void>,
): Promise<SubspacePairingOffer> {
  const keys = await generateX25519KeyPair();
  const privateKey = await importX25519PrivateKey(keys.privateKeyPkcs8B64);
  const port = await serveSockets(DIRECT_WS_PATH, (ws) => {
    ws.once("message", async (hello) => {
      const { readyRaw, session } = await acceptHostHandshake(
        { publicKeyB64: keys.publicKeyB64, privateKey },
        String(hello),
      );
      ws.once("message", async (auth) => {
        await session.openJson(new Uint8Array(auth as Buffer));
        await onAuth(session, ws);
      });
      ws.send(readyRaw);
    });
  });
  return {
    v: 1,
    mode: "direct",
    hostName: "Stand-in",
    hostPublicKeyB64: keys.publicKeyB64,
    ticket: "ticket-1234567890",
    expiresAt: Date.now() + 60_000,
    endpoint: { host: "127.0.0.1", port },
  };
}

const accept = (session: E2eeSession, ws: WsSocket) =>
  session.sendJson(
    {
      type: "e2ee_authenticated",
      ok: true,
      grantId: "g-stand-in",
      hostName: "Stand-in",
      serverVersion: "0.22.0",
      deviceToken: "dev-tok-123",
    },
    (sealed) => ws.send(sealed),
  );

describe("SubspaceClient", () => {
  test("stop() cancels an in-flight connect() without flipping state to connected or error", async () => {
    const dialed = Promise.withResolvers<void>();
    const port = await serveSockets(DIRECT_WS_PATH, (ws) => {
      ws.once("message", () => dialed.resolve());
    });
    const client = stopLater(
      new SubspaceClient(savedServer({ endpoint: { host: "127.0.0.1", port } })),
    );

    const pending = client.connect();
    await dialed.promise;
    expect(client.state).toBe("connecting");

    client.stop();
    await expect(pending).rejects.toThrow("Disconnected");
    await sleep(25);
    expect(client.state).toBe("disconnected");
    expect(client.lastError).toBeNull();
  });

  test("a frame that fails to decrypt drops the tunnel, and a revoked device token stays pairing-failed", async () => {
    const { host, offer } = await directHost();
    const paired = await pairRecorded(await offer());
    const client = stopLater(new SubspaceClient(savedServer(paired.server), {}, paired));
    expect(client.state).toBe("connected");

    paired.socket.dispatchEvent(
      new MessageEvent("message", { data: new Uint8Array([1, 2, 3, 4]).buffer }),
    );
    await soon(() => expect(client.state).not.toBe("connected"));
    expect(client.lastError).toBeTruthy();
    client.stop();

    // Not `subspace-unreachable`, which would read as a host that is away.
    expect(host.revokeGrant(paired.server.grantId)).toBe(true);
    await expect(
      client.proxyFetch(new Request("http://127.0.0.1/api/local/status"), "/api/local/status"),
    ).rejects.toMatchObject({ name: "SubspaceConnectError", code: "pairing-failed" });
  });

  test("stops reconnecting when Relay closes with 4401 UNAUTHORIZED", async () => {
    cutWaits({ 500: 20 });
    let attempts = 0;
    const port = await serveSockets(RELAY_PATHS.CLIENT_CONNECT, (ws) => {
      attempts += 1;
      ws.once("message", () => {
        ws.close(RELAY_CLOSE_CODE.UNAUTHORIZED, "Revoked or invalid device token");
      });
    });
    const client = stopLater(
      new SubspaceClient(
        savedServer({
          mode: "relay",
          relay: { url: `http://127.0.0.1:${port}`, relayHostId: "host_id_12345678" },
        }),
      ),
    );

    client.start();
    await soon(() => {
      expect(client.state).toBe("error");
      expect(client.lastError).toBe("Device access was revoked");
    });
    // Well past the first redial.
    await sleep(100);
    expect(attempts).toBe(1);
  });

  test("exposes lastErrorCode on connection failure and clears it on stop", async () => {
    const client = stopLater(
      new SubspaceClient(savedServer({ endpoint: { host: "127.0.0.1", port: 1 } })),
    );
    await expect(client.connect()).rejects.toMatchObject({ code: "subspace-unreachable" });
    expect(client.state).toBe("error");
    expect(client.lastErrorCode).toBe("subspace-unreachable");
    client.stop();
    expect(client.state).toBe("disconnected");
    expect(client.lastErrorCode).toBeNull();
  });

  test("connect() drops a tunnel whose socket has started closing", async () => {
    const paired = await pairedOnBoth();
    const client = stopLater(
      new SubspaceClient(
        // Nothing listens on Direct any more, so a new tunnel can only be the Relay's.
        savedServer({ ...paired.server, endpoint: { host: "127.0.0.1", port: 1 } }),
        {},
        paired,
      ),
    );
    expect(client.activeTransport).toBe("direct");
    paired.socket.close(1000, "Simulate half-closed socket");
    expect(paired.socket.readyState).not.toBe(WebSocket.OPEN);
    const response = await client.proxyFetch(
      new Request("http://local/after-half-close"),
      "/after-half-close",
    );
    expect(response.status).toBe(200);
    expect(client.activeTransport).toBe("relay");
  });

  test.each([
    ["TCP that never completes the WebSocket upgrade", () => listen(createServer())],
    ["a WebSocket that never answers e2ee_hello", () => serveSockets(DIRECT_WS_PATH, () => {})],
  ])("a stalled Direct address falls back to Relay: %s", async (_, stalled) => {
    const paired = await pairedOnBoth();
    paired.tunnel.close();
    const client = stopLater(
      new SubspaceClient(
        savedServer({ ...paired.server, endpoint: { host: "127.0.0.1", port: await stalled() } }),
        {},
        undefined,
        { directFallbackTimeoutMs: 50 },
      ),
    );
    const started = performance.now();
    const tunnel = await client.connect();
    expect(tunnel.transport).toBe("relay");
    expect(client.activeTransport).toBe("relay");
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  test("a pairing ticket, once sent, is waited for past the Direct limit instead of being burned", async () => {
    const offer = await standInHost(async (session, ws) => {
      await sleep(220);
      await accept(session, ws);
    });
    const paired = await performPairingHandshake(
      { ...offer, relay: { url: "http://127.0.0.1:1", relayHostId: "host_dead1234" } },
      { directFallbackTimeoutMs: 200 },
    );
    expect(paired.transport).toBe("direct");
    expect(paired.grantId).toBe("g-stand-in");
    paired.tunnel.close();
  });

  test("a RELAY_UPDATE sent right behind the auth response reaches a client attached later", async () => {
    const pushed: RelayEndpoint = {
      url: "https://relay.example.test",
      relayHostId: "host_fast1234",
    };
    const delivered = Promise.withResolvers<void>();
    const offer = await standInHost(async (session, ws) => {
      const mux = new MuxEndpoint({
        sendFrame: (frame) => session.send(frame, (sealed) => ws.send(sealed)),
        host: {
          onHttpRequest: async (head) => ({
            status: 200,
            statusText: "OK",
            headers: [["content-type", "application/json"]],
            body: new Response(JSON.stringify({ path: head.path })).body,
          }),
          onCallOpen: () => null,
        },
      });
      ws.on("message", async (raw) => {
        await mux.handleFrame(await session.open(new Uint8Array(raw as Buffer)));
      });
      await accept(session, ws);
      await mux.sendRelayUpdate(pushed);
      // The pong comes back after the frames before it were read.
      ws.ping();
      await once(ws, "pong");
      delivered.resolve();
    });

    // pairServer waits for the other servers' calls between these two.
    const paired = await performPairingHandshake(offer);
    await delivered.promise;
    let received: unknown = null;
    const client = stopLater(
      new SubspaceClient(
        savedServer({ hostPublicKeyB64: offer.hostPublicKeyB64, endpoint: offer.endpoint }),
        {
          onRelayUpdated: (relay) => {
            received = relay;
          },
        },
        paired,
      ),
    );

    await soon(() => expect(received).toEqual(pushed));
    const response = await client.proxyFetch(
      new Request("http://local/after-early-update"),
      "/after-early-update",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ path: "/after-early-update" });
  });
});

test("isMacLocalNetworkBlocked identifies darwin Direct EHOSTUNREACH against LAN and mDNS hosts", () => {
  const ehostunreach = Object.assign(new Error("connect EHOSTUNREACH 10.0.1.5:63427"), {
    code: "EHOSTUNREACH",
  });
  const econnrefused = Object.assign(new Error("connect ECONNREFUSED 10.0.1.5:63427"), {
    code: "ECONNREFUSED",
  });

  for (const host of [
    "10.0.1.5",
    "192.168.1.25",
    "172.16.0.1",
    "172.31.255.254",
    "169.254.1.2",
    "[fe80::1]",
    "[fe80::1%en0]",
    "fd12:3456::1",
    "fc00::1",
    "asi",
    "asi.local",
    "asi.local.",
  ]) {
    expect([host, isMacLocalNetworkBlocked(ehostunreach, "direct", host, "darwin")]).toEqual([
      host,
      true,
    ]);
  }

  for (const host of [
    "127.0.0.1",
    "127.0.1.1",
    "localhost",
    "localhost.",
    "[::1]",
    "172.15.255.254",
    "172.32.0.1",
    "203.0.113.10",
    "2001:db8::1",
    "subspace.example.com",
    "",
  ]) {
    expect([host, isMacLocalNetworkBlocked(ehostunreach, "direct", host, "darwin")]).toEqual([
      host,
      false,
    ]);
  }

  expect(isMacLocalNetworkBlocked(ehostunreach, "relay", "10.0.1.5", "darwin")).toBe(false);
  expect(isMacLocalNetworkBlocked(ehostunreach, "direct", "10.0.1.5", "linux")).toBe(false);
  expect(isMacLocalNetworkBlocked(ehostunreach, "direct", "10.0.1.5", "win32")).toBe(false);
  expect(isMacLocalNetworkBlocked(econnrefused, "direct", "10.0.1.5", "darwin")).toBe(false);
  expect(
    isMacLocalNetworkBlocked(
      new AggregateError([ehostunreach, ehostunreach]),
      "direct",
      "asi.local",
      "darwin",
    ),
  ).toBe(true);
  expect(
    isMacLocalNetworkBlocked(
      new AggregateError([ehostunreach, econnrefused]),
      "direct",
      "asi.local",
      "darwin",
    ),
  ).toBe(false);
  // Node 24's net.createConnection sets AggregateError.code = errors[0].code; mixed errors must still inspect nested items.
  expect(
    isMacLocalNetworkBlocked(
      Object.assign(new AggregateError([ehostunreach, econnrefused]), { code: "EHOSTUNREACH" }),
      "direct",
      "asi.local",
      "darwin",
    ),
  ).toBe(false);
  expect(
    isMacLocalNetworkBlocked(
      Object.assign(new AggregateError([ehostunreach, ehostunreach]), { code: "EHOSTUNREACH" }),
      "direct",
      "asi.local",
      "darwin",
    ),
  ).toBe(true);
});
