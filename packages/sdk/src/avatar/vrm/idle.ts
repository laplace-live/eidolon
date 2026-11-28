// Procedural VRM rest pose and idle behaviors, matching laplace-persona: A-pose shoulder drop,
// relaxed finger curl on the normalized humanoid, seeded auto-blink, and chest breathing sway.
import { type VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { MathUtils, Quaternion, Vector3 } from "three";

const BLINK_MIN_MS = 2000;
const BLINK_MAX_MS = 6000;
const BLINK_DURATION_MS = 120;
const BREATH_PERIOD_MS = 4000;
export const EXPRESSION_FADE_MS = 200;

const A_POSE_ARM_Z = 1.2;
const BREATH_ROT = 0.02;
const THUMB_PALMAR = 15;
const PALM = new Vector3(0, -1, 0);

const FINGER_CHAINS = [
  ["ThumbMetacarpal", "ThumbProximal", "ThumbDistal"],
  ["IndexProximal", "IndexIntermediate", "IndexDistal"],
  ["MiddleProximal", "MiddleIntermediate", "MiddleDistal"],
  ["RingProximal", "RingIntermediate", "RingDistal"],
  ["LittleProximal", "LittleIntermediate", "LittleDistal"],
] as const;

type FingerBone = (typeof FINGER_CHAINS)[number][number];

const RELAXED_BEND = [
  [20, 15, 25],
  [12, 18, 10],
  [15, 22, 12],
  [18, 26, 14],
  [22, 30, 16],
] as const;

let nextSeed = 0;

export function nextBlinkSeed(): number {
  nextSeed = (nextSeed + 1) >>> 0;
  const mixed = ((Math.random() * 0x1_0000_0000) ^ Math.imul(nextSeed, 0x9e37_79b1)) >>> 0;
  return mixed || 1;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b_79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * VRM 0.x and 1.0 author opposite facings while freezing normalized world axes before rotateVRM0
 * yaws the 0.x scene, so pitch and roll mirror per spec family while yaw stays invariant.
 */
export const specAxisSign = (vrm: VRM): 1 | -1 => (vrm.meta.metaVersion === "0" ? -1 : 1);

function blinkWeight(elapsedMs: number, intervalMs: number): number {
  const start = intervalMs - BLINK_DURATION_MS;
  if (elapsedMs < start) return 0;
  const t = Math.min(1, (elapsedMs - start) / BLINK_DURATION_MS);
  return Math.sin(t * Math.PI);
}

function nextBlinkInterval(rand: number): number {
  return BLINK_MIN_MS + rand * (BLINK_MAX_MS - BLINK_MIN_MS);
}

function breathOffset(elapsedMs: number): number {
  return Math.sin((elapsedMs / BREATH_PERIOD_MS) * Math.PI * 2);
}

export function rampToward(current: number, target: number, dtMs: number, rampMs: number): number {
  if (!(rampMs > 0)) return target;
  const step = dtMs / rampMs;
  return current < target ? Math.min(target, current + step) : Math.max(target, current - step);
}

function bend(from: Vector3, toward: Vector3, degrees: number): Quaternion {
  const axis = from.clone().cross(toward);
  if (axis.lengthSq() < 1e-12) return new Quaternion();
  return new Quaternion().setFromAxisAngle(axis.normalize(), degrees * MathUtils.DEG2RAD);
}

function relaxedHand(
  rest: (bone: VRMHumanBoneName) => readonly [number, number, number] | null,
): Map<VRMHumanBoneName, Quaternion> {
  const rotations = new Map<VRMHumanBoneName, Quaternion>();
  for (const side of ["left", "right"] as const) {
    const name = (bone: FingerBone): VRMHumanBoneName => `${side}${bone}`;
    const direction = (chain: readonly FingerBone[], joint: number): Vector3 | null => {
      const next = joint + 1 < chain.length ? rest(name(chain[joint + 1]!)) : null;
      const offset = next ?? rest(name(chain[joint]!));
      return offset ? new Vector3(offset[0], offset[1], offset[2]) : null;
    };
    const index = direction(FINGER_CHAINS[1], 0);
    for (const [finger, chain] of FINGER_CHAINS.entries()) {
      const toward = finger === 0 ? index : PALM;
      const bends = RELAXED_BEND[finger]!;
      for (const [joint, bone] of chain.entries()) {
        const along = direction(chain, joint);
        if (!along || !toward) continue;
        const rotation = bend(along, toward, bends[joint]!);
        if (finger === 0 && joint === 0) {
          rotation.premultiply(bend(along.clone().applyQuaternion(rotation), PALM, THUMB_PALMAR));
        }
        rotations.set(name(bone), rotation);
      }
    }
  }
  return rotations;
}

export class VrmIdle {
  readonly #vrm: VRM;
  readonly #seed: number;
  #rand: () => number;
  #blinkClock = 0;
  #blinkAt: number;
  #breathClock = 0;

  constructor(vrm: VRM, seed: number) {
    this.#vrm = vrm;
    this.#seed = seed >>> 0;
    this.#rand = seededRandom(this.#seed);
    this.#blinkAt = nextBlinkInterval(this.#rand());
    this.applyRestPose();
  }

  /** Drops the arms out of T-pose into an A-pose and curls the fingers onto their rest pose. */
  applyRestPose(): void {
    const humanoid = this.#vrm.humanoid;
    const drop = specAxisSign(this.#vrm) * -A_POSE_ARM_Z;
    humanoid.getNormalizedBoneNode(VRMHumanBoneName.LeftUpperArm)?.rotation.set(0, 0, drop);
    humanoid.getNormalizedBoneNode(VRMHumanBoneName.RightUpperArm)?.rotation.set(0, 0, -drop);
    const rest = humanoid.normalizedRestPose;
    for (const [bone, rotation] of relaxedHand((name) => rest[name]?.position ?? null)) {
      humanoid.getNormalizedBoneNode(bone)?.quaternion.copy(rotation);
    }
  }

  /** Blink weight 0..1 and chest pitch offset (radians) after `dtMs` milliseconds. */
  step(dtMs: number, sway: number): { readonly blink: number; readonly chestX: number } {
    this.#blinkClock += dtMs;
    while (this.#blinkClock >= this.#blinkAt) {
      this.#blinkClock -= this.#blinkAt;
      this.#blinkAt = nextBlinkInterval(this.#rand());
    }
    this.#breathClock = (this.#breathClock + dtMs) % BREATH_PERIOD_MS;
    return {
      blink: blinkWeight(this.#blinkClock, this.#blinkAt),
      chestX: breathOffset(this.#breathClock) * BREATH_ROT * sway,
    };
  }

  reseed(): void {
    this.#rand = seededRandom(this.#seed);
    this.#blinkClock = 0;
    this.#blinkAt = nextBlinkInterval(this.#rand());
  }
}
