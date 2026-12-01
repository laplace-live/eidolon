// The data home's ui/mods as this page runs them: each mod mods.json turns on, its main.js fetched
// with the session's proof and imported from a blob: URL (an import() of the route itself couldn't
// carry the proof), set up with the app's API, and stopped once it is turned off or saved again.
// What mods add, their pages and Home sections, is a store the sidebar and the routes read; what
// goes wrong with one is told to the server, which keeps it in the mod's main.error.

import type { ReactNode } from "react";
import * as React from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { call, send, type UiMod } from "@/lib/api";
import {
  forgetModStores,
  loadModStore,
  modStore,
  setModStore,
  subscribeModStore,
  useModStore,
} from "@/lib/mod-stores";

/** What a mod's part ids, page and section, may be: its path segment. */
const PART_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** A report the server keeps: the message and the top of the stack. */
const MAX_REPORT_CHARS = 4000;

const UI = {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  Separator,
  Textarea,
} as const;

export interface ModPart {
  /** The mod that added it. */
  readonly mod: string;
  /** Its main.js's hash, which a part's error report names. */
  readonly hash: string;
  readonly id: string;
  readonly title: string;
  readonly render: () => ReactNode;
}

export interface ModPage extends ModPart {
  /** One character or emoji for the sidebar; null for the puzzle piece. */
  readonly icon: string | null;
}

export interface ModSection extends ModPart {
  readonly description: string | null;
}

/** What the sidebar, the routes and Settings read. */
export interface ModsView {
  readonly pages: readonly ModPage[];
  readonly sections: readonly ModSection[];
  /** Every mod, as the server last listed them. */
  readonly mods: readonly UiMod[];
  /** Why mods.json doesn't check out now. */
  readonly problem: string | null;
  /** The mods this page is loading. */
  readonly loading: readonly string[];
}

/** What the app hands each mod's setup: ui/mods/eidolon.d.ts's EidolonApp. */
interface ModApp {
  readonly name: string;
  readonly version: string;
  readonly React: typeof React;
  readonly ui: typeof UI;
  page(page: unknown): void;
  section(section: unknown): void;
  style(css: unknown): void;
  toast(message: unknown, options?: { readonly description?: unknown }): void;
  navigate(path: unknown): void;
  api(route: unknown, input?: unknown): Promise<unknown>;
  onStop(cleanup: unknown): void;
  readonly store: {
    get(): unknown;
    load(): Promise<unknown>;
    set(value: unknown): Promise<void>;
    subscribe(listener: unknown): () => void;
  };
  useStore(): unknown;
  call(action: unknown, input?: unknown): Promise<unknown>;
}

/** One mod running in this page: what it added, and what stops it. */
interface Running {
  readonly hash: string;
  readonly pages: ModPage[];
  readonly sections: ModSection[];
  readonly stops: (() => void)[];
}

export interface ModHost {
  /** The app's version, as a mod's `app.version`. */
  readonly version: string;
  /** Goes to a path in the app, as `app.navigate` does. */
  readonly navigate: (path: string) => void;
  /** Says a mod failed in this page: it didn't load, set up, or render. */
  readonly failed: (name: string, message: string) => void;
}

/** One load of a mod's main.js: a mod turned off and on again is loaded anew, at the same hash. */
interface Attempt {
  readonly hash: string;
}

const running = new Map<string, Running>();
/** Each mod's load now, which a load checks it still is as it goes. */
const wanted = new Map<string, Attempt>();
/** Each mod's load that ended, run or failed: a mod wanted by another load is loading. */
const settled = new Map<string, Attempt>();
/** The order mods.json turns them on in, which their pages and sections follow. */
let order: readonly string[] = [];
let listed: readonly UiMod[] = [];
let listProblem: string | null = null;
let view: ModsView = { pages: [], sections: [], mods: [], problem: null, loading: [] };
const listeners = new Set<() => void>();
let host: ModHost = {
  version: "",
  navigate: (path) => window.location.assign(path),
  failed: () => {},
};
/**
 * What this page last told the server about each mod's main.js, so a load says each thing once. A
 * new load forgets it: main.js may be saved back to a version that failed before.
 */
