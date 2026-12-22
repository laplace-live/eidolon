// The local app's mods on this computer: <data home>/ui/mods/<name>/, with main.js, code the app's
// pages run, and server.js, code the local server runs in a child of its own, which gives her text
// and tools; each only while ui/mods.json turns it on, which `eidolon mod` writes and the local
// server lists to the app's pages. A subpath of its own (@eidolon/config/ui-mods), so production
// never loads it.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, rmSync, type Stats, statSync } from "node:fs";
import { join } from "node:path";
import { errorText, isPlainObject } from "./py.ts";
import { parseUiJson, readUiJson, removeUiFile, type UiRead, uiDir, writeUiFile } from "./ui.ts";

/** Each mod's folder, and the types it is written against. */
export const MODS_DIR = "mods";
/** The mods ui/mods.json turns on: `{"on": ["clock"]}`. */
export const MODS_FILE = "mods.json";
/** Why the local server last found mods.json wanting, beside it until it checks out again. */
export const MODS_ERROR_FILE = "mods.error";
/** A mod's code for the app's pages, an ES module whose default export sets it up. */
export const MOD_MAIN = "main.js";
/** What the last page to run a mod's main.js found wrong with it, beside it, as the server wrote it. */
export const MOD_ERROR = "main.error";
/** A mod's code for the local server, its server half: an ES module whose default export sets it up. */
export const MOD_SERVER = "server.js";
/** What went wrong with a mod's server.js as the local server last ran it, beside it. */
export const MOD_SERVER_ERROR = "server.error";
/** What a mod keeps, one JSON value its server.js and its pages read and set. */
export const MOD_STORE = "store.json";
/** A store is state, not a database: its JSON's limit. */
export const MAX_MOD_STORE_BYTES = 1024 * 1024;
/** A mod's two files, each with the file that keeps what went wrong with it. */
export type ModFile = typeof MOD_MAIN | typeof MOD_SERVER;
const ERROR_FILES: Readonly<Record<ModFile, string>> = {
  [MOD_MAIN]: MOD_ERROR,
  [MOD_SERVER]: MOD_SERVER_ERROR,
};
/** The API a mod gets, as TypeScript, in the mods folder: `import("../eidolon")` from a main.js. */
export const MOD_TYPES = "eidolon.d.ts";
/** Where a mod someone shared came from, beside its main.js: `eidolon mod add --from` writes it. */
export const MOD_ORIGIN = "origin.json";
/** The GitHub topic of the repositories people share mods in, which lists them. */
export const MOD_TOPIC = "eidolon-mod";
export const MOD_TOPIC_URL = `https://github.com/topics/${MOD_TOPIC}`;
/** A mod is a file a person or an agent wrote, a library bundled in at most. */
export const MAX_MOD_BYTES = 1024 * 1024;
/** A page's error report, as main.error keeps it: the message and the top of the stack. */
export const MAX_MOD_ERROR_CHARS = 4000;

// Lowercase letters, digits and hyphens, a letter or digit at each end: a folder's name and a
// path segment the same on every system.
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** Whether `name` can name a mod, or a page or a section of one. */
export function isModName(name: string): boolean {
  return NAME.test(name);
}

export function modNameProblem(name: string): string | null {
  return isModName(name)
    ? null
    : `${JSON.stringify(name)} can't name a mod: write lowercase letters, digits and hyphens, at most 40, a letter or digit at each end`;
}

/**
 * A tool's name as a server.js registers it: what the providers take, `[A-Za-z0-9_-]`, kept to
 * lowercase and single underscores, so `mod__<mod>__<tool>` reads back one way.
 */
export const MOD_TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const MAX_MOD_TOOL_NAME_CHARS = 40;
/** An action's name, a path segment of its route. */
export const MOD_ACTION_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
// Providers take at most 64 characters for a tool's name.
const MAX_FULL_TOOL_NAME = 64;

/** Whether a server.js can register a tool under `name`. */
export function isModToolName(name: string): boolean {
  return name.length <= MAX_MOD_TOOL_NAME_CHARS && MOD_TOOL_NAME.test(name);
}

/** Whether a server.js can register an action under `name`. */
export function isModActionName(name: string): boolean {
  return MOD_ACTION_NAME.test(name);
}

/**
 * `mod__<mod>__<tool>`, the name she calls mod `mod`'s tool `tool` by: the mod's hyphens as
 * underscores, as MCP tools' are, shortened with a hash of both when it runs past 64.
 */
