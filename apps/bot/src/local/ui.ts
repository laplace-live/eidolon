// The app's look and layout on this computer, <data home>/ui: the guide agents read there and the
// types mods are written against, both written at each start; theme.json, layout.json and the
// mods mods.json turns on, as the app's pages apply and run them, read again whenever one is saved;
// and what the pages found wrong with a mod.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { errorText, logger } from "@eidolon/config";
import { uiDir } from "@eidolon/config/ui";
import { LAYOUT_ERROR_FILE, LAYOUT_FILE, layoutGuide, readLayout } from "@eidolon/config/ui-layout";
import {
  findMods,
  MAX_MOD_ERROR_CHARS,
  MOD_ERROR,
  MOD_MAIN,
  MOD_ORIGIN,
  MOD_TYPES,
  MODS_ERROR_FILE,
  MODS_FILE,
  type ModsFile,
  modErrorText,
  modFound,
  modsDir,
  modsGuide,
  modsText,
  modTypes,
  readModSource,
  readMods,
} from "@eidolon/config/ui-mods";
import { readTheme, THEME_ERROR_FILE, THEME_FILE, themeGuide } from "@eidolon/config/ui-theme";
import manifest from "../../package.json" with { type: "json" };
import type { UiLayout, UiMod, UiState, UiTheme } from "./api.ts";
import { writeDataFile } from "./write.ts";

// Polled, not watched: macOS's FSEvents hands a folder watch a save some 200 ms late when idle, and
// past 20 s under heavy disk use, as a full test run showed. A stat this often costs nothing.
const POLL_MS = 300;
/** A save can be a burst of writes, a truncate and then the text: read once it has settled. */
const SETTLE_MS = 80;

/** The folder's AGENTS.md: how its files work, for whichever agent works there. */
export function uiGuide(): string {
  return `# The app's look and layout

LAPLACE Eidolon's app, in its window or a browser tab, takes its colors from \`theme.json\` here,
its layout from \`layout.json\`, and runs the mods in \`mods/\` that \`mods.json\` turns on. Eidolon
writes this file, \`CLAUDE.md\` and \`mods/eidolon.d.ts\` again each time it starts: change the
others, never these three.

Every window of the app open on this computer applies a file as soon as it is saved, and keeps it
across restarts. A file that doesn't check out changes nothing: the app keeps what it had and
writes why to \`theme.error\`, \`layout.error\` or \`mods.error\` here, which it deletes once the
file checks out again.

${themeGuide()}
${layoutGuide()}
${modsGuide()}`;
}

/** What changes whenever `path` is saved, replaced or removed. */
function signature(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat === undefined ? null : `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch {
    // Unreadable: the read that follows says why.
    return null;
  }
}

interface FileRead<T> {
  readonly value: T | null;
  readonly problem: string | null;
}

/** One of the folder's files, and the error file the server keeps beside it. */
class UiFile<T> {
  readonly path: string;
  readonly #errorPath: string;
  readonly #read: () => FileRead<T>;
  /** What this server last left in the error file; undefined until it has written or removed it. */
  #error: string | null | undefined;

  constructor(dir: string, name: string, errorName: string, read: () => FileRead<T>) {
    this.path = join(dir, name);
    this.#errorPath = join(dir, errorName);
    this.#read = read;
  }

  /** The file read again: what it sets, or `last` while it doesn't check out, and why it doesn't. */
  refresh(last: T | null): FileRead<T> {
    const read = this.#read();
    this.#writeError(read.problem);
    return { value: read.problem === null ? read.value : last, problem: read.problem };
  }

  #writeError(problem: string | null): void {
    if (problem === this.#error) return;
    try {
      if (problem === null) rmSync(this.#errorPath, { force: true });
      else writeDataFile(this.#errorPath, `${problem}\n`);
      this.#error = problem;
    } catch (error) {
      logger.warning(`[ui] Couldn't update ${this.#errorPath}: ${errorText(error)}`);
    }
  }
}

/** Why a change to mods.json was refused. */
export type ModChangeRefusal = "invalid-mods" | "unknown-mod";

