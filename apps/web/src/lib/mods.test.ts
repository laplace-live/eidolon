import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { UiMod } from "./api";
import {
  describeError,
  modsView,
  setModHost,
  setModImporter,
  stopMods,
  subscribeMods,
  syncMods,
} from "./mods";

/** The sources the server serves, by mod name. */
let sources: Record<string, string>;
/** The error reports the server heard: [name, body]. */
let reports: [string, unknown][];
let failures: [string, string][];
let navigated: string[];

const mod = (name: string, hash: string, extra: Partial<UiMod> = {}): UiMod => ({
  name,
  on: true,
  hash,
  problem: null,
  error: null,
  origin: null,
  ...extra,
});

/** Resolves once every load in flight has settled. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  sources = {};
  reports = [];
  failures = [];
  navigated = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const source = url.match(/^\/api\/local\/ui\/mods\/([a-z0-9-]+)\/main\.js\?v=/);
    if (source !== null) return new Response(sources[source[1] as string] ?? "", { status: 200 });
    const error = url.match(/^\/api\/local\/ui\/mods\/([a-z0-9-]+)\/error$/);
    if (error !== null && init?.method === "PUT") {
      reports.push([error[1] as string, JSON.parse(String(init.body))]);
      return Response.json({});
    }
    return new Response("no", { status: 404 });
  });
  // Node imports a data: URL where the page imports a blob: one.
  setModImporter(
    (_name, source) =>
      import(
        /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
      ),
  );
  setModHost({
    version: "1.2.3",
    navigate: (path) => navigated.push(path),
    failed: (name, message) => failures.push([name, message]),
  });
});

afterEach(() => {
  stopMods();
  vi.restoreAllMocks();
});

describe("syncMods", () => {
  test("runs each mod turned on, with the app's API, and lists what it adds", async () => {
    sources.clock = `export default function setup(app) {
      app.page({ id: "time", title: "Time", icon: "⏰", render: () => app.version });
      app.section({ id: "now", title: "Now", render: () => null });
      app.navigate("/mods/clock/time");
    }`;
    sources.notes = `export default (app) => app.page({ id: "list", title: "Notes", render: () => null });`;
    const listener = vi.fn();
    const unsubscribe = subscribeMods(listener);
    syncMods([mod("notes", "a".repeat(64)), mod("clock", "b".repeat(64))], null, true);
    expect(modsView().loading).toEqual(["notes", "clock"]);
    await settle();
    const view = modsView();
    expect(view.loading).toEqual([]);
    expect(view.pages.map((page) => [page.mod, page.id, page.title, page.icon])).toEqual([
      ["notes", "list", "Notes", null],
      ["clock", "time", "Time", "⏰"],
    ]);
    expect(view.pages[1]?.render()).toBe("1.2.3");
    expect(view.sections.map((section) => `${section.mod}/${section.id}`)).toEqual(["clock/now"]);
    expect(navigated).toEqual(["/mods/clock/time"]);
    expect(listener).toHaveBeenCalled();
    expect(reports).toEqual([]);
    unsubscribe();
  });

  test("stops a mod saved again, then runs the new version; and one turned off", async () => {
    const stopped: string[] = [];
    (globalThis as { stopped?: string[] }).stopped = stopped;
    sources.clock = `export default function setup(app) {
      app.page({ id: "time", title: "Old", render: () => null });
      app.onStop(() => globalThis.stopped.push("old onStop"));
      return () => globalThis.stopped.push("old cleanup");
    }`;
    syncMods([mod("clock", "a".repeat(64))], null, true);
    await settle();
    sources.clock = `export default (app) => app.page({ id: "time", title: "New", render: () => null });`;
    syncMods([mod("clock", "b".repeat(64))], null, true);
    expect(stopped).toEqual(["old cleanup", "old onStop"]);
    await settle();
    expect(modsView().pages.map((page) => page.title)).toEqual(["New"]);
    syncMods([mod("clock", "b".repeat(64), { on: false })], null, true);
    expect(modsView().pages).toEqual([]);
    expect(modsView().mods.map((each) => [each.name, each.on])).toEqual([["clock", false]]);
  });

  test("runs nothing in safe mode, but lists every mod", async () => {
    sources.clock = `export default (app) => app.page({ id: "time", title: "Time", render: () => null });`;
    syncMods([mod("clock", "a".repeat(64))], 'on: "x" is listed twice', false);
    await settle();
    expect(modsView()).toMatchObject({
      pages: [],
      loading: [],
      problem: 'on: "x" is listed twice',
      mods: [{ name: "clock", on: true }],
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("tells the server and the viewer once what went wrong with each main.js", async () => {
    sources.broken = `export default (app) => app.page({ id: "Bad Id", title: "x", render: () => null });`;
    syncMods([mod("broken", "a".repeat(64))], null, true);
    await settle();
    expect(reports).toEqual([
      [
        "broken",
        {
          hash: "a".repeat(64),
          message: expect.stringMatching(
            /^TypeError: A page's id is lowercase letters, digits and hyphens/,
          ),
        },
      ],
    ]);
    expect(failures.map(([name]) => name)).toEqual(["broken"]);
    expect(modsView().pages).toEqual([]);
    // Failed is settled: its page says it isn't there, rather than waiting on it.
    expect(modsView().loading).toEqual([]);

    sources.broken = "export default 42;";
    syncMods([mod("broken", "b".repeat(64))], null, true);
    await settle();
    expect(reports.at(-1)?.[1]).toEqual({
      hash: "b".repeat(64),
      message: expect.stringMatching(/^TypeError: main\.js's default export isn't a function/),
    });

    // A list the stream sends again changes no hash: nothing is loaded or said again.
    syncMods([mod("broken", "b".repeat(64), { error: "TypeError: …" })], null, true);
    await settle();
    expect(reports).toHaveLength(2);

    sources.broken = "export default () => {};";
    syncMods([mod("broken", "c".repeat(64))], null, true);
    await settle();
    expect(reports).toHaveLength(2);
    expect(failures).toHaveLength(2);
  });

  test("leaves out a mod with no main.js to load", async () => {
    syncMods(
      [mod("gone", "a".repeat(64), { hash: null, problem: "there is no mods/gone/main.js" })],
      null,
      true,
    );
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(modsView().loading).toEqual([]);
  });
});

test("describeError keeps the name, the message and the top of the stack", () => {
  const error = new SyntaxError("Unexpected token ')'");
  error.stack = `SyntaxError: Unexpected token ')'\n    at setup (eidolon-mod://clock/main.js:3:5)\n    at load (mods.ts:1:1)`;
  // The mod's own frames: the app's say nothing to whoever fixes the mod.
  expect(describeError(error)).toBe(
    "SyntaxError: Unexpected token ')'\n    at setup (eidolon-mod://clock/main.js:3:5)",
  );
  const elsewhere = new Error("x");
  elsewhere.stack = "Error: x\n    at a (app.js:1:1)\n    at b (app.js:2:2)";
  expect(describeError(elsewhere)).toBe("Error: x\n    at a (app.js:1:1)\n    at b (app.js:2:2)");
  expect(describeError("plain")).toBe("plain");
  expect(describeError(new Error("x".repeat(5000))).length).toBe(4000);
});