export function modToolName(mod: string, tool: string): string {
  const name = `mod__${mod.replace(/-/g, "_")}__${tool}`;
  if (name.length <= MAX_FULL_TOOL_NAME) return name;
  const hash = createHash("sha256").update(`${mod}\0${tool}`).digest("hex").slice(0, 8);
  return `${name.slice(0, MAX_FULL_TOOL_NAME - hash.length - 1)}_${hash}`;
}

/** `<home>/ui/mods`. */
export function modsDir(dir: string = uiDir()): string {
  return join(dir, MODS_DIR);
}

/** What mods.json sets: the mods it turns on, in its order, which is the order they load in. */
export interface ModsFile {
  readonly on: readonly string[];
}

export const EMPTY_MODS: ModsFile = { on: [] };

/** mods.json's text read as the mods it turns on, or every reason it doesn't check out. */
export function parseMods(text: string): { value: ModsFile } | { problem: string } {
  const json = parseUiJson(MODS_FILE, text);
  if ("problem" in json) return json;
  const value = json.value;
  if (!isPlainObject(value)) return { problem: 'mods.json holds an object: {"on": ["clock"]}' };
  const problems: string[] = [];
  for (const key of Object.keys(value)) {
    if (key !== "on") problems.push(`${JSON.stringify(key)}: mods.json takes on alone`);
  }
  const on: string[] = [];
  if (value.on !== undefined && !Array.isArray(value.on)) {
    problems.push('on: a list of mods\' names, such as ["clock"]');
  } else {
    for (const name of (value.on ?? []) as unknown[]) {
      if (typeof name !== "string" || !isModName(name)) {
        problems.push(
          `on: ${typeof name === "string" ? modNameProblem(name) : `${JSON.stringify(name)} is not a name`}`,
        );
      } else if (on.includes(name)) {
        problems.push(`on: ${JSON.stringify(name)} is listed twice`);
      } else on.push(name);
    }
  }
  return problems.length === 0 ? { value: { on } } : { problem: problems.join("\n") };
}

/** The folder's mods.json, read whole. */
export function readMods(dir: string = uiDir()): UiRead<ModsFile> {
  return readUiJson(dir, MODS_FILE, parseMods);
}

export function modsText(mods: ModsFile): string {
  return `${JSON.stringify({ on: mods.on })}\n`;
}

/** Replaces the folder's mods.json with `mods`, or removes it when it turns nothing on. */
export function writeMods(mods: ModsFile, dir: string = uiDir()): void {
  if (mods.on.length === 0) removeUiFile(dir, MODS_FILE);
  else writeUiFile(dir, MODS_FILE, modsText(mods));
}

/** A shared mod's folder on GitHub at one commit, as `eidolon mod add --from` takes it. */
export interface ModOrigin {
  /** `https://github.com/<owner>/<repo>/tree/<commit>`, then `/<folder>` unless it's the root. */
  readonly url: string;
  /** `<owner>/<repo>`. */
  readonly repo: string;
  /** The commit, its 40 hex characters. */
  readonly commit: string;
  /** The folder in the repository; "" for its root. */
  readonly path: string;
}

/** Where a mod in ui/mods came from, and whether its main.js changed here since. */
export interface ModOriginFound extends ModOrigin {
  readonly changed: boolean;
}

