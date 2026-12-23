import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { soon } from "@/test/soon";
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

/** What a mod's setup gets, as far as these tests use it. */
interface App {
  readonly version: string;
  page(page: Readonly<Record<string, unknown>>): void;
  section(section: Readonly<Record<string, unknown>>): void;
  style(css: string): void;
  navigate(path: string): void;
  onStop(cleanup: () => void): void;
  readonly store: {
    get(): unknown;
    load(): Promise<unknown>;
    set(value: unknown): Promise<void>;
    subscribe(listener: (value: unknown) => void): () => void;
  };
  call(action: string, input?: unknown): Promise<unknown>;
}

/** What each mod's main.js exports by default, as the server has it now. */
let mains: Record<string, unknown>;
/** The server's other answers, by method and path, given the body's `value` or `input`. */
let routes: Record<string, (sent: unknown) => Response | Promise<Response>>;
/** The error reports the server heard: [name, body]. */
let reports: [string, { hash: string; message: string }][];
let failures: [string, string][];
let navigated: string[];

const sha = (letter: string) => letter.repeat(64);
const mod = (name: string, letter = "a", extra: Partial<UiMod> = {}): UiMod => ({
  name,
  on: true,
  hash: sha(letter),
  problem: null,
  error: null,
  server: null,
  origin: null,
  ...extra,
});
const sync = (...mods: UiMod[]) => syncMods(mods, null, true);

/** Resolves once each mod wanted has run or failed, and what failed was said. */
async function settled(): Promise<void> {
  await soon(() => expect(modsView().loading).toEqual([]));
  await new Promise((resolve) => setTimeout(resolve, 0));
}
async function run(...mods: UiMod[]): Promise<void> {
  sync(...mods);
  await settled();
}
const titles = () => modsView().pages.map((page) => page.title);

/** The page's head as mods.ts uses it, which Node hasn't: the mods' style elements, in order. */
class FakeStyle {
  readonly dataset: Record<string, string> = {};
  textContent = "";
  remove(): void {
    head = head.filter((each) => each !== this);
  }
}
let head: FakeStyle[];
const fakeDocument = {
  createElement: () => new FakeStyle(),
  head: {
    querySelectorAll: () => [...head],
    insertBefore(element: FakeStyle, before: FakeStyle | null) {
      element.remove();
      head.splice(before === null ? head.length : head.indexOf(before), 0, element);
    },
    append(element: FakeStyle) {
      this.insertBefore(element, null);
    },
  },
};
const styles = () => head.map((each) => `${each.dataset.mod}: ${each.textContent}`);

