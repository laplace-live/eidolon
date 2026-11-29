// The local app's mods on this computer: <data home>/ui/mods/<name>/main.js, code the app's pages
// run, each only while ui/mods.json turns it on, which `eidolon mod` writes and the local server
// lists to the app's pages. A subpath of its own (@eidolon/config/ui-mods), so production never
// loads it.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, rmSync, type Stats, statSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject } from "./py.ts";
import { parseUiJson, readUiFile, removeUiFile, uiDir, writeUiFile } from "./ui.ts";

/** Each mod's folder, and the types it is written against. */
export const MODS_DIR = "mods";
/** The mods ui/mods.json turns on: `{"on": ["clock"]}`. */
export const MODS_FILE = "mods.json";
/** Why the local server last found mods.json wanting, beside it until it checks out again. */
export const MODS_ERROR_FILE = "mods.error";
/** A mod's code, an ES module whose default export sets it up. */
export const MOD_MAIN = "main.js";
/** What the last page to run a mod's main.js found wrong with it, beside it, as the server wrote it. */
export const MOD_ERROR = "main.error";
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
export function parseMods(text: string): { mods: ModsFile } | { problem: string } {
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
  return problems.length === 0 ? { mods: { on } } : { problem: problems.join("\n") };
}

export interface ModsRead {
  /** Null without a mods.json, and while it doesn't check out. */
  readonly mods: ModsFile | null;
  /** Why mods.json doesn't check out, one reason to a line; null when it does or is missing. */
  readonly problem: string | null;
}

/** The folder's mods.json, read whole. */
export function readMods(dir: string = uiDir()): ModsRead {
  const read = readUiFile(dir, MODS_FILE);
  if ("problem" in read) return { mods: null, problem: read.problem };
  if (read.text === null) return { mods: null, problem: null };
  const parsed = parseMods(read.text);
  return "mods" in parsed ? { mods: parsed.mods, problem: null } : { mods: null, ...parsed };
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
export const MOD_FROM_SHAPE = "https://github.com/<owner>/<repo>/tree/<commit>/<folder>";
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

/** main.js's SHA-256, hex: of its UTF-8 bytes, which a page loads it by. */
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
  /** Why main.js can't be loaded; null when it can. */
  readonly problem: string | null;
  /** What main.error says: the last page to run this main.js found it wanting. */
  readonly error: string | null;
  /** Where it was added from, when someone shared it; null for a mod made here. */
  readonly origin: ModOriginFound | null;
}

/** `name`'s main.js read whole, or why it can't be served. */
export function readModSource(
  name: string,
  dir: string = uiDir(),
): { readonly source: string; readonly hash: string } | { readonly problem: string } {
  if (!isModName(name)) return { problem: modNameProblem(name) as string };
  const path = join(modsDir(dir), name, MOD_MAIN);
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { problem: `${name}/${MOD_MAIN} is not a file` };
    if (stat.size > MAX_MOD_BYTES) {
      return { problem: `${name}/${MOD_MAIN} is over ${MAX_MOD_BYTES / 1024 / 1024} MiB` };
    }
    const bytes = readFileSync(path);
    return { source: bytes.toString("utf8"), hash: modHash(bytes) };
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") {
      return { problem: `there is no ${MODS_DIR}/${name}/${MOD_MAIN}` };
    }
    return { problem: `${name}/${MOD_MAIN} can't be read: ${(error as Error).message}` };
  }
}

// main.error's last line: the main.js it is about, so one saved since starts with none.
const ERROR_ABOUT = /^main\.js sha256:([0-9a-f]{64})$/;

/** main.error's text: what a page found wrong with the main.js `hash` names, and that hash. */
export function modErrorText(message: string, hash: string): string {
  return `${message.trim().slice(0, MAX_MOD_ERROR_CHARS)}\nmain.js sha256:${hash}\n`;
}

/** What the main.error at `path` says of the main.js `hash` names: null for none, or another's. */
function readError(path: string, hash: string | null): string | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const lines = text.trimEnd().split("\n");
  const about = ERROR_ABOUT.exec(lines.at(-1) ?? "")?.[1];
  if (about !== undefined) {
    if (about !== hash) return null;
    lines.pop();
  }
  const message = lines.join("\n").trim();
  return message === "" ? null : message.slice(0, MAX_MOD_ERROR_CHARS);
}

