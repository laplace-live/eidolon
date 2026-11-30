// The calling sound, looped from "Calling…" until she first speaks, on the shell's AudioContext,
// which the Call click made or resumed. Her sound is read as the call is placed, as her model is.
import type { CallPhase } from "./phase";

const FADE_IN_S = 0.01;
const FADE_OUT_S = 0.12;

/**
 * The offer is out and no one has answered. A group call, which no one greets, is answered as it
 * comes up, so it rings only while it connects.
 */
export function ringing(phase: CallPhase): boolean {
  return phase.name === "connecting" || (phase.name === "live" && phase.answeredAt === null);
}

interface Playing {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
}

export class CallRing {
  #sound: Promise<AudioBuffer | null> = Promise.resolve(null);
  #playing: Playing | null = null;
  /** Bumped by each start and stop: a start still waiting on its sound gives up on a newer one. */
  #turn = 0;

  /** As the call is placed: fetches and decodes its sound, so it rings as soon as the offer is out. */
  prepare(load: () => Promise<AudioBuffer | null>): void {
    // A sound that won't load or decode leaves the call silent, as it was before it had one.
    this.#sound = load().catch(() => null);
  }

  start(context: AudioContext): void {
    if (this.#playing !== null) return;
    const turn = ++this.#turn;
    void this.#sound.then((buffer) => {
      if (buffer === null || turn !== this.#turn || this.#playing !== null) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      const now = context.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + FADE_IN_S);
      source.connect(gain);
      gain.connect(context.destination);
      source.start(now);
      this.#playing = { source, gain };
    });
  }

  /** Fades it out; one still loading never starts. */
  stop(): void {
    this.#turn++;
    const playing = this.#playing;
    if (playing === null) return;
    this.#playing = null;
    const { source, gain } = playing;
    const now = gain.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
    source.stop(now + FADE_OUT_S);
    // A call that ends while it rings suspends the context at once, holding the fade and the stop
    // until the next call resumes it.
    setTimeout(
      () => {
        source.stop();
        gain.disconnect();
      },
      FADE_OUT_S * 1000 + 50,
    );
  }
}