beforeEach(() => {
  mains = {};
  routes = {};
  reports = [];
  failures = [];
  navigated = [];
  head = [];
  vi.stubGlobal("document", fakeDocument);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // A main.js reads as its place among those fetched, which finds what it exports.
  const fetched: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const sent = JSON.parse(String(init?.body ?? "{}"));
    const route = routes[`${method} ${url}`];
    if (route !== undefined) return route("input" in sent ? sent.input : sent.value);
    const [, name = "", file] = url.match(/^\/api\/local\/ui\/mods\/([a-z-]+)\/(\S+)$/) ?? [];
    if (file?.startsWith("main.js?v=")) return new Response(`${fetched.push(mains[name]) - 1}`);
    if (file !== "error" || method !== "PUT") return new Response("no", { status: 404 });
    reports.push([name, sent]);
    return Response.json({});
  });
  setModImporter(async (_name, source) => ({ default: fetched[Number(source)] }));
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
  const page = (title: string) => (app: App) => app.page({ id: "it", title, render: () => null });
  const broken = (app: App) => app.page({ id: "Bad Id", title: "x", render: () => null });

  test("runs each mod turned on, with the app's API, and lists what it adds", async () => {
    mains.clock = (app: App) => {
      app.page({ id: "time", title: "Time", icon: "⏰", render: () => app.version });
      app.section({ id: "now", title: "Now", render: () => null });
      app.navigate("/mods/clock/time");
    };
    mains.notes = page("Notes");
    const listener = vi.fn();
    const unsubscribe = subscribeMods(listener);
    sync(mod("notes"), mod("clock"));
    expect(modsView().loading).toEqual(["notes", "clock"]);
    await settled();
    const { pages, sections } = modsView();
    expect(pages.map((each) => [each.mod, each.id, each.title, each.icon])).toEqual([
      ["notes", "it", "Notes", null],
      ["clock", "time", "Time", "⏰"],
    ]);
    expect(pages[1]?.render()).toBe("1.2.3");
    expect(sections.map((section) => `${section.mod}/${section.id}`)).toEqual(["clock/now"]);
    expect(navigated).toEqual(["/mods/clock/time"]);
    expect(listener).toHaveBeenCalled();
    expect(reports).toEqual([]);
    unsubscribe();
  });

  test("stops a mod saved again, then runs the new version; and one turned off", async () => {
    const stopped: string[] = [];
    mains.clock = (app: App) => {
      page("Old")(app);
      app.onStop(() => stopped.push("old onStop"));
      return () => stopped.push("old cleanup");
    };
    await run(mod("clock", "a"));
    mains.clock = page("New");
    sync(mod("clock", "b"));
    expect(stopped).toEqual(["old cleanup", "old onStop"]);
    await settled();
    expect(titles()).toEqual(["New"]);
    sync(mod("clock", "b", { on: false }));
    expect(titles()).toEqual([]);
    expect(modsView().mods.map((each) => [each.name, each.on])).toEqual([["clock", false]]);
  });

  test("lists every mod, but fetches none in safe mode, nor one with no main.js", async () => {
    syncMods([mod("clock")], 'on: "x" is listed twice', false);
    await settled();
    expect(modsView()).toMatchObject({
      pages: [],
      problem: 'on: "x" is listed twice',
      mods: [{ name: "clock", on: true }],
    });
    const gone = mod("gone", "a", { hash: null, problem: "there is no mods/gone/main.js" });
    await run(gone);
    expect(modsView().mods).toEqual([gone]);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("tells the server and the viewer once what went wrong with each main.js", async () => {
    mains.broken = broken;
    await run(mod("broken", "a"));
    const badId = /^TypeError: A page's id is lowercase letters, digits and hyphens/;
    expect(reports).toEqual([
      ["broken", { hash: sha("a"), message: expect.stringMatching(badId) }],
    ]);
    expect(failures).toEqual([["broken", expect.stringMatching(badId)]]);
    expect(modsView().pages).toEqual([]);

    mains.broken = 42;
    await run(mod("broken", "b"));
    expect(reports.at(-1)?.[1]).toEqual({
      hash: sha("b"),
      message: expect.stringMatching(/^TypeError: main\.js's default export isn't a function/),
    });

    // A list the stream sends again changes no hash: nothing is loaded or said again.
    await run(mod("broken", "b", { error: "TypeError: …" }));
    expect(reports).toHaveLength(2);

    mains.broken = () => {};
    await run(mod("broken", "c"));
    expect(reports).toHaveLength(2);
    expect(failures).toHaveLength(2);
  });

  test("says again what goes wrong with a main.js saved back to a version that failed before", async () => {
    mains.flip = broken;
    await run(mod("flip", "a"));
    mains.flip = page("Ok");
    await run(mod("flip", "b"));
    expect(reports).toHaveLength(1);
    // Saved back: the server cleared main.error while the other version ran.
    mains.flip = broken;
    await run(mod("flip", "a"));
    expect(reports.map(([name, { hash }]) => [name, hash])).toEqual([
      ["flip", sha("a")],
      ["flip", sha("a")],
    ]);
    expect(failures.map(([name]) => name)).toEqual(["flip", "flip"]);
  });

  test("stops a setup that ends after its mod was turned off and on again", async () => {
    const gate = Promise.withResolvers<void>();
    const stopped: number[] = [];
    let setups = 0;
    mains.slow = async (app: App) => {
      setups += 1;
      const at = setups;
      app.page({ id: `run-${at}`, title: `Run ${at}`, render: () => null });
      if (at === 1) await gate.promise;
      return () => stopped.push(at);
    };
    sync(mod("slow"));
    await soon(() => expect(setups).toBe(1));
    sync(mod("slow", "a", { on: false }));
    await run(mod("slow"));
    expect(setups).toBe(2);
    // The first setup ends last, at the same hash: it was turned off, so it stops.
    gate.resolve();
    await soon(() => expect(stopped).toEqual([1]));
    expect(titles()).toEqual(["Run 2"]);
  });

  test("loads a mod again when the list comes again after its main.js couldn't be fetched", async () => {
    mains.clock = page("Time");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await run(mod("clock"));
    expect(titles()).toEqual([]);
    // Not the mod's doing: nothing is reported, or shown.
    expect(failures).toEqual([]);
    expect(reports).toEqual([]);
    // The stream connects again, and sends the list it sent before.
    await run(mod("clock"));
    expect(titles()).toEqual(["Time"]);
  });

  test("runs at once what a stopped mod hands onStop, and adds none of its styles", async () => {
    const stopped: string[] = [];
    let later = () => {};
    mains.late = (app: App) => {
      app.style(".a { color: red }");
      later = () => {
        app.style(".b { color: blue }");
        app.onStop(() => stopped.push("late"));
      };
    };
    await run(mod("late"));
    expect(styles()).toEqual(["late: .a { color: red }"]);
    sync(mod("late", "a", { on: false }));
    expect(styles()).toEqual([]);
    later();
    expect(styles()).toEqual([]);
    expect(stopped).toEqual(["late"]);
  });

  test("keeps mods' styles in mods.json's order, whichever loads first, and as it changes", async () => {
    const gate = Promise.withResolvers<void>();
    mains.base = async (app: App) => {
      await gate.promise;
      app.style("red");
    };
    mains.over = (app: App) => app.style("blue");
    sync(mod("base"), mod("over"));
    await soon(() => expect(styles()).toEqual(["over: blue"]));
    gate.resolve();
    await settled();
    expect(styles()).toEqual(["base: red", "over: blue"]);
    sync(mod("over"), mod("base"));
    expect(styles()).toEqual(["over: blue", "base: red"]);
  });
});