/** The shape `--from` takes, for whoever passes it another. */
const MOD_FROM_SHAPE = "https://github.com/<owner>/<repo>/tree/<commit>/<folder>";
const MAX_FROM_CHARS = 1000;
// An owner is letters, digits and hyphens; a repository letters, digits, dots, hyphens and
// underscores; the ref and each folder anything a URL's path segment holds.
const GITHUB_TREE =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/tree\/([^/?#\s]+)((?:\/[^/?#\s]+)*)\/?$/;
const COMMIT = /^[0-9a-f]{40}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * `url` as a folder on GitHub at one commit, or why it isn't one. A branch or a tag can move, so
 * what was read before adding might not be what it names later: only a commit is taken.
 */
export function parseModOrigin(url: string): ModOrigin | { readonly problem: string } {
  const match = url.length > MAX_FROM_CHARS ? null : GITHUB_TREE.exec(url);
  const [owner = "", repo = "", ref = "", rest = ""] = match?.slice(1) ?? [];
  const path = rest.split("/").filter((segment) => segment !== "");
  if (match === null || [repo, ...path].some((segment) => segment === "." || segment === "..")) {
    return {
      problem: `--from takes a folder on GitHub at a commit, ${MOD_FROM_SHAPE}, not ${JSON.stringify(url.slice(0, 200))}`,
    };
  }
  if (!COMMIT.test(ref)) {
    return {
      problem: `--from names ${JSON.stringify(ref)}, which can move: name the commit, ${MOD_FROM_SHAPE}, which \`git rev-parse HEAD\` prints in a clone`,
    };
  }
  const commit = ref.toLowerCase();
  const folder = path.join("/");
  return {
    url: `https://github.com/${owner}/${repo}/tree/${commit}${folder === "" ? "" : `/${folder}`}`,
    repo: `${owner}/${repo}`,
    commit,
    path: folder,
  };
}

/** Whether `a` and `b` name the same folder of the same repository, at whichever commits. */
export function sameModFolder(a: ModOrigin, b: ModOrigin): boolean {
  return a.repo.toLowerCase() === b.repo.toLowerCase() && a.path === b.path;
}

/** `owner/repo/folder at 1a2b3c4`: where a shared mod came from, as `eidolon mod` says it. */
export function modOriginText(origin: ModOrigin): string {
  return `${origin.repo}${origin.path === "" ? "" : `/${origin.path}`} at ${origin.commit.slice(0, 7)}`;
}

/** A mod file's SHA-256, hex: of its UTF-8 bytes, which a page loads main.js by. */
export function modHash(source: string | Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

/** One folder of ui/mods, as the server finds it. */
export interface ModFound {
  readonly name: string;
  /** main.js's SHA-256, hex; null when there is no main.js the app can load. */
  readonly hash: string | null;
  /** main.js's size in bytes; null without one. */
  readonly size: number | null;
  /**
   * Why main.js can't be loaded; null when it can, and when there is none but a server.js: a mod
   * may be its server half alone.
   */
  readonly problem: string | null;
  /** What main.error says: the last page to run this main.js found it wanting. */
  readonly error: string | null;
  /** Its server.js; null without one. */
  readonly server: ModServerFound | null;
  /** Where it was added from, when someone shared it; null for a mod made here. */
  readonly origin: ModOriginFound | null;
}

/** A mod's server.js, as the server finds it. */
export interface ModServerFound {
  /** Its SHA-256, hex; null when it can't be read. */
  readonly hash: string | null;
  /** Its size in bytes; null when it can't be read. */
  readonly size: number | null;
  /** Why it can't be run; null when it can. */
  readonly problem: string | null;
  /** What server.error says went wrong with this server.js as the local server ran it. */
  readonly error: string | null;
}

/** `name`'s main.js, or its `file`, read whole, or why not: `missing` without one. */
export function readModSource(
  name: string,
  dir: string = uiDir(),
  file: ModFile = MOD_MAIN,
):
  | { readonly source: string; readonly hash: string }
  | { readonly problem: string; readonly missing?: true } {
  const problem = modNameProblem(name);
  if (problem !== null) return { problem };
  const path = join(modsDir(dir), name, file);
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { problem: `${name}/${file} is not a file` };
    if (stat.size > MAX_MOD_BYTES) {
      return { problem: `${name}/${file} is over ${MAX_MOD_BYTES / 1024 / 1024} MiB` };
    }
    const bytes = readFileSync(path);
    return { source: bytes.toString("utf8"), hash: modHash(bytes) };
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") {
      return { problem: `there is no ${MODS_DIR}/${name}/${file}`, missing: true };
    }
    return { problem: `${name}/${file} can't be read: ${errorText(error)}` };
  }
}

// An error file's last line: the file it is about, so one saved since starts with none.
const ERROR_ABOUT = /^(main|server)\.js sha256:([0-9a-f]{64})$/;

/** An error file's last line: the version of `file` it is about. */
export function modErrorAbout(file: ModFile, hash: string): string {
  return `${file} sha256:${hash}`;
}

/**
 * main.error's text, or `file`'s error file's: what went wrong with the version `hash` names, and
 * that hash.
 */
export function modErrorText(message: string, hash: string, file: ModFile = MOD_MAIN): string {
  return `${message.trim().slice(0, MAX_MOD_ERROR_CHARS)}\n${modErrorAbout(file, hash)}\n`;
}

/** What the error file at `path` says of the `file` `hash` names: null for none, or another's. */
function readError(path: string, hash: string | null, file: ModFile): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const lines = text.trimEnd().split("\n");
  const about = ERROR_ABOUT.exec(lines.at(-1) ?? "");
  if (about !== null) {
    if (`${about[1]}.js` !== file || about[2] !== hash) return null;
    lines.pop();
  }
  const message = lines.join("\n").trim();
  return message === "" ? null : message.slice(0, MAX_MOD_ERROR_CHARS);
}

