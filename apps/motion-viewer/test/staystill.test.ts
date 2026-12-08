import { readVrma } from "@laplace.live/eidolon-sdk/avatar";
import { Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { parseBvh, poseAt } from "../src/bvh.ts";
import { stayStillToVrma } from "../src/staystill.ts";

// FreeMoCap's skeleton: a Z-up T-pose rest facing -Y, meters. The toes and heels end on the floor.
function leg(side: "L" | "R", x: number): string {
  return `JOINT pelvis.${side} { OFFSET 0 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
    JOINT thigh.${side} { OFFSET ${x} 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
      JOINT shin.${side} { OFFSET 0 0 -0.42 CHANNELS 3 Xrotation Yrotation Zrotation
        JOINT foot.${side} { OFFSET 0 0 -0.4 CHANNELS 3 Xrotation Yrotation Zrotation
          End Site { OFFSET 0 -0.15 -0.08 } }
        JOINT heel.02.${side} { OFFSET 0 0 -0.4 CHANNELS 3 Xrotation Yrotation Zrotation
          End Site { OFFSET 0 0.03 -0.08 } } } } }`;
}
function arm(side: "L" | "R", x: number): string {
  return `JOINT shoulder.${side} { OFFSET 0 0 0.3 CHANNELS 3 Xrotation Yrotation Zrotation
    JOINT upper_arm.${side} { OFFSET ${0.18 * x} 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
      JOINT forearm.${side} { OFFSET ${0.3 * x} 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
        JOINT hand.${side} { OFFSET ${0.27 * x} 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
          End Site { OFFSET ${0.1 * x} 0 0 } } } } }`;
}
const HIERARCHY = `HIERARCHY
ROOT pelvis { OFFSET 0 0 0.9 CHANNELS 6 Xposition Yposition Zposition Xrotation Yrotation Zrotation
  ${leg("R", -0.1)}
  ${leg("L", 0.1)}
  JOINT spine { OFFSET 0 0 0 CHANNELS 3 Xrotation Yrotation Zrotation
    JOINT spine.001 { OFFSET 0 0 0.3 CHANNELS 3 Xrotation Yrotation Zrotation
      JOINT neck { OFFSET 0 0 0.3 CHANNELS 3 Xrotation Yrotation Zrotation
        JOINT face { OFFSET 0 0 0.25 CHANNELS 3 Xrotation Yrotation Zrotation
          End Site { OFFSET 0 -0.1 0 } } }
      ${arm("R", -1)}
      ${arm("L", 1)} } } }`;

/** Joint order: pelvis, then the depth-first order above; `bends` sets one joint's X rotation. */
function bvh(frames: readonly Record<string, number>[]): string {
  const parsed = parseBvh(`${HIERARCHY}\nMOTION\nFrames: 0\nFrame Time: 0.0333333\n`);
  const rows = frames.map((bends) =>
    parsed.joints
      .flatMap((j) =>
        j.parent < 0
          ? // Standing in the Y-up world: the rest's Z-up turned by -90° about X.
            [0, 0.9, -0.9, -90, 0, 0]
          : [bends[j.name] ?? 0, 0, 0],
      )
      .join(" "),
  );
  return `${HIERARCHY}\nMOTION\nFrames: ${frames.length}\nFrame Time: 0.0333333\n${rows.join("\n")}\n`;
}

describe("StayStill's FreeMoCap BVH", () => {
  test("forward kinematics stand the rest pose up, toes forward on the floor", () => {
    const parsed = parseBvh(bvh([{}]));
    const pose = poseAt(parsed, 0);
    const foot = parsed.joints.findIndex((j) => j.name === "foot.R");
    const toe = new Vector3()
      .fromArray(parsed.joints[foot]!.end!)
      .applyQuaternion(pose[foot]!.q)
      .add(pose[foot]!.p);
    expect(toe.y).toBeCloseTo(0, 5);
    expect(toe.z).toBeGreaterThan(0.1);
  });

  test("a standing frame is the T-pose: every bone at identity, hips at their height", () => {
    const anim = readVrma(stayStillToVrma(parseBvh(bvh([{}, {}]))).vrma);
    expect(anim.restHipsY).toBeCloseTo(0.9, 5);
    expect(anim.hips?.values[1]).toBeCloseTo(0.9, 3);
    for (const [bone, track] of anim.rotations) {
      const q = new Quaternion().fromArray(track.values, 0);
      expect(q.angleTo(new Quaternion()), bone).toBeLessThan(1e-4);
    }
    // Wrists stay straight: the dataset's hand rotations aren't usable.
    expect(anim.rotations.has("leftHand")).toBe(false);
  });

  test("a knee bend lands on the lower leg alone, about the side-to-side axis", () => {
    const frames = Array.from({ length: 9 }, () => ({ "shin.R": 45 }));
    const anim = readVrma(stayStillToVrma(parseBvh(bvh(frames))).vrma);
    const knee = new Quaternion().fromArray(anim.rotations.get("rightLowerLeg")!.values, 16);
    expect((knee.angleTo(new Quaternion()) * 180) / Math.PI).toBeCloseTo(45, 1);
    expect(Math.abs(new Vector3(knee.x, knee.y, knee.z).normalize().x)).toBeGreaterThan(0.99);
    const thigh = new Quaternion().fromArray(anim.rotations.get("rightUpperLeg")!.values, 16);
    expect(thigh.angleTo(new Quaternion())).toBeLessThan(1e-4);
  });
});
