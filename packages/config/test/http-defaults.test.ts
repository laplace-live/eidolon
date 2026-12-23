import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { installHttpDefaults, patientDispatcher } from "../src/index.ts";
import { serveFetch } from "./http.ts";

const dispatcher = getGlobalDispatcher();

function setProxyEnv(values: Record<string, string>): void {
  for (const name of ["http_proxy", "https_proxy", "no_proxy"]) {
    for (const spelling of [name, name.toUpperCase()]) vi.stubEnv(spelling, values[spelling]);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});
// Every fetch of the process goes through it, and other test files run in this process.
afterAll(() => setGlobalDispatcher(dispatcher));

/** A forward proxy that answers every request itself, noting the target it was asked for. */
async function fakeProxy(): Promise<{ url: string; targets: string[]; server: Server }> {
  const targets: string[] = [];
  const server = createServer((request, response) => {
    targets.push(request.url ?? "");
    response.end("via proxy");
  });
  // A tunnel: the proxy plays the far end too, and answers the request sent through it.
  server.on("connect", (request, socket) => {
    targets.push(`CONNECT ${request.url}`);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.once("data", () => {
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 9\r\nconnection: close\r\n\r\nvia proxy");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, targets, server };
}

describe("installHttpDefaults", () => {
  test("fetch then goes through HTTP_PROXY", async () => {
    const proxy = await fakeProxy();
    try {
      setProxyEnv({ HTTP_PROXY: proxy.url });
      installHttpDefaults();
      const response = await fetch("http://eidolon.invalid/hello");
      expect(await response.text()).toBe("via proxy");
      expect(proxy.targets).toHaveLength(1);
      expect(proxy.targets[0]).toMatch(/eidolon\.invalid(:80)?/);
    } finally {
      proxy.server.close();
    }
  });

  test("with no proxy set, fetch reaches the server itself", async () => {
    setProxyEnv({});
    installHttpDefaults();
    const served = await serveFetch((request) => new Response(new URL(request.url).pathname));
    try {
      expect(await (await fetch(`${served.url}/direct`)).text()).toBe("/direct");
    } finally {
      await served.stop();
    }
  });
});

test("patientDispatcher carries one request as fetch's dispatcher", async () => {
  setProxyEnv({});
  const served = await serveFetch(() => new Response("served"));
  try {
    const init: RequestInit & { dispatcher: unknown } = { dispatcher: patientDispatcher(1_000) };
    expect(await (await fetch(served.url, init)).text()).toBe("served");
  } finally {
    await served.stop();
  }
});
