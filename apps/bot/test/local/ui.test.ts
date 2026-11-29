// /api/local/ui over the data home's ui folder: the guide written at each start, theme.json as it
// checks out, the last good theme kept with theme.error beside a file that doesn't, and ui/live,
// which streams each save the folder's poll sees.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome } from "@eidolon/config";
import { type ThemeFile, uiDir, uiGuide, writeTheme } from "@eidolon/config/ui-theme";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { UiState } from "../../src/local/api.ts";
import { createLocalRouter } from "../../src/local/router.ts";
import { uiRoutes } from "../../src/local/routes/ui.ts";
import { UiFolder } from "../../src/local/ui.ts";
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
async function serve(ui: UiFolder): Promise<(path: string) => Promise<Response>> {
  const router = createLocalRouter(uiRoutes(ui), (request) =>
    request.headers.get("authorization") === AUTH ? "bearer" : null,
  );
  const server = await serveRoutes({ "/api/local/*": router });
  servers.push(server);
  return (path) => fetch(`${server.url}${path}`, { headers: { authorization: AUTH } });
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
    const ui = new UiFolder();
    folders.push(ui);
    ui.start();
    const request = await serve(ui);
    const response = await request("/api/local/ui/live");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const live = follow(response);
    expect(await live.next()).toEqual({ theme: null, themeProblem: null });

    writeTheme(THEME);
    expect(await live.until((state) => state.theme !== null)).toEqual({
      theme: THEME,
      themeProblem: null,
    });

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
    expect(await live.until((state) => state.themeProblem === null)).toEqual({
      theme: null,
      themeProblem: null,
    });
    expect(existsSync(join(uiDir(), "theme.error"))).toBe(false);
    await live.cancel();
  });

  test("tells every page open on it", async () => {
    const ui = new UiFolder();
    folders.push(ui);
    ui.start();
    const request = await serve(ui);
    const pages = [
      follow(await request("/api/local/ui/live")),
      follow(await request("/api/local/ui/live")),
    ];
    for (const page of pages)
      expect(await page.next()).toEqual({ theme: null, themeProblem: null });
    writeTheme(THEME);
    for (const page of pages) {
      expect(await page.until((state) => state.theme !== null)).toEqual({
        theme: THEME,
        themeProblem: null,
      });
      await page.cancel();
    }
  });
});

describe("GET ui", () => {
  test("reads theme.json again at each request, watched or not", async () => {
    const request = await serve(new UiFolder());
    const read = async () => (await (await request("/api/local/ui")).json()) as UiState;
    expect(await read()).toEqual({ theme: null, themeProblem: null });
    writeTheme(THEME);
    expect(await read()).toEqual({ theme: THEME, themeProblem: null });
    writeFileSync(join(uiDir(), "theme.json"), "{");
    expect(await read()).toEqual({
      theme: THEME,
      themeProblem: expect.stringMatching(/^theme\.json is not JSON: /),
    });
    rmSync(join(uiDir(), "theme.json"));
    expect(await read()).toEqual({ theme: null, themeProblem: null });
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
    const ui = new UiFolder();
    folders.push(ui);
    ui.start();
    expect(
      logs.lines().some((line) => line.startsWith("WARNING [ui] Couldn't write the guide")),
    ).toBe(true);
    const request = await serve(ui);
    const state = (await (await request("/api/local/ui")).json()) as UiState;
    expect(state.theme).toBeNull();
    expect(state.themeProblem).toMatch(/^theme\.json can't be read: /);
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
      expect(await response.json()).toEqual({ theme: null, themeProblem: null });
    } finally {
      await booted.stop();
    }
  });
});