const reported = new Map<string, string>();
/**
 * What syncMods last took, as JSON. The stream sends the same list again at each save of theme.json
 * or layout.json, which changes and renders nothing; a load that couldn't fetch its main.js clears
 * it, so the next list, sent as the stream connects again, loads that mod again.
 */
let synced: string | null = null;

export function subscribeMods(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function modsView(): ModsView {
  return view;
}

function publish(): void {
  const mods = order.flatMap((name) => {
    const mod = running.get(name);
    return mod === undefined ? [] : [mod];
  });
  view = {
    pages: mods.flatMap((mod) => mod.pages),
    sections: mods.flatMap((mod) => mod.sections),
    mods: listed,
    problem: listProblem,
    loading: [...wanted].flatMap(([name, load]) => (settled.get(name) === load ? [] : [name])),
  };
  for (const listener of [...listeners]) listener();
}

/**
 * `error` as main.error keeps it: its name and message, then the top of its stack, the mod's own
 * frames alone when it has some, since the app's minified ones say nothing to whoever fixes it.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, MAX_REPORT_CHARS);
  const head = `${error.name}: ${error.message}`;
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line) || /@/.test(line));
  const own = frames.filter((line) => line.includes("eidolon-mod://"));
  const stack = (own.length > 0 ? own : frames).slice(0, 6).join("\n");
  return (stack ? `${head}\n${stack}` : head).slice(0, MAX_REPORT_CHARS);
}

function runStop(stop: () => void): void {
  try {
    stop();
  } catch (error) {
    console.error("A mod's cleanup failed", error);
  }
}

function stopRunning(mod: Running): void {
  for (const stop of mod.stops.splice(0).reverse()) runStop(stop);
}

/** The mods' style elements in the page, as they stand. */
function modStyles(): HTMLStyleElement[] {
  return [...document.head.querySelectorAll<HTMLStyleElement>("style[data-mod]")];
}

/** Where in mods.json's order `name` is: a mod it doesn't turn on comes before every one. */
function rank(name: string | undefined): number {
  return order.indexOf(name ?? "");
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${what} is text`);
  return value;
}

function partId(value: unknown, what: string): string {
  if (typeof value !== "string" || !PART_ID.test(value)) {
    throw new TypeError(
      `${what}'s id is lowercase letters, digits and hyphens, a letter or digit at each end`,
    );
  }
  return value;
}

function component(value: unknown, what: string): () => ReactNode {
  if (typeof value !== "function") throw new TypeError(`${what}'s render is a function`);
  return value as () => ReactNode;
}

function record(value: unknown, what: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) throw new TypeError(`${what} is an object`);
  return value as Readonly<Record<string, unknown>>;
}

