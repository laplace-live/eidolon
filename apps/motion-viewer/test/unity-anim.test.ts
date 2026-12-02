import { Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import {
  boneRotation,
  evalCurve,
  isHumanoid,
  MUSCLE_BONES,
  parseUnityAnim,
  unityAnimToVrma,
} from "../src/unity-anim.ts";
import { readVrma } from "../src/vrma.ts";

const MUSCLES = [
  "Spine Front-Back",
  "Spine Left-Right",
  "Spine Twist Left-Right",
  "Chest Front-Back",
  "Neck Nod Down-Up",
  "Head Nod Down-Up",
  "Left Upper Leg Front-Back",
  "Right Upper Leg Front-Back",
  "Left Lower Leg Stretch",
  "Right Lower Leg Stretch",
  "Left Arm Down-Up",
  "Right Arm Down-Up",
];

type Key = readonly [time: number, value: number, slope?: number];

/** A text AnimationClip; `old` writes each curve the way older Unity versions did. */
function anim(curves: Readonly<Record<string, readonly Key[]>>, stop: number, old = false): string {
  const lines = [
    "%YAML 1.1",
    "--- !u!74 &7400000",
    "AnimationClip:",
    "  m_Name: Test",
    "  m_FloatCurves:",
  ];
  for (const [attribute, keys] of Object.entries(curves)) {
    lines.push(old ? "  - curve:" : "  - serializedVersion: 2\n    curve:");
    lines.push("      serializedVersion: 2", "      m_Curve:");
    for (const [t, v, slope = 0] of keys) {
      lines.push(
        "      - serializedVersion: 3",
        `        time: ${t}`,
        `        value: ${v}`,
        `        inSlope: ${slope}`,
        `        outSlope: ${slope}`,
        "        tangentMode: 0",
      );
    }
    lines.push(`    attribute: ${attribute}`, "    path: ", "    classID: 95");
  }
  lines.push(
    "  m_PPtrCurves: []",
    "  m_AnimationClipSettings:",
    `    m_StopTime: ${stop}`,
    "    m_LoopTime: 1",
  );
  return `${lines.join("\n")}\n`;
}

const still = (value: number): Key[] => [
  [0, value],
  [1, value],
];
const mirror = (q: Quaternion) => new Quaternion(q.x, -q.y, -q.z, q.w);
const DEG = 180 / Math.PI;

describe("Unity humanoid clips", () => {
  test("both curve layouts parse, with the stop time and loop flag", () => {
    for (const old of [false, true]) {
      const parsed = parseUnityAnim(anim({ "Spine Front-Back": still(0.5) }, 1.5, old));
      expect(parsed.name).toBe("Test");
      expect(parsed.duration).toBe(1.5);
      expect(parsed.loop).toBe(true);
      expect(parsed.curves.get("Spine Front-Back")?.length).toBe(2);
    }
  });

  test("curves are Hermite between keys and hold across an infinite tangent", () => {
    const line = [
      { t: 0, v: 0, inSlope: 2, outSlope: 2 },
      { t: 1, v: 2, inSlope: 2, outSlope: 2 },
    ];
    expect(evalCurve(line, 0.25)).toBeCloseTo(0.5, 6);
    const stepped = [
      { t: 0, v: 1, inSlope: 0, outSlope: Infinity },
      { t: 1, v: 5, inSlope: Infinity, outSlope: 0 },
    ];
    expect(evalCurve(stepped, 0.9)).toBe(1);
    expect(evalCurve(stepped, 2)).toBe(5);
  });

  test("a clip of props or blend shapes isn't humanoid", () => {
    expect(isHumanoid(parseUnityAnim(anim({ "blendShape.Smile": still(1) }, 1)))).toBe(false);
    const muscles = Object.fromEntries(MUSCLES.map((m) => [m, still(0)]));
    expect(isHumanoid(parseUnityAnim(anim(muscles, 1)))).toBe(true);
  });

  test("the spine bends about the hips' left-right axis and turns about the vertical", () => {
    const bend = boneRotation("spine", (m) => (m === "Spine Front-Back" ? 1 : 0));
    const axis = new Vector3(bend.x, bend.y, bend.z).normalize();
    expect(Math.abs(axis.x)).toBeGreaterThan(0.95);
    expect(2 * Math.acos(Math.min(1, Math.abs(bend.w))) * DEG).toBeCloseTo(40, 0);
    const turn = boneRotation("spine", (m) => (m === "Spine Twist Left-Right" ? 1 : 0));
    expect(Math.abs(new Vector3(turn.x, turn.y, turn.z).normalize().y)).toBeGreaterThan(0.95);
  });

  test("the same muscles on each side give mirrored poses, within the fit's error", () => {
    for (const value of [-0.6, 0.3, 0.8]) {
      for (const bone of MUSCLE_BONES.filter((b) => b.startsWith("left"))) {
        const left = boneRotation(bone, () => value);
        const right = boneRotation(bone.replace(/^left/, "right"), () => value);
        expect(left.angleTo(mirror(right)) * DEG, `${bone} at ${value}`).toBeLessThan(10);
      }
    }
  });

  test("a converted clip stands her at rest height, facing forward, and keeps its length", () => {
    const muscles = Object.fromEntries(MUSCLES.map((m) => [m, still(0)]));
    const text = anim(
      {
        ...muscles,
        "RootT.y": still(0.9914),
        "RootQ.w": still(1),
        "Left Upper Leg Front-Back": still(0.6),
      },
      2,
    );
    const converted = unityAnimToVrma(text);
    expect(converted.duration).toBe(2);
    const vrma = readVrma(converted.vrma);
    expect(vrma.duration).toBeCloseTo(2, 5);
    expect(vrma.restHipsY).toBeCloseTo(0.8089, 4);
    expect(vrma.hips?.values[1]).toBeCloseTo(0.8089, 3);
    const hips = new Quaternion().fromArray(vrma.rotations.get("hips")!.values, 0);
    expect(hips.angleTo(new Quaternion()) * DEG).toBeLessThan(1);
    expect(vrma.bones).toContain("leftIndexDistal");
  });

  test("a clip without muscles is refused", () => {
    expect(() => unityAnimToVrma(anim({ m_IsActive: still(1) }, 1))).toThrow(/no humanoid muscles/);
  });
});
