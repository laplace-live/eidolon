// VRMA files read and written without Three.js, Unity humanoid clips converted to them, and a VRM
// model's motion player: tracks folded onto the bones she has, blends, mirroring and her rest pose.
import type { VRM } from "@pixiv/three-vrm";
import { Object3D, Quaternion, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { MOTION_CATEGORIES, motionPools, ShuffleBag } from "../src/avatar/pools.ts";
import { prepareMotion, VrmMotionPlayer } from "../src/avatar/vrm/motion-player.ts";
import { MAX_MOTION_SECONDS, readGlb, readVrma, writeVrma } from "../src/avatar/vrma/file.ts";
import {
  boneRotation,
  evalCurve,
  isHumanoid,
  MUSCLE_BONES,
  parseUnityAnim,
  unityAnimToVrma,
} from "../src/avatar/vrma/unity.ts";

const DEG = 180 / Math.PI;
const turn = (axis: readonly [number, number, number], radians: number) =>
  new Quaternion().setFromAxisAngle(new Vector3(...axis), radians);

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

/** A clip holding each bone at one rotation for `frames` frames at 30 fps. */
function held(
  rotations: Readonly<Record<string, Quaternion>>,
  o: { frames?: number; hips?: (frame: number) => readonly number[]; restHipsY?: number } = {},
) {
  const frames = o.frames ?? 31;
  const restHipsY = o.restHipsY ?? 1;
  const rest: Record<string, readonly number[]> = { hips: [0, restHipsY, 0] };
  for (const bone of ["spine", "chest", "upperChest", "neck", "head"]) rest[bone] = [0, 0.1, 0];
  for (const side of ["left", "right"]) {
    rest[`${side}Shoulder`] = [0.02, 0.1, 0];
    rest[`${side}UpperArm`] = [0.1, 0, 0];
  }
  const values: Record<string, Float32Array> = {};
  for (const [bone, q] of Object.entries(rotations)) {
    const track = new Float32Array(frames * 4);
    for (let f = 0; f < frames; f++) q.toArray(track, f * 4);
    values[bone] = track;
  }
  const hips = new Float32Array(frames * 3);
  for (let f = 0; f < frames; f++) hips.set(o.hips?.(f) ?? [0, restHipsY, 0], f * 3);
  return readVrma(writeVrma({ fps: 30, frames, rest, rotations: values, hips, generator: "test" }));
}

function quat(values: Float32Array | undefined, key = 0): Quaternion {
  if (!values) throw new Error("no track");
  return new Quaternion().fromArray(values, key * 4);
}

/** A VRM's normalized humanoid with just these bones, the hips at `hipsY`. */
function fakeVrm(bones: readonly string[], o: { vrm0?: boolean; hipsY?: number } = {}) {
  const nodes = new Map(bones.map((bone) => [bone, new Object3D()]));
  const hipsY = o.hipsY ?? 0.8;
  nodes.get("hips")?.position.set(0, hipsY, 0);
  const vrm = {
    meta: { metaVersion: o.vrm0 ? "0" : "1" },
    humanoid: {
      getNormalizedBoneNode: (name: string) => nodes.get(name) ?? null,
      normalizedRestPose: { hips: { position: [0, hipsY, 0] } },
    },
  } as unknown as VRM;
  return { vrm, nodes };
}

const BODY = ["hips", "spine", "chest", "neck", "head", "leftUpperArm", "rightUpperArm"];

describe("VRMA files", () => {
  test("a written clip reads back as the same normalized rotations and hips", () => {
    const spine = new Float32Array(31 * 4);
    const hips = new Float32Array(31 * 3);
    for (let f = 0; f < 31; f++) {
      turn([1, 0, 0], (f / 30) * 0.5).toArray(spine, f * 4);
      hips.set([0, 0.9, f * 0.01], f * 3);
    }
    const anim = readVrma(
      writeVrma({
        fps: 30,
        frames: 31,
        rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0], chest: [0, 0.1, 0] },
        rotations: { spine },
        hips,
        generator: "test",
      }),
    );
    expect(anim.bones).toEqual(["hips", "spine", "chest"]);
    expect(anim.duration).toBeCloseTo(1, 5);
    expect(anim.restHipsY).toBeCloseTo(0.9, 5);
    expect(quat(anim.rotations.get("spine")?.values, 30).angleTo(quat(spine, 30))).toBeCloseTo(
      0,
      4,
    );
    expect(anim.hips?.values.at(-1)).toBeCloseTo(0.3, 5);
  });

  test("a node's rest rotation counts as its T-pose", () => {
    // The track holds the node's whole local rotation; a frame equal to the rest is identity.
    const rest = turn([0, 1, 0], Math.PI / 2);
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
    expect(quat(anim.rotations.get("spine")?.values).angleTo(new Quaternion())).toBeCloseTo(0, 5);
  });

  test("a key is local to the node's own parent, a rotated helper between two bones included", () => {
    const bytes = writeVrma({
      fps: 30,
      frames: 2,
      rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0] },
      rotations: { spine: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) },
      hips: new Float32Array([0, 0.9, 0, 0, 0.9, 0]),
      generator: "test",
    });
    const { json, bin } = readGlb(bytes);
    // hips → a helper turned 90° → spine, whose keys hold its rest.
    json.nodes!.push({
      name: "helper",
      rotation: turn([0, 1, 0], Math.PI / 2).toArray(),
      children: [1],
    });
    json.nodes![0]!.children = [json.nodes!.length - 1];
    const anim = readVrma(repack(json, bin!));
    expect(quat(anim.rotations.get("spine")?.values).angleTo(new Quaternion())).toBeCloseTo(0, 5);
  });

  test("a STEP key holds until the next, and a CUBICSPLINE curve follows its tangents", () => {
    // The spine turns 0.6 rad about x over a second.
    const spine = new Float32Array(8);
    turn([1, 0, 0], 0.6).toArray(spine, 4);
    spine[3] = 1;
    const written = writeVrma({
      fps: 1,
      frames: 2,
      rest: { hips: [0, 1, 0], spine: [0, 0.1, 0] },
      rotations: { spine },
      hips: new Float32Array([0, 1, 0, 0, 1, 0]),
      generator: "test",
    });
    const spineAt = (bytes: Uint8Array, t: number) => {
      const { vrm, nodes } = fakeVrm(BODY);
      const player = new VrmMotionPlayer(vrm);
      player.register([{ id: "clip", bytes }]);
      player.play("motion:clip", 0, { fade: 0 });
      player.apply(t);
      return nodes.get("spine")!.quaternion.angleTo(new Quaternion());
    };
    expect(spineAt(written, 0.5)).toBeCloseTo(0.3, 3);

    const { json, bin } = readGlb(written);
    const sampler = json.animations![0]!.samplers[1]!;
    sampler.interpolation = "STEP";
    const stepped = repack(json, bin!);
    expect(spineAt(stepped, 0.5)).toBeCloseTo(0, 5);
    expect(spineAt(stepped, 1)).toBeCloseTo(0.6, 3);

    // Both keys at rest, the first leaving along +x and the second arriving from it: half-way the
    // curve is at x = 0.25, a 2·atan(0.25) turn, where a line between the keys never leaves rest.
    // A key a row: in-tangent, value, out-tangent.
    const curve = Float32Array.from([
      ...[0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0],
      ...[-1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
    ]);
    const data = new Uint8Array(bin!.length + curve.byteLength);
    data.set(bin!);
    data.set(new Uint8Array(curve.buffer), bin!.length);
    json.bufferViews.push({ buffer: 0, byteOffset: bin!.length, byteLength: curve.byteLength });
    json.accessors.push({
      bufferView: json.bufferViews.length - 1,
      componentType: 5126,
      count: 6,
      type: "VEC4",
    });
    sampler.interpolation = "CUBICSPLINE";
    sampler.output = json.accessors.length - 1;
    const curved = repack(json, data);
    expect(spineAt(curved, 0.5)).toBeCloseTo(2 * Math.atan(0.25), 4);
    expect(readVrma(curved).duration).toBe(1);
  });

  test("anything but a binary glTF with a humanoid animation is refused", () => {
    expect(() => readVrma(new TextEncoder().encode("not a glb"))).toThrow(/binary glTF/);
    const { json, bin } = readGlb(writeVrmaOf());
    delete json.extensions;
    expect(() => readVrma(repack(json, bin!))).toThrow(/VRMC_vrm_animation/);
  });
});

