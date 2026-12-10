// StayStill (Zenodo 18741736, MIT): FreeMoCap BVH -> VRMA in VRM normalized space.
// The FreeMoCap skeleton's zero pose is a T-pose in Blender axes (Z up, facing -Y) while its motion
// lives in a Y-up world, so a bone's normalized world rotation is q * C^-1, C being the rest's
// Z-up -> Y-up turn. The dataset's LaFAN1 copy has a degenerate rest (every bone along +X), so it
// isn't used.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeVrma } from "@laplace.live/eidolon-sdk/avatar";
import { Quaternion, Vector3 } from "three";
import { type Bvh, jointIndex, parseBvh, poseAt } from "./bvh.ts";
import { smoothQuats, smoothVec3 } from "./metrics.ts";

const MAP: Record<string, string> = {
  hips: "pelvis",
  spine: "spine",
  chest: "spine.001",
  neck: "neck",
  head: "face",
  leftShoulder: "shoulder.L",
  leftUpperArm: "upper_arm.L",
  leftLowerArm: "forearm.L",
  leftHand: "hand.L",
  rightShoulder: "shoulder.R",
  rightUpperArm: "upper_arm.R",
  rightLowerArm: "forearm.R",
  rightHand: "hand.R",
  leftUpperLeg: "thigh.L",
  leftLowerLeg: "shin.L",
  leftFoot: "foot.L",
  rightUpperLeg: "thigh.R",
  rightLowerLeg: "shin.R",
  rightFoot: "foot.R",
};
const PARENT_IN_MAP: Record<string, string | null> = {
  hips: null,
  spine: "hips",
  chest: "spine",
  neck: "chest",
  head: "neck",
  leftShoulder: "chest",
  leftUpperArm: "leftShoulder",
  leftLowerArm: "leftUpperArm",
  leftHand: "leftLowerArm",
  rightShoulder: "chest",
  rightUpperArm: "rightShoulder",
  rightLowerArm: "rightUpperArm",
  rightHand: "rightLowerArm",
  leftUpperLeg: "hips",
  leftLowerLeg: "leftUpperLeg",
  leftFoot: "leftLowerLeg",
  rightUpperLeg: "hips",
  rightLowerLeg: "rightUpperLeg",
  rightFoot: "rightLowerLeg",
};
const BONES = Object.keys(MAP);

export const STAYSTILL_ACTIONS: Readonly<Record<string, string>> = {
  l_up: "Look up at the sky",
  l_aro: "Look around",
  l_dow: "Look down at the floor",
  l_sho: "Look at her shoes",
  l_wat: "Check a watch",
  l_pho: "Check a phone",
  sc_hea: "Scratch head",
  sc_arm: "Scratch arm",
  sc_leg: "Scratch leg",
  sc_bac: "Scratch back",
  t_fac: "Touch face or chin",
  st_arm: "Stretch arms",
  st_bac: "Stretch back",
  sc_eye: "Rub eyes",
  yaw: "Yawn",
  lb_lef: "Look back over the left shoulder",
  lb_rig: "Look back over the right shoulder",
  wei_lr: "Shift weight left to right",
  wei_rl: "Shift weight right to left",
  idle: "Standing idle",
  phone: "Idle while using a phone",
};

// The body shakes ~0.1-0.6° RMS. Wrist rotations are unusable: they sit ~90° off neutral and flip
// up to 179° between frames when a hand nears the face, so wrists stay straight (no hand tracks)
// and the forearms' own twist turns the palms, which face the thighs as they should.
const SIGMA_BODY = 1.0;
const NO_TRACK = new Set(["leftHand", "rightHand"]);
const MIN_SEGMENT = 90;

const C = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const C_INV = C.clone().invert();

export const STAYSTILL_LICENSE = {
  spdx: "MIT",
  url: "https://zenodo.org/records/18741736",
  attribution:
    "Motion from the StayStill dataset (Atxa Landa, Rodriguez, Lazkano, Kucherenko, 2026), MIT License, Copyright (c) 2026 Eneko Atxa Landa.",
  authors: ["Eneko Atxa Landa et al. (StayStill)"],
} as const;

export interface StayStillMeta {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly duration: number;
  readonly source: { readonly file: string; readonly frames: readonly [number, number] };
  readonly subset: string;
  readonly action: string;
  readonly take: number | null;
  readonly subject: string;
}

/** `Idle_07,121,255` rows: the dataset authors' hand-marked bad spans of the 2-minute idles. */
function readRemoveParts(csv: string): Map<string, [number, number][]> {
  const parts = new Map<string, [number, number][]>();
  for (const line of csv.trim().split("\n").slice(1)) {
    const [name, from, to] = line.split(",");
    if (!name || from === undefined || to === undefined) continue;
    const key = name.trim().toLowerCase();
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key)!.push([Number(from), Number(to)]);
  }
  return parts;
}

