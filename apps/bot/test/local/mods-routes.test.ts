// /api/local/mods and the ui folder over real children: a mod turned on in mods.json starts its
// server.js, which ui/live shows running with its tools; its page reads and sets its store and runs
// its actions; turned off, it stops.
import "../../../../packages/config/test/isolated-guard.ts";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import { writeModSource } from "@eidolon/config/ui-mods";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { UiState } from "../../src/local/api.ts";
import { ModServers } from "../../src/local/mods/servers.ts";
import { createLocalRouter } from "../../src/local/router.ts";
import { modsRoutes } from "../../src/local/routes/mods.ts";
import { uiRoutes } from "../../src/local/routes/ui.ts";
import { UiFolder } from "../../src/local/ui.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";
import { type ServedRoutes, serveRoutes } from "../serve.ts";

const AUTH = "Bearer test-secret";
const SERVER = `
export default function setup(mod) {
  mod.tool({ name: "status", description: "Says how it is." }, () => ({ ok: true }));
  mod.action("add", (input) => {
    const now = mod.store.get() ?? { count: 0 };
    mod.store.set({ count: now.count + (input?.by ?? 1) });
    return mod.store.get();
  });
  mod.action("fail", () => {
    throw new Error("can't do that");
  });
}
`;

let logs: CapturedLogs;
let ui: UiFolder;
let servers: ModServers;
let served: ServedRoutes | null = null;

beforeEach(() => {
  ensureDataHome();
  rmSync(uiDir(), { recursive: true, force: true });
  logs = captureLogs();
  // As the local extension wires them: the folder runs the servers, which show through it.
  let folder: UiFolder | null = null;
  servers = new ModServers({
    dir: uiDir(),
    version: "1.0.0",
    onChange: () => folder?.republish(),
  });
  ui = new UiFolder(uiDir(), servers);
  folder = ui;
});

afterEach(async () => {
  await served?.stop();
  served = null;
  ui.stop();
  await servers.stop();
  logs.restore();
  rmSync(uiDir(), { recursive: true, force: true });
});

async function serve(): Promise<(path: string, init?: RequestInit) => Promise<Response>> {
  const router = createLocalRouter([...uiRoutes(ui), ...modsRoutes(servers)], (request) =>
    request.headers.get("authorization") === AUTH ? "bearer" : null,
  );
  served = await serveRoutes({ "/api/local/*": router });
  const url = served.url;
  return (path, init = {}) =>
    fetch(`${url}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        authorization: AUTH,
        "content-type": "application/json",
      },
    });
}

async function until<T>(read: () => Promise<T> | T, done: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out; last ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("a mod's page reads and sets its store, runs its actions, and sees its server.js run", async () => {
  writeModSource("counter", SERVER, uiDir(), "server.js");
  const request = await serve();
  const state = async () => (await (await request("/api/local/ui")).json()) as UiState;

  // Off: the folder lists it, its server.js off; its store reads as none.
  expect((await state()).mods).toEqual([
    {
      name: "counter",
      on: false,
      hash: null,
      problem: null,
      error: null,
      server: {
        hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        problem: null,
        error: null,
        state: "off",
        tools: [],
        context: null,
      },
      origin: null,
    },
  ]);
  expect(await (await request("/api/local/mods/counter/store")).json()).toEqual({ value: null });
  const off = await request("/api/local/mods/counter/actions/add", { method: "POST", body: "{}" });
  expect(off.status).toBe(503);
  expect(((await off.json()) as { error: { code: string } }).error.code).toBe("mod-not-running");

  // On: it starts, and shows running with its tool.
  await request("/api/local/ui/mods/counter", {
    method: "PUT",
    body: JSON.stringify({ on: true }),
  });
  const running = await until(state, (now) => now.mods[0]?.server?.state === "running");
  expect(running.mods[0]?.server?.tools).toEqual(["mod__counter__status"]);

  const add = await request("/api/local/mods/counter/actions/add", {
    method: "POST",
    body: JSON.stringify({ input: { by: 2 } }),
  });
  expect(add.status).toBe(200);
  expect(await add.json()).toEqual({ value: { count: 2 } });
  expect(await (await request("/api/local/mods/counter/store")).json()).toEqual({
    value: { count: 2 },
  });

  // A page's set is what the next action reads.
  const set = await request("/api/local/mods/counter/store", {
    method: "PUT",
    body: JSON.stringify({ value: { count: 10 } }),
  });
  expect(await set.json()).toEqual({ value: { count: 10 } });
  const again = await request("/api/local/mods/counter/actions/add", {
    method: "POST",
    body: "{}",
  });
  expect(await again.json()).toEqual({ value: { count: 11 } });

  for (const [path, init, status, code] of [
    [
      "/api/local/mods/counter/actions/fail",
      { method: "POST", body: "{}" },
      422,
      "mod-action-failed",
    ],
    [
      "/api/local/mods/counter/actions/nope",
      { method: "POST", body: "{}" },
      404,
      "unknown-mod-action",
    ],
    ["/api/local/mods/nobody/store", {}, 404, "unknown-mod"],
    ["/api/local/mods/counter/store", { method: "PUT", body: "{}" }, 400, "bad-request"],
    [
      "/api/local/mods/counter/store",
      { method: "PUT", body: JSON.stringify({ value: "x".repeat(1024 * 1024) }) },
      413,
      "payload-too-large",
    ],
  ] as const) {
    const response = await request(path, init);
    expect([path, response.status]).toEqual([path, status]);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
  }

  // Off again: it stops.
  await request("/api/local/ui/mods/counter", {
    method: "PUT",
    body: JSON.stringify({ on: false }),
  });
  expect((await state()).mods[0]?.server?.state).toBe("off");
});

test("mods/live streams each store, then each change", async () => {
  writeModSource("counter", SERVER, uiDir(), "server.js");
  writeFileSync(join(uiDir(), "mods.json"), JSON.stringify({ on: ["counter"] }));
  ui.refresh();
  const request = await serve();
  await until(
    () => servers.status("counter").state,
    (now) => now === "running",
  );
  const response = await request("/api/local/mods/live");
  expect(response.headers.get("content-type")).toBe("application/x-ndjson");
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async () => {
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        return JSON.parse(line);
      }
      const read = await reader.read();
      if (read.done) throw new Error("mods/live ended");
      buffer += decoder.decode(read.value, { stream: true });
    }
  };
  expect(await next()).toEqual({ name: "counter", value: null });
  await request("/api/local/mods/counter/actions/add", { method: "POST", body: "{}" });
  expect(await next()).toEqual({ name: "counter", value: { count: 1 } });
  await reader.cancel();
});
