import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bumpHostMutationEpoch, type UiMod } from "./api";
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
  server: null,
  origin: null,
  ...extra,
});

/** Resolves once no load is in flight: each mod wanted has run or failed. */
async function settle(): Promise<void> {
  await vi.waitFor(() => expect(modsView().loading).toEqual([]), { timeout: 5000, interval: 5 });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The page's head as mods.ts uses it, which Node hasn't: the mods' style elements, in order. */
class FakeStyle {
  readonly dataset: Record<string, string> = {};
  textContent = "";
  remove(): void {
    const at = head.indexOf(this);
    if (at !== -1) head.splice(at, 1);
  }
}
let head: FakeStyle[] = [];
const fakeDocument = {
  createElement: () => new FakeStyle(),
  head: {
    querySelectorAll: () => [...head],
    insertBefore(element: FakeStyle, before: FakeStyle | null) {
      element.remove();
      const at = before === null ? -1 : head.indexOf(before);
      if (at === -1) head.push(element);
      else head.splice(at, 0, element);
    },
    append(element: FakeStyle) {
      element.remove();
      head.push(element);
    },
  },
};
const styles = () => head.map((each) => `${each.dataset.mod}: ${each.textContent}`);

beforeEach(() => {
  head = [];
  vi.stubGlobal("document", fakeDocument);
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
  vi.unstubAllGlobals();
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

  test("stops a setup that ends after its mod was turned off and on again", async () => {
    const g = globalThis as { gate?: Promise<void>; open?: () => void; setups?: number };
    const stopped: string[] = [];
    (globalThis as { stopped?: string[] }).stopped = stopped;
    g.setups = 0;
    g.gate = new Promise((resolve) => {
      g.open = resolve;
    });
    sources.slow = `export default async function setup(app) {
      const n = ++globalThis.setups;
      app.page({ id: "run-" + n, title: "Run " + n, render: () => null });
      if (n === 1) await globalThis.gate;
      return () => globalThis.stopped.push("cleanup " + n);
    }`;
    const on = [mod("slow", "a".repeat(64))];
    syncMods(on, null, true);
    await vi.waitFor(() => expect(g.setups).toBe(1));
    syncMods([mod("slow", "a".repeat(64), { on: false })], null, true);
    syncMods(on, null, true);
    await settle();
    expect(g.setups).toBe(2);
    // The first setup ends last, at the same hash: it was turned off, so it stops.
    g.open?.();
    await vi.waitFor(() => expect(stopped).toEqual(["cleanup 1"]));
    expect(modsView().pages.map((page) => page.title)).toEqual(["Run 2"]);
  });

  test("loads a mod again when the list comes again after its main.js couldn't be fetched", async () => {
    sources.clock = `export default (app) => app.page({ id: "time", title: "Time", render: () => null });`;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const list = [mod("clock", "a".repeat(64))];
    syncMods(list, null, true);
    await settle();
    expect(modsView().pages).toEqual([]);
    // Not the mod's doing: nothing is reported, or shown.
    expect(failures).toEqual([]);
    expect(reports).toEqual([]);
    // The stream connects again, and sends the list it sent before.
    syncMods(list, null, true);
    await settle();
    expect(modsView().pages.map((page) => page.title)).toEqual(["Time"]);
  });

  test("runs at once what a stopped mod hands onStop, and adds none of its styles", async () => {
    const stopped: string[] = [];
    const g = globalThis as { later?: () => void; stopped?: string[] };
    g.stopped = stopped;
    sources.late = `export default function setup(app) {
      app.style(".a { color: red }");
      globalThis.later = () => {
        app.style(".b { color: blue }");
        app.onStop(() => globalThis.stopped.push("late"));
      };
    }`;
    syncMods([mod("late", "a".repeat(64))], null, true);
    await settle();
    expect(styles()).toEqual(["late: .a { color: red }"]);
    syncMods([mod("late", "a".repeat(64), { on: false })], null, true);
    expect(styles()).toEqual([]);
    g.later?.();
    expect(styles()).toEqual([]);
    expect(stopped).toEqual(["late"]);
  });

  test("keeps mods' styles in mods.json's order, whichever loads first, and as it changes", async () => {
    const g = globalThis as { gate?: Promise<void>; open?: () => void };
    g.gate = new Promise((resolve) => {
      g.open = resolve;
    });
    sources.base = `export default async function setup(app) {
      await globalThis.gate;
      app.style(".x { color: red }");
    }`;
    sources.over = `export default (app) => app.style(".x { color: blue }");`;
    syncMods([mod("base", "a".repeat(64)), mod("over", "b".repeat(64))], null, true);
    await vi.waitFor(() => expect(styles()).toEqual(["over: .x { color: blue }"]));
    g.open?.();
    await settle();
    expect(styles()).toEqual(["base: .x { color: red }", "over: .x { color: blue }"]);
    syncMods([mod("over", "b".repeat(64)), mod("base", "a".repeat(64))], null, true);
    expect(styles()).toEqual(["over: .x { color: blue }", "base: .x { color: red }"]);
  });

  test("says again what goes wrong with a main.js saved back to a version that failed before", async () => {
    const broken = `export default (app) => app.page({ id: "Bad Id", title: "x", render: () => null });`;
    sources.flip = broken;
    syncMods([mod("flip", "a".repeat(64))], null, true);
    await settle();
    sources.flip = `export default (app) => app.page({ id: "ok", title: "Ok", render: () => null });`;
    syncMods([mod("flip", "b".repeat(64))], null, true);
    await settle();
    expect(reports).toHaveLength(1);
    // Saved back: the server cleared main.error while the other version ran.
    sources.flip = broken;
    syncMods([mod("flip", "a".repeat(64))], null, true);
    await settle();
    expect(reports.map(([name, body]) => [name, (body as { hash: string }).hash])).toEqual([
      ["flip", "a".repeat(64)],
      ["flip", "a".repeat(64)],
    ]);
    expect(failures.map(([name]) => name)).toEqual(["flip", "flip"]);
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

describe("a mod's store and server.js", () => {
  test("reads, sets and follows its store, and calls its server.js's actions", async () => {
    let live: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stored: unknown[] = [];
    const fetched = vi.mocked(globalThis.fetch);
    const fallback = fetched.getMockImplementation();
    fetched.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/local/mods/counter/store" && (init?.method ?? "GET") === "GET") {
        return Response.json({ value: { count: 1 } });
      }
      if (url === "/api/local/mods/counter/store" && init?.method === "PUT") {
        const { value } = JSON.parse(String(init.body)) as { value: unknown };
        stored.push(value);
        return Response.json({ value });
      }
      if (url === "/api/local/mods/live") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            live = controller;
          },
        });
        return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
      }
      if (url === "/api/local/mods/counter/actions/add" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ input: { by: 2 } });
        return Response.json({ value: 5 });
      }
      if (url === "/api/local/mods/counter/actions/fail") {
        return Response.json(
          { error: { code: "mod-action-failed", message: "Error: can't do that" } },
          { status: 422 },
        );
      }
      return (fallback as typeof fetch)(input, init);
    });
    sources.counter = "export default function setup(app) { globalThis.counterApp = app; }";
    syncMods([mod("counter", "c".repeat(64))], null, true);
    await settle();
    const app = (globalThis as { counterApp?: Record<string, never> }).counterApp as unknown as {
      store: {
        get(): unknown;
        load(): Promise<unknown>;
        set(value: unknown): Promise<void>;
        subscribe(listener: (value: unknown) => void): () => void;
      };
      call(name: string, input?: unknown): Promise<unknown>;
    };

    expect(app.store.get()).toBeUndefined();
    expect(await app.store.load()).toEqual({ count: 1 });
    expect(app.store.get()).toEqual({ count: 1 });

    const heard: unknown[] = [];
    app.store.subscribe((value) => heard.push(value));
    await vi.waitFor(() => expect(live).not.toBeNull());
    const line = (value: unknown) =>
      (live as unknown as ReadableStreamDefaultController<Uint8Array>).enqueue(
        new TextEncoder().encode(`${JSON.stringify({ name: "counter", value })}\n`),
      );
    line({ count: 1 });
    line({ count: 2 });
    await vi.waitFor(() => expect(heard).toEqual([{ count: 2 }]));

    await app.store.set({ count: 3 });
    expect(stored).toEqual([{ count: 3 }]);
    expect(app.store.get()).toEqual({ count: 3 });
    expect(heard).toEqual([{ count: 2 }, { count: 3 }]);

    expect(await app.call("add", { by: 2 })).toBe(5);
    await expect(app.call("fail")).rejects.toThrow("Error: can't do that");

    // The mod stopped, its listener goes with it, and with no mod listening the stream closes.
    syncMods([], null, true);
    await vi.waitFor(() => expect(() => line({ count: 4 })).toThrow());
    expect(heard).toEqual([{ count: 2 }, { count: 3 }]);
    delete (globalThis as { counterApp?: unknown }).counterApp;
  });

  test("two sets at once leave the later one's value, whichever answer comes first", async () => {
    const answers: ((response: Response) => void)[] = [];
    const fetched = vi.mocked(globalThis.fetch);
    const fallback = fetched.getMockImplementation();
    fetched.mockImplementation(async (input, init) => {
      if (String(input) === "/api/local/mods/counter/store" && init?.method === "PUT") {
        const { value } = JSON.parse(String(init.body)) as { value: unknown };
        return new Promise<Response>((resolve) => {
          answers.push(() => resolve(Response.json({ value })));
        });
      }
      return (fallback as typeof fetch)(input, init);
    });
    sources.counter = "export default function setup(app) { globalThis.counterApp = app; }";
    syncMods([mod("counter", "c".repeat(64))], null, true);
    await settle();
    const store = (
      (globalThis as { counterApp?: unknown }).counterApp as {
        store: { get(): unknown; set(value: unknown): Promise<void> };
      }
    ).store;
    // In order: the first answer, then the second.
    const first = store.set({ count: 1 });
    const second = store.set({ count: 2 });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]?.(new Response());
    answers[1]?.(new Response());
    await Promise.all([first, second]);
    expect(store.get()).toEqual({ count: 2 });
    // Out of order: the later set's answer first, then the earlier one's, which is older.
    const third = store.set({ count: 3 });
    const fourth = store.set({ count: 4 });
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    answers[3]?.(new Response());
    answers[2]?.(new Response());
    await Promise.all([third, fourth]);
    expect(store.get()).toEqual({ count: 4 });
    delete (globalThis as { counterApp?: unknown }).counterApp;
  });

  test("two mods' loads at once each keep their own answer", async () => {
    const answers = new Map<string, (response: Response) => void>();
    const fetched = vi.mocked(globalThis.fetch);
    const fallback = fetched.getMockImplementation();
    fetched.mockImplementation(async (input, init) => {
      const store = String(input).match(/^\/api\/local\/mods\/([a-z])\/store$/);
      if (store !== null) {
        return new Promise<Response>((resolve) => {
          answers.set(store[1] as string, resolve);
        });
      }
      return (fallback as typeof fetch)(input, init);
    });
    sources.a = "export default function setup(app) { globalThis.aApp = app; }";
    sources.b = "export default function setup(app) { globalThis.bApp = app; }";
    syncMods([mod("a", "a".repeat(64)), mod("b", "b".repeat(64))], null, true);
    await settle();
    type Loads = { store: { load(): Promise<unknown> } };
    const apps = globalThis as { aApp?: unknown; bApp?: unknown };
    const loadingA = (apps.aApp as Loads).store.load();
    const loadingB = (apps.bApp as Loads).store.load();
    await vi.waitFor(() => expect(answers.size).toBe(2));
    answers.get("a")?.(Response.json({ value: { mod: "a" } }));
    expect(await loadingA).toEqual({ mod: "a" });
    answers.get("b")?.(Response.json({ value: { mod: "b" } }));
    expect(await loadingB).toEqual({ mod: "b" });
    delete apps.aApp;
    delete apps.bApp;
  });

  test("drops an answer older than a value it heard, and follows another host's stores after a switch", async () => {
    const lives: ReadableStreamDefaultController<Uint8Array>[] = [];
    let answer: ((response: Response) => void) | null = null;
    const fetched = vi.mocked(globalThis.fetch);
    const fallback = fetched.getMockImplementation();
    fetched.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/local/mods/counter/store") {
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      }
      if (url === "/api/local/mods/live") {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            lives.push(controller);
          },
        });
        return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
      }
      return (fallback as typeof fetch)(input, init);
    });
    sources.counter = "export default function setup(app) { globalThis.counterApp = app; }";
    syncMods([mod("counter", "c".repeat(64))], null, true);
    await settle();
    const app = (globalThis as { counterApp?: unknown }).counterApp as {
      store: {
        get(): unknown;
        load(): Promise<unknown>;
        subscribe(listener: (value: unknown) => void): () => void;
      };
    };
    const heard: unknown[] = [];
    app.store.subscribe((value) => heard.push(value));
    await vi.waitFor(() => expect(lives).toHaveLength(1));
    const loading = app.store.load();
    await vi.waitFor(() => expect(answer).not.toBeNull());
    (lives[0] as ReadableStreamDefaultController<Uint8Array>).enqueue(
      new TextEncoder().encode(`${JSON.stringify({ name: "counter", value: { count: 2 } })}\n`),
    );
    await vi.waitFor(() => expect(heard).toEqual([{ count: 2 }]));
    // The load was asked before the stream said 2: its 1 is older.
    (answer as unknown as (response: Response) => void)(Response.json({ value: { count: 1 } }));
    expect(await loading).toEqual({ count: 2 });
    expect(app.store.get()).toEqual({ count: 2 });

    bumpHostMutationEpoch();
    expect(app.store.get()).toBeUndefined();
    expect(heard).toEqual([{ count: 2 }, undefined]);
    await vi.waitFor(() => expect(lives).toHaveLength(2));
    (lives[1] as ReadableStreamDefaultController<Uint8Array>).enqueue(
      new TextEncoder().encode(`${JSON.stringify({ name: "counter", value: { count: 9 } })}\n`),
    );
    await vi.waitFor(() => expect(app.store.get()).toEqual({ count: 9 }));
    delete (globalThis as { counterApp?: unknown }).counterApp;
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