function writeVrmaOf(): Uint8Array {
  return writeVrma({
    fps: 30,
    frames: 2,
    rest: { hips: [0, 0.9, 0] },
    rotations: {},
    hips: new Float32Array(6),
    generator: "test",
  });
}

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

const still = (value: number): Key[] => [
  [0, value],
  [1, value],
];
const q = (values: readonly number[]) =>
  new Quaternion(...(values as [number, number, number, number]));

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

  test("a clip checked out with CRLF line endings reads as it does with LF", () => {
    for (const old of [false, true]) {
      const text = anim({ "Spine Front-Back": still(0.5) }, 1.5, old);
      const parsed = parseUnityAnim(text.replace(/\n/g, "\r\n"));
      expect(parsed.curves.get("Spine Front-Back")?.length).toBe(2);
      expect(parsed).toEqual(parseUnityAnim(text));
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
    const bend = q(boneRotation("spine", (m) => (m === "Spine Front-Back" ? 1 : 0)));
    expect(Math.abs(new Vector3(bend.x, bend.y, bend.z).normalize().x)).toBeGreaterThan(0.95);
    expect(2 * Math.acos(Math.min(1, Math.abs(bend.w))) * DEG).toBeCloseTo(40, 0);
    const twist = q(boneRotation("spine", (m) => (m === "Spine Twist Left-Right" ? 1 : 0)));
    expect(Math.abs(new Vector3(twist.x, twist.y, twist.z).normalize().y)).toBeGreaterThan(0.95);
  });

  test("the same muscles on each side give mirrored poses, within the fit's error", () => {
    for (const value of [-0.6, 0.3, 0.8]) {
      for (const bone of MUSCLE_BONES.filter((b) => b.startsWith("left"))) {
        const left = q(boneRotation(bone, () => value));
        const right = q(boneRotation(bone.replace(/^left/, "right"), () => value));
        const mirrored = new Quaternion(right.x, -right.y, -right.z, right.w);
        expect(left.angleTo(mirrored) * DEG, `${bone} at ${value}`).toBeLessThan(10);
      }
    }
  });

  test("a converted clip stands her at rest height, facing forward, and keeps its length", () => {
    const muscles = Object.fromEntries(MUSCLES.map((m) => [m, still(0)]));
    const converted = unityAnimToVrma(
      anim(
        {
          ...muscles,
          "RootT.y": still(0.9914),
          "RootQ.w": still(1),
          "Left Upper Leg Front-Back": still(0.6),
        },
        2,
      ),
    );
    expect(converted.duration).toBe(2);
    const vrma = readVrma(converted.vrma);
    expect(vrma.duration).toBeCloseTo(2, 5);
    expect(vrma.restHipsY).toBeCloseTo(0.8089, 4);
    expect(vrma.hips?.values[1]).toBeCloseTo(0.8089, 3);
    expect(quat(vrma.rotations.get("hips")?.values).angleTo(new Quaternion()) * DEG).toBeLessThan(
      1,
    );
    expect(vrma.bones).toContain("leftIndexDistal");
  });

  test("a clip without muscles is refused", () => {
    expect(() => unityAnimToVrma(anim({ m_IsActive: still(1) }, 1))).toThrow(/no humanoid muscles/);
  });

  test("a clip running past 10 minutes is refused before its frames are made", () => {
    const long = anim({ "Head Nod Down-Up": still(0) }, MAX_MOTION_SECONDS + 1);
    expect(() => unityAnimToVrma(long)).toThrow(/past 10 minutes/);
  });

  test("a clip keying a few muscles moves only their body parts, as under an avatar mask", () => {
    const nod = anim(
      {
        "Head Nod Down-Up": [
          [0, 0],
          [1, 0.5],
        ],
      },
      1,
    );
    expect(isHumanoid(parseUnityAnim(nod))).toBe(true);
    const vrma = readVrma(unityAnimToVrma(nod).vrma);
    // Her legs, arms and hips stay with whatever plays under it, not at Unity's muscle-zero crouch.
    expect([...vrma.rotations.keys()].sort()).toEqual(["head", "neck"]);
    expect(vrma.hips).toBeNull();
    expect(
      quat(vrma.rotations.get("head")?.values, 30).angleTo(new Quaternion()) * DEG,
    ).toBeCloseTo(20, 0);
  });
});

