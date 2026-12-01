// The mods' server halves: each mod's server.js in a child of its own, jsRuntime() under Node's
// permission model, reading its own folder alone, with none of the app's environment. Each gives
// her the text and tools it registers, plans her follow-ups through what the server hands it, and
// keeps its mod's store, which the mod's pages follow; what goes wrong with one lands in its
// server.error.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  errorText,
  isPlainObject,
  jsRuntime,
  logger,
  type Subprocess,
  spawnProcess,
} from "@eidolon/config";
import {
  isModActionName,
  isModName,
  isModToolName,
  MAX_MOD_STORE_BYTES,
  MOD_SERVER,
  MOD_SERVER_ERROR,
  MOD_STORE,
  type ModListed,
  modErrorAbout,
  modErrorText,
  modNames,
  modsDir,
  modToolName,
} from "@eidolon/config/ui-mods";
import type { LlmTool } from "@eidolon/engine";
import { canonicalPath, terminate } from "@eidolon/ingest";
import { clip } from "@eidolon/retrieval";
import type { ModStoreLine, UiModServer } from "../api.ts";
import { STARTED_ENV } from "../environ.ts";
import { writeDataFile } from "../write.ts";
import { MOD_CHILD_SOURCE } from "./child.ts";

/** How long a server.js may take to set up before it counts as failed. */
const SETUP_MS = 10_000;
/** How long her turn waits for a mod's text. */
const CONTEXT_MS = 1_500;
/** How long her reply on a call waits for it, which the caller hears as silence. */
export const CALL_CONTEXT_MS = 400;
/** How long a tool of hers or a page's action waits for a mod's answer. */
export const ANSWER_MS = 10_000;
/** A mod's text in her turn, at most. */
const MAX_CONTEXT_CHARS = 2_000;
/** A crash starts it again after 1 s, then 2 s; the third within this window leaves it failed. */
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES = 3;
const RESTART_MS = 1_000;
/** A stop that SIGTERM doesn't end in this long ends with SIGKILL. */
const KILL_MS = 2_000;
/** A store's writes, gathered: a mod that sets it every second writes it once a second at most. */
const SAVE_MS = 250;
/** Log lines a mod may write a minute before the rest are dropped. */
const MAX_LOG_LINES = 120;
/** What stderr's tail keeps for server.error when a child exits without saying why. */
const STDERR_TAIL_CHARS = 1_000;
/** How long an exit waits for the rest of the child's stderr. */
const STDERR_DRAIN_MS = 500;
const MAX_TOOL_DESCRIPTION_CHARS = 2_000;
const MAX_TOOLS = 32;
const MAX_ACTIONS = 64;

/** What a server.js registered: whether it gives her text, its tools, its actions. */
interface Declared {
  readonly context: boolean;
  readonly tools: readonly ModToolSpec[];
  readonly actions: readonly string[];
}

const NOTHING: Declared = { context: false, tools: [], actions: [] };

/** A tool as a server.js registered it, its schema as the providers take it. */
export type ModToolSpec = LlmTool["schema"];

/** The turn a mod is asked for, as eidolon.d.ts's ModTurn. */
export interface ModTurn {
  readonly persona: { readonly id: string; readonly name: string };
  readonly chat: { readonly id: string };
  readonly timeZone: string;
}

/** A tool she is offered: whose, its own name, and the name she calls it by. */
export interface OfferedModTool {
  readonly mod: string;
  readonly name: string;
  readonly spec: ModToolSpec;
}

export type ModServerErrorCode =
  | "unknown-mod"
  | "unknown-mod-action"
  | "mod-not-running"
  | "mod-action-failed";

export class ModServerError extends Error {
  override readonly name = "ModServerError";
  readonly code: ModServerErrorCode;

