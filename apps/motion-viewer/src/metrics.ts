// Quality numbers for one normalized clip, sampled at 30 Hz. They sort the list; the owner's eye
// decides.

import type { VrmaAnimation, VrmaTrack } from "@laplace.live/eidolon-sdk/avatar";
import { Quaternion } from "three";

/** The bones a clip's quality numbers look at: no fingers, eyes or jaw. */
const BODY_BONES = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "leftToes",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "rightToes",
] as const;

const HZ = 30;
const DEG = 180 / Math.PI;

export interface ClipMetrics {
  readonly duration: number;
  readonly bones: number;
  /** RMS angle (°) between each body bone and a smoothed copy of itself, averaged over the body. */
  readonly jitter: number;
  readonly jitterMax: number;
  readonly jitterBone: string;
  /** Mean angular speed of the body bones, °/s. */
  readonly speed: number;
  /** Mean angle between the first and last pose, °. */
  readonly seamDeg: number;
  /** Hips travel start to end and furthest from the start, in hips heights. */
  readonly travel?: number;
  readonly maxTravel?: number;
  /** The lowest hips height over the rest hips height (sitting and lying go well under 1). */
  readonly lowHips?: number;
  readonly turnDeg?: number;
  readonly fingers: boolean;
  readonly upperChest: boolean;
}

export function sampleTrack(track: VrmaTrack, n: number, stride: 3 | 4): Float32Array {
  const out = new Float32Array(n * stride);
  const { times, values } = track;
  const qa = new Quaternion();
  const qb = new Quaternion();
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = i / HZ;
    while (k < times.length - 2 && times[k + 1]! <= t) k++;
    const k1 = Math.min(k + 1, times.length - 1);
    const t0 = times[k]!;
    const t1 = times[k1]!;
    const a = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
    if (stride === 4) {
      qa.fromArray(values, k * 4)
        .slerp(qb.fromArray(values, k1 * 4), a)
        .toArray(out, i * 4);
    } else {
      for (let c = 0; c < 3; c++) {
        out[i * 3 + c] = values[k * 3 + c]! * (1 - a) + values[k1 * 3 + c]! * a;
      }
    }
  }
  return out;
}

const angle = (a: Quaternion, b: Quaternion) =>
  2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * DEG;

/** Gaussian smoothing of a quaternion series kept on one hemisphere, renormalized. */
export function smoothQuats(q: Float32Array, n: number, sigma: number): Float32Array {
  const aligned = Float32Array.from(q);
  for (let i = 1; i < n; i++) {
    let dot = 0;
    for (let c = 0; c < 4; c++) dot += aligned[i * 4 + c]! * aligned[(i - 1) * 4 + c]!;
    if (dot < 0) for (let c = 0; c < 4; c++) aligned[i * 4 + c] = -aligned[i * 4 + c]!;
  }
  const radius = Math.ceil(sigma * 3);
  const weights: number[] = [];
  for (let j = -radius; j <= radius; j++) weights.push(Math.exp(-(j * j) / (2 * sigma * sigma)));
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const acc = [0, 0, 0, 0];
    for (let j = -radius; j <= radius; j++) {
      const k = Math.min(n - 1, Math.max(0, i + j));
      const w = weights[j + radius]!;
      for (let c = 0; c < 4; c++) acc[c]! += aligned[k * 4 + c]! * w;
    }
    const len = Math.hypot(...acc) || 1;
    for (let c = 0; c < 4; c++) out[i * 4 + c] = acc[c]! / len;
  }
  return out;
}

/** Gaussian smoothing of a 3-vector series, in place. */
export function smoothVec3(values: Float32Array, n: number, sigma: number): void {
  const radius = Math.ceil(sigma * 3);
  const src = Float32Array.from(values);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      let wsum = 0;
      for (let j = -radius; j <= radius; j++) {
        const k = Math.min(n - 1, Math.max(0, i + j));
        const w = Math.exp(-(j * j) / (2 * sigma * sigma));
        acc += src[k * 3 + c]! * w;
        wsum += w;
      }
      values[i * 3 + c] = acc / wsum;
    }
  }
}