/** Frames whose summed joint speed is > 5 SD over the clip mean, padded by 10 frames: the
 * authors' automatic cleaning rule. */
function speedOutliers(bvh: Bvh): Uint8Array {
  const joints = bvh.joints.length;
  const speed = new Float64Array(bvh.frames);
  let prev = poseAt(bvh, 0).map((j) => j.p.clone());
  const pose = bvh.joints.map(() => ({ q: new Quaternion(), p: new Vector3() }));
  for (let f = 1; f < bvh.frames; f++) {
    poseAt(bvh, f, pose);
    let s = 0;
    for (let j = 0; j < joints; j++) s += pose[j]!.p.distanceTo(prev[j]!);
    speed[f] = s;
    prev = pose.map((x) => x.p.clone());
  }
  speed[0] = speed[1] ?? 0;
  const mean = speed.reduce((a, b) => a + b, 0) / bvh.frames;
  const sd = Math.sqrt(speed.reduce((a, b) => a + (b - mean) ** 2, 0) / bvh.frames) || 1;
  const bad = new Uint8Array(bvh.frames);
  for (let f = 0; f < bvh.frames; f++) {
    if ((speed[f]! - mean) / sd > 5) {
      for (let k = Math.max(0, f - 10); k <= Math.min(bvh.frames - 1, f + 10); k++) bad[k] = 1;
    }
  }
  return bad;
}

function segments(bad: Uint8Array, frames: number): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let f = 0; f <= frames; f++) {
    const ok = f < frames && !bad[f];
    if (ok && start < 0) start = f;
    if (!ok && start >= 0) {
      if (f - start >= MIN_SEGMENT) out.push([start, f]);
      start = -1;
    }
  }
  return out;
}

function percentile(values: Float64Array, p: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
}

/** Frames [from, to) of a FreeMoCap BVH as VRMA bytes, facing +Z with the feet on the floor. */
export function stayStillToVrma(
  bvh: Bvh,
  from = 0,
  to = bvh.frames,
): { vrma: Uint8Array; floor: number } {
  const idx = jointIndex(bvh);
  for (const j of Object.values(MAP)) if (!idx.has(j)) throw new Error(`missing joint ${j}`);
  const frames = to - from;
  const world = BONES.map(() => new Float32Array(frames * 4));
  const pelvis = new Float32Array(frames * 3);
  const soles = new Float64Array(frames);
  const pose = bvh.joints.map(() => ({ q: new Quaternion(), p: new Vector3() }));
  const tip = new Vector3();
  const q = new Quaternion();
  const soleJoints = ["foot.L", "foot.R", "heel.02.L", "heel.02.R"]
    .map((n) => idx.get(n))
    .filter((i): i is number => i !== undefined);
  for (let f = 0; f < frames; f++) {
    poseAt(bvh, from + f, pose);
    BONES.forEach((bone, b) => {
      q.copy(pose[idx.get(MAP[bone]!)!]!.q)
        .multiply(C_INV)
        .toArray(world[b]!, f * 4);
    });
    pose[idx.get("pelvis")!]!.p.toArray(pelvis, f * 3);
    let sole = Infinity;
    for (const j of soleJoints) {
      const end = bvh.joints[j]!.end ?? [0, 0, 0];
      tip.fromArray(end).applyQuaternion(pose[j]!.q).add(pose[j]!.p);
      sole = Math.min(sole, tip.y);
    }
    soles[f] = sole;
  }

  // Face +Z: undo the hips' mean heading over the clip.
  let hx = 0;
  let hz = 0;
  const fwd = new Vector3();
  for (let f = 0; f < frames; f++) {
    fwd.set(0, 0, 1).applyQuaternion(q.fromArray(world[0]!, f * 4));
    hx += fwd.x;
    hz += fwd.z;
  }
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.atan2(hx, hz));
  const floor = percentile(soles, 0.05);
  const origin = new Vector3().fromArray(pelvis, 0).applyQuaternion(yaw);
  const hips = new Float32Array(frames * 3);
  const p = new Vector3();
  for (let f = 0; f < frames; f++) {
    p.fromArray(pelvis, f * 3).applyQuaternion(yaw);
    hips[f * 3] = p.x - origin.x;
    hips[f * 3 + 1] = p.y - floor;
    hips[f * 3 + 2] = p.z - origin.z;
  }
  for (const w of world) {
    for (let f = 0; f < frames; f++)
      q.fromArray(w, f * 4)
        .premultiply(yaw)
        .toArray(w, f * 4);
  }

  const rotations: Record<string, Float32Array> = {};
  const parentQ = new Quaternion();
  BONES.forEach((bone, b) => {
    if (NO_TRACK.has(bone)) return;
    const parent = PARENT_IN_MAP[bone];
    const local = new Float32Array(frames * 4);
    for (let f = 0; f < frames; f++) {
      q.fromArray(world[b]!, f * 4);
      if (parent) q.premultiply(parentQ.fromArray(world[BONES.indexOf(parent)]!, f * 4).invert());
      q.normalize().toArray(local, f * 4);
    }
    rotations[bone] = smoothQuats(local, frames, SIGMA_BODY);
  });
  smoothVec3(hips, frames, SIGMA_BODY);

  // Rest: the BVH's zero pose (its T-pose), turned Y-up.
  const restWorld = new Map<number, Vector3>();
  const restPos = (j: number): Vector3 => {
    const cached = restWorld.get(j);
    if (cached) return cached;
    const joint = bvh.joints[j]!;
    const v = new Vector3().fromArray(joint.offset);
    if (joint.parent >= 0) v.add(restPos(joint.parent));
    restWorld.set(j, v);
    return v;
  };
  const rest: Record<string, number[]> = {};
  for (const bone of BONES) {
    const here = restPos(idx.get(MAP[bone]!)!).clone().applyQuaternion(C);
    const parent = PARENT_IN_MAP[bone];
    if (!parent) {
      rest[bone] = [0, here.y, 0];
      continue;
    }
    const there = restPos(idx.get(MAP[parent]!)!).clone().applyQuaternion(C);
    rest[bone] = here.sub(there).toArray();
  }
  const vrma = writeVrma({
    fps: Math.round(1 / bvh.frameTime),
    frames,
    rest,
    rotations,
    hips,
    generator: "eidolon motion-viewer staystill",
  });
  return { vrma, floor };
}