export class UiFolder {
  readonly dir: string;
  readonly #theme: UiFile<UiTheme>;
  readonly #layout: UiFile<UiLayout>;
  readonly #mods: UiFile<ModsFile>;
  #state: UiState = {
    theme: null,
    themeProblem: null,
    layout: null,
    layoutProblem: null,
    mods: [],
    modsProblem: null,
  };
  /** mods.json as it last checked out. */
  #on: ModsFile | null = null;
  /** The files' signatures as the last read found them. */
  #read: string | undefined;
  readonly #listeners = new Set<(state: UiState) => void>();
  #poll: ReturnType<typeof setInterval> | undefined;
  #settle: ReturnType<typeof setTimeout> | undefined;

  constructor(dir: string = uiDir()) {
    this.dir = dir;
    this.#theme = new UiFile(dir, THEME_FILE, THEME_ERROR_FILE, () => {
      const read = readTheme(dir);
      return { value: read.theme, problem: read.problem };
    });
    this.#layout = new UiFile(dir, LAYOUT_FILE, LAYOUT_ERROR_FILE, () => {
      const read = readLayout(dir);
      return { value: read.layout, problem: read.problem };
    });
    this.#mods = new UiFile(dir, MODS_FILE, MODS_ERROR_FILE, () => {
      const read = readMods(dir);
      return { value: read.mods, problem: read.problem };
    });
  }

  /** Writes the folder's guide and mods' types for this version, reads its files, follows them. */
  start(): void {
    try {
      writeDataFile(join(this.dir, "AGENTS.md"), uiGuide());
      writeDataFile(join(this.dir, "CLAUDE.md"), "@AGENTS.md\n");
      writeDataFile(join(modsDir(this.dir), MOD_TYPES), modTypes(manifest.version));
    } catch (error) {
      logger.warning(`[ui] Couldn't write the guide in ${this.dir}: ${errorText(error)}`);
    }
    this.refresh();
    this.#poll = setInterval(() => {
      if (this.#signature() === this.#read) return;
      clearTimeout(this.#settle);
      this.#settle = setTimeout(() => this.refresh(), SETTLE_MS);
    }, POLL_MS);
    // The server's own sockets keep it running.
    this.#poll.unref();
  }

  stop(): void {
    clearInterval(this.#poll);
    clearTimeout(this.#settle);
  }

  #signature(): string {
    const mods = modsDir(this.dir);
    let names: string[] = [];
    try {
      names = readdirSync(mods).sort();
    } catch {
      // No mods folder: nothing in it to follow.
    }
    const each = names.map((name) =>
      [
        name,
        ...[MOD_MAIN, MOD_ERROR, MOD_ORIGIN].map((file) => signature(join(mods, name, file))),
      ].join(":"),
    );
    return [this.#theme.path, this.#layout.path, this.#mods.path]
      .map(signature)
      .concat(each)
      .join("|");
  }

  /**
   * Reads the files again and tells every follower when that changes what they show. A file that
   * doesn't check out keeps what it last set whole, and its problem goes to the error file.
   */
  refresh(): UiState {
    // Taken before the reads: a save landing during them shows as a change at the next poll.
    this.#read = this.#signature();
    const theme = this.#theme.refresh(this.#state.theme);
    const layout = this.#layout.refresh(this.#state.layout);
    const mods = this.#mods.refresh(this.#on);
    this.#on = mods.value;
    const next: UiState = {
      theme: theme.value,
      themeProblem: theme.problem,
      layout: layout.value,
      layoutProblem: layout.problem,
      mods: this.#modList(mods.value?.on ?? []),
      modsProblem: mods.problem,
    };
    if (JSON.stringify(next) !== JSON.stringify(this.#state)) {
      this.#state = next;
      for (const listener of this.#listeners) listener(next);
    }
    return this.#state;
  }

  /** Every mod: those `on` names first, in its order, then the rest of the folder's by name. */
  #modList(on: readonly string[]): UiMod[] {
    const found = findMods(this.dir);
    for (const mod of found) {
      // A main.error about a main.js saved since says nothing now, to the app or an agent.
      const path = join(modsDir(this.dir), mod.name, MOD_ERROR);
      if (mod.error === null && signature(path) !== null) rmSync(path, { force: true });
    }
    const wire = (mod: ReturnType<typeof modFound>, isOn: boolean): UiMod => ({
      name: mod.name,
      on: isOn,
      hash: mod.hash,
      problem: mod.problem,
      error: mod.error,
      origin: mod.origin,
    });
    return [
      ...on.map((name) =>
        wire(found.find((mod) => mod.name === name) ?? modFound(name, this.dir), true),
      ),
      ...found.filter((mod) => !on.includes(mod.name)).map((mod) => wire(mod, false)),
    ];
  }

  /** `name`'s main.js as a page loads it, or null without one it can. */
  modSource(name: string): { readonly source: string; readonly hash: string } | null {
    const read = readModSource(name, this.dir);
    return "problem" in read ? null : read;
  }

  /**
   * Keeps what a page found wrong with `name`'s main.js in its main.error, with the hash of the
   * main.js it is about, so saving it again starts it over. A report about a main.js since saved
   * again changes nothing.
   */
  reportModError(name: string, hash: string, message: string): UiState {
    const mod = modFound(name, this.dir);
    const text = message.trim().slice(0, MAX_MOD_ERROR_CHARS);
    if (mod.hash === null || mod.hash !== hash || text === "" || mod.error === text) {
      return this.#state;
    }
    writeDataFile(join(modsDir(this.dir), name, MOD_ERROR), modErrorText(text, hash));
    return this.refresh();
  }

  /** Turns `name` on, at the end of mods.json's list, or off. */
  setModOn(name: string, on: boolean): UiState | ModChangeRefusal {
    const read = readMods(this.dir);
    if (read.problem !== null) return "invalid-mods";
    if (on && !findMods(this.dir).some((mod) => mod.name === name)) return "unknown-mod";
    const list = read.mods?.on ?? [];
    if (list.includes(name) !== on) {
      const next = on ? [...list, name] : list.filter((each) => each !== name);
      if (next.length === 0) rmSync(this.#mods.path, { force: true });
      else writeDataFile(this.#mods.path, modsText({ on: next }));
    }
    return this.refresh();
  }

  /** The state now, then each change, a line of JSON each, until the page goes. */
  live(): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let listener: ((state: UiState) => void) | undefined;
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (state: UiState): void => {
          controller.enqueue(encoder.encode(`${JSON.stringify(state)}\n`));
        };
        send(this.refresh());
        listener = send;
        this.#listeners.add(send);
      },
      cancel: () => {
        if (listener !== undefined) this.#listeners.delete(listener);
      },
    });
  }
}