const round = (x: number, digits: number) => Number(x.toFixed(digits));

/** Which `measure` made a clip's cached numbers: bumped whenever it measures differently. */
export const MEASURE_VERSION = 2;

export function measure(anim: VrmaAnimation): ClipMetrics {
  // Ceil: a 30 fps clip's float32 end time can sit just under its last frame (sampleTrack clamps a
  // sample past the end to the last key).
  const n = Math.max(2, Math.ceil(anim.duration * HZ) + 1);
  const bones = BODY_BONES.filter((b) => anim.rotations.has(b));
  let jitterSum = 0;
  let jitterMax = 0;
  let jitterBone = "";
  let speedSum = 0;
  let seamSum = 0;
  const qa = new Quaternion();
  const qb = new Quaternion();
  for (const bone of bones) {
    const q = sampleTrack(anim.rotations.get(bone)!, n, 4);
    const s = smoothQuats(q, n, 1.5);
    let sq = 0;
    let speed = 0;
    for (let i = 0; i < n; i++) {
      qa.fromArray(q, i * 4);
      const r = angle(qa, qb.fromArray(s, i * 4));
      sq += r * r;
      if (i > 0) speed += angle(qa, qb.fromArray(q, (i - 1) * 4)) * HZ;
    }
    const rms = Math.sqrt(sq / n);
    jitterSum += rms;
    if (rms > jitterMax) {
      jitterMax = rms;
      jitterBone = bone;
    }
    speedSum += speed / (n - 1);
    seamSum += angle(qa.fromArray(q, 0), qb.fromArray(q, (n - 1) * 4));
  }
  const count = Math.max(1, bones.length);
  let hipsNumbers: Pick<ClipMetrics, "travel" | "maxTravel" | "lowHips"> = {};
  if (anim.hips && anim.restHipsY > 0) {
    const p = sampleTrack(anim.hips, n, 3);
    const h = anim.restHipsY;
    let maxTravel = 0;
    let minY = Infinity;
    for (let i = 0; i < n; i++) {
      maxTravel = Math.max(maxTravel, Math.hypot(p[i * 3]! - p[0]!, p[i * 3 + 2]! - p[2]!));
      minY = Math.min(minY, p[i * 3 + 1]!);
    }
    const last = (n - 1) * 3;
    hipsNumbers = {
      travel: round(Math.hypot(p[last]! - p[0]!, p[last + 2]! - p[2]!) / h, 2),
      maxTravel: round(maxTravel / h, 2),
      lowHips: round(minY / h, 2),
    };
  }
  let turnDeg: number | undefined;
  const hipsRot = anim.rotations.get("hips");
  if (hipsRot) {
    const q = sampleTrack(hipsRot, n, 4);
    // Heading of the hips' forward (+Z) on the floor.
    const yaw = (i: number) => {
      qa.fromArray(q, i * 4);
      const x = 2 * (qa.x * qa.z + qa.w * qa.y);
      const z = 1 - 2 * (qa.x * qa.x + qa.y * qa.y);
      return Math.atan2(x, z) * DEG;
    };
    const turn = yaw(n - 1) - yaw(0);
    turnDeg = Math.round(((turn + 540) % 360) - 180);
  }
  return {
    duration: round(anim.duration, 2),
    bones: anim.bones.length,
    jitter: round(jitterSum / count, 3),
    jitterMax: round(jitterMax, 3),
    jitterBone,
    speed: round(speedSum / count, 1),
    seamDeg: round(seamSum / count, 1),
    ...hipsNumbers,
    ...(turnDeg === undefined ? {} : { turnDeg }),
    fingers: [...anim.rotations.keys()].some((b) => /Thumb|Index|Middle|Ring|Little/.test(b)),
    upperChest: anim.rotations.has("upperChest"),
  };
}
