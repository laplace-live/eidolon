// Her audio's loudness, for a client whose avatar can't read its own audio track (a WebView beside
// native WebRTC): one level per 20 ms frame as sent, batched, and only while she is audible.

/** Frames a batch carries: one message every 60 ms. */
export const MOUTH_BATCH_FRAMES = 3;
/** A frame at or under this many dBFS reads as silence. */
export const MOUTH_GATE_DB = -70;
/** Silent frames in a row that end a run: 200 ms. */
export const MOUTH_HANGOVER_FRAMES = 10;
const MOUTH_SILENCE_DB = -100;

/**
 * The RMS of `pcm` in whole dBFS, from -100 (silence) to 0 (a full-scale square wave): the scale
 * the SDK's `loudnessOf` reads a track on, which its mouth curve is tuned for.
 */
export function frameDbfs(pcm: Int16Array): number {
  let squares = 0;
  for (let i = 0; i < pcm.length; i++) squares += pcm[i]! * pcm[i]!;
  if (squares === 0) return MOUTH_SILENCE_DB;
  const db = Math.round(10 * Math.log10(squares / pcm.length / 32768 ** 2));
  return Math.max(MOUTH_SILENCE_DB, Math.min(0, db));
}

/**
 * Her frames' levels in runs, each batch handed to `send`. A run starts at the first frame over
 * the gate and carries every frame from there, the silent ones as -100, so a client can play them
 * 20 ms apart. It ends at MOUTH_HANGOVER_FRAMES silent frames in a row, its last batch sent short:
 * between runs nothing is sent, though the transport's silence goes on.
 */
export class MouthLevels {
  readonly #send: (levels: readonly number[]) => void;
  #batch: number[] = [];
  #open = false;
  #quiet = 0;

  constructor(send: (levels: readonly number[]) => void) {
    this.#send = send;
  }

  /** One frame, as it is sent. */
  frame(pcm: Int16Array): void {
    const db = frameDbfs(pcm);
    const silent = db <= MOUTH_GATE_DB;
    if (silent && !this.#open) return;
    this.#open = true;
    this.#quiet = silent ? this.#quiet + 1 : 0;
    this.#batch.push(silent ? MOUTH_SILENCE_DB : db);
    const over = this.#quiet === MOUTH_HANGOVER_FRAMES;
    if (over) this.#open = false;
    if (over || this.#batch.length === MOUTH_BATCH_FRAMES) {
      const batch = this.#batch;
      this.#batch = [];
      this.#send(batch);
    }
  }
}