describe("motions on a model", () => {
  const has = (bones: readonly string[]) => (bone: string) => bones.includes(bone);

  test("an upper chest she lacks folds into her chest, a shoulder into its upper arm", () => {
    const chest = turn([1, 0, 0], 0.2);
    const upperChest = turn([0, 1, 0], 0.3);
    const shoulder = turn([0, 0, 1], 0.1);
    const arm = turn([0, 1, 0], 0.4);
    const motion = prepareMotion(
      held({ chest, upperChest, leftShoulder: shoulder, leftUpperArm: arm }),
      has(BODY),
      { vrm0: false, restHipsY: 1 },
    );
    expect(motion.rotations.has("upperChest")).toBe(false);
    expect(motion.rotations.has("leftShoulder")).toBe(false);
    expect(
      quat(motion.rotations.get("chest")).angleTo(chest.clone().multiply(upperChest)),
    ).toBeLessThan(2e-3);
    expect(
      quat(motion.rotations.get("leftUpperArm")).angleTo(shoulder.clone().multiply(arm)),
    ).toBeLessThan(2e-3);
  });

  test("a VRM 0.x model turns each rotation and the hips about the vertical", () => {
    const spine = new Quaternion(0.1, 0.2, 0.3, 0.9).normalize();
    const motion = prepareMotion(held({ spine }, { hips: (f) => [f * 0.01, 1, 0] }), has(BODY), {
      vrm0: true,
      restHipsY: 1,
    });
    const turned = quat(motion.rotations.get("spine"));
    expect(turned.angleTo(new Quaternion(-spine.x, spine.y, -spine.z, spine.w))).toBeLessThan(2e-3);
    // About their mean: the hips' x runs backwards.
    expect(motion.hips![0]!).toBeGreaterThan(motion.hips!.at(-3)!);
  });

  test("the hips scale to her height and keep in place across the floor", () => {
    const motion = prepareMotion(
      held({}, { hips: (f) => [0.5, 0.9 - f * 0.01, 2 + f * 0.01], restHipsY: 1 }),
      has(BODY),
      { vrm0: false, restHipsY: 0.8 },
    );
    const hips = motion.hips!;
    expect(hips[1]).toBeCloseTo(0.72, 5);
    expect(hips.at(-2)).toBeCloseTo(0.48, 5);
    let x = 0;
    let z = 0;
    for (let i = 0; i < hips.length; i += 3) {
      x += hips[i]!;
      z += hips[i + 2]!;
    }
    expect(Math.abs(x)).toBeLessThan(2e-3);
    expect(Math.abs(z)).toBeLessThan(2e-3);
  });

  test("hips a clip puts under her floor rest on her seat instead, as they move", () => {
    const motion = prepareMotion(
      held({}, { hips: (f) => [0, -0.5 + f * 0.01, 0], restHipsY: 1 }),
      has(BODY),
      { vrm0: false, restHipsY: 0.8 },
    );
    const hips = motion.hips!;
    expect(hips[1]).toBeCloseTo(0.096, 5);
    expect(hips.at(-2)! - hips[1]!).toBeCloseTo((motion.times.length - 1) * 0.008, 5);
  });

  test("a motion blends in over its rest pose, plays, and blends out by its end", () => {
    const { vrm, nodes } = fakeVrm(BODY);
    const rest = turn([0, 0, 1], -1.2);
    nodes.get("leftUpperArm")!.quaternion.copy(rest);
    const player = new VrmMotionPlayer(vrm);
    const raised = turn([0, 0, 1], 0.5);
    player.register([{ id: "wave", bytes: writeVrma(writeInput({ leftUpperArm: raised }, 61)) }]);
    player.play("motion:wave", 2, { fade: 0.25 });
    const arm = nodes.get("leftUpperArm")!.quaternion;
    expect(player.apply(0.125)).toBe(true);
    expect(arm.angleTo(rest)).toBeCloseTo(rest.angleTo(raised) / 2, 2);
    player.apply(0.5);
    expect(arm.angleTo(raised)).toBeLessThan(2e-3);
    player.apply(1.5);
    expect(player.active).toBe(false);
    expect(player.apply(0.016)).toBe(false);
    expect(arm.angleTo(rest)).toBeCloseTo(0, 5);
  });

  test("a mirrored motion moves the other side, turned back", () => {
    const { vrm, nodes } = fakeVrm(BODY);
    const player = new VrmMotionPlayer(vrm);
    const raised = new Quaternion(0.1, 0.2, 0.3, 0.9).normalize();
    player.register([{ id: "wave", bytes: writeVrma(writeInput({ leftUpperArm: raised }, 31)) }]);
    player.play("motion:wave", 0, { loop: true, fade: 0, mirror: true });
    player.apply(0.1);
    expect(nodes.get("leftUpperArm")!.quaternion.angleTo(new Quaternion())).toBeCloseTo(0, 5);
    const mirrored = new Quaternion(raised.x, -raised.y, -raised.z, raised.w);
    expect(nodes.get("rightUpperArm")!.quaternion.angleTo(mirrored)).toBeLessThan(2e-3);
  });

  test("her plays she stands in plant her, each layer covering those below as it fades in", () => {
    const { vrm } = fakeVrm(BODY);
    const player = new VrmMotionPlayer(vrm);
    // Three seconds long, so none ends by itself here.
    player.register([
      { id: "calm", bytes: writeVrma(writeInput({ spine: new Quaternion() }, 91)) },
    ]);
    player.play("motion:calm", 0, { loop: true, fade: 0, plant: true });
    player.apply(0.1);
    expect(player.planted).toBe(1);
    // A seated preview over her idle, half in, then all.
    player.play("motion:calm", 2, { fade: 0.5, seat: true });
    player.apply(0.25);
    expect(player.planted).toBeCloseTo(0.5, 5);
    player.apply(0.5);
    expect(player.planted).toBe(0);
    // The preview gone, a stance blends in over her idle on its layer, a quarter of the way.
    player.play(null, 2, { fade: 0 });
    player.play("motion:calm", 0, { loop: true, fade: 1 });
    player.apply(0.25);
    expect(player.planted).toBeCloseTo(0.75, 5);
  });

  test("a seated play rests a clip's lowest hips on her seat, however high the clip sat her", () => {
    const { vrm, nodes } = fakeVrm(BODY);
    const player = new VrmMotionPlayer(vrm);
    const input = writeInput({ spine: new Quaternion() }, 31);
    // A chair's height, settling 0.05 lower: 0.75..0.7 of the clip's rest hips.
    for (let f = 0; f < 31; f++) input.hips.set([0, 0.75 - (f / 30) * 0.05, 0], f * 3);
    player.register([{ id: "perch", bytes: writeVrma(input) }]);
    const hips = nodes.get("hips")!.position;
    player.play("motion:perch", 0, { loop: true, fade: 0, seat: true });
    player.apply(0.5);
    // Halfway, 0.58 of her hips' 0.8, less the 0.56 - 0.096 that puts her lowest on the seat.
    expect(hips.y).toBeCloseTo(0.116, 3);
    player.play("motion:perch", 0, { loop: true, fade: 0 });
    player.apply(0.5);
    expect(hips.y).toBeCloseTo(0.58, 3);
  });

  test("a seated play of a motion with no hips of its own rests them on her seat too", () => {
    const { vrm, nodes } = fakeVrm(BODY);
    const player = new VrmMotionPlayer(vrm);
    const input = writeInput({ spine: turn([1, 0, 0], 0.3) }, 31);
    player.register([{ id: "lean", bytes: writeVrma({ ...input, hips: undefined }) }]);
    const hips = nodes.get("hips")!.position;
    player.play("motion:lean", 0, { loop: true, fade: 0, seat: true });
    player.apply(0.5);
    expect(hips.y).toBeCloseTo(0.096, 3);
    player.play("motion:lean", 0, { loop: true, fade: 0 });
    player.apply(0.5);
    expect(hips.y).toBeCloseTo(0.8, 3);
  });

  test("a loop plays on past its end, and a new motion on its layer takes over", () => {
    const { vrm, nodes } = fakeVrm(BODY);
    const player = new VrmMotionPlayer(vrm);
    const a = turn([1, 0, 0], 0.3);
    const b = turn([1, 0, 0], -0.3);
    player.register([
      { id: "a", bytes: writeVrma(writeInput({ spine: a }, 31)) },
      { id: "b", bytes: writeVrma(writeInput({ spine: b }, 31)) },
    ]);
    player.play("motion:a", 0, { loop: true, fade: 0 });
    for (let i = 0; i < 40; i++) player.apply(0.1);
    expect(nodes.get("spine")!.quaternion.angleTo(a)).toBeLessThan(2e-3);
    player.play("motion:b", 0, { loop: true, fade: 1 });
    player.apply(0.5);
    expect(nodes.get("spine")!.quaternion.angleTo(new Quaternion())).toBeCloseTo(0, 3);
    player.apply(0.6);
    expect(nodes.get("spine")!.quaternion.angleTo(b)).toBeLessThan(2e-3);
  });
});

