import { readVrma, writeVrma } from "@laplace.live/eidolon-sdk/avatar";
import { Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { measure } from "../src/metrics.ts";

/** A 30 fps clip: the spine turns 0.5 rad (28.6°) from first frame to last, the hips 1 cm a frame. */
function clip(frames: number) {
  const spine = new Float32Array(frames * 4);
  const hips = new Float32Array(frames * 3);
  const q = new Quaternion();
  for (let f = 0; f < frames; f++) {
    q.setFromAxisAngle(new Vector3(1, 0, 0), (f / (frames - 1)) * 0.5).toArray(spine, f * 4);
    hips.set([0, 0.9, f * 0.01], f * 3);
  }
  return readVrma(
    writeVrma({
      fps: 30,
      frames,
      rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0] },
      rotations: { spine },
      hips,
      generator: "test",
    }),
  );
}

describe("clip metrics", () => {
  test("metrics see travel, shake and the fingers a clip lacks", () => {
    const m = measure(clip(61));
    expect(m.duration).toBe(2);
    expect(m.travel).toBeCloseTo(0.6 / 0.9, 1);
    // A clean ramp only shakes where the smoothing window clamps at its ends; mocap reads 0.2°+.
    expect(m.jitter).toBeLessThan(0.1);
    expect(m.fingers).toBe(false);
    expect(m.upperChest).toBe(false);
  });

  test("the loop seam reaches the last frame when the end time rounds under it", () => {
    // 32 frames end at 31/30 s, a float32 just under it, as almost half the library's clips do.
    expect(measure(clip(32)).seamDeg).toBe(28.6);
  });
});
