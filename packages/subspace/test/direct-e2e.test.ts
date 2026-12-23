import { createServer } from "node:http";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { performPairingHandshake, SubspaceClient, SubspaceStore } from "../src/index.ts";
import {
  answerSdp,
  directHost,
  hold,
  pairedServer,
  soon,
  stopLater,
  tempDir,
  udpSocket,
} from "./harness.ts";

describe("Direct WebSocket SubspaceHost <-> SubspaceClient", () => {
  test("pairs once, rejects reused ticket, reconnects with deviceToken, proxies requests, and enforces revoke", async () => {
    const { host, offer: newOffer } = await directHost({
      serverVersion: () => "0.14.0-test",
      dispatch: async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/local/status") {
          return Response.json({ version: "0.14.0-test", ok: true });
        }
        if (url.pathname === "/api/stream") {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('{"seq":1}\n'));
              controller.enqueue(encoder.encode('{"seq":2}\n'));
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
        }
        return new Response("not found", { status: 404 });
      },
    });
    const offer = await newOffer();

    const firstPair = await performPairingHandshake(offer, { clientName: "E2E Laptop" });
    expect(firstPair.serverVersion).toBe("0.14.0-test");
    expect(firstPair.deviceToken.length).toBeGreaterThan(20);
    firstPair.tunnel.close();

    // Single-use pairing ticket cannot be redeemed a second time.
    await expect(
      performPairingHandshake(offer, { clientName: "Second Try" }),
    ).rejects.toMatchObject({ code: "pairing-failed" });

    const client = stopLater(new SubspaceClient(pairedServer(offer, firstPair)));
    const statusRes = await client.proxyFetch(
      new Request("http://127.0.0.1/api/local/status"),
      "/api/local/status",
    );
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ version: "0.14.0-test", ok: true });

    const streamRes = await client.proxyFetch(
      new Request("http://127.0.0.1/api/stream"),
      "/api/stream",
    );
    expect(await streamRes.text()).toBe('{"seq":1}\n{"seq":2}\n');

    // Revoking grant disconnects the client and refuses reconnect.
    expect(host.revokeGrant(firstPair.grantId)).toBe(true);
    await soon(() => expect(client.state).not.toBe("connected"));
    await expect(client.connect()).rejects.toMatchObject({ code: "pairing-failed" });
  });

  test("restricts CALL_UDP_OPEN to ports authorized by 200 OK POST /api/offer answers", async () => {
    const echoSock = await udpSocket();
    const allowedPort = echoSock.address().port;
    const dispatchedPaths: string[] = [];
    const { offer } = await directHost({
      dispatch: async (request) => {
        dispatchedPaths.push(new URL(request.url).pathname);
        if (request.method === "POST" && new URL(request.url).pathname === "/api/offer") {
          return Response.json({ pc_id: "pc-1", sdp: answerSdp(allowedPort) });
        }
        return new Response("not found", { status: 404 });
      },
    });
    const paired = await performPairingHandshake(await offer(), { clientName: "UDP Gate Client" });
    paired.tunnel.run(() => {});
    onTestFinished(() => paired.tunnel.close());

    // Un-offered port must be rejected immediately with CALL_UDP_CLOSE.
    let unallowedClosed = false;
    const deniedChannel = paired.tunnel.mux.openCallChannel(allowedPort === 49999 ? 49998 : 49999);
    deniedChannel.onClose(() => {
      unallowedClosed = true;
    });
    await soon(() => expect(unallowedClosed).toBe(true));

    // Protocol-relative // paths sent directly over a tunnel must return 400 without reaching dispatch.
    const badPathRes = await paired.tunnel.mux.request({
      method: "POST",
      path: "//x/api/local/restart",
      headers: [],
      body: null,
    });
    expect(badPathRes.status).toBe(400);
    await badPathRes.body?.cancel();
    expect(dispatchedPaths).not.toContain("/api/local/restart");

    // Authorizing via 200 OK POST /api/offer allows opening the bridge for `allowedPort`.
    const offerRes = await paired.tunnel.mux.request({
      method: "POST",
      path: "/api/offer",
      headers: [["content-type", "application/json"]],
      body: new Response("{}").body,
    });
    expect(offerRes.status).toBe(200);
    await offerRes.body?.cancel();

    let allowedClosed = false;
    const allowedChannel = paired.tunnel.mux.openCallChannel(allowedPort);
    allowedChannel.onClose(() => {
      allowedClosed = true;
    });
    const echoed = new Promise<string>((resolve) => {
      echoSock.once("message", (msg, rinfo) => {
        echoSock.send(Buffer.from(`pong:${msg.toString("utf8")}`), rinfo.port, rinfo.address);
      });
      allowedChannel.onDatagram((data) => resolve(Buffer.from(data).toString("utf8")));
    });
    allowedChannel.sendDatagram(Buffer.from("ping"));
    expect(await echoed).toBe("pong:ping");
    expect(allowedClosed).toBe(false);
    allowedChannel.close();
  });

  test("rejects reconnect when grant is revoked mid-handshake during verifyGrantToken", async () => {
    const store = new SubspaceStore(tempDir());
    const events: string[] = [];
    const { host, offer: newOffer } = await directHost({
      store,
      onEvent: (event) => events.push(event.type),
    });
    const offer = await newOffer();
    const paired = await performPairingHandshake(offer, { clientName: "Race Client" });
    paired.tunnel.close();

    const verified = hold();
    const verify = store.verifyGrantToken.bind(store);
    vi.spyOn(store, "verifyGrantToken").mockImplementation(async (grantId, token) => {
      const grant = await verify(grantId, token);
      await verified.wait();
      return grant;
    });

    const client = stopLater(new SubspaceClient(pairedServer(offer, paired)));
    const connectPromise = client.connect();
    await verified.reached;
    expect(host.revokeGrant(paired.grantId)).toBe(true);
    verified.release();

    await expect(connectPromise).rejects.toMatchObject({ code: "pairing-failed" });
    expect(events).not.toContain("device-connected");
  });

  test("binds dual-stack :: so Direct clients pairing over ::1 IPv6 loopback connect", async (ctx) => {
    const probe = createServer();
    const hasIpv6Loopback = await new Promise<boolean>((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(0, "::1", () => {
        probe.close(() => resolve(true));
      });
    });
    if (!hasIpv6Loopback) {
      ctx.skip();
      return;
    }

    const { host, port } = await directHost({
      dispatch: async () => Response.json({ ipFamily: 6, ok: true }),
    });
    const offer = await host.createPairingOffer({ mode: "direct", address: "::1", port });
    expect(offer.endpoint).toEqual({ host: "::1", port });

    const paired = await performPairingHandshake(offer, { clientName: "IPv6 Client" });
    const client = stopLater(new SubspaceClient(pairedServer(offer, paired), {}, paired));
    const res = await client.proxyFetch(new Request("http://subspace.local/api/ping"), "/api/ping");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ipFamily: 6, ok: true });
  });
});
