import { Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { measure } from "../src/metrics.ts";
import { readGlb, readVrma, writeVrma } from "../src/vrma.ts";

/** A GLB from a JSON chunk and a BIN chunk. */
function repack(json: object, bin: Uint8Array): Uint8Array {
  const raw = new TextEncoder().encode(JSON.stringify(json));
  const jsonBytes = new Uint8Array((raw.length + 3) & ~3).fill(0x20);
  jsonBytes.set(raw);
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  dv.setUint32(20 + jsonBytes.length, bin.length, true);
  dv.setUint32(24 + jsonBytes.length, 0x004e4942, true);
  out.set(bin, 28 + jsonBytes.length);
  return out;
}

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

describe("VRMA files", () => {
  test("a written clip reads back as the same normalized rotations and hips", () => {
    const { spine, hips } = clip(31);
    const bytes = writeVrma({
      fps: 30,
      frames: 31,
      rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0], chest: [0, 0.1, 0] },
      rotations: { spine },
      hips,
      generator: "test",
    });
    const anim = readVrma(bytes);
    expect(anim.bones).toEqual(["hips", "spine", "chest"]);
    expect(anim.duration).toBeCloseTo(1, 5);
    expect(anim.restHipsY).toBeCloseTo(0.9, 5);
    const track = anim.rotations.get("spine")!;
    expect(Array.from(track.values.slice(-4)).map((v) => Number(v.toFixed(5)))).toEqual(
      Array.from(spine.slice(-4)).map((v) => Number(v.toFixed(5))),
    );
    expect(anim.hips?.values[anim.hips.values.length - 1]).toBeCloseTo(0.3, 5);
  });

  test("a node's rest rotation counts as its T-pose", () => {
    // The track holds the node's whole local rotation; a frame equal to the rest is identity.
    const rest = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    const spine = new Float32Array(8);
    rest.toArray(spine, 0);
    rest.toArray(spine, 4);
    const bytes = writeVrma({
      fps: 30,
      frames: 2,
      rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0] },
      rotations: { spine },
      hips: new Float32Array([0, 0.9, 0, 0, 0.9, 0]),
      generator: "test",
    });
    const { json, bin } = readGlb(bytes);
    json.nodes![1]!.rotation = rest.toArray();
    const anim = readVrma(repack(json, bin!));
    const first = new Quaternion().fromArray(anim.rotations.get("spine")!.values, 0);
    expect(first.angleTo(new Quaternion())).toBeCloseTo(0, 5);
  });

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

  test("anything but a binary glTF is refused", () => {
    expect(() => readVrma(new TextEncoder().encode("not a glb"))).toThrow(/binary glTF/);
  });
});
