// /api/local/ui over the data home's ui folder: the guide written at each start, theme.json and
// layout.json as they check out, what each last set kept with its error file beside one that
// doesn't, and ui/live, which streams each save the folder's poll sees.
import "../../../../packages/config/test/isolated-guard.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome } from "@eidolon/config";
import { uiDir } from "@eidolon/config/ui";
import { type LayoutFile, writeLayout } from "@eidolon/config/ui-layout";
import {
  type ModOrigin,
  modsDir,
  parseModOrigin,
  writeModOrigin,
  writeModSource,
} from "@eidolon/config/ui-mods";
import { type ThemeFile, writeTheme } from "@eidolon/config/ui-theme";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { UiState } from "../../src/local/api.ts";
import { createLocalRouter } from "../../src/local/router.ts";
import { uiRoutes } from "../../src/local/routes/ui.ts";
import { UiFolder, uiGuide } from "../../src/local/ui.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";
import { type ServedRoutes, serveRoutes } from "../serve.ts";
import { bootFixture, cleanUpBoot } from "./harness.ts";

const AUTH = "Bearer test-secret";
const THEME: ThemeFile = {
  light: { primary: "#c2410c", sidebar: "oklch(0.96 0.02 75)" },
  dark: { sidebar: "oklch(0.24 0.02 60)" },
  radius: "0.75rem",
};
const LAYOUT: LayoutFile = {
  start: "chats",
  sidebar: { order: ["call", "tasks"], hidden: ["new-chat", "usage"] },
};
const NOTHING: UiState = {
  theme: null,
  themeProblem: null,
  layout: null,
  layoutProblem: null,
  mods: [],
  modsProblem: null,
};

let logs: CapturedLogs;
const folders: UiFolder[] = [];
const servers: ServedRoutes[] = [];

beforeEach(() => {
  ensureDataHome();
  logs = captureLogs();
});

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const folder of folders.splice(0)) folder.stop();
  logs.restore();
  rmSync(uiDir(), { recursive: true, force: true });
});

