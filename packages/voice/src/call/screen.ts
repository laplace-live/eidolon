// The screen a caller shares on a call: the app puts in each frame they send, and her turns read
// the latest. Kept in memory for the call alone; nothing writes a frame to the chat.

/** The caller's shared screen: its latest frame, or none while they share nothing. */
export class SharedScreen {
  #frame: string | null = null;
  readonly #watchers = new Set<(frame: string | null) => void>();

  /** The latest frame as a data URL, or null while nothing is shared. */
  get frame(): string | null {
    return this.#frame;
  }

  /** The caller's screen now: `bytes` of an image whose type is `mime`. */
  show(bytes: Uint8Array, mime: string): void {
    this.#set(`data:${mime};base64,${Buffer.from(bytes).toString("base64")}`);
  }

  stop(): void {
    if (this.#frame !== null) this.#set(null);
  }

  /** Calls `watcher` with each frame, and null once sharing stops, until it is unwatched. */
  watch(watcher: (frame: string | null) => void): () => void {
    this.#watchers.add(watcher);
    return () => this.#watchers.delete(watcher);
  }

  #set(frame: string | null): void {
    this.#frame = frame;
    for (const watcher of this.#watchers) watcher(frame);
  }
}
