// What a mod's child runs before its server.js: plain JS, handed to the runtime with
// `--input-type=module -e`, so no bundle needs a file of its own for it. It sets the mod up with
// `mod`, the API eidolon.d.ts's EidolonMod describes, and talks to the local server over Node's
// IPC channel, closing with it. Its arguments: server.js's file URL, the mod's name, the version.
//
// Messages from the server: {t: "init", store, seq}, {t: "store", value, seq} for a set this
// process didn't make, {t: "ack", seq} for one it did, {t: "ask", id, kind: "context" | "tool" |
// "action", name?, input?, turn?}, and {t: "result", id, ok, value | error} for a call it made.
// To it: {t: "ready", ...declared}, {t: "declare", ...declared}, {t: "store", value, base},
// {t: "reply", id, ok, value | error}, {t: "call", id, name: "followUps.schedule" |
// "followUps.cancel" | "followUps.pending", args}, {t: "log", level, text},
// {t: "fail", message, setup}.

import {
  MAX_MOD_ERROR_CHARS,
  MAX_MOD_STORE_BYTES,
  MAX_MOD_TOOL_NAME_CHARS,
  MOD_ACTION_NAME,
  MOD_TOOL_NAME,
} from "@eidolon/config/ui-mods";

/**
 * The bootstrap's source, with @eidolon/config/ui-mods' limits written in, so the child refuses
 * what the server would, saying why. Nothing else in it is interpolated.
 */