  constructor(code: ModServerErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** One run of a mod's server.js, from its start until it stops or fails. */
interface Run {
  readonly name: string;
  readonly hash: string;
  child: Subprocess | null;
  state: "starting" | "running" | "failed";
  declared: Declared;
  readonly pending: Map<number, Pending>;
  /** When it crashed, within the window that counts them. */
  crashes: number[];
  /** What it said went wrong last, and whether that was as it set up. */
  failure: { readonly message: string; readonly setup: boolean } | null;
  stderr: string;
  restart: ReturnType<typeof setTimeout> | null;
  setupTimer: ReturnType<typeof setTimeout> | null;
  /** The last text it gave her; null for none yet. */
  context: string | null;
  logs: { windowStart: number; lines: number; dropped: boolean };
}

/** A mod's store as the server keeps it: its value, and the changes it has been through. */
interface Store {
  value: unknown;
  /** Bumped at each change, which the child's sets name as what they knew. */
  seq: number;
  /** The last change its child didn't make. */
  foreign: number;
}

/**
 * What a server.js's `mod` calls of the app, `followUps.schedule` say, does for the mod named with
 * the arguments it gave: what it throws, the mod reads.
 */
export type ModCall = (mod: string, args: readonly unknown[]) => Promise<unknown>;

export interface ModServersOptions {
  /** The ui folder. */
  readonly dir: string;
  /** The app's version, as `mod.version`. */
  readonly version: string;
  /** Called after what status() says changes: once for the changes one call makes. */
  readonly onChange?: () => void;
  /** The first restart's wait, doubled at each crash after it. Default 1 s. */
  readonly restartMs?: number;
  /** By the name a child sends; without it, each call fails. */
  readonly calls?: ReadonlyMap<string, ModCall>;
}

/**
 * The environment a child gets: the runtime's own, and of the one this process started with, what
 * time and text need, no keys.
 */
function childEnv(runtime: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = { ...runtime };
  // Windows' sockets and DNS need SystemRoot.
  for (const key of ["TZ", "LANG", "LC_ALL", "SystemRoot", "SYSTEMROOT", "WINDIR"]) {
    const value = STARTED_ENV[key];
    if (value !== undefined && value !== "") env[key] = value;
  }
  return env;
}

function validDeclared(message: Readonly<Record<string, unknown>>): Declared | null {
  const { context, tools, actions } = message;
  if (typeof context !== "boolean" || !Array.isArray(tools) || !Array.isArray(actions)) return null;
  if (tools.length > MAX_TOOLS || actions.length > MAX_ACTIONS) return null;
  const specs: ModToolSpec[] = [];
  for (const tool of tools) {
    if (
      !isPlainObject(tool) ||
      typeof tool.name !== "string" ||
      !isModToolName(tool.name) ||
      typeof tool.description !== "string" ||
      !isPlainObject(tool.properties) ||
      !Array.isArray(tool.required) ||
      !tool.required.every((each) => typeof each === "string")
    ) {
      return null;
    }
    specs.push({
      name: tool.name,
      description: tool.description.slice(0, MAX_TOOL_DESCRIPTION_CHARS),
      properties: tool.properties,
      required: tool.required as string[],
    });
  }
  if (!actions.every((each) => typeof each === "string" && isModActionName(each))) return null;
  return { context, tools: specs, actions: actions as string[] };
}

/** `text` as her turn takes it: trimmed, and cut at MAX_CONTEXT_CHARS. */
function contextText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : clip(text, MAX_CONTEXT_CHARS);
}

export class ModServers {
  readonly #dir: string;
  readonly #version: string;
  readonly #onChange: () => void;
  readonly #restartMs: number;
  readonly #calls: ReadonlyMap<string, ModCall>;
  readonly #runs = new Map<string, Run>();
  /** The mods sync() last ran, in mods.json's order. */
  #order: readonly string[] = [];
  readonly #stores = new Map<string, Store>();
  readonly #saves = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #listeners = new Set<(line: ModStoreLine) => void>();
  #ids = 0;
  #stopped = false;
  #changing = false;

  constructor(options: ModServersOptions) {
    this.#dir = options.dir;
    this.#version = options.version;
    this.#onChange = options.onChange ?? (() => {});
    this.#restartMs = options.restartMs ?? RESTART_MS;
    this.#calls = options.calls ?? new Map();
  }