/** The API `name`'s setup gets, adding what it makes to `into`. */
function appFor(name: string, hash: string, into: Running): ModApp {
  const live = () => running.get(name) === into;
  const replace = <Part extends ModPart>(list: Part[], part: Part) => {
    const at = list.findIndex((each) => each.id === part.id);
    if (at === -1) list.push(part);
    else list[at] = part;
    if (live()) publish();
  };
  return {
    name,
    version: host.version,
    React,
    ui: UI,
    page(value) {
      const page = record(value, "A page");
      const icon = page.icon === undefined ? null : text(page.icon, "A page's icon");
      replace(into.pages, {
        mod: name,
        hash,
        id: partId(page.id, "A page"),
        title: text(page.title, "A page's title"),
        icon: icon === null ? null : [...icon].slice(0, 2).join(""),
        render: component(page.render, "A page"),
      });
    },
    section(value) {
      const section = record(value, "A section");
      replace(into.sections, {
        mod: name,
        hash,
        id: partId(section.id, "A section"),
        title: text(section.title, "A section's title"),
        description:
          section.description === undefined
            ? null
            : text(section.description, "A section's description"),
        render: component(section.render, "A section"),
      });
    },
    style(css) {
      if (typeof css !== "string") throw new TypeError("style takes CSS as text");
      // A mod stopped already would leave it behind, with nothing left to take it away.
      if (!live()) return;
      const element = document.createElement("style");
      element.dataset.mod = name;
      element.textContent = css;
      // In mods.json's order, whichever mod loads first: a later mod's styles win over an earlier's.
      const after = modStyles().find((each) => rank(each.dataset.mod) > rank(name));
      document.head.insertBefore(element, after ?? null);
      into.stops.push(() => element.remove());
    },
    toast(message, options) {
      const description = options?.description;
      toast(String(message), description === undefined ? {} : { description: String(description) });
    },
    navigate(path) {
      if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
        throw new TypeError('navigate takes a path in the app, such as "/chats"');
      }
      host.navigate(path);
    },
    async api(route, input) {
      if (typeof route !== "string" || !/^[A-Z]+ \/api\/local\//.test(route)) {
        throw new TypeError('api takes a local route, such as "GET /api/local/status"');
      }
      const response = await send(route, (input ?? {}) as Parameters<typeof send>[1]);
      if (response.status === 204) return null;
      const type = response.headers.get("content-type") ?? "";
      return type.includes("json") ? response.json() : response.text();
    },
    onStop(cleanup) {
      if (typeof cleanup !== "function") throw new TypeError("onStop takes a function");
      // A mod stopped already won't stop again: what it hands over now runs now.
      if (live()) into.stops.push(cleanup as () => void);
      else runStop(cleanup as () => void);
    },
    store: {
      get: () => modStore(name),
      load: () => loadModStore(name),
      set: (value) => setModStore(name, value),
      subscribe(listener) {
        if (typeof listener !== "function") throw new TypeError("store.subscribe takes a function");
        const stop = subscribeModStore(name, listener as (value: unknown) => void);
        // It stops with the mod, which would otherwise leave it listening.
        if (live()) into.stops.push(stop);
        else stop();
        return stop;
      },
    },
    useStore: () => useModStore(name),
    async call(action, input) {
      if (typeof action !== "string" || action === "") {
        throw new TypeError("call takes the name of an action the mod's server.js registered");
      }
      const answer = await call("POST /api/local/mods/:name/actions/:action", {
        params: { name, action },
        body: input === undefined ? {} : { input },
      });
      return answer.value;
    },
  };
}

/**
 * `source` imported as a module from a blob: URL, which the app's policy lets run; the name
 * reads in its stack, where the URL would say nothing.
 */
