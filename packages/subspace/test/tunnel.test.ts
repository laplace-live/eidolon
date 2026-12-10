import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SubspaceHost, SubspaceStore } from "../src/index.ts";
import {
  pairDevice,
  TunnelClient,
  type TunnelClientState,
  type TunnelSocket,
} from "../src/tunnel/index.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

// Node's own WebSocket: the standard API a phone has, not `ws`.
const createSocket = (url: string): TunnelSocket => new WebSocket(url);

async function text(body: ReadableStream<Uint8Array> | null): Promise<string> {
  return body === null ? "" : await new Response(body).text();
}

async function startHost() {
  const dir = mkdtempSync(join(tmpdir(), "subspace-tunnel-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const host = new SubspaceHost({
    store: new SubspaceStore(join(dir, "host")),
    serverVersion: () => "0.19.0-test",
    relayUrl: () => "http://127.0.0.1:0",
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
  cleanups.push(() => host.stop());
  const port = await host.startDirect(0);
  return { host, port };
}

describe("a tunnel on the standard WebSocket", () => {
  test("pairs, carries requests, redials with the device token, and stops once revoked", async () => {
    const { host, port } = await startHost();
    const offer = await host.createPairingOffer({ mode: "direct", address: "127.0.0.1", port });

    const paired = await pairDevice(offer, { createSocket, clientName: "Test Phone" });
    expect(paired.hostName.length).toBeGreaterThan(0);
    expect(paired.serverVersion).toBe("0.19.0-test");
    expect(paired.server.deviceToken.length).toBeGreaterThan(20);

    const states: TunnelClientState[] = [];
    const client = new TunnelClient(paired.server, {
      createSocket,
      onState: (state) => states.push(state),
    });
    cleanups.push(() => client.stop());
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
    const again = new TunnelClient(paired.server, { createSocket });
    cleanups.push(() => again.stop());
    again.start();
    await vi.waitFor(() => expect(again.state.status).toBe("connected"));
    expect(again.state.serverVersion).toBe("0.19.0-test");
    const second = await again.request({ method: "GET", path: "/api/local/status" });
    expect(second.status).toBe(200);
    await second.body?.cancel();

    expect(host.revokeGrant(paired.server.grantId)).toBe(true);
    await vi.waitFor(() => expect(again.state.revoked).toBe(true));
    expect(again.state.status).toBe("stopped");
    await expect(again.connect()).rejects.toMatchObject({ code: "pairing-failed" });
  });

  test("redials after the host goes away and comes back", async () => {
    const { host, port } = await startHost();
    const offer = await host.createPairingOffer({ mode: "direct", address: "127.0.0.1", port });
    const paired = await pairDevice(offer, { createSocket, clientName: "Test Phone" });
    const client = new TunnelClient(paired.server, { createSocket });
    cleanups.push(() => client.stop());
    client.adopt(paired.tunnel, paired.serverVersion);

    await host.stopDirect();
    await vi.waitFor(() => expect(client.state.status).toBe("waiting"));
    expect(client.state.revoked).toBe(false);

    expect(await host.startDirect(port)).toBe(port);
    client.retryNow();
    await vi.waitFor(() => expect(client.state.status).toBe("connected"));
    const res = await client.request({ method: "GET", path: "/api/local/status" });
    expect(res.status).toBe(200);
    await res.body?.cancel();
  });

  test("refuses a host whose key is not the one pinned at pairing", async () => {
    const { host, port } = await startHost();
    const offer = await host.createPairingOffer({ mode: "direct", address: "127.0.0.1", port });
    const other = await startHost();
    const otherOffer = await other.host.createPairingOffer({
      mode: "direct",
      address: "127.0.0.1",
      port: other.port,
    });
    await expect(
      pairDevice(
        { ...offer, hostPublicKeyB64: otherOffer.hostPublicKeyB64 },
        { createSocket, clientName: "Test Phone" },
      ),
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
