// VRM Animation motions on a VRM's normalized humanoid, beneath her gaze, breathing and blinks. A
// motion's tracks are folded onto the bones the model has, its hips scaled to her height and kept
// in place, and a motion blends over the one before it on its layer, each layer over those below.
// The model's own rest pose (A-pose arms, relaxed fingers) shows wherever no motion plays.
import { type VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { type Object3D, Quaternion, Vector3 } from "three";
import { type AvatarMotion, motionClip, type PlayOptions } from "../model.ts";
import { readVrma, VRM_BONE_PARENTS, type VrmaAnimation, type VrmaTrack } from "../vrma/file.ts";

/** Eyes follow her gaze, and the jaw her mouth, whatever a motion does. */
const SKIPPED: ReadonlySet<string> = new Set(["leftEye", "rightEye", "jaw"]);
/** The rate a motion whose tracks keep their own times is sampled at. */
const SAMPLE_FPS = 30;
/** How long a looping motion's end blends into its start, so a loop never pops. */
const LOOP_BLEND_S = 0.3;
const DEFAULT_FADE_S = 0.25;
/** How long a one-frame pose played once holds. */
const POSE_HOLD_S = 1.5;

const CHILDREN: ReadonlyMap<string, readonly string[]> = (() => {
  const children = new Map<string, string[]>();
  for (const [bone, parent] of Object.entries(VRM_BONE_PARENTS)) {
    if (parent === null) continue;
    const list = children.get(parent) ?? [];
    list.push(bone);
    children.set(parent, list);
  }
  return children;
})();

const mirrored = (bone: string): string =>
  bone.startsWith("left")
    ? `right${bone.slice(4)}`
    : bone.startsWith("right")
      ? `left${bone.slice(5)}`
      : bone;

/** A motion as one model plays it: every track on one set of times, in the model's bones. */
export interface PreparedMotion {
  /** Seconds. */
  readonly duration: number;
  readonly times: Float32Array;
  /** Normalized local rotations by the model's bone, 4 floats a key. */
  readonly rotations: ReadonlyMap<string, Float32Array>;
  /**
   * The hips' position in the model's units, 3 floats a key, its x and z about their mean, and its
   * height never under SEAT of her rest height.
   */
  readonly hips: Float32Array | null;
  /** How far a seated play lowers the hips, so their lowest rests at SEAT; 0 or less. */
  readonly seat: number;
}

function sameTimes(a: Float32Array, b: Float32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 1e-5) return false;
  return true;
}

/** Index of the last key at or before t, and how far t is toward the next. */
function locate(times: Float32Array, t: number): readonly [number, number] {
  const last = times.length - 1;
  if (last <= 0 || t <= times[0]!) return [0, 0];
  if (t >= times[last]!) return [last, 0];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const span = times[lo + 1]! - times[lo]!;
  return [lo, span > 0 ? (t - times[lo]!) / span : 0];
}

const qa = new Quaternion();
const qb = new Quaternion();

function sampleRotation(values: Float32Array, key: number, alpha: number, out: Quaternion) {
  out.fromArray(values, key * 4);
  if (alpha > 0 && (key + 1) * 4 < values.length)
    out.slerp(qb.fromArray(values, key * 4 + 4), alpha);
  return out;
}

function resample(track: VrmaTrack, n: 3 | 4, times: Float32Array): Float32Array {
  if (sameTimes(track.times, times)) return track.values;
  const out = new Float32Array(times.length * n);
  for (let i = 0; i < times.length; i++) {
    const [key, alpha] = locate(track.times, times[i]!);
    const at = key * n;
    const next = Math.min(key + 1, track.times.length - 1) * n;
    if (n === 4) {
      qa.fromArray(track.values, at)
        .slerp(qb.fromArray(track.values, next), alpha)
        .toArray(out, i * 4);
    } else {
      for (let c = 0; c < 3; c++) {
        const a = track.values[at + c]!;
        out[i * 3 + c] = a + (track.values[next + c]! - a) * alpha;
      }
    }
  }
  return out;
}