/** Each mod folder in ui/mods, by name; files and folders a mod can't be named after are left out. */
export function findMods(dir: string = uiDir()): ModFound[] {
  let entries: string[];
  try {
    entries = readdirSync(modsDir(dir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isModName(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  return entries.map((name) => modFound(name, dir));
}

/**
 * What the origin.json at `path` says, and whether the main.js `hash` names is still the one added
 * from there; null for none, or one that doesn't check out.
 */
function readOrigin(path: string, hash: string | null): ModOriginFound | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const json = parseUiJson(MOD_ORIGIN, text);
  if ("problem" in json || !isPlainObject(json.value)) return null;
  const { from, sha256 } = json.value;
  if (typeof from !== "string" || typeof sha256 !== "string" || !SHA256.test(sha256)) return null;
  const origin = parseModOrigin(from);
  return "problem" in origin ? null : { ...origin, changed: sha256 !== hash };
}

/** `name`'s folder as the server finds it, whether or not there is one. */
export function modFound(name: string, dir: string = uiDir()): ModFound {
  const read = readModSource(name, dir);
  const hash = "hash" in read ? read.hash : null;
  const folder = join(modsDir(dir), name);
  const error = readError(join(folder, MOD_ERROR), hash);
  const origin = readOrigin(join(folder, MOD_ORIGIN), hash);
  return "problem" in read
    ? { name, hash: null, size: null, problem: read.problem, error, origin }
    : { name, hash: read.hash, size: Buffer.byteLength(read.source), problem: null, error, origin };
}

/**
 * Writes where `name`'s main.js came from: `origin`, with the hash of the main.js it had there, so
 * a main.js changed here since shows as changed.
 */
export function writeModOrigin(
  name: string,
  origin: ModOrigin,
  sha256: string,
  dir: string = uiDir(),
): void {
  const text = `${JSON.stringify({ from: origin.url, sha256 }, null, 2)}\n`;
  writeUiFile(join(modsDir(dir), name), MOD_ORIGIN, text);
}

/** Writes what a page found wrong with `name`'s main.js, the one `hash` names. */
export function writeModError(
  name: string,
  hash: string,
  message: string,
  dir: string = uiDir(),
): void {
  writeUiFile(join(modsDir(dir), name), MOD_ERROR, modErrorText(message, hash));
}

/** Writes `source` as `name`'s main.js, making its folder. */
export function writeModSource(name: string, source: string, dir: string = uiDir()): void {
  const folder = join(modsDir(dir), name);
  writeUiFile(folder, MOD_MAIN, source);
  // An error the last version left says nothing of this one.
  removeUiFile(folder, MOD_ERROR);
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

/** The API a mod's main.js gets, as TypeScript: ui/mods/eidolon.d.ts, written at each start. */
export function modTypes(version: string): string {
  return `// The API a mod gets from LAPLACE Eidolon ${version}. Eidolon writes this file again each time it
// starts; a main.js names it with \`/** @type {import("../eidolon").Setup} */\`.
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
`;
}

/** mods' part of the folder's AGENTS.md: where a mod goes, how it runs, and how to see it fail. */
export function modsGuide(): string {
  return `## mods

Code the app runs, for what theme.json and layout.json can't do: a page of its own, a section on
Home, more CSS. Each mod is \`mods/<name>/main.js\` (lowercase letters, digits and hyphens), an ES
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

\`eidolon mod\` (\`pnpm laplace-mod\` in a checkout) lists the mods with what each page found wrong
and where each that someone shared came from; \`eidolon mod new <name>\` starts one, \`eidolon mod
show <name>\` prints its main.js, \`eidolon mod on <name>\` and \`off\` turn them on and off,
\`eidolon mod add <name> <file>\` copies a file in as a mod's main.js, and \`eidolon mod remove
<name>\` deletes one.

### Mods other people made

People share mods on GitHub: a folder holding the mod as \`mods/<name>/main.js\`, a \`RECIPE.md\`
(the brief to build it from scratch) and a \`preview.png\`, in a repository with the topic
\`${MOD_TOPIC}\`, which lists them at ${MOD_TOPIC_URL}. Asked to add one, from a link to its
folder:

1. Clone the repository outside this folder and take the commit you have (\`git rev-parse HEAD\`).
   Run nothing from it: the mod is its main.js, and nothing else in the repository.
2. Read the recipe and the whole main.js before adding anything. Tell the person what it adds,
   each local API route it calls and what that changes, and anything it shows from outside the
   app. Don't add one that answers a task's card, or does what its recipe doesn't say.
3. Add it under its folder's name, unless \`eidolon mod\` lists a mod by that name: then choose
   another.

   \`\`\`sh
   eidolon mod add <name> <clone>/<folder>/mods/<name>/main.js --on \\
     --from https://github.com/<owner>/<repo>/tree/<commit>/<folder>
   \`\`\`

   \`--from\` takes a commit, never a branch, and won't replace a mod made here or one added from
   another folder.
4. If it doesn't run on this version, or the person wants it different, write it from the recipe
   instead.

To update one, read what changed since the commit \`eidolon mod\` shows, then add it again from the
newer commit, which replaces any change made to it here.

To share one, put \`eidolon mod show <name>\`'s output in a folder as \`mods/<name>/main.js\`,
write its \`RECIPE.md\`, add a screenshot as \`preview.png\`, push the folder to a public GitHub
repository (one can hold several) and give the repository the topic \`${MOD_TOPIC}\`. A RECIPE.md is
the brief another agent builds the mod from, with an empty folder:

1. \`# Name\`, one paragraph of what the person sees, \`![Name](preview.png)\`.
2. **What you see:** where it shows (a page, a section on Home), its parts, their colors and type.
3. **How it behaves:** what each click does, what it loads and when, what it keeps.
4. **Built from:** the \`app\` calls, each local API route and why, the components it uses.
5. **Watch out:** what tripped the build up, its limits, what it assumes about the setup.
6. **Done when:** checks that prove a build works.
`;
}
