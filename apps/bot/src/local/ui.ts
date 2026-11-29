// The app's look and layout on this computer, <data home>/ui: the guide agents read there, written
// at each start, and theme.json and layout.json as the app's pages apply them, read again whenever
// one is saved.
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { errorText, logger } from "@eidolon/config";
import { uiDir } from "@eidolon/config/ui";
import { LAYOUT_ERROR_FILE, LAYOUT_FILE, layoutGuide, readLayout } from "@eidolon/config/ui-layout";
import { readTheme, THEME_ERROR_FILE, THEME_FILE, themeGuide } from "@eidolon/config/ui-theme";
import type { UiLayout, UiState, UiTheme } from "./api.ts";
import { writeDataFile } from "./write.ts";

// Polled, not watched: macOS's FSEvents hands a folder watch a save some 200 ms late when idle, and
// past 20 s under heavy disk use, as a full test run showed. A stat this often costs nothing.
const POLL_MS = 300;
/** A save can be a burst of writes, a truncate and then the text: read once it has settled. */
const SETTLE_MS = 80;

/** The folder's AGENTS.md: how its files work, for whichever agent works there. */
export function uiGuide(): string {
  return `# The app's look and layout

LAPLACE Eidolon's app, in its window or a browser tab, takes its colors from \`theme.json\` here
and its layout from \`layout.json\`. Eidolon writes this file and \`CLAUDE.md\` again each time it
starts: change \`theme.json\` and \`layout.json\`, never these two.

Every window of the app open on this computer applies either file as soon as it is saved, and
keeps it across restarts. A file that doesn't check out changes nothing: the app keeps what it had
and writes why to \`theme.error\` or \`layout.error\` here, which it deletes once the file checks
out again.

${themeGuide()}
${layoutGuide()}`;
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

export class UiFolder {
  readonly dir: string;
  readonly #theme: UiFile<UiTheme>;
  readonly #layout: UiFile<UiLayout>;
  #state: UiState = { theme: null, themeProblem: null, layout: null, layoutProblem: null };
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
  }

  /** Writes the folder's guide for this version, reads its files and follows their saves. */
  start(): void {
    try {
      writeDataFile(join(this.dir, "AGENTS.md"), uiGuide());
      writeDataFile(join(this.dir, "CLAUDE.md"), "@AGENTS.md\n");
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
    return `${signature(this.#theme.path)}|${signature(this.#layout.path)}`;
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
    const next: UiState = {
      theme: theme.value,
      themeProblem: theme.problem,
      layout: layout.value,
      layoutProblem: layout.problem,
    };
    if (JSON.stringify(next) !== JSON.stringify(this.#state)) {
      this.#state = next;
      for (const listener of this.#listeners) listener(next);
    }
    return this.#state;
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