export const MOD_CHILD_SOURCE = String.raw`
const [, url, name, version] = process.argv;
const MAX_STORE_BYTES = ${MAX_MOD_STORE_BYTES};
const MAX_TEXT = ${MAX_MOD_ERROR_CHARS};
const MAX_TOOL_NAME = ${MAX_MOD_TOOL_NAME_CHARS};
const TOOL = ${MOD_TOOL_NAME};
const ACTION = ${MOD_ACTION_NAME};
const { format } = await import("node:util");

function send(message, then) {
  if (!process.connected) return;
  try {
    process.send(message, then);
  } catch {
    // The channel closed under it: the server stopped, and this process with it.
  }
}
process.on("disconnect", () => process.exit(0));

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// An error as server.error keeps it: its name and message, then the top of its stack, the mod's
// own frames when it has some, with server.js for the file's long URL.
function describe(error) {
  if (!(error instanceof Error)) return String(error).slice(0, MAX_TEXT);
  const head = error.name + ": " + error.message;
  const frames = String(error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line));
  const own = frames.filter((line) => line.includes(url));
  const stack = (own.length > 0 ? own : frames)
    .slice(0, 6)
    .map((line) => line.split(url).join("server.js"))
    .join("\n");
  return (stack ? head + "\n" + stack : head).slice(0, MAX_TEXT);
}

let ready = false;
function fail(error) {
  send({ t: "fail", message: describe(error), setup: !ready }, () => process.exit(1));
}
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

for (const [method, level] of [
  ["log", "info"],
  ["info", "info"],
  ["debug", "info"],
  ["warn", "warn"],
  ["error", "error"],
]) {
  console[method] = (...values) =>
    send({ t: "log", level, text: format(...values).slice(0, MAX_TEXT) });
}

function asJson(value, what) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw new TypeError(what + " isn't JSON: " + error.message);
  }
  if (text === undefined) throw new TypeError(what + " isn't JSON");
  return text;
}

let store;
let seq = 0;
let provide = null;
const tools = new Map();
const actions = new Map();
const listeners = new Set();
let declaring = false;

const declared = () => ({
  context: provide !== null,
  tools: [...tools.values()].map((tool) => tool.spec),
  actions: [...actions.keys()],
});

// Registrations after setup reach the server once the code that made them is done.
function declare() {
  if (!ready || declaring) return;
  declaring = true;
  queueMicrotask(() => {
    declaring = false;
    send({ t: "declare", ...declared() });
  });
}

let calls = 0;
const calling = new Map();

// What the server does for the mod, answered by a result; the channel closing ends this process.
function call(what, args) {
  return new Promise((resolve, reject) => {
    const json = JSON.parse(asJson(args, what + "'s arguments"));
    const id = ++calls;
    calling.set(id, { resolve, reject });
    send({ t: "call", id, name: what, args: json });
  });
}

const mod = Object.freeze({
  name,
  version,
  store: Object.freeze({
    get: () => structuredClone(store),
    set(value) {
      const text = asJson(value, "store.set's value");
      if (Buffer.byteLength(text) > MAX_STORE_BYTES) {
        throw new RangeError("store.set's value is over 1 MiB of JSON");
      }
      store = JSON.parse(text);
      send({ t: "store", value: store, base: seq });
    },
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("store.subscribe takes a function");
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  }),
  context(fn) {
    if (typeof fn !== "function") throw new TypeError("context takes a function");
    provide = fn;
    declare();
  },
  tool(spec, run) {
    if (!isObject(spec)) throw new TypeError("tool takes {name, description, parameters} first");
    const { name: tool, description, parameters } = spec;
    if (typeof tool !== "string" || tool.length > MAX_TOOL_NAME || !TOOL.test(tool)) {
      throw new TypeError(
        "a tool's name is lowercase letters, digits and single underscores, a letter first, " +
          "at most " + MAX_TOOL_NAME + ", not " + JSON.stringify(tool),
      );
    }
    if (typeof description !== "string" || description.trim() === "") {
      throw new TypeError("tool " + tool + "'s description is text");
    }
    const schema = parameters ?? { type: "object", properties: {} };
    if (
      !isObject(schema) ||
      schema.type !== "object" ||
      (schema.properties !== undefined && !isObject(schema.properties)) ||
      (schema.required !== undefined &&
        !(Array.isArray(schema.required) && schema.required.every((each) => typeof each === "string")))
    ) {
      throw new TypeError(
        "tool " + tool + "'s parameters is a JSON Schema object: {type: \"object\", properties, required}",
      );
    }
    if (typeof run !== "function") throw new TypeError("tool " + tool + " takes a function to run");
    const shape = JSON.parse(
      asJson({ properties: schema.properties ?? {}, required: schema.required ?? [] }, "tool " + tool + "'s parameters"),
    );
    tools.set(tool, { spec: { name: tool, description, ...shape }, run });
    declare();
  },
  action(action, run) {
    if (typeof action !== "string" || !ACTION.test(action)) {
      throw new TypeError(
        "an action's name is letters, digits, hyphens and underscores, a letter first, at most " +
          "40, not " + JSON.stringify(action),
      );
    }
    if (typeof run !== "function") throw new TypeError("action " + action + " takes a function");
    actions.set(action, run);
    declare();
  },
  followUps: Object.freeze({
    schedule: (plan) => call("followUps.schedule", [plan]),
    cancel: (chat, id) => call("followUps.cancel", [chat, id]),
    pending: (chat) => call("followUps.pending", [chat]),
  }),
  log: (...values) => console.log(...values),
});

async function answer(id, work) {
  try {
    const value = await work();
    const text = value === undefined ? "null" : asJson(value, "the answer");
    send({ t: "reply", id, ok: true, value: JSON.parse(text) });
  } catch (error) {
    send({ t: "reply", id, ok: false, error: describe(error) });
  }
}

function ask(message) {
  const { id, kind } = message;
  if (kind === "context") {
    return answer(id, async () => {
      if (provide === null) return null;
      const text = await provide(message.turn);
      return text === undefined || text === null ? null : String(text);
    });
  }
  const found = kind === "tool" ? tools.get(message.name) : actions.get(message.name);
  return answer(id, async () => {
    if (found === undefined) throw new Error("server.js has no " + kind + " " + message.name);
    return kind === "tool" ? found.run(message.input ?? {}, message.turn) : found(message.input);
  });
}

async function start() {
  try {
    const module = await import(url);
    if (typeof module.default !== "function") {
      throw new TypeError(
        "server.js's default export isn't a function: export default function setup(mod) { … }",
      );
    }
    await module.default(mod);
  } catch (error) {
    fail(error);
    return;
  }
  ready = true;
  send({ t: "ready", ...declared() });
}

process.on("message", (message) => {
  if (!isObject(message)) return;
  if (message.t === "init" && seq === 0 && message.seq > 0) {
    seq = message.seq;
    store = message.store ?? undefined;
    void start();
  } else if (message.t === "store" && message.seq > seq) {
    seq = message.seq;
    store = message.value ?? undefined;
    // A listener's throw, or an async one's rejection, is the mod's to hear, not a crash.
    const threw = (error) => console.error("A store listener threw:", describe(error));
    for (const listener of [...listeners]) {
      try {
        const result = listener(structuredClone(store));
        if (typeof result?.then === "function") result.then(undefined, threw);
      } catch (error) {
        threw(error);
      }
    }
  } else if (message.t === "ack" && message.seq > seq) {
    seq = message.seq;
  } else if (message.t === "ask") {
    void ask(message);
  } else if (message.t === "result") {
    const waiting = calling.get(message.id);
    if (waiting === undefined) return;
    calling.delete(message.id);
    if (message.ok === true) waiting.resolve(message.value ?? null);
    else waiting.reject(new Error(typeof message.error === "string" ? message.error : "it failed"));
  }
});
`;