function writeInput(rotations: Readonly<Record<string, Quaternion>>, frames: number) {
  const values: Record<string, Float32Array> = {};
  for (const [bone, rotation] of Object.entries(rotations)) {
    const track = new Float32Array(frames * 4);
    for (let f = 0; f < frames; f++) rotation.toArray(track, f * 4);
    values[bone] = track;
  }
  const rest: Record<string, readonly number[]> = { hips: [0, 1, 0], spine: [0, 0.1, 0] };
  for (const bone of Object.keys(rotations)) rest[bone] ??= [0.1, 0, 0];
  const hips = new Float32Array(frames * 3);
  for (let f = 0; f < frames; f++) hips.set([0, 1, 0], f * 3);
  return { fps: 30, frames, rest, rotations: values, hips, generator: "test" };
}

describe("motion pools", () => {
  test("keep the known categories and well-formed ids, without repeats", () => {
    const pools = motionPools({
      idle: ["calm", "calm", "Bad Id", "sway"],
      nonsense: ["calm"],
      drag: "dangle" as unknown as string[],
    });
    expect(pools.idle).toEqual(["calm", "sway"]);
    expect(pools.drag).toEqual([]);
    expect(Object.keys(pools)).toEqual([...MOTION_CATEGORIES]);
  });

  test("a shuffle bag plays every motion once a round, never one twice in a row", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const bag = new ShuffleBag(["a", "b", "c"], random);
    const drawn = Array.from({ length: 30 }, () => bag.draw());
    for (let round = 0; round < 10; round++) {
      expect(new Set(drawn.slice(round * 3, round * 3 + 3)).size).toBe(3);
    }
    for (let i = 1; i < drawn.length; i++) expect(drawn[i]).not.toBe(drawn[i - 1]);
    expect(new ShuffleBag([]).draw()).toBeNull();
  });
});