describe("a mod's store and server.js", () => {
  const STORE = "/api/local/mods/counter/store";

  /** The app `name`'s setup gets once it runs. */
  function appOf(name: string): Promise<App> {
    const got = Promise.withResolvers<App>();
    mains[name] = got.resolve;
    return got.promise;
  }

  /** The stores' streams this page opened, and what says counter's value on the last of them. */
  function live() {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    routes["GET /api/local/mods/live"] = () =>
      new Response(new ReadableStream({ start: (controller) => void streams.push(controller) }));
    const say = (value: unknown) =>
      streams
        .at(-1)
        ?.enqueue(new TextEncoder().encode(`${JSON.stringify({ name: "counter", value })}\n`));
    return { streams, say };
  }

  test("reads, sets and follows its store, and calls its server.js's actions", async () => {
    const { streams, say } = live();
    const stored: unknown[] = [];
    const added: unknown[] = [];
    routes[`GET ${STORE}`] = () => Response.json({ value: { count: 1 } });
    routes[`PUT ${STORE}`] = (value) => {
      stored.push(value);
      return Response.json({ value });
    };
    routes["POST /api/local/mods/counter/actions/add"] = (input) => {
      added.push(input);
      return Response.json({ value: 5 });
    };
    routes["POST /api/local/mods/counter/actions/fail"] = () =>
      Response.json(
        { error: { code: "mod-action-failed", message: "Error: can't do that" } },
        { status: 422 },
      );
    const running = appOf("counter");
    sync(mod("counter"));
    const app = await running;

    expect(app.store.get()).toBeUndefined();
    expect(await app.store.load()).toEqual({ count: 1 });
    expect(app.store.get()).toEqual({ count: 1 });

    const heard: unknown[] = [];
    app.store.subscribe((value) => heard.push(value));
    await soon(() => expect(streams).toHaveLength(1));
    say({ count: 1 });
    say({ count: 2 });
    await soon(() => expect(heard).toEqual([{ count: 2 }]));

    await app.store.set({ count: 3 });
    expect(stored).toEqual([{ count: 3 }]);
    expect(app.store.get()).toEqual({ count: 3 });
    expect(heard).toEqual([{ count: 2 }, { count: 3 }]);

    expect(await app.call("add", { by: 2 })).toBe(5);
    expect(added).toEqual([{ by: 2 }]);
    await expect(app.call("fail")).rejects.toThrow("Error: can't do that");

    // The mod stopped, its listener goes with it, and with no mod listening the stream closes.
    sync();
    await soon(() => expect(() => say({ count: 4 })).toThrow());
    expect(heard).toEqual([{ count: 2 }, { count: 3 }]);
  });

  test("two sets at once leave the later one's value, whichever answer comes first", async () => {
    const answers: (() => void)[] = [];
    routes[`PUT ${STORE}`] = (value) =>
      new Promise((resolve) => answers.push(() => resolve(Response.json({ value }))));
    const running = appOf("counter");
    sync(mod("counter"));
    const { store } = await running;
    const first = store.set({ count: 1 });
    const second = store.set({ count: 2 });
    await soon(() => expect(answers).toHaveLength(2));
    answers[0]?.();
    answers[1]?.();
    await Promise.all([first, second]);
    expect(store.get()).toEqual({ count: 2 });
    // The later set's answer first, then the earlier one's, which is older.
    const third = store.set({ count: 3 });
    const fourth = store.set({ count: 4 });
    await soon(() => expect(answers).toHaveLength(4));
    answers[3]?.();
    await fourth;
    answers[2]?.();
    await third;
    expect(store.get()).toEqual({ count: 4 });
  });

  test("two mods' loads at once each keep their own answer", async () => {
    const [toA, toB] = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
    routes["GET /api/local/mods/a/store"] = () => toA.promise;
    routes["GET /api/local/mods/b/store"] = () => toB.promise;
    const [a, b] = [appOf("a"), appOf("b")];
    sync(mod("a"), mod("b"));
    const loadingA = (await a).store.load();
    const loadingB = (await b).store.load();
    toB.resolve(Response.json({ value: "b's" }));
    expect(await loadingB).toBe("b's");
    toA.resolve(Response.json({ value: "a's" }));
    expect(await loadingA).toBe("a's");
  });

  test("drops an answer older than a value it heard, and follows another host's stores after a switch", async () => {
    const { streams, say } = live();
    const answer = Promise.withResolvers<Response>();
    routes[`GET ${STORE}`] = () => answer.promise;
    const running = appOf("counter");
    sync(mod("counter"));
    const { store } = await running;
    const heard: unknown[] = [];
    store.subscribe((value) => heard.push(value));
    await soon(() => expect(streams).toHaveLength(1));
    const loading = store.load();
    say({ count: 2 });
    await soon(() => expect(heard).toEqual([{ count: 2 }]));
    // The load was asked before the stream said 2: its 1 is older.
    answer.resolve(Response.json({ value: { count: 1 } }));
    expect(await loading).toEqual({ count: 2 });
    expect(store.get()).toEqual({ count: 2 });

    bumpHostMutationEpoch();
    expect(store.get()).toBeUndefined();
    expect(heard).toEqual([{ count: 2 }, undefined]);
    await soon(() => expect(streams).toHaveLength(2));
    say({ count: 9 });
    await soon(() => expect(store.get()).toEqual({ count: 9 }));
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