  /**
   * Runs the server.js of each mod `mods` turns on that has one it can run, as it stands, and stops
   * the rest: one saved again stops, then starts anew. One that failed stays failed until it is
   * saved again or turned off.
   */
  sync(mods: readonly ModListed[]): void {
    if (this.#stopped) return;
    // A folder that went takes its store along: a mod added again under its name starts anew.
    for (const name of [...this.#stores.keys()]) {
      if (this.#exists(name)) continue;
      this.#stores.delete(name);
      clearTimeout(this.#saves.get(name));
      this.#saves.delete(name);
    }
    const wanted = mods.filter(
      (mod) => mod.on && mod.server !== null && mod.server.hash !== null && isModName(mod.name),
    );
    this.#order = wanted.map((mod) => mod.name);
    let changed = false;
    for (const [name, run] of [...this.#runs]) {
      const now = wanted.find((mod) => mod.name === name);
      if (now?.server?.hash !== run.hash) {
        this.#stop(run);
        this.#runs.delete(name);
        changed = true;
      }
    }
    for (const mod of wanted) {
      if (this.#runs.has(mod.name)) continue;
      this.#start(mod.name, mod.server?.hash as string);
      changed = true;
    }
    if (changed) this.#changed();
  }

  /** How `name`'s server.js runs now: as Settings shows it. */
  status(name: string): Pick<UiModServer, "state" | "tools" | "context"> {
    const run = this.#runs.get(name);
    if (run === undefined) return { state: "off", tools: [], context: null };
    return {
      state: run.state,
      tools:
        run.state === "running"
          ? run.declared.tools.map((tool) => modToolName(name, tool.name))
          : [],
      context: run.context,
    };
  }

  /** Stops every child, and saves every store with a write pending. */
  async stop(): Promise<void> {
    this.#stopped = true;
    const exits: Promise<number>[] = [];
    for (const run of this.#runs.values()) {
      const child = run.child;
      this.#stop(run);
      if (child !== null) exits.push(child.exited);
    }
    this.#runs.clear();
    for (const [name, timer] of [...this.#saves]) {
      clearTimeout(timer);
      this.#save(name);
    }
    await Promise.all(exits);
  }

  /**
   * Each running mod's text for `turn`, in mods.json's order, from those that answer within `ms`
   * with some: a mod that fails or is slow is left out, said in the log.
   */
  async context(
    turn: ModTurn,
    signal: AbortSignal,
    ms: number = CONTEXT_MS,
  ): Promise<{ readonly name: string; readonly text: string }[]> {
    const asked = this.#order.flatMap((name) => {
      const run = this.#runs.get(name);
      return run !== undefined && run.state === "running" && run.declared.context ? [run] : [];
    });
    let changed = false;
    try {
      const answers = await Promise.all(
        asked.map(async (run) => {
          try {
            const text = contextText(await this.#ask(run, { kind: "context", turn }, ms, signal));
            if (text !== run.context) {
              run.context = text;
              changed = true;
            }
            return text === null ? [] : [{ name: run.name, text }];
          } catch (error) {
            if (signal.aborted) throw signal.reason;
            logger.warning(`[mod ${run.name}] Gave her no text: ${errorText(error)}`);
            return [];
          }
        }),
      );
      return answers.flat();
    } finally {
      if (changed) this.#changed();
    }
  }

  /** The tools the running mods give her, in mods.json's order, each name once. */
  tools(): OfferedModTool[] {
    const offered: OfferedModTool[] = [];
    const names = new Set<string>();
    for (const name of this.#order) {
      const run = this.#runs.get(name);
      if (run === undefined || run.state !== "running") continue;
      for (const spec of run.declared.tools) {
        const full = modToolName(name, spec.name);
        if (names.has(full)) continue;
        names.add(full);
        offered.push({ mod: name, name: full, spec });
      }
    }
    return offered;
  }

  /** Runs `mod`'s tool `tool` for her, resolving to what it answered; rejects as it fails. */
  runTool(
    mod: string,
    tool: string,
    input: unknown,
    turn: ModTurn,
    signal: AbortSignal,
  ): Promise<unknown> {
    const run = this.#runs.get(mod);
    if (run === undefined || run.state !== "running") {
      return Promise.reject(
        new ModServerError("mod-not-running", `${mod}'s server.js isn't running`),
      );
    }
    return this.#ask(run, { kind: "tool", name: tool, input, turn }, ANSWER_MS, signal);
  }

  /** Runs `mod`'s action `action` for one of its pages. */
  async action(mod: string, action: string, input: unknown): Promise<unknown> {
    if (!this.#exists(mod)) throw new ModServerError("unknown-mod", "There is no such mod");
    const run = this.#runs.get(mod);
    if (run === undefined || run.state !== "running") {
      throw new ModServerError("mod-not-running", `${mod}'s server.js isn't running`);
    }
    if (!run.declared.actions.includes(action)) {
      throw new ModServerError("unknown-mod-action", `${mod}'s server.js has no action ${action}`);
    }
    try {
      return await this.#ask(run, { kind: "action", name: action, input }, ANSWER_MS);
    } catch (error) {
      if (error instanceof ModServerError) throw error;
      throw new ModServerError("mod-action-failed", errorText(error));
    }
  }

  /** `name`'s store; throws unknown-mod without its folder. */
  store(name: string): unknown {
    if (!this.#exists(name)) throw new ModServerError("unknown-mod", "There is no such mod");
    return this.#store(name).value;
  }

  /**
   * Sets `name`'s store for one of its pages, which its server.js hears; throws unknown-mod
   * without its folder, and a RangeError over the limit.
   */
  setStore(name: string, value: unknown): unknown {
    if (!this.#exists(name)) throw new ModServerError("unknown-mod", "There is no such mod");
    const store = this.#set(name, value);
    store.foreign = store.seq;
    const run = this.#runs.get(name);
    run?.child?.send({ t: "store", value: store.value, seq: store.seq });
    return store.value;
  }

  /** Each mod's store as it stands, a line each, then each change, until the page goes. */
  live(): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let listener: ((line: ModStoreLine) => void) | undefined;
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (line: ModStoreLine): void => {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        };
        // Every one, none included: a page that heard a value before it connected again drops it.
        for (const name of modNames(this.#dir)) send({ name, value: this.#store(name).value });
        listener = send;
        this.#listeners.add(send);
      },
      cancel: () => {
        if (listener !== undefined) this.#listeners.delete(listener);
      },
    });
  }

  /** onChange, after the running code: a folder's refresh() that syncs publishes once, whole. */
  #changed(): void {
    if (this.#changing) return;
    this.#changing = true;
    queueMicrotask(() => {
      this.#changing = false;
      this.#onChange();
    });
  }

  #exists(name: string): boolean {
    return isModName(name) && existsSync(join(modsDir(this.#dir), name));
  }

  #store(name: string): Store {
    let store = this.#stores.get(name);
    if (store !== undefined) return store;
    let value: unknown = null;
    const path = join(modsDir(this.#dir), name, MOD_STORE);
    try {
      value = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") {
        logger.warning(
          `[mod ${name}] Couldn't read ${path}, so its store starts empty: ${errorText(error)}`,
        );
      }
    }
    store = { value, seq: 1, foreign: 1 };
    this.#stores.set(name, store);
    return store;
  }

  /** Sets `name`'s store to `value`, saved soon and told to every page. */
  #set(name: string, value: unknown): Store {
    const text = JSON.stringify(value ?? null);
    if (Buffer.byteLength(text) > MAX_MOD_STORE_BYTES) {
      throw new RangeError(`${name}'s store is over 1 MiB of JSON`);
    }
    const store = this.#store(name);
    store.value = JSON.parse(text);
    store.seq++;
    if (!this.#saves.has(name)) {
      this.#saves.set(
        name,
        setTimeout(() => {
          this.#saves.delete(name);
          this.#save(name);
        }, SAVE_MS),
      );
    }
    const line: ModStoreLine = { name, value: store.value };
    for (const listener of [...this.#listeners]) listener(line);
    return store;
  }

  #save(name: string): void {
    const store = this.#stores.get(name);
    if (store === undefined || !this.#exists(name)) return;
    try {
      writeDataFile(join(modsDir(this.#dir), name, MOD_STORE), `${JSON.stringify(store.value)}\n`);
    } catch (error) {
      logger.warning(`[mod ${name}] Couldn't save its store: ${errorText(error)}`);
    }
  }

  #start(name: string, hash: string): void {
    const run: Run = {
      name,
      hash,
      child: null,
      state: "starting",
      declared: NOTHING,
      pending: new Map(),
      crashes: [],
      failure: null,
      stderr: "",
      restart: null,
      setupTimer: null,
      context: null,
      logs: { windowStart: 0, lines: 0, dropped: false },
    };
    this.#runs.set(name, run);
    this.#spawn(run);
  }

  #spawn(run: Run): void {
    // Through its links: the ES loader resolves a module's path one part at a time, and a link on
    // the way, as macOS's /var is to /private/var, is a read the permission model refuses.
    const folder = canonicalPath(join(modsDir(this.#dir), run.name));
    const runtime = jsRuntime();
    run.state = "starting";
    run.declared = NOTHING;
    run.failure = null;
    run.stderr = "";
    let child: Subprocess;
    try {
      child = spawnProcess(
        [
          runtime.command,
          ...runtime.args,
          "--permission",
          `--allow-fs-read=${folder}`,
          "--max-old-space-size=128",
          "--input-type=module",
          "-e",
          MOD_CHILD_SOURCE,
          pathToFileURL(join(folder, MOD_SERVER)).href,
          run.name,
          this.#version,
        ],
        {
          env: childEnv(runtime.env),
          stdin: "ignore",
          stdout: "ignore",
          stderr: "pipe",
          ipc: (message) => this.#message(run, child, message),
        },
      );
    } catch (error) {
      this.#failed(run, `server.js couldn't start: ${errorText(error)}`);
      return;
    }
    run.child = child;
    const drained = this.#readStderr(run, child);
    const store = this.#store(run.name);
    child.send({ t: "init", store: store.value, seq: store.seq });
    run.setupTimer = setTimeout(() => {
      run.setupTimer = null;
      if (run.child !== child || run.state !== "starting") return;
      run.failure = {
        message: `server.js didn't finish setting up in ${SETUP_MS / 1000} s`,
        setup: true,
      };
      void terminate(child, KILL_MS);
    }, SETUP_MS);
    void child.exited.then(async (code) => {
      // What it wrote as it died can still be in the pipe after its exit.
      await Promise.race([drained, delay(STDERR_DRAIN_MS, undefined, { ref: false })]);
      this.#exited(run, child, code);
    });
  }

  async #readStderr(run: Run, child: Subprocess): Promise<void> {
    if (child.stderr === null) return;
    const decoder = new TextDecoder();
    let partial = "";
    try {
      for await (const chunk of child.stderr) {
        const text = decoder.decode(chunk, { stream: true });
        run.stderr = (run.stderr + text).slice(-STDERR_TAIL_CHARS);
        const lines = (partial + text).split("\n");
        partial = lines.pop() ?? "";
        // A child that writes no newline gets its text logged as it comes, never held.
        if (partial.length > STDERR_TAIL_CHARS) {
          lines.push(partial);
          partial = "";
        }
        for (const line of lines) if (line.trim() !== "") this.#log(run, "warn", line);
      }
    } catch {
      // The child is gone; what it wrote is in the tail.
    }
  }

  #message(run: Run, child: Subprocess, message: unknown): void {
    if (run.child !== child || !isPlainObject(message)) return;
    switch (message.t) {
      case "ready":
      case "declare": {
        const declared = validDeclared(message);
        if (declared === null) {
          run.failure = {
            message: "server.js registered something Eidolon can't take",
            setup: true,
          };
          void terminate(child, KILL_MS);
          return;
        }
        run.declared = declared;
        if (message.t === "ready" && run.state === "starting") {
          run.state = "running";
          if (run.setupTimer !== null) clearTimeout(run.setupTimer);
          run.setupTimer = null;
          this.#clearError(run);
        }
        this.#changed();
        return;
      }
      case "store": {
        const base = typeof message.base === "number" ? message.base : 0;
        const current = this.#store(run.name);
        // A page set it since this child last heard: the child wrote over a value that is gone,
        // so the page's stands, and the child takes it as its subscribers hear it.
        if (base < current.foreign) {
          child.send({ t: "store", value: current.value, seq: current.seq });
          return;
        }
        let store: Store;
        try {
          store = this.#set(run.name, message.value);
        } catch (error) {
          this.#log(run, "error", `Its store wasn't set: ${errorText(error)}`);
          return;
        }
        child.send({ t: "ack", seq: store.seq });
        return;
      }
      case "reply": {
        const id = message.id;
        if (typeof id !== "number") return;
        const pending = run.pending.get(id);
        if (pending === undefined) return;
        run.pending.delete(id);
        if (message.ok === true) pending.resolve(message.value ?? null);
        else
          pending.reject(
            new Error(typeof message.error === "string" ? message.error : "it failed"),
          );
        return;
      }
      case "call": {
        const { id, name, args } = message;
        if (typeof id !== "number" || typeof name !== "string" || !Array.isArray(args)) return;
        void this.#answer(run, child, id, name, args);
        return;
      }
      case "log": {
        const level =
          message.level === "warn" || message.level === "error" ? message.level : "info";
        if (typeof message.text === "string") this.#log(run, level, message.text);
        return;
      }
      case "fail": {
        if (typeof message.message === "string") {
          run.failure = { message: message.message, setup: message.setup === true };
        }
        return;
      }
    }
  }

  #log(run: Run, level: "info" | "warn" | "error", text: string): void {
    const now = Date.now();
    const logs = run.logs;
    if (now - logs.windowStart > 60_000) {
      logs.windowStart = now;
      logs.lines = 0;
      logs.dropped = false;
    }
    if (++logs.lines > MAX_LOG_LINES) {
      if (!logs.dropped) {
        logs.dropped = true;
        logger.warning(
          `[mod ${run.name}] Logs too much: its lines are dropped for the rest of the minute`,
        );
      }
      return;
    }
    const line = `[mod ${run.name}] ${text}`;
    if (level === "error") logger.error(line);
    else if (level === "warn") logger.warning(line);
    else logger.info(line);
  }

  /** Answers a call `run`'s child made of the app, as `{t: "result", id, ok, value | error}`. */
  async #answer(
    run: Run,
    child: Subprocess,
    id: number,
    name: string,
    args: readonly unknown[],
  ): Promise<void> {
    let result: Readonly<Record<string, unknown>>;
    try {
      const call = this.#calls.get(name);
      if (call === undefined) throw new Error(`Eidolon has no ${name} for a server.js`);
      result = { t: "result", id, ok: true, value: await call(run.name, args) };
    } catch (error) {
      result = { t: "result", id, ok: false, error: errorText(error) };
    }
    if (run.child === child) child.send(result);
  }

  /** Asks `run`'s child something, which it answers within `ms`, or rejects. */
  #ask(
    run: Run,
    message: Readonly<Record<string, unknown>>,
    ms: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const child = run.child;
    if (child === null || run.state !== "running") {
      return Promise.reject(
        new ModServerError("mod-not-running", `${run.name}'s server.js isn't running`),
      );
    }
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = ++this.#ids;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        run.pending.delete(id);
      };
      const onAbort = () => {
        done();
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error(`server.js didn't answer in ${ms / 1000} s`));
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
      run.pending.set(id, {
        resolve: (value) => {
          done();
          resolve(value);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      child.send({ t: "ask", id, ...message });
    });
  }

  #exited(run: Run, child: Subprocess, code: number): void {
    if (run.child !== child) return;
    run.child = null;
    if (run.setupTimer !== null) clearTimeout(run.setupTimer);
    run.setupTimer = null;
    for (const pending of run.pending.values()) {
      pending.reject(new Error("server.js stopped before it answered"));
    }
    run.pending.clear();
    const said = run.failure?.message;
    const tail = run.stderr.trim();
    const message = said ?? `server.js exited with code ${code}${tail === "" ? "" : `:\n${tail}`}`;
    // A throw as it set up would throw again: it waits for a new server.js.
    if (run.state === "starting" || run.failure?.setup === true) {
      this.#failed(run, message);
      return;
    }
    const now = Date.now();
    run.crashes = [...run.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    this.#writeError(run, message);
    if (run.crashes.length >= MAX_CRASHES) {
      this.#failed(run, message);
      return;
    }
    logger.warning(`[mod ${run.name}] server.js stopped; starting it again: ${message}`);
    run.state = "starting";
    run.restart = setTimeout(
      () => {
        run.restart = null;
        this.#spawn(run);
      },
      this.#restartMs * 2 ** (run.crashes.length - 1),
    );
    this.#changed();
  }

  #failed(run: Run, message: string): void {
    run.state = "failed";
    run.declared = NOTHING;
    logger.warning(`[mod ${run.name}] server.js failed: ${message}`);
    this.#writeError(run, message);
    this.#changed();
  }

  #writeError(run: Run, message: string): void {
    try {
      writeDataFile(
        join(modsDir(this.#dir), run.name, MOD_SERVER_ERROR),
        modErrorText(message, run.hash, MOD_SERVER),
      );
    } catch (error) {
      logger.warning(`[mod ${run.name}] Couldn't write its server.error: ${errorText(error)}`);
    }
  }

  /** A run that set up takes back what an earlier one of this server.js left in server.error. */
  #clearError(run: Run): void {
    const path = join(modsDir(this.#dir), run.name, MOD_SERVER_ERROR);
    try {
      if (!existsSync(path)) return;
      const about = modErrorAbout(MOD_SERVER, run.hash);
      if (readFileSync(path, "utf8").trimEnd().endsWith(about)) rmSync(path, { force: true });
    } catch (error) {
      logger.warning(`[mod ${run.name}] Couldn't clear its server.error: ${errorText(error)}`);
    }
  }

  #stop(run: Run): void {
    if (run.restart !== null) clearTimeout(run.restart);
    if (run.setupTimer !== null) clearTimeout(run.setupTimer);
    run.restart = null;
    run.setupTimer = null;
    for (const pending of run.pending.values()) {
      pending.reject(new ModServerError("mod-not-running", `${run.name}'s server.js stopped`));
    }
    run.pending.clear();
    if (run.child !== null) void terminate(run.child, KILL_MS);
    run.child = null;
  }
}
