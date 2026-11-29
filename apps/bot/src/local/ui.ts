// The app's look on this computer, <data home>/ui: the guide agents read there, written at each
// start, and theme.json as the app's pages apply it, read again whenever it is saved.
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { errorText, logger } from "@eidolon/config";
import { readTheme, THEME_ERROR_FILE, THEME_FILE, uiDir, uiGuide } from "@eidolon/config/ui-theme";
import type { UiState } from "./api.ts";
import { writeDataFile } from "./write.ts";

// Polled, not watched: macOS's FSEvents hands a folder watch a save some 200 ms late when idle, and
// past 20 s under heavy disk use, as a full test run showed. A stat this often costs nothing.
const POLL_MS = 300;
/** A save can be a burst of writes, a truncate and then the text: read once it has settled. */
const SETTLE_MS = 80;

/** What changes whenever theme.json is saved, replaced or removed. */
function signature(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat === undefined ? null : `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch {
    // Unreadable: the read that follows says why.
    return null;
  }
}

export class UiFolder {
  readonly dir: string;
  readonly #file: string;
  #state: UiState = { theme: null, themeProblem: null };
  /** theme.json's signature as the last read found it. */
  #read: string | null = null;
  /** What this server last left in theme.error; undefined until it has written or removed it. */
  #error: string | null | undefined;
  readonly #listeners = new Set<(state: UiState) => void>();
  #poll: ReturnType<typeof setInterval> | undefined;
  #settle: ReturnType<typeof setTimeout> | undefined;

  constructor(dir: string = uiDir()) {
    this.dir = dir;
    this.#file = join(dir, THEME_FILE);
  }

  /** Writes the folder's guide for this version, reads theme.json and follows its saves. */
  start(): void {
    try {
      writeDataFile(join(this.dir, "AGENTS.md"), uiGuide());
      writeDataFile(join(this.dir, "CLAUDE.md"), "@AGENTS.md\n");
    } catch (error) {
      logger.warning(`[ui] Couldn't write the guide in ${this.dir}: ${errorText(error)}`);
    }
    this.refresh();
    this.#poll = setInterval(() => {
      if (signature(this.#file) === this.#read) return;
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

  /**
   * Reads theme.json again and tells every follower when that changes what they show. A file that
   * doesn't check out keeps the theme last read whole, and its problem goes to theme.error.
   */
  refresh(): UiState {
    // Taken before the read: a save landing during it shows as a change at the next poll.
    this.#read = signature(this.#file);
    const read = readTheme(this.dir);
    this.#writeError(read.problem);
    const next: UiState = {
      theme: read.problem === null ? read.theme : this.#state.theme,
      themeProblem: read.problem,
    };
    if (JSON.stringify(next) !== JSON.stringify(this.#state)) {
      this.#state = next;
      for (const listener of this.#listeners) listener(next);
    }
    return this.#state;
  }

  #writeError(problem: string | null): void {
    if (problem === this.#error) return;
    const path = join(this.dir, THEME_ERROR_FILE);
    try {
      if (problem === null) rmSync(path, { force: true });
      else writeDataFile(path, `${problem}\n`);
      this.#error = problem;
    } catch (error) {
      logger.warning(`[ui] Couldn't update ${path}: ${errorText(error)}`);
    }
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