async function importBlob(name: string, source: string): Promise<unknown> {
  const url = URL.createObjectURL(
    new Blob([source, `\n//# sourceURL=eidolon-mod://${name}/main.js\n`], {
      type: "text/javascript",
    }),
  );
  try {
    return await import(/* @vite-ignore */ url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

let importSource: (name: string, source: string) => Promise<unknown> = importBlob;

/** How a mod's source is imported: a blob: URL, except in tests, which run in Node. */
export function setModImporter(next: (name: string, source: string) => Promise<unknown>): void {
  importSource = next;
}

/** Loads `name`'s main.js at `attempt`'s hash and sets it up, unless it is another load's by then. */
async function load(name: string, attempt: Attempt): Promise<void> {
  const { hash } = attempt;
  const current = () => wanted.get(name) === attempt;
  let source: string;
  try {
    const response = await send("GET /api/local/ui/mods/:name/main.js", {
      params: { name },
      query: { v: hash },
    });
    source = await response.text();
  } catch (error) {
    // Not the mod's doing: the server was out of reach, or main.js went under the request. The next
    // list the stream sends, as it connects again or the folder changes, loads it again.
    console.warn(`The mod ${name} couldn't be fetched`, error);
    if (current()) {
      wanted.delete(name);
      synced = null;
      publish();
    }
    return;
  }
  const into: Running = { hash, pages: [], sections: [], stops: [] };
  try {
    if (!current()) return;
    const module = (await importSource(name, source)) as { readonly default?: unknown } | null;
    if (!current()) return;
    if (typeof module?.default !== "function") {
      throw new TypeError(
        "main.js's default export isn't a function: export default function setup(app) { … }",
      );
    }
    // Running before setup ends: a page it adds as it goes shows at once.
    running.set(name, into);
    const setup = module?.default as (app: ModApp) => unknown;
    const cleanup = await setup(appFor(name, hash, into));
    if (typeof cleanup === "function") into.stops.push(cleanup as () => void);
    if (!current()) {
      if (running.get(name) === into) running.delete(name);
      stopRunning(into);
      return;
    }
    settled.set(name, attempt);
    publish();
  } catch (error) {
    if (running.get(name) === into) running.delete(name);
    stopRunning(into);
    if (!current()) {
      publish();
      return;
    }
    settled.set(name, attempt);
    publish();
    failed(name, hash, error);
  }
}

/**
 * Says `name` failed at `hash`: to the console, then once for each thing to say, to the server,
 * whose main.error keeps it until main.js is saved again, and the viewer.
 */
export function failed(name: string, hash: string, error: unknown): void {
  const message = describeError(error);
  console.error(`The mod ${name} failed`, error);
  const key = `${name}@${hash}`;
  if (reported.get(key) === message) return;
  reported.set(key, message);
  void call("PUT /api/local/ui/mods/:name/error", {
    params: { name },
    body: { hash, message },
  }).catch(() => {
    // A page that can't reach the server shows the error itself; main.error waits for the next.
    reported.delete(key);
  });
  host.failed(name, message);
}

/** Sets what mods get from the app: its version, and how it navigates and says one failed. */
export function setModHost(next: ModHost): void {
  host = next;
}

/**
 * Takes the server's list of mods, with why mods.json doesn't check out, and, unless `run` is off
 * (safe mode), runs those it turns on as their main.js stands and stops the rest: a mod saved
 * again stops, then runs anew.
 */
export function syncMods(mods: readonly UiMod[], problem: string | null, run: boolean): void {
  const key = JSON.stringify([mods, problem, run]);
  if (key === synced) return;
  synced = key;
  listed = mods;
  listProblem = problem;
  const on = run ? mods.filter((mod) => mod.on && mod.hash !== null) : [];
  const before = order;
  order = on.map((mod) => mod.name);
  for (const [name, mod] of [...running]) {
    const now = on.find((each) => each.name === name);
    if (now === undefined || now.hash !== mod.hash) {
      running.delete(name);
      stopRunning(mod);
    }
  }
  for (const name of [...wanted.keys()]) {
    if (!on.some((mod) => mod.name === name)) {
      wanted.delete(name);
      settled.delete(name);
    }
  }
  // Mods reordered while they run: their styles follow, in a sort that keeps each mod's in turn.
  if (running.size > 1 && order.join() !== before.join()) {
    for (const element of modStyles().sort((a, b) => rank(a.dataset.mod) - rank(b.dataset.mod))) {
      document.head.append(element);
    }
  }
  for (const mod of on) {
    const hash = mod.hash as string;
    if (wanted.get(mod.name)?.hash === hash) continue;
    const attempt: Attempt = { hash };
    wanted.set(mod.name, attempt);
    for (const key of [...reported.keys()])
      if (key.startsWith(`${mod.name}@`)) reported.delete(key);
    void load(mod.name, attempt);
  }
  publish();
}

/** Stops every mod: the page's own, as it leaves. */
export function stopMods(): void {
  forgetModStores();
  synced = null;
  wanted.clear();
  settled.clear();
  for (const mod of running.values()) stopRunning(mod);
  running.clear();
  publish();
}