/** `a × b` per key; a missing track counts as no turn. */
function compose(a: Float32Array | undefined, b: Float32Array | undefined, keys: number) {
  const out = new Float32Array(keys * 4);
  for (let i = 0; i < keys; i++) {
    if (a) qa.fromArray(a, i * 4);
    else qa.identity();
    if (b) qb.fromArray(b, i * 4);
    else qb.identity();
    qa.multiply(qb)
      .normalize()
      .toArray(out, i * 4);
  }
  return out;
}

/**
 * The least height her hips play at, as a share of their rest height: seated poses hold them 0.1-0.2
 * up, and a clip made to sit her on an edge from beside it puts them under her feet' floor, which
 * the desktop companion makes the edge she sits on. A seated play also lowers a clip's hips to it,
 * since sitting clips made for Unity apps were measured holding them anywhere from 0.4 to 1.3 of
 * their rest height.
 */
const SEAT = 0.12;

/**
 * A read motion for a model that has the bones `has` says: on one set of times, turned for a VRM
 * 0.x model as @pixiv/three-vrm-animation does (x and z negated), a missing bone folded into its
 * parent when it is that parent's only child (upperChest into chest) or else into its children (a
 * shoulder into its upper arm), the hips scaled by the model's rest height over the motion's.
 */
export function prepareMotion(
  anim: VrmaAnimation,
  has: (bone: string) => boolean,
  model: { readonly vrm0: boolean; readonly restHipsY: number },
): PreparedMotion {
  const duration = Number.isFinite(anim.duration) && anim.duration > 0 ? anim.duration : 0;
  const tracks = [...anim.rotations.values(), ...(anim.hips ? [anim.hips] : [])];
  const first = tracks[0]?.times;
  let times: Float32Array;
  if (first && tracks.every((track) => sameTimes(track.times, first))) {
    times = first;
  } else {
    const frames = duration > 0 ? Math.round(duration * SAMPLE_FPS) + 1 : 1;
    times = new Float32Array(frames);
    for (let i = 0; i < frames; i++) times[i] = Math.min(duration, i / SAMPLE_FPS);
  }
  const keys = times.length;
  const rotations = new Map<string, Float32Array>();
  for (const [bone, track] of anim.rotations) {
    if (SKIPPED.has(bone) || !(bone in VRM_BONE_PARENTS)) continue;
    const values = Float32Array.from(resample(track, 4, times));
    if (model.vrm0) {
      for (let i = 0; i < values.length; i += 4) {
        values[i] = -values[i]!;
        values[i + 2] = -values[i + 2]!;
      }
    }
    rotations.set(bone, values);
  }
  // Top-down, so a bone folds after its parent has taken what it folds.
  for (const bone of Object.keys(VRM_BONE_PARENTS)) {
    const values = rotations.get(bone);
    if (!values || has(bone)) continue;
    rotations.delete(bone);
    let up = VRM_BONE_PARENTS[bone] ?? null;
    let only = true;
    while (up !== null) {
      if ((CHILDREN.get(up)?.length ?? 0) !== 1) {
        only = false;
        break;
      }
      if (has(up)) break;
      up = VRM_BONE_PARENTS[up] ?? null;
    }
    if (only && up !== null) {
      rotations.set(up, compose(rotations.get(up), values, keys));
      continue;
    }
    for (const child of CHILDREN.get(bone) ?? []) {
      if (SKIPPED.has(child)) continue;
      rotations.set(child, compose(values, rotations.get(child), keys));
    }
  }
  let hips: Float32Array | null = null;
  let seat = 0;
  if (anim.hips) {
    hips = Float32Array.from(resample(anim.hips, 3, times));
    const scale = anim.restHipsY > 1e-6 ? model.restHipsY / anim.restHipsY : 1;
    let sumX = 0;
    let sumZ = 0;
    let lowest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < hips.length; i += 3) {
      const x = hips[i]! * scale * (model.vrm0 ? -1 : 1);
      const y = hips[i + 1]! * scale;
      const z = hips[i + 2]! * scale * (model.vrm0 ? -1 : 1);
      hips[i] = x;
      hips[i + 1] = y;
      hips[i + 2] = z;
      sumX += x;
      sumZ += z;
      lowest = Math.min(lowest, y);
    }
    const lift = Math.max(0, SEAT * model.restHipsY - lowest);
    seat = Math.min(0, SEAT * model.restHipsY - lowest);
    for (let i = 0; i < hips.length; i += 3) {
      hips[i] = hips[i]! - sumX / keys;
      hips[i + 1] = hips[i + 1]! + lift;
      hips[i + 2] = hips[i + 2]! - sumZ / keys;
    }
  }
  return { duration, times, rotations, hips, seat };
}

