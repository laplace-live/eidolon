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
    return {
      source: bytes.toString("utf8"),
      hash: createHash("sha256").update(bytes).digest("hex"),
    };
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

/** `name`'s folder as the server finds it, whether or not there is one. */
export function modFound(name: string, dir: string = uiDir()): ModFound {
  const read = readModSource(name, dir);
  const error = readError(join(modsDir(dir), name, MOD_ERROR), "hash" in read ? read.hash : null);
  return "problem" in read
    ? { name, hash: null, size: null, problem: read.problem, error }
    : { name, hash: read.hash, size: Buffer.byteLength(read.source), problem: null, error };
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

\`eidolon mod\` (\`pnpm laplace-mod\` in a checkout) lists the mods with what each page found wrong;
\`eidolon mod new <name>\` starts one, \`eidolon mod on <name>\` and \`off\` turn them on and off,
\`eidolon mod add <name> <file>\` copies a file in as a mod's main.js, and \`eidolon mod remove
<name>\` deletes one.
`;
}
