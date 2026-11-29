// The composer's word to the server that the viewer is typing, which a group's answer waits on.

/**
 * At most one signal a second: the server waits 1.5 s of quiet after the last (HOLD_MS), so one
 * each second keeps it waiting while keys are pressed.
 */
export const TYPING_SIGNAL_MS = 1000;

/**
 * Signals while the draft holds words: at once, then at most once each TYPING_SIGNAL_MS, a key
 * pressed since the last going out at the end of that second.
 */
export class TypingSignal {
  #last = Number.NEGATIVE_INFINITY;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #send: (() => void) | undefined;

  /**
   * The draft is now `text`, through `send` where an answer may wait on the viewer; none goes out
   * for an empty draft, and one still due is dropped.
   */
  typed(text: string, send: (() => void) | undefined): void {
    if (send === undefined || text.trim() === "") {
      this.cancel();
      return;
    }
    this.#send = send;
    if (this.#timer !== undefined) return;
    const wait = this.#last + TYPING_SIGNAL_MS - Date.now();
    if (wait <= 0) {
      this.#fire();
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#fire();
    }, wait);
  }

  /** Drops the signal still due. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #fire(): void {
    this.#last = Date.now();
    this.#send?.();
  }
}