interface Entry {
  readonly clip: string;
  readonly motion: PreparedMotion;
  readonly loop: boolean;
  readonly mirror: boolean;
  readonly seat: boolean;
  readonly plant: boolean;
  /** Seconds it blended in over, and blends out over when it ends by itself. */
  readonly fade: number;
  time: number;
  /** How far it covers the entries before it on its layer, 0..1; the first covers them all. */
  weight: number;
  /** Weight a second it gains; Infinity for at once. */
  readonly rate: number;
  /** A loop that has handed over to its next pass. */
  handed: boolean;
  key: number;
  alpha: number;
}

/** A layer's motions, each over those before it, and how far they cover the layers below. */
interface Layer {
  readonly entries: Entry[];
  presence: number;
  target: 0 | 1;
  /** Presence a second toward the target; Infinity for at once. */
  rate: number;
}

interface Bone {
  readonly name: string;
  readonly mirror: string;
  readonly node: Object3D;
  readonly base: Quaternion;
  readonly pose: Quaternion;
}

const rateOf = (fade: number): number => (fade > 0 ? 1 / fade : Number.POSITIVE_INFINITY);

function approach(value: number, target: number, rate: number, dt: number): number {
  if (rate === Number.POSITIVE_INFINITY) return target;
  return value < target ? Math.min(target, value + rate * dt) : Math.max(target, value - rate * dt);
}

