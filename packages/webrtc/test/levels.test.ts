// Her audio's levels: a frame's loudness in dBFS, and the runs they go out in.
import { describe, expect, test } from "vitest";
import {
  frameDbfs,
  MOUTH_BATCH_FRAMES,
  MOUTH_GATE_DB,
  MOUTH_HANGOVER_FRAMES,
  MouthLevels,
} from "../src/levels.ts";

/** 20 ms at 24 kHz. */
const FRAME = 480;
const SILENT = new Int16Array(FRAME);

/** A 440 Hz sine peaking at `amplitude`. */
function sine(amplitude: number): Int16Array {
  return Int16Array.from({ length: FRAME }, (_, n) =>
    Math.round(amplitude * Math.sin((2 * Math.PI * 440 * n) / 24_000)),
  );
}

/** A frame whose level is `db`. */
function at(db: number): Int16Array {
  return new Int16Array(FRAME).fill(Math.round(32768 * 10 ** (db / 20)));
}

/** The batches a MouthLevels sends for `frames`. */
function batches(frames: readonly Int16Array[]): number[][] {
  const sent: number[][] = [];
  const levels = new MouthLevels((batch) => sent.push([...batch]));
  for (const frame of frames) levels.frame(frame);
  return sent;
}

const silence = (frames: number): Int16Array[] => Array<Int16Array>(frames).fill(SILENT);

describe("frameDbfs", () => {
  test("a sine reads its RMS, 3 dB under its peak", () => {
    // 20·log10(8000 / 32768) − 3.01
    expect(Math.abs(frameDbfs(sine(8000)) - -15.26)).toBeLessThanOrEqual(1);
    expect(frameDbfs(sine(8000))).toBe(-15);
    expect(frameDbfs(sine(32767))).toBe(-3);
    expect(frameDbfs(sine(800))).toBe(-35);
  });

  test("silence is -100, and nothing reads under it or over 0", () => {
    expect(frameDbfs(SILENT)).toBe(-100);
    expect(frameDbfs(new Int16Array(0))).toBe(-100);
    const faint = new Int16Array(FRAME);
    faint[7] = 1;
    expect(frameDbfs(faint)).toBe(-100);
    expect(frameDbfs(new Int16Array(FRAME).fill(1))).toBe(-90);
    expect(frameDbfs(new Int16Array(FRAME).fill(-32768))).toBe(0);
  });
});

describe("MouthLevels", () => {
  test("the silence between her turns sends nothing", () => {
    expect(batches(silence(200))).toEqual([]);
  });

  test("a run goes out three frames a batch in order, and ends on a short batch of silence", () => {
    const run = [at(-12), at(-20), at(-31), at(-18), ...silence(MOUTH_HANGOVER_FRAMES)];
    expect(batches([...silence(5), ...run, ...silence(50)])).toEqual([
      [-12, -20, -31],
      [-18, -100, -100],
      [-100, -100, -100],
      [-100, -100, -100],
      [-100, -100],
    ]);
    expect(MOUTH_BATCH_FRAMES).toBe(3);
  });

  test("a pause shorter than the hangover stays in the run, and the next run starts afresh", () => {
    const pause = silence(MOUTH_HANGOVER_FRAMES - 1);
    const sent = batches([
      at(-20),
      ...pause,
      at(-25),
      ...silence(MOUTH_HANGOVER_FRAMES),
      ...silence(3),
      at(-30),
    ]);
    expect(sent.flat()).toEqual([
      -20,
      ...Array(MOUTH_HANGOVER_FRAMES - 1).fill(-100),
      -25,
      ...Array(MOUTH_HANGOVER_FRAMES).fill(-100),
    ]);
    // 21 frames: seven full batches, and the frame that starts the next run still waits for two more.
    expect(sent.map((batch) => batch.length)).toEqual(Array(7).fill(3));
  });

  test("a frame at or under the gate is silence: it starts no run, and reads -100 inside one", () => {
    expect(batches([at(MOUTH_GATE_DB), at(MOUTH_GATE_DB - 3), ...silence(20)])).toEqual([]);
    expect(batches([at(MOUTH_GATE_DB + 1), at(MOUTH_GATE_DB), at(-40)])).toEqual([
      [MOUTH_GATE_DB + 1, -100, -40],
    ]);
  });
});
