import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { pairDevice, TunnelClient, type TunnelSocket } from "../src/tunnel/index.ts";
import { directHost, soon, stopLater } from "./harness.ts";

// Node's own WebSocket: the standard API a phone has, not `ws`.
const createSocket = (url: string): TunnelSocket => new WebSocket(url);

async function text(body: ReadableStream<Uint8Array> | null): Promise<string> {
  return body === null ? "" : await new Response(body).text();
}

const startHost = () =>
  directHost({
    serverVersion: () => "0.19.0-test",
    dispatch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/local/status") return Response.json({ ok: true });
      if (url.pathname === "/api/echo") {
        return Response.json({ method: request.method, body: await request.text() });
      }
      if (url.pathname === "/api/stream") {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('{"seq":1}\n'));
              controller.enqueue(encoder.encode('{"seq":2}\n'));
              controller.close();
            },
          }),
          { headers: { "content-type": "application/x-ndjson" } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  });

describe("a tunnel on the standard WebSocket", () => {
  test("pairs, carries requests, redials with the device token, and stops once revoked", async () => {
    const { host, offer: newOffer } = await startHost();
    const offer = await newOffer();

    const paired = await pairDevice(offer, { createSocket, clientName: "Test Phone" });
    expect(paired.hostName.length).toBeGreaterThan(0);
    expect(paired.serverVersion).toBe("0.19.0-test");
    expect(paired.server.deviceToken.length).toBeGreaterThan(20);

    const client = stopLater(new TunnelClient(paired.server, { createSocket }));
    client.adopt(paired.tunnel, paired.serverVersion);
    expect(client.state).toMatchObject({ status: "connected", transport: "direct" });

    const status = await client.request({ method: "GET", path: "/api/local/status" });
    expect(status.status).toBe(200);
    expect(JSON.parse(await text(status.body))).toEqual({ ok: true });

    const echo = await client.request({
      method: "POST",
      path: "/api/echo",
      headers: [["content-type", "application/json"]],
      body: '{"你好":1}',
    });
    expect(JSON.parse(await text(echo.body))).toEqual({ method: "POST", body: '{"你好":1}' });

    const stream = await client.request({ method: "GET", path: "/api/stream" });
    expect(await text(stream.body)).toBe('{"seq":1}\n{"seq":2}\n');

    // The pairing ticket is single-use.
    await expect(
      pairDevice(offer, { createSocket, clientName: "Second Try" }),
    ).rejects.toMatchObject({ code: "pairing-failed" });

    // A later launch has only what it saved.
    client.stop();
    const again = stopLater(new TunnelClient(paired.server, { createSocket }));
    again.start();
    await soon(() => expect(again.state.status).toBe("connected"));
    expect(again.state.serverVersion).toBe("0.19.0-test");
    const second = await again.request({ method: "GET", path: "/api/local/status" });
    expect(second.status).toBe(200);
    await second.body?.cancel();

    expect(host.revokeGrant(paired.server.grantId)).toBe(true);
    await soon(() => expect(again.state.revoked).toBe(true));
    expect(again.state.status).toBe("stopped");
    await expect(again.connect()).rejects.toMatchObject({ code: "pairing-failed" });
  });

  test("redials after the host goes away and comes back", async () => {
    const { host, port, offer } = await startHost();
    const paired = await pairDevice(await offer(), { createSocket, clientName: "Test Phone" });
    const client = stopLater(new TunnelClient(paired.server, { createSocket }));
    client.adopt(paired.tunnel, paired.serverVersion);

    await host.stopDirect();
    await soon(() => expect(client.state.status).toBe("waiting"));
    expect(client.state.revoked).toBe(false);

    expect(await host.startDirect(port)).toBe(port);
    client.retryNow();
    expect(client.state.status).not.toBe("waiting");
    await soon(() => expect(client.state.status).toBe("connected"));
    const res = await client.request({ method: "GET", path: "/api/local/status" });
    expect(res.status).toBe(200);
    await res.body?.cancel();
  });

  test("refuses a host whose key is not the one pinned at pairing", async () => {
    const offer = await (await startHost()).offer();
    const { hostPublicKeyB64 } = await (await startHost()).offer();
    await expect(
      pairDevice({ ...offer, hostPublicKeyB64 }, { createSocket, clientName: "Test Phone" }),
    ).rejects.toMatchObject({ code: "pairing-failed" });
  });
});

describe("what a phone bundles", () => {
  // Metro can't bundle node:* or ws, and @eidolon/config's root imports both.
  test("the tunnel, the protocol and the relay contract import nothing from Node", () => {
    const src = join(import.meta.dirname, "../src");
    const files = [
      join(src, "relay-contract.ts"),
      ...["protocol", "tunnel"].flatMap((dir) =>
        readdirSync(join(src, dir)).map((name) => join(src, dir, name)),
      ),
    ];
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const imports = [...readFileSync(file, "utf8").matchAll(/from\s+"([^"]+)"/g)].map(
        (match) => match[1]!,
      );
      for (const specifier of imports) {
        expect(
          specifier === "zod" || specifier.startsWith("./") || specifier.startsWith("../"),
          `${file} imports ${specifier}`,
        ).toBe(true);
        expect(
          specifier.startsWith("../") && !/^\.\.\/(protocol|relay-contract)/.test(specifier),
        ).toBe(false);
      }
    }
  });
});