export class VrmMotionPlayer {
  readonly #vrm0: boolean;
  readonly #restHipsY: number;
  readonly #bones: readonly Bone[];
  readonly #has: ReadonlySet<string>;
  readonly #hips: Object3D | null;
  readonly #restHips: Vector3;
  readonly #layers: readonly Layer[] = [0, 1, 2].map(() => ({
    entries: [],
    presence: 0,
    target: 0,
    rate: Number.POSITIVE_INFINITY,
  }));
  #motions = new Map<string, { readonly bytes: Uint8Array; readonly motion: PreparedMotion }>();
  /** Whether it posed her last frame, so the frame after its last puts her rest pose back. */
  #posing = false;
  #planted = 1;
  readonly #acc = new Quaternion();
  readonly #sample = new Quaternion();
  readonly #hipsPose = new Vector3();
  readonly #hipsAcc = new Vector3();
  readonly #hipsSample = new Vector3();

  /** Takes the pose her normalized bones hold now as the rest motions play over. */
  constructor(vrm: VRM) {
    const humanoid = vrm.humanoid;
    this.#vrm0 = vrm.meta.metaVersion === "0";
    const bones: Bone[] = [];
    for (const name of Object.keys(VRM_BONE_PARENTS)) {
      if (SKIPPED.has(name)) continue;
      const node = humanoid.getNormalizedBoneNode(name as VRMHumanBoneName);
      if (!node) continue;
      bones.push({
        name,
        mirror: mirrored(name),
        node,
        base: node.quaternion.clone(),
        pose: new Quaternion(),
      });
    }
    this.#bones = bones;
    this.#has = new Set(bones.map(({ name }) => name));
    this.#hips = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Hips);
    this.#restHips = this.#hips?.position.clone() ?? new Vector3();
    this.#restHipsY = humanoid.normalizedRestPose.hips?.position?.[1] ?? this.#restHips.y;
  }

  /**
   * Knows these motions as `motion:<id>`, reading the ones it hasn't read and leaving out any it
   * can't; a layer playing one it no longer knows blends out.
   */
  register(list: readonly AvatarMotion[]): void {
    const next = new Map<string, { readonly bytes: Uint8Array; readonly motion: PreparedMotion }>();
    for (const { id, bytes } of list) {
      const clip = motionClip(id);
      const known = this.#motions.get(clip);
      if (known?.bytes === bytes) {
        next.set(clip, known);
        continue;
      }
      try {
        const motion = prepareMotion(readVrma(bytes), (bone) => this.#has.has(bone), {
          vrm0: this.#vrm0,
          restHipsY: this.#restHipsY,
        });
        next.set(clip, { bytes, motion });
      } catch {}
    }
    this.#motions = next;
    for (const layer of this.#layers) {
      if (layer.entries.every((entry) => next.get(entry.clip)?.motion === entry.motion)) continue;
      layer.target = 0;
      layer.rate = rateOf(DEFAULT_FADE_S);
    }
  }

  has(clip: string): boolean {
    return this.#motions.has(clip);
  }

  /** Plays a motion on a layer over what it played, which blends out; null blends the layer out. */
  play(clip: string | null, layer: 0 | 1 | 2, o: PlayOptions = {}): void {
    const state = this.#layers[layer]!;
    const fade =
      o.fade !== undefined && Number.isFinite(o.fade) && o.fade >= 0 ? o.fade : DEFAULT_FADE_S;
    const rate = rateOf(fade);
    if (clip === null) {
      state.target = 0;
      state.rate = rate;
      return;
    }
    const known = this.#motions.get(clip);
    if (known === undefined) return;
    state.target = 1;
    state.rate = rate;
    state.entries.push({
      clip,
      motion: known.motion,
      loop: o.loop ?? false,
      mirror: o.mirror ?? false,
      seat: o.seat ?? false,
      plant: o.plant ?? false,
      fade,
      time: 0,
      weight: state.entries.length === 0 ? 1 : 0,
      rate,
      handed: false,
      key: 0,
      alpha: 0,
    });
  }

  /**
   * How far the pose it gave her last is one she stands in (`plant`), 0 to 1: each layer's plays
   * over those before them as they cover them, each layer over those below as it shows.
   */
  get planted(): number {
    return this.#planted;
  }

  /** Whether a motion plays, or blends out, on any layer. */
  get active(): boolean {
    return this.#layers.some(({ entries }) => entries.length > 0);
  }

  /**
   * Advances the motions by `dt` seconds and poses her normalized bones and hips; false, once her
   * rest pose is back, while no motion plays.
   */
  apply(dt: number): boolean {
    for (const [index, layer] of this.#layers.entries()) this.#advance(layer, index, dt);
    if (!this.active) {
      if (this.#posing) {
        for (const bone of this.#bones) bone.node.quaternion.copy(bone.base);
        this.#hips?.position.copy(this.#restHips);
        this.#posing = false;
      }
      return false;
    }
    for (const bone of this.#bones) bone.pose.copy(bone.base);
    this.#hipsPose.copy(this.#restHips);
    this.#planted = 1;
    for (const { entries, presence } of this.#layers) {
      if (entries.length === 0 || presence <= 0) continue;
      let planted = 0;
      for (const [i, entry] of entries.entries()) {
        const weight = i === 0 ? 1 : entry.weight;
        planted = planted * (1 - weight) + (entry.plant ? weight : 0);
      }
      this.#planted = this.#planted * (1 - presence) + planted * presence;
      for (const entry of entries) {
        [entry.key, entry.alpha] = locate(
          entry.motion.times,
          Math.min(entry.time, entry.motion.duration),
        );
      }
      // Each entry over those before it; one without the bone blends it back toward the layers below.
      for (const bone of this.#bones) {
        const acc = this.#acc;
        let touched = false;
        for (const [i, entry] of entries.entries()) {
          const weight = i === 0 ? 1 : entry.weight;
          const values = entry.motion.rotations.get(entry.mirror ? bone.mirror : bone.name);
          if (!values) {
            if (touched) acc.slerp(bone.pose, weight);
            continue;
          }
          const sample = sampleRotation(values, entry.key, entry.alpha, this.#sample);
          if (entry.mirror) {
            sample.y = -sample.y;
            sample.z = -sample.z;
          }
          if (!touched) acc.copy(bone.pose);
          acc.slerp(sample, weight);
          touched = true;
        }
        if (touched) bone.pose.slerp(acc, presence);
      }
      let touched = false;
      for (const [i, entry] of entries.entries()) {
        const weight = i === 0 ? 1 : entry.weight;
        const hips = entry.motion.hips;
        if (!hips && !entry.seat) {
          if (touched) this.#hipsAcc.lerp(this.#hipsPose, weight);
          continue;
        }
        const s = this.#hipsSample;
        if (hips) {
          const at = entry.key * 3;
          const next = Math.min(entry.key + 1, entry.motion.times.length - 1) * 3;
          s.set(
            hips[at]! + (hips[next]! - hips[at]!) * entry.alpha,
            hips[at + 1]! + (hips[next + 1]! - hips[at + 1]!) * entry.alpha,
            hips[at + 2]! + (hips[next + 2]! - hips[at + 2]!) * entry.alpha,
          );
          if (entry.mirror) s.x = -s.x;
          if (entry.seat) s.y += entry.motion.seat;
        } else {
          // Seated with no hips of its own (a clip keying her legs alone): on the seat all the same.
          s.set(0, SEAT * this.#restHipsY, 0);
        }
        s.x += this.#restHips.x;
        s.z += this.#restHips.z;
        if (!touched) this.#hipsAcc.copy(this.#hipsPose);
        this.#hipsAcc.lerp(s, weight);
        touched = true;
      }
      if (touched) this.#hipsPose.lerp(this.#hipsAcc, presence);
    }
    for (const bone of this.#bones) bone.node.quaternion.copy(bone.pose);
    this.#hips?.position.copy(this.#hipsPose);
    this.#posing = true;
    return true;
  }

  #advance(layer: Layer, index: number, dt: number): void {
    const { entries } = layer;
    for (const entry of entries) {
      entry.time += dt;
      entry.weight = approach(entry.weight, 1, entry.rate, dt);
    }
    const newest = entries.at(-1);
    if (newest !== undefined) {
      const { duration } = newest.motion;
      if (newest.loop && duration > 0) {
        const blend = Math.min(LOOP_BLEND_S, duration / 4);
        if (newest.time >= duration) {
          // A jump past the end, as an advance makes, wraps.
          newest.time %= duration;
        } else if (!newest.handed && newest.time >= duration - blend) {
          newest.handed = true;
          entries.push({
            ...newest,
            time: newest.time - (duration - blend),
            weight: 0,
            rate: rateOf(blend),
            handed: false,
          });
        }
      } else if (!newest.loop && index > 0 && layer.target === 1) {
        // A motion played once above the bottom layer blends out by its end.
        const length = duration > 0 ? duration : POSE_HOLD_S;
        const out = Math.min(newest.fade, length / 2);
        if (newest.time >= length - out) {
          layer.target = 0;
          layer.rate = rateOf(Math.max(0, length - newest.time));
        }
      }
    }
    layer.presence = approach(layer.presence, layer.target, layer.rate, dt);
    if (layer.target === 0 && layer.presence <= 0) {
      entries.length = 0;
      return;
    }
    // An entry a later one covers whole shows no more.
    let covered = 0;
    for (const [i, entry] of entries.entries()) if (i > 0 && entry.weight >= 1) covered = i;
    if (covered > 0) entries.splice(0, covered);
  }
}