/** The ui routes over `ui`, as the local router serves them to a Bearer caller. */
async function serve(
  ui: UiFolder,
): Promise<(path: string, init?: RequestInit) => Promise<Response>> {
  const router = createLocalRouter(uiRoutes(ui), (request) =>
    request.headers.get("authorization") === AUTH ? "bearer" : null,
  );
  const server = await serveRoutes({ "/api/local/*": router });
  servers.push(server);
  return (path, init = {}) =>
    fetch(`${server.url}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), authorization: AUTH },
    });
}

/** A started folder, which the test stops. */
function started(): UiFolder {
  const ui = new UiFolder();
  folders.push(ui);
  ui.start();
  return ui;
}

/** Reads `response`'s NDJSON lines as they come: `until` the first state `wanted` takes. */
function follow(response: Response) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async (): Promise<UiState> => {
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        return JSON.parse(line) as UiState;
      }
      const read = await reader.read();
      if (read.done) throw new Error("ui/live ended");
      buffer += decoder.decode(read.value, { stream: true });
    }
  };
  return {
    next,
    // A save can be seen half-written first; the state after it is what the test waits for.
    async until(wanted: (state: UiState) => boolean): Promise<UiState> {
      for (;;) {
        const state = await next();
        if (wanted(state)) return state;
      }
    },
    cancel: () => reader.cancel(),
  };
}

describe("ui/live", () => {
  test("streams the state, then each change to theme.json as it is saved", async () => {
    const request = await serve(started());
    const response = await request("/api/local/ui/live");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const live = follow(response);
    expect(await live.next()).toEqual(NOTHING);

    writeTheme(THEME);
    expect(await live.until((state) => state.theme !== null)).toEqual({ ...NOTHING, theme: THEME });

    writeFileSync(join(uiDir(), "theme.json"), '{"light": {"primary": "url(x)"}}');
    const broken = await live.until((state) => state.themeProblem?.includes("url(x)") === true);
    // What the page shows stays the last theme that checked out.
    expect(broken.theme).toEqual(THEME);
    expect(broken.themeProblem).toBe(
      `light.primary: "url(x)" doesn't read as a color: url() isn't one this file takes: write ` +
        "oklch(), oklab(), lch(), lab(), rgb(), hsl(), hwb(), color(), color-mix(), " +
        "var(--token), #rrggbb or a color name",
    );
    expect(readFileSync(join(uiDir(), "theme.error"), "utf8")).toBe(`${broken.themeProblem}\n`);

    rmSync(join(uiDir(), "theme.json"));
    expect(await live.until((state) => state.themeProblem === null)).toEqual(NOTHING);
    expect(existsSync(join(uiDir(), "theme.error"))).toBe(false);
    await live.cancel();
  });

  test("streams each change to layout.json the same way, beside the theme", async () => {
    writeTheme(THEME);
    const live = follow(await (await serve(started()))("/api/local/ui/live"));
    expect(await live.next()).toEqual({ ...NOTHING, theme: THEME });

    writeLayout(LAYOUT);
    expect(await live.until((state) => state.layout !== null)).toEqual({
      ...NOTHING,
      theme: THEME,
      layout: LAYOUT,
    });

    writeFileSync(join(uiDir(), "layout.json"), '{"sidebar": {"hidden": ["settings"]}}');
    const broken = await live.until((state) => state.layoutProblem !== null);
    // What the page shows stays the last layout that checked out, and the theme stays as it is.
    expect(broken).toEqual({
      ...NOTHING,
      theme: THEME,
      layout: LAYOUT,
      layoutProblem: 'sidebar.hidden: "settings" always shows, so there is always a way back',
    });
    expect(readFileSync(join(uiDir(), "layout.error"), "utf8")).toBe(`${broken.layoutProblem}\n`);
    expect(existsSync(join(uiDir(), "theme.error"))).toBe(false);

    rmSync(join(uiDir(), "layout.json"));
    expect(await live.until((state) => state.layoutProblem === null)).toEqual({
      ...NOTHING,
      theme: THEME,
    });
    expect(existsSync(join(uiDir(), "layout.error"))).toBe(false);
    await live.cancel();
  });

  test("tells every page open on it", async () => {
    const request = await serve(started());
    const pages = [
      follow(await request("/api/local/ui/live")),
      follow(await request("/api/local/ui/live")),
    ];
    for (const page of pages) expect(await page.next()).toEqual(NOTHING);
    writeLayout(LAYOUT);
    for (const page of pages) {
      expect(await page.until((state) => state.layout !== null)).toEqual({
        ...NOTHING,
        layout: LAYOUT,
      });
      await page.cancel();
    }
  });
});

describe("GET ui", () => {
  test("reads the files again at each request, watched or not", async () => {
    const request = await serve(new UiFolder());
    const read = async () => (await (await request("/api/local/ui")).json()) as UiState;
    expect(await read()).toEqual(NOTHING);
    writeTheme(THEME);
    writeLayout(LAYOUT);
    expect(await read()).toEqual({ ...NOTHING, theme: THEME, layout: LAYOUT });
    writeFileSync(join(uiDir(), "theme.json"), "{");
    writeFileSync(join(uiDir(), "layout.json"), "[]");
    expect(await read()).toEqual({
      theme: THEME,
      themeProblem: expect.stringMatching(/^theme\.json is not JSON: /),
      layout: LAYOUT,
      layoutProblem:
        'layout.json holds an object: {"start": …, "sidebar": {"order": […], "hidden": […]}}',
      mods: [],
      modsProblem: null,
    });
    rmSync(join(uiDir(), "theme.json"));
    rmSync(join(uiDir(), "layout.json"));
    expect(await read()).toEqual(NOTHING);
  });

  test("needs a caller the router lets in", async () => {
    const router = createLocalRouter(uiRoutes(new UiFolder()), () => null);
    const server = await serveRoutes({ "/api/local/*": router });
    servers.push(server);
    expect((await fetch(`${server.url}/api/local/ui`)).status).toBe(401);
    expect((await fetch(`${server.url}/api/local/ui/live`)).status).toBe(401);
  });
});

describe("the folder", () => {
  test("a guide the server can't write leaves it serving, saying why", async () => {
    // A file where the folder would be: nothing can be written in it.
    writeFileSync(uiDir(), "");
    const ui = started();
    expect(
      logs.lines().some((line) => line.startsWith("WARNING [ui] Couldn't write the guide")),
    ).toBe(true);
    const request = await serve(ui);
    const state = (await (await request("/api/local/ui")).json()) as UiState;
    expect(state.theme).toBeNull();
    expect(state.themeProblem).toMatch(/^theme\.json can't be read: /);
    expect(state.layout).toBeNull();
    expect(state.layoutProblem).toMatch(/^layout\.json can't be read: /);
  });

  test("the guide covers each file, with everything it takes", () => {
    const guide = uiGuide();
    expect(guide).toMatch(/^# The app's look and layout\n/);
    expect(guide).toContain("\n## theme.json\n");
    expect(guide).toContain("| `sidebar-primary` |");
    expect(guide).toContain("\n## layout.json\n");
    expect(guide).toContain("| `new-chat` | New Chat, which starts a chat | `sidebar.hidden` |");
    expect(guide).toContain("\n## mods\n");
    expect(guide).toContain("`mods/eidolon.d.ts`");
  });
});

describe("mods", () => {
  const MAIN = 'export default function setup(app) { app.toast("hi"); }\n';
  const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
  const put = (
    request: (path: string, init?: RequestInit) => Promise<Response>,
    path: string,
    body: unknown,
  ) =>
    request(path, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });

  test("lists each mod, the ones mods.json turns on first, with what a page found wrong", async () => {
    writeModSource("zeta", MAIN);
    writeModSource("alpha", "export default 1;\n");
    mkdirSync(join(modsDir(), "Not-A-Name"), { recursive: true });
    writeFileSync(join(uiDir(), "mods.json"), JSON.stringify({ on: ["zeta", "gone"] }));
    writeFileSync(join(modsDir(), "alpha", "main.error"), "TypeError: nope\n");
    const ui = new UiFolder();
    expect(ui.refresh().mods).toEqual([
      {
        name: "zeta",
        on: true,
        hash: hashOf(MAIN),
        problem: null,
        error: null,
        server: null,
        origin: null,
      },
      {
        name: "gone",
        on: true,
        hash: null,
        problem: "there is no mods/gone/main.js or server.js",
        error: null,
        server: null,
        origin: null,
      },
      {
        name: "alpha",
        on: false,
        hash: hashOf("export default 1;\n"),
        problem: null,
        error: "TypeError: nope",
        server: null,
        origin: null,
      },
    ]);
  });

  test("leaves a main.error it can't remove, and goes on", () => {
    writeModSource("clock", MAIN);
    // A folder where main.error goes: reading it says nothing, and removing it fails.
    mkdirSync(join(modsDir(), "clock", "main.error"));
    const ui = new UiFolder();
    expect(ui.refresh().mods).toEqual([
      {
        name: "clock",
        on: false,
        hash: hashOf(MAIN),
        problem: null,
        error: null,
        server: null,
        origin: null,
      },
    ]);
    expect(logs.lines().some((line) => line.startsWith("WARNING [ui] Couldn't remove "))).toBe(
      true,
    );
  });

  test("says where a mod someone shared came from, following its origin.json", async () => {
    writeModSource("notes", MAIN);
    const origin = parseModOrigin(
      `https://github.com/someone/eidolon-mods/tree/${"a".repeat(40)}/notes`,
    ) as ModOrigin;
    const live = follow(await (await serve(started()))("/api/local/ui/live"));
    expect((await live.next()).mods[0]?.origin).toBeNull();
    // Written after main.js, as `eidolon mod add --from` does: the poll sees it alone.
    writeModOrigin("notes", origin, { main: hashOf(MAIN), server: null });
    const shared = await live.until((state) => state.mods[0]?.origin !== null);
    expect(shared.mods[0]?.origin).toEqual({ ...origin, changed: false });
    writeModSource("notes", "export default () => {};\n");
    const changed = await live.until((state) => state.mods[0]?.origin?.changed === true);
    expect(changed.mods[0]?.origin).toEqual({ ...origin, changed: true });
    await live.cancel();
  });

  test("a mods.json that doesn't check out keeps the mods it last turned on, with mods.error", async () => {
    writeModSource("clock", MAIN);
    writeFileSync(join(uiDir(), "mods.json"), JSON.stringify({ on: ["clock"] }));
    const live = follow(await (await serve(started()))("/api/local/ui/live"));
    expect((await live.next()).mods.map((mod) => [mod.name, mod.on])).toEqual([["clock", true]]);
    writeFileSync(join(uiDir(), "mods.json"), JSON.stringify({ on: ["Clock"] }));
    const broken = await live.until((state) => state.modsProblem !== null);
    expect(broken.mods.map((mod) => [mod.name, mod.on])).toEqual([["clock", true]]);
    expect(broken.modsProblem).toMatch(/^on: "Clock" can't name a mod/);
    expect(readFileSync(join(uiDir(), "mods.error"), "utf8")).toBe(`${broken.modsProblem}\n`);
    // A save to a mod's main.js reaches every page too.
    writeModSource("clock", "export default () => {};\n");
    const saved = await live.until(
      (state) => state.mods[0]?.hash === hashOf("export default () => {};\n"),
    );
    expect(saved.modsProblem).not.toBeNull();
    await live.cancel();
  });

  test("serves a mod's main.js as JavaScript, never one it can't name", async () => {
    writeModSource("clock", MAIN);
    const request = await serve(new UiFolder());
    const response = await request("/api/local/ui/mods/clock/main.js?v=1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(MAIN);
    for (const path of ["missing", "..", "%2e%2e", "Clock", "a%2Fb"]) {
      const refused = await request(`/api/local/ui/mods/${path}/main.js`);
      expect([400, 404], path).toContain(refused.status);
    }
    writeFileSync(join(modsDir(), "clock", "main.js"), " ".repeat(1024 * 1024 + 1));
    expect((await request("/api/local/ui/mods/clock/main.js")).status).toBe(404);
  });

  test("turns a mod on and off in mods.json, and refuses one there's no folder for", async () => {
    writeModSource("clock", MAIN);
    writeModSource("notes", MAIN);
    const request = await serve(new UiFolder());
    const on = await put(request, "/api/local/ui/mods/notes", { on: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as UiState).mods.map((mod) => [mod.name, mod.on])).toEqual([
      ["notes", true],
      ["clock", false],
    ]);
    await put(request, "/api/local/ui/mods/clock", { on: true });
    expect(JSON.parse(readFileSync(join(uiDir(), "mods.json"), "utf8"))).toEqual({
      on: ["notes", "clock"],
    });
    await put(request, "/api/local/ui/mods/notes", { on: false });
    await put(request, "/api/local/ui/mods/clock", { on: false });
    expect(existsSync(join(uiDir(), "mods.json"))).toBe(false);
    expect((await put(request, "/api/local/ui/mods/nope", { on: true })).status).toBe(404);
    expect((await put(request, "/api/local/ui/mods/clock", { on: "yes" })).status).toBe(400);
    writeFileSync(join(uiDir(), "mods.json"), "{");
    const refused = await put(request, "/api/local/ui/mods/clock", { on: true });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "invalid-mods-config",
    );
    expect(readFileSync(join(uiDir(), "mods.json"), "utf8")).toBe("{");
  });

  test("keeps what a page found wrong with the main.js it ran, until main.js is saved again", async () => {
    writeModSource("clock", MAIN);
    const request = await serve(new UiFolder());
    const report = async (hash: string, message: string) =>
      (await (
        await put(request, "/api/local/ui/mods/clock/error", { hash, message })
      ).json()) as UiState;
    expect((await report(hashOf(MAIN), "SyntaxError: Unexpected token")).mods[0]?.error).toBe(
      "SyntaxError: Unexpected token",
    );
    expect(readFileSync(join(modsDir(), "clock", "main.error"), "utf8")).toBe(
      `SyntaxError: Unexpected token\nmain.js sha256:${hashOf(MAIN)}\n`,
    );
    // About a main.js saved again since: nothing changes.
    expect((await report(hashOf("other"), "old news")).mods[0]?.error).toBe(
      "SyntaxError: Unexpected token",
    );
    const long = await report(hashOf(MAIN), "x".repeat(10_000));
    expect(long.mods[0]?.error).toHaveLength(4000);
    // Saved again: the error was about the last one.
    writeFileSync(join(modsDir(), "clock", "main.js"), "export default () => {};\n");
    const read = (await (await request("/api/local/ui")).json()) as UiState;
    expect(read.mods[0]).toMatchObject({ hash: hashOf("export default () => {};\n"), error: null });
    expect(existsSync(join(modsDir(), "clock", "main.error"))).toBe(false);
    for (const body of [
      { hash: "abc", message: "x" },
      { hash: hashOf(MAIN), message: null },
    ]) {
      expect((await put(request, "/api/local/ui/mods/clock/error", body)).status).toBe(400);
    }
  });

  test("writes the types mods are written against at each start", () => {
    started();
    const types = readFileSync(join(modsDir(), "eidolon.d.ts"), "utf8");
    expect(types).toMatch(/^\/\/ The API a mod gets from LAPLACE Eidolon \d+\.\d+\.\d+/);
    expect(types).toContain("export type Setup = (app: EidolonApp)");
  });
});

describe("the server", () => {
  afterEach(() => {
    cleanUpBoot();
  });

  test("writes the folder's guide at each start, and serves ui behind the session", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(join(uiDir(), "AGENTS.md"), "an older version's guide\n");
    const booted = await bootFixture();
    try {
      expect(readFileSync(join(uiDir(), "AGENTS.md"), "utf8")).toBe(uiGuide());
      expect(readFileSync(join(uiDir(), "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
      expect(uiDir()).toBe(join(dataHome(), "ui"));
      expect((await fetch(`${booted.base}/api/local/ui`)).status).toBe(401);
      const response = await fetch(`${booted.base}/api/local/ui`, { headers: booted.session });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual(NOTHING);
    } finally {
      await booted.stop();
    }
  });
});