/** Converts every FreeMoCap clip under `dataDir` into `outDir`/{actions,idle,phone}. */
export function convertStayStill(
  dataDir: string,
  removePartsCsv: string,
  outDir: string,
  log: (line: string) => void = () => {},
): number {
  const removeParts = readRemoveParts(readFileSync(removePartsCsv, "utf8"));
  let written = 0;
  for (const subset of ["actions", "idle", "phone"]) {
    const dir = join(dataDir, "freemocap", subset);
    const out = join(outDir, subset);
    mkdirSync(out, { recursive: true });
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".bvh"))
      .sort()) {
      const bvh = parseBvh(readFileSync(join(dir, file), "utf8"));
      const name = basename(file, ".bvh");
      let action: string;
      let take: number | null = null;
      let subject: string;
      if (subset === "actions") {
        // <action>[_<take>]_<subject>; the weight shifts have no take number.
        const found = Object.keys(STAYSTILL_ACTIONS)
          .filter((k) => name.startsWith(`${k}_`))
          .sort((a, b) => b.length - a.length)[0];
        if (!found) throw new Error(`unknown StayStill action in ${file}`);
        action = found;
        const rest = name.slice(action.length + 1).split("_");
        subject = rest.pop() ?? "";
        take = rest.length ? Number(rest[0]) : null;
      } else {
        action = subset;
        subject = name.split("_")[1] ?? "";
      }
      let parts: [number, number][] = [[0, bvh.frames]];
      if (subset !== "actions") {
        const bad = speedOutliers(bvh);
        if (subset === "idle") {
          for (const [a, b] of removeParts.get(`idle_${subject}`) ?? []) {
            for (let f = Math.max(0, a); f <= Math.min(bvh.frames - 1, b); f++) bad[f] = 1;
          }
        }
        parts = segments(bad, bvh.frames);
      }
      for (const [k, [from, to]] of parts.entries()) {
        const id = parts.length > 1 ? `${name}_s${k + 1}` : name;
        const { vrma } = stayStillToVrma(bvh, from, to);
        writeFileSync(join(out, `${id}.vrma`), vrma);
        const meta: StayStillMeta = {
          id: `staystill_${id}`,
          name: id,
          description: STAYSTILL_ACTIONS[action] ?? action,
          duration: Number(((to - from) * bvh.frameTime).toFixed(2)),
          source: { file: `freemocap/${subset}/${file}`, frames: [from, to] },
          subset,
          action,
          take,
          subject,
        };
        writeFileSync(join(out, `${id}.motion.json`), `${JSON.stringify(meta, null, 1)}\n`);
        written++;
      }
    }
    log(`StayStill ${subset}: ${written} clips so far`);
  }
  return written;
}
