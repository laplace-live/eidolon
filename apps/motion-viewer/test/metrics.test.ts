import { readVrma, writeVrma } from "@laplace.live/eidolon-sdk/avatar";
import { Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { measure } from "../src/metrics.ts";

function clip(frames: number) {
  const spine = new Float32Array(frames * 4);
  const hips = new Float32Array(frames * 3);
  const q = new Quaternion();
  for (let f = 0; f < frames; f++) {
    q.setFromAxisAngle(new Vector3(1, 0, 0), (f / (frames - 1)) * 0.5).toArray(spine, f * 4);
    hips.set([0, 0.9, f * 0.01], f * 3);
  }
  return { spine, hips };
}

describe("clip metrics", () => {
  test("metrics see travel, shake and the fingers a clip lacks", () => {
    const { spine, hips } = clip(61);
    const anim = readVrma(
      writeVrma({
        fps: 30,
        frames: 61,
        rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0] },
        rotations: { spine },
        hips,
        generator: "test",
      }),
    );
    const m = measure(anim);
    expect(m.duration).toBe(2);
    expect(m.travel).toBeCloseTo(0.6 / 0.9, 1);
    // A clean ramp only shakes where the smoothing window clamps at its ends; mocap reads 0.2°+.
    expect(m.jitter).toBeLessThan(0.1);
    expect(m.fingers).toBe(false);
    expect(m.upperChest).toBe(false);
  });
});
