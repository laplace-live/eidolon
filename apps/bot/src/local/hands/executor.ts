// What runs Skydive's actions on this computer, whatever the OS: the session hands it each pointer
// and key action in turn and answers Skydive with what it says.
import type { HandsView } from "../api.ts";
import type { HandsAction } from "./commands.ts";
import type { SkydiveRefusal } from "./skydive.ts";

export type ActionResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

export interface HandsExecutor {
  /** Null once it can act on this computer; else why no session may open. */
  prepare(): Promise<SkydiveRefusal | null>;
  /** The keys held down, in the order they went down: what a press is made with. */
  readonly held: readonly string[];
  /**
   * A pointer or key action: move, click, hold, release, scroll, press, hotkey or text. A failure
   * carries the code Skydive is told: `failed` when some of it may be done all the same, `takeover`
   * when the owner moved the pointer since the last action. Any but `failed` did nothing.
   */
  run(action: HandsAction, view: HandsView): Promise<ActionResult>;
  /** Lets go of every key and button it holds down, and gives the owner's pointer back. */
  release(): Promise<void>;
  /** `listener` hears the owner take the pointer back while a request runs. */
  onTakeover(listener: () => void): void;
  /** Notes the app in front, which typing into the composer is about to take the keyboard from. */
  noteFront(): Promise<void>;
  /** Brings the noted app forward again, for the keys Skydive is about to press. */
  restoreFront(): Promise<void>;
  close(): void;
}

/**
 * An executor that only says what it would do (EIDOLON_SKYDIVE_DRY): every action is logged and
 * answered done, and nothing on this computer moves. For checking a Skydive session end to end.
 */
export class DryHands implements HandsExecutor {
  readonly #keys: string[] = [];
  readonly #log: (line: string) => void;

  constructor(log: (line: string) => void) {
    this.#log = log;
  }

  get held(): readonly string[] {
    return this.#keys;
  }

  async prepare(): Promise<SkydiveRefusal | null> {
    return null;
  }

  async run(action: HandsAction): Promise<ActionResult> {
    if (action.kind === "hold" && action.key !== null) this.#keys.push(action.key);
    if (action.kind === "release") this.#keys.length = 0;
    this.#log(`[skydive] Would ${action.kind}: ${JSON.stringify(action)}`);
    return { ok: true };
  }

  async release(): Promise<void> {
    this.#keys.length = 0;
  }

  onTakeover(): void {}

  async noteFront(): Promise<void> {}

  async restoreFront(): Promise<void> {}

  close(): void {}
}