/** Each mod folder's name in ui/mods, sorted, leaving out what a mod can't be named after. */
export function modNames(dir: string = uiDir()): string[] {
  try {
    return readdirSync(modsDir(dir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isModName(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Each mod folder in ui/mods, by name. */
export function findMods(dir: string = uiDir()): ModFound[] {
  return modNames(dir).map((name) => modFound(name, dir));
}

/** A mod's files as added from where someone shared it: main.js's hash and server.js's. */
export interface ModHashes {
  readonly main: string | null;
  readonly server: string | null;
}

/** A hash origin.json holds, or null for none; undefined when it holds something else. */
function storedHash(value: unknown): string | null | undefined {
  if (value === undefined) return null;
  return typeof value === "string" && SHA256.test(value) ? value : undefined;
}

/**
 * What the origin.json at `path` says, and whether the files `hashes` names are still the ones
 * added from there; null for none, or one that doesn't check out.
 */
function readOrigin(path: string, hashes: ModHashes): ModOriginFound | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const json = parseUiJson(MOD_ORIGIN, text);
  if ("problem" in json || !isPlainObject(json.value)) return null;
  const { from } = json.value;
  // sha256 is main.js's, as it was before server.js; a mod added with neither names nothing.
  const main = storedHash(json.value.sha256);
  const server = storedHash(json.value.serverSha256);
  if (typeof from !== "string" || main === undefined || server === undefined) return null;
  if (main === null && server === null) return null;
  const origin = parseModOrigin(from);
  if ("problem" in origin) return null;
  return { ...origin, changed: main !== hashes.main || server !== hashes.server };
}

/** `name`'s `file` as the server finds it, with what its error file says; `missing` without one. */
function fileFound(
  name: string,
  dir: string,
  file: ModFile,
): ModServerFound & { readonly missing: boolean } {
  const read = readModSource(name, dir, file);
  const hash = "hash" in read ? read.hash : null;
  const error = readError(join(modsDir(dir), name, ERROR_FILES[file]), hash, file);
  return "problem" in read
    ? { hash, size: null, problem: read.problem, error, missing: read.missing === true }
    : { hash, size: Buffer.byteLength(read.source), problem: null, error, missing: false };
}

/** `name`'s folder as the server finds it, whether or not there is one. */
export function modFound(name: string, dir: string = uiDir()): ModFound {
  const { missing, ...main } = fileFound(name, dir, MOD_MAIN);
  const { missing: noServer, ...server } = fileFound(name, dir, MOD_SERVER);
  const origin = readOrigin(join(modsDir(dir), name, MOD_ORIGIN), {
    main: main.hash,
    server: noServer ? null : server.hash,
  });
  return {
    name,
    ...main,
    // A mod of server.js alone has no page half to miss.
    problem: !missing ? main.problem : noServer ? `${main.problem} or ${MOD_SERVER}` : null,
    server: noServer ? null : server,
    origin,
  };
}

/** A mod as `eidolon mod` and the app list it, and whether mods.json turns it on. */
export interface ModListed extends ModFound {
  readonly on: boolean;
}

/** Every mod: those `on` names first, in its order, which they load in, then the rest by name. */
export function listMods(on: readonly string[], dir: string = uiDir()): ModListed[] {
  const found = findMods(dir);
  return [
    ...on.map((name) => ({
      ...(found.find((mod) => mod.name === name) ?? modFound(name, dir)),
      on: true,
    })),
    ...found.filter((mod) => !on.includes(mod.name)).map((mod) => ({ ...mod, on: false })),
  ];
}

/**
 * Writes where `name`'s files came from: `origin`, with the hashes of the main.js and server.js it
 * had there, so a file changed here since shows the mod as changed.
 */
export function writeModOrigin(
  name: string,
  origin: ModOrigin,
  hashes: ModHashes,
  dir: string = uiDir(),
): void {
  const json = {
    from: origin.url,
    ...(hashes.main === null ? {} : { sha256: hashes.main }),
    ...(hashes.server === null ? {} : { serverSha256: hashes.server }),
  };
  writeUiFile(join(modsDir(dir), name), MOD_ORIGIN, `${JSON.stringify(json, null, 2)}\n`);
}

/** Writes `source` as `name`'s main.js, or its `file`, making its folder. */
export function writeModSource(
  name: string,
  source: string,
  dir: string = uiDir(),
  file: ModFile = MOD_MAIN,
): void {
  const folder = join(modsDir(dir), name);
  writeUiFile(folder, file, source);
  // An error the last version left says nothing of this one.
  removeUiFile(folder, ERROR_FILES[file]);
}

/** Removes `name`'s `file`, and what went wrong with it. */
export function removeModFile(name: string, file: ModFile, dir: string = uiDir()): void {
  const folder = join(modsDir(dir), name);
  removeUiFile(folder, file);
  removeUiFile(folder, ERROR_FILES[file]);
}

/** Removes `name`'s folder: whether there was one. */
export function removeMod(name: string, dir: string = uiDir()): boolean {
  if (!isModName(name)) return false;
  const folder = join(modsDir(dir), name);
  let stat: Stats;
  try {
    stat = lstatSync(folder);
  } catch {
    return false;
  }
  // The name is one path segment of letters, digits and hyphens: its folder, nothing past it, and
  // a link to a folder elsewhere goes as a link.
  if (stat.isDirectory()) rmSync(folder, { recursive: true, force: true });
  else rmSync(folder, { force: true });
  return true;
}

/** A first main.js for `name`: a page of its own with a button that counts, to start from. */
export function modScaffold(name: string): string {
  return `// @ts-check
// The mod ${name}: ui/mods/${name}/main.js. The app runs it while ui/mods.json turns it on, and
// again whenever it is saved. ../eidolon.d.ts has the API.

/** @type {import("../eidolon").Setup} */
export default function setup(app) {
  const h = app.React.createElement;
  app.page({
    id: "hello",
    title: "Hello",
    icon: "👋",
    render() {
      const [count, setCount] = app.React.useState(0);
      return h(
        "div",
        { className: "flex flex-col items-start gap-3" },
        h("p", null, "Hello from the mod ${name}."),
        h(app.ui.Button, { onClick: () => setCount(count + 1) }, \`Clicked \${count} times\`),
      );
    },
  });
}
`;
}

/** The API a mod's main.js and server.js get, as TypeScript: ui/mods/eidolon.d.ts, written at each start. */
export function modTypes(version: string): string {
  return `// The API a mod gets from LAPLACE Eidolon ${version}. Eidolon writes this file again each time it
// starts; a main.js names it with \`/** @type {import("../eidolon").Setup} */\`, a server.js with
// \`/** @type {import("../eidolon").ServerSetup} */\`.
import type * as React from "react";

/**
 * A mod's main.js is an ES module whose default export sets the mod up, once each time a page
 * loads it: when the page opens, and again whenever main.js is saved. What it adds goes when it
 * stops; a function it returns runs then too.
 */
export type Setup = (app: EidolonApp) => void | (() => void) | Promise<void | (() => void)>;

export interface EidolonApp {
  /** The mod's name: its folder's. */
  readonly name: string;
  /** The app's version. */
  readonly version: string;
  /** The app's own React: \`const h = app.React.createElement\`. A main.js imports nothing. */
  readonly React: typeof React;
  /** Some of the app's own components, so a mod looks like the rest of the app. */
  readonly ui: EidolonUi;
  /** A page of the mod's own, at /mods/<name>/<id>, listed on the sidebar after the app's pages. */
  page(page: ModPage): void;
  /** A section at the foot of Home. */
  section(section: ModSection): void;
  /**
   * CSS the app adds after its own while the mod runs. An element's Tailwind classes work only
   * where the app's own pages use the same ones: style the rest here.
   */
  style(css: string): void;
  /** Shows a toast. */
  toast(message: string, options?: { readonly description?: string }): void;
  /** Goes to a path in the app, such as "/chats" or "/mods/<name>/<id>". */
  navigate(path: string): void;
  /**
   * Calls the local API with the page's session, as the app does, and resolves to the answer's
   * JSON, or null for none: \`await app.api("GET /api/local/status")\`. A refusal rejects with an
   * Error whose message names its code.
   */
  api<T = unknown>(route: string, input?: ApiInput): Promise<T>;
  /** Runs \`cleanup\` when the mod stops: turned off, saved again, or its page closed. */
  onStop(cleanup: () => void): void;
  /**
   * The mod's store, the one its server.js keeps: one JSON value, saved in its store.json, the
   * same in every window. Under Subspace it is the store on the server the app talks to.
   */
  readonly store: AppStore;
  /** The store's value as a React hook: the component renders again whenever it changes. */
  useStore<T = unknown>(): T | undefined;
  /**
   * Runs the action the mod's server.js registered as \`name\`, with \`input\`, and resolves to its
   * answer; rejects when there's no server.js running, or the action throws.
   */
  call<T = unknown>(name: string, input?: unknown): Promise<T>;
}

export interface AppStore {
  /** The value as this page last heard it: undefined before it has, and when none was set. */
  get<T = unknown>(): T | undefined;
  /** Asks the server for the value now. */
  load<T = unknown>(): Promise<T | undefined>;
  /** Sets it, for every window and the server.js, which hears it through its subscribe. */
  set(value: unknown): Promise<void>;
  /** Calls \`listener\` with each value it changes to; returns what stops that. */
  subscribe(listener: (value: unknown) => void): () => void;
}

export interface ApiInput {
  /** The route's \`:name\` segments. */
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | number | boolean>>;
  /** Sent as JSON. */
  readonly body?: unknown;
}

export interface ModPage {
  /** Lowercase letters, digits and hyphens: its path's last segment. */
  readonly id: string;
  /** Its name on the sidebar and over the page. */
  readonly title: string;
  /** One character or emoji, before its title on the sidebar; a puzzle piece without one. */
  readonly icon?: string;
  /** What the page shows: a React component, which may use hooks. */
  readonly render: () => React.ReactNode;
}

export interface ModSection {
  /** Lowercase letters, digits and hyphens. */
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  /** A React component, which may use hooks. */
  readonly render: () => React.ReactNode;
}

/** shadcn/ui's, as the app has them; their props are shadcn's. */
export interface EidolonUi {
  readonly Badge: React.ComponentType<React.HTMLAttributes<HTMLSpanElement> & { variant?: "default" | "secondary" | "destructive" | "outline" }>;
  readonly Button: React.ComponentType<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link"; size?: "default" | "sm" | "lg" | "icon" }>;
  readonly Card: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly CardHeader: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly CardTitle: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly CardDescription: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly CardContent: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly CardFooter: React.ComponentType<React.HTMLAttributes<HTMLDivElement>>;
  readonly Input: React.ComponentType<React.InputHTMLAttributes<HTMLInputElement>>;
  readonly Separator: React.ComponentType<{ readonly orientation?: "horizontal" | "vertical"; readonly className?: string }>;
  readonly Textarea: React.ComponentType<React.TextareaHTMLAttributes<HTMLTextAreaElement>>;
}

/**
 * A mod's server.js is an ES module whose default export sets up its server half, once each time
 * the local server starts it: as Eidolon starts, when the mod is turned on, and again whenever
 * server.js is saved. It runs in a Node process of its own, whatever window is open or none, and
 * stops with the mod: what it registers goes with it. It can read its own folder and reach the
 * network; it can't write files, read others, or start programs.
 */
export type ServerSetup = (mod: EidolonMod) => void | Promise<void>;

export interface EidolonMod {
  /** The mod's name: its folder's. */
  readonly name: string;
  /** The app's version. */
  readonly version: string;
  /** What the mod keeps: one JSON value, saved in its store.json, which its pages read live. */
  readonly store: ModStore;
  /**
   * Gives her text at each of her turns: what \`provide\` returns, when it isn't empty, goes into
   * what she reads, just before the owner's last line, as \`模组 <name>：\` and the text, at most
   * 2,000 characters. Write it to her, in her language. A turn waits at most 1.5 s for it.
   */
  context(provide: (turn: ModTurn) => string | null | undefined | Promise<string | null | undefined>): void;
  /**
   * A tool she may call while she answers the owner in a chat, named \`mod__<name>__<tool>\` to
   * her. \`run\` gets her arguments and resolves to what she reads back, within 10 s; what it
   * throws she reads as an error.
   */
  tool<I = Record<string, unknown>>(tool: ModTool, run: (input: I, turn: ModTurn) => unknown): void;
  /** What the mod's pages can ask of it, with \`app.call(name, input)\`: \`run\`'s answer, within 10 s. */
  action<I = unknown>(name: string, run: (input: I) => unknown): void;
  /**
   * Her follow-ups that this mod plans: the one way a mod has her speak at a time, a timer's end
   * say. When one is due, and no reply or call runs in its chat, the persona there tells it in her
   * own words, as she does one she planned, and the app shows her line came from this mod.
   */
  readonly followUps: ModFollowUps;
  /** Writes to Eidolon's log, under the mod's name, as console.log does. */
  log(...values: unknown[]): void;
}

export interface ModFollowUps {
  /**
   * Plans one: \`chat\`, a chat's id (\`turn.chat.id\`, or \`GET /api/local/chats\` from a page);
   * \`persona\`, the id of one in it; \`at\`, ms since the epoch, 10 seconds to 30 days ahead; \`note\`,
   * what she should bring up, to her, in her language, at most 200 characters. She speaks it as a
   * voice message when the chat's replies are voice, else as text. At most 3 of this mod's for her
   * in a chat are still to come. Rejects saying why, follow-ups being off in Settings included.
   */
  schedule(plan: {
    readonly chat: string;
    readonly persona: string;
    readonly at: number;
    readonly note: string;
    /**
     * Her voice message telling it plays as it arrives, whatever page shows, as a timer's reminder
     * should: in the desktop app with its window hidden too, in a browser while its tab shows.
     * Default false. Never during a call.
     */
    readonly autoPlay?: boolean;
  }): Promise<ModFollowUp>;
  /** Calls off one of this mod's still to come: true, or false when none has \`id\`. */
  cancel(chat: string, id: string): Promise<boolean>;
  /** This mod's still to come in \`chat\`, soonest first; she or the owner may cancel one too. */
  pending(chat: string): Promise<ModFollowUp[]>;
}

export interface ModFollowUp {
  readonly id: string;
  readonly chat: string;
  readonly persona: string;
  /** When it is due, ms since the epoch. */
  readonly at: number;
  readonly note: string;
  readonly createdAt: number;
  /** Planned with autoPlay. */
  readonly autoPlay?: true;
}

export interface ModStore {
  /** The value as last set; undefined before any was. */
  get<T = unknown>(): T | undefined;
  /** Sets it: anything JSON.stringify takes, at most 1 MiB of JSON; the pages see it at once. */
  set(value: unknown): void;
  /** Calls \`listener\` with each value one of the mod's pages sets; returns what stops that. */
  subscribe(listener: (value: unknown) => void): () => void;
}

/** The turn of hers that asks: which persona she is, in which chat. */
export interface ModTurn {
  readonly persona: { readonly id: string; readonly name: string };
  readonly chat: { readonly id: string };
  /** Her time zone, an IANA name such as "Asia/Shanghai". */
  readonly timeZone: string;
}

export interface ModTool {
  /** Lowercase letters, digits and single underscores, a letter first, at most 40. */
  readonly name: string;
  /** What it does and when to call it, written for her. */
  readonly description: string;
  /** Its arguments, as a JSON Schema object; none without. */
  readonly parameters?: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
  };
}
`;
}

/** mods' part of the folder's AGENTS.md: where a mod goes, how it runs, and how to see it fail. */
export function modsGuide(): string {
  return `## mods

Code the app runs, for what theme.json and layout.json can't do: a page of its own, a section on
Home, more CSS, and, from a server.js, what she reads and tools she calls. Each mod is \`mods/<name>/main.js\` (lowercase letters, digits and hyphens), an ES
module whose default export gets the app's API, which \`mods/eidolon.d.ts\` describes:

\`\`\`js
// @ts-check
/** @type {import("../eidolon").Setup} */
export default function setup(app) {
  const h = app.React.createElement;
  app.page({ id: "notes", title: "Notes", icon: "📝", render: () => h("p", null, "Hello") });
}
\`\`\`

- A mod runs only while \`mods.json\` turns it on: \`{"on": ["notes"]}\`, in the order mods load.
- A main.js imports nothing: it gets React and some of the app's components from \`app\`, and
  calls the local API through \`app.api\`, as the app's pages do. It is one file; bundle anything
  else into it. Tailwind's classes work only where the app's own pages use the same ones; style the
  rest with \`app.style()\`.
- Every open window runs it again as soon as it is saved, after stopping the last version.
- What a page found wrong with it, a syntax error, a throw while it set up or rendered, lands in
  \`mods/<name>/main.error\`, about that main.js alone: saving it again starts it over. The app
  shows it too, in Settings → Mods.
- A mod runs with all of the app's power: it can do anything you can in the app, approve a task's
  command included. Write only what you'd run yourself.
- A mod that breaks the app: \`eidolon mod off <name>\`, or open the app with \`?safe\` at the end
  of its address, which runs no mods in that window: View → Reload without Mods in the desktop app
  on macOS, its tray menu on Windows.

### Her side: server.js

A mod can also have \`mods/<name>/server.js\`, which the local server runs in a Node process of its
own while the mod is on, whether a window is open or not: a simulation that keeps going, text she
reads at each of her turns, tools she can call, times she speaks up, all kept in a store the mod's
pages read too.

\`\`\`js
// @ts-check
/** @type {import("../eidolon").ServerSetup} */
export default function setup(mod) {
  mod.context((turn) => \`现在 \${turn.persona.name} 那边在下雨。\`);
  mod.tool(
    { name: "umbrella", description: "打开伞", parameters: { type: "object", properties: {} } },
    () => {
      mod.store.set({ open: true });
      return { ok: true };
    },
  );
  mod.action("close", () => mod.store.set({ open: false }));
}
\`\`\`

- \`mod.context(fn)\`: what \`fn(turn)\` returns goes into each turn of hers, just before the owner's
  last line, as \`模组 <name>：\` and the text, at most 2,000 characters. Write it to her, in her
  language; nothing leaves it out. A turn waits at most 1.5 s for it.
- \`mod.tool(spec, fn)\`: a tool she gets as \`mod__<name>__<tool>\` while she answers the owner in a
  chat; \`fn(input, turn)\` answers within 10 s.
- \`mod.store\`: one JSON value, at most 1 MiB, saved in \`mods/<name>/store.json\`; a main.js reads
  it with \`app.useStore()\` and \`app.store\`, and asks server.js with \`app.call(action, input)\`.
- \`mod.followUps.schedule({ chat, persona, at, note })\`: the one way to have her speak at a time.
  At \`at\` (ms since the epoch, 10 seconds to 30 days ahead) the persona comes to that chat and tells
  \`note\` in her own words, a voice message when the chat's replies are voice, and the app marks
  her line as this mod's; with \`autoPlay: true\` that voice message plays as it arrives, the desktop
  app's window hidden included. \`cancel(chat, id)\` and \`pending(chat)\` handle the mod's own, 3 at
  most for her in a chat. A page plans one through an action of server.js.
- It can read its own folder and reach the network, nothing more: no writing files, no other
  folders, no programs, none of the app's keys. \`console.log\` goes to Eidolon's log.
- What went wrong with it, a throw while it set up, a crash, lands in \`mods/<name>/server.error\`,
  and in Settings → Mods, with the tools it gives her and the last text it gave her. A crash starts
  it again, until its third in a minute.

\`eidolon mod\` (\`pnpm laplace-mod\` in a checkout) lists the mods with what each page found wrong
and where each that someone shared came from; \`eidolon mod new <name>\` starts one, \`eidolon mod
show <name>\` prints its main.js (\`--server\` its server.js), \`eidolon mod on <name>\` and \`off\`
turn them on and off, \`eidolon mod add <name> <file>\` copies a file in as a mod's main.js, or a
folder's main.js and server.js, and \`eidolon mod remove <name>\` deletes one.

### Mods other people made

People share mods on GitHub: a folder holding the mod as \`mods/<name>/main.js\` (and
\`server.js\` when it has one), a \`RECIPE.md\` (the brief to build it from scratch) and a
\`preview.png\`, in a repository with the topic \`${MOD_TOPIC}\`, which lists them at
${MOD_TOPIC_URL}. Asked to add one, from a link to its folder:

1. Clone the repository outside this folder and take the commit you have (\`git rev-parse HEAD\`).
   Run nothing from it: the mod is its main.js and server.js, and nothing else in the repository.
2. Read the recipe, the whole main.js and the whole server.js, when it has one, before adding
   anything. Tell the person what it adds, each local API route it calls and what that changes,
   what it tells her and the tools it gives her, what it fetches from the network, and anything
   it shows from outside the app. Don't add one that answers a task's questions, or does what its
   recipe doesn't say.
3. Add it under its folder's name, unless \`eidolon mod\` lists a mod by that name: then choose
   another.

   \`\`\`sh
   eidolon mod add <name> <clone>/<folder> --on \\
     --from https://github.com/<owner>/<repo>/tree/<commit>/<folder>
   \`\`\`

   \`--from\` takes a commit, never a branch, and won't replace a mod made here or one added from
   another folder.
4. If it doesn't run on this version, or the person wants it different, write it from the recipe
   instead.

To update one, read what changed since the commit \`eidolon mod\` shows, then add it again from the
newer commit, which replaces any change made to it here.

To share one, put \`eidolon mod show <name>\`'s output in a folder as \`mods/<name>/main.js\`
(and \`eidolon mod show <name> --server\`'s as \`server.js\` beside it),
write its \`RECIPE.md\`, add a screenshot as \`preview.png\`, push the folder to a public GitHub
repository (one can hold several) and give the repository the topic \`${MOD_TOPIC}\`. A RECIPE.md is
the brief another agent builds the mod from, with an empty folder:

1. \`# Name\`, one paragraph of what the person sees, \`![Name](preview.png)\`.
2. **What you see:** where it shows (a page, a section on Home), its parts, their colors and type.
3. **How it behaves:** what each click does, what it loads and when, what it keeps.
4. **Built from:** the \`app\` and \`mod\` calls, each local API route and why, the components it
   uses, what server.js tells her and the tools it gives her.
5. **Watch out:** what tripped the build up, its limits, what it assumes about the setup.
6. **Done when:** checks that prove a build works.
`;
}
