// VRM Animation (.vrma) files: binary glTF 2.0 with VRMC_vrm_animation. readVrma returns rotations
// in VRM normalized space (rest = T-pose, every bone identity), the transform
// @pixiv/three-vrm-animation applies: q' = parentWorldRest × q × selfWorldRest⁻¹, but with the
// node's own parent where that takes the nearest humanoid bone's, which leaves a rotated helper
// node between two bones in every key.
import {
  compose,
  decompose,
  identityMatrix,
  invert,
  type Mat4,
  multiply,
  multiplyMatrices,
  normalize,
  type Quat,
  quatAt,
  transformPoint,
  type Vec3,
} from "./math.ts";

/** VRM 1.0 humanoid parents, top-down. */
export const VRM_BONE_PARENTS: Readonly<Record<string, string | null>> = (() => {
  const parent: Record<string, string | null> = {
    hips: null,
    spine: "hips",
    chest: "spine",
    upperChest: "chest",
    neck: "upperChest",
    head: "neck",
    leftEye: "head",
    rightEye: "head",
    jaw: "head",
  };
  for (const side of ["left", "right"]) {
    Object.assign(parent, {
      [`${side}UpperLeg`]: "hips",
      [`${side}LowerLeg`]: `${side}UpperLeg`,
      [`${side}Foot`]: `${side}LowerLeg`,
      [`${side}Toes`]: `${side}Foot`,
      [`${side}Shoulder`]: "upperChest",
      [`${side}UpperArm`]: `${side}Shoulder`,
      [`${side}LowerArm`]: `${side}UpperArm`,
      [`${side}Hand`]: `${side}LowerArm`,
    });
    const chain = (finger: string, parts: readonly string[]) => {
      let up = `${side}Hand`;
      for (const part of parts) {
        parent[`${side}${finger}${part}`] = up;
        up = `${side}${finger}${part}`;
      }
    };
    chain("Thumb", ["Metacarpal", "Proximal", "Distal"]);
    for (const finger of ["Index", "Middle", "Ring", "Little"]) {
      chain(finger, ["Proximal", "Intermediate", "Distal"]);
    }
  }
  return parent;
})();

export interface VrmaTrack {
  readonly times: Float32Array;
  readonly values: Float32Array;
}

export interface VrmaAnimation {
  readonly specVersion: string;
  readonly generator: string;
  /** Seconds. */
  readonly duration: number;
  /** The hips' height in the rest pose, in the file's units (a player scales the hips by it). */
  readonly restHipsY: number;
  /** The humanoid bones the file names. */
  readonly bones: readonly string[];
  /** Normalized local rotations, by bone. */
  readonly rotations: ReadonlyMap<string, VrmaTrack>;
  /** The hips' position, in the file's units. */
  readonly hips: VrmaTrack | null;
}

interface GltfNode {
  name?: string;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  matrix?: number[];
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: keyof typeof COMPONENTS;
}

interface GltfSampler {
  input: number;
  output: number;
  interpolation?: string;
}

export interface GltfJson {
  asset?: { generator?: string };
  nodes?: GltfNode[];
  accessors: GltfAccessor[];
  bufferViews: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
  animations?: {
    channels: { sampler: number; target: { node?: number; path: string } }[];
    samplers: GltfSampler[];
  }[];
  extensions?: {
    VRMC_vrm_animation?: {
      specVersion?: string;
      humanoid?: { humanBones?: Record<string, { node?: number }> };
    };
  };
}

/**
 * The most values readVrma decodes from a file, every accessor it reads counted: one with no data
 * or a byteStride of 0 can declare any count. Twice the floats a 32 MiB upload holds, so a float
 * file within it fits with its times read once a channel.
 */
export const MAX_MOTION_VALUES = 2 ** 24;
/** The longest motion readVrma reads: the player may resample one at 30 fps over its whole length. */
export const MAX_MOTION_SECONDS = 600;
/** Linear keys a CUBICSPLINE segment becomes: a count, not a rate, so a long segment makes no more. */
const SPLINE_STEPS = 8;

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const;
const COMPONENT_BYTES: Readonly<Record<number, number>> = {
  5126: 4,
  5122: 2,
  5123: 2,
  5120: 1,
  5121: 1,
};

export function readGlb(bytes: Uint8Array): { json: GltfJson; bin: Uint8Array | null } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12 || view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error("Not a binary glTF file");
  }
  let offset = 12;
  let json: GltfJson | null = null;
  let bin: Uint8Array | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(data)) as GltfJson;
    else if (type === CHUNK_BIN) bin = data;
    offset += 8 + length;
  }
  if (json === null) throw new Error("The glTF file has no JSON chunk");
  return { json, bin };
}

/** Accessor `index`'s values, refused past `most` of them. */
function readAccessor(
  gltf: GltfJson,
  bin: Uint8Array | null,
  index: number,
  most: number,
): Float32Array {
  const acc = gltf.accessors[index];
  if (!acc) throw new Error(`No accessor ${index}`);
  const n = COMPONENTS[acc.type];
  if (n === undefined) throw new Error(`Unsupported accessor type ${String(acc.type)}`);
  if (acc.count * n > most) throw new Error("The motion has too many keys");
  const out = new Float32Array(acc.count * n);
  if (acc.bufferView === undefined) return out;
  if (bin === null) throw new Error("Accessor data without a BIN chunk");
  const view = gltf.bufferViews[acc.bufferView];
  if (!view || (view.buffer ?? 0) !== 0) throw new Error("Only the GLB buffer is supported");
  const size = COMPONENT_BYTES[acc.componentType];
  if (size === undefined) throw new Error(`Unsupported componentType ${acc.componentType}`);
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = view.byteStride ?? size * n;
  if (acc.count > 0 && base + (acc.count - 1) * stride + n * size > bin.byteLength) {
    throw new Error(`Accessor ${index} runs past the BIN chunk`);
  }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < n; c++) {
      const at = base + i * stride + c * size;
      let v: number;
      switch (acc.componentType) {
        case 5126:
          v = dv.getFloat32(at, true);
          break;
        case 5122:
          v = Math.max(dv.getInt16(at, true) / 32767, -1);
          break;
        case 5123:
          v = dv.getUint16(at, true) / 65535;
          break;
        case 5120:
          v = Math.max(dv.getInt8(at) / 127, -1);
          break;
        default:
          v = dv.getUint8(at) / 255;
      }
      out[i * n + c] = v;
    }
  }
  return out;
}

function localMatrix(node: GltfNode): Mat4 {
  if (node.matrix) return Float64Array.from(node.matrix);
  return compose(
    node.translation ?? [0, 0, 0],
    node.rotation ?? [0, 0, 0, 1],
    node.scale ?? [1, 1, 1],
  );
}

/**
 * A sampler's keys as the linear keys a player blends between: a STEP key held until the next, a
 * CUBICSPLINE curve (in-tangent, value, out-tangent a key) sampled SPLINE_STEPS times a segment.
 */
function linearTrack(
  interpolation: string | undefined,
  times: Float32Array,
  output: Float32Array,
  n: number,
  whose: string,
): VrmaTrack {
  const keys = times.length;
  const cubic = interpolation === "CUBICSPLINE";
  if (output.length !== keys * n * (cubic ? 3 : 1)) {
    throw new Error(`${whose} keys don't match its times`);
  }
  const steps = cubic ? SPLINE_STEPS : interpolation === "STEP" ? 2 : 1;
  if (steps === 1) return { times, values: output };
  const count = Math.max(0, (keys - 1) * steps + 1);
  const outTimes = new Float32Array(count);
  const values = new Float32Array(count * n);
  for (let i = 0; i < count; i++) {
    const k = Math.floor(i / steps);
    const j = i % steps;
    const t0 = times[k]!;
    if (j === 0) {
      outTimes[i] = t0;
      const at = (cubic ? 3 * k + 1 : k) * n;
      values.set(output.subarray(at, at + n), i * n);
    } else if (!cubic) {
      // The STEP key again at the next key's time, where that one takes over.
      outTimes[i] = times[k + 1]!;
      values.set(output.subarray(k * n, k * n + n), i * n);
    } else {
      const span = times[k + 1]! - t0;
      const s = j / steps;
      const s2 = s * s;
      const s3 = s2 * s;
      outTimes[i] = t0 + s * span;
      for (let c = 0; c < n; c++) {
        values[i * n + c] =
          (2 * s3 - 3 * s2 + 1) * output[(3 * k + 1) * n + c]! +
          (s3 - 2 * s2 + s) * span * output[(3 * k + 2) * n + c]! +
          (-2 * s3 + 3 * s2) * output[(3 * k + 4) * n + c]! +
          (s3 - s2) * span * output[(3 * k + 3) * n + c]!;
      }
    }
  }
  return { times: outTimes, values };
}

/** Reads a .vrma file's first animation; throws an Error saying why for a file it can't read. */
export function readVrma(bytes: Uint8Array): VrmaAnimation {
  const { json: gltf, bin } = readGlb(bytes);
  const ext = gltf.extensions?.VRMC_vrm_animation;
  if (!ext) throw new Error("The file has no VRMC_vrm_animation extension");
  const humanBones = ext.humanoid?.humanBones ?? {};
  const nodes = gltf.nodes ?? [];
  const nodeToBone = new Map<number, string>();
  for (const [bone, def] of Object.entries(humanBones)) {
    if (def?.node !== undefined) nodeToBone.set(def.node, bone);
  }
  const parentOf = new Map<number, number>();
  for (const [i, node] of nodes.entries()) for (const c of node.children ?? []) parentOf.set(c, i);
  const worldCache = new Map<number, Mat4>();
  const world = (i: number, depth = 0): Mat4 => {
    const cached = worldCache.get(i);
    if (cached) return cached;
    const node = nodes[i];
    if (!node) throw new Error(`No node ${i}`);
    if (depth > nodes.length) throw new Error("The file's nodes form a cycle");
    const p = parentOf.get(i);
    const local = localMatrix(node);
    const m = p === undefined ? local : multiplyMatrices(world(p, depth + 1), local);
    worldCache.set(i, m);
    return m;
  };
  const worldQuat = (i: number): Quat => decompose(world(i)).rotation;
  const hipsNode = humanBones.hips?.node;
  if (hipsNode === undefined) throw new Error("The file names no hips bone");
  const restHips = decompose(world(hipsNode)).position;
  const hipsParent = parentOf.get(hipsNode);
  const hipsParentMatrix = hipsParent !== undefined ? world(hipsParent) : identityMatrix();

  const anim = gltf.animations?.[0];
  if (!anim) throw new Error("The file has no animation");
  const rotations = new Map<string, VrmaTrack>();
  let hips: VrmaTrack | null = null;
  let duration = 0;
  let left = MAX_MOTION_VALUES;
  const read = (index: number): Float32Array => {
    const values = readAccessor(gltf, bin, index, left);
    left -= values.length;
    return values;
  };
  const q: Quat = [0, 0, 0, 1];
  const v: Vec3 = [0, 0, 0];
  for (const channel of anim.channels) {
    const node = channel.target.node;
    const bone = node === undefined ? undefined : nodeToBone.get(node);
    if (!bone || node === undefined) continue;
    const sampler = anim.samplers[channel.sampler];
    if (!sampler) continue;
    const times = read(sampler.input);
    duration = Math.max(duration, times[times.length - 1] ?? 0);
    if (duration > MAX_MOTION_SECONDS) throw new Error("The motion runs past 10 minutes");
    if (channel.target.path === "rotation") {
      const parent = parentOf.get(node);
      const parentQuat: Quat = parent !== undefined ? worldQuat(parent) : [0, 0, 0, 1];
      const selfInv = invert(worldQuat(node));
      const track = linearTrack(sampler.interpolation, times, read(sampler.output), 4, `${bone}'s`);
      const { values } = track;
      for (let i = 0; i + 3 < values.length; i += 4) {
        multiply(parentQuat, quatAt(values, i), q);
        normalize(multiply(q, selfInv, q));
        values.set(q, i);
      }
      rotations.set(bone, track);
    } else if (channel.target.path === "translation" && bone === "hips") {
      const track = linearTrack(sampler.interpolation, times, read(sampler.output), 3, "The hips'");
      const { values } = track;
      for (let i = 0; i + 2 < values.length; i += 3) {
        values.set(transformPoint(hipsParentMatrix, values.subarray(i, i + 3), v), i);
      }
      hips = track;
    }
  }
  if (rotations.size === 0 && hips === null)
    throw new Error("The animation moves no humanoid bone");
  return {
    specVersion: ext.specVersion ?? "",
    generator: gltf.asset?.generator ?? "",
    duration,
    restHipsY: restHips[1],
    bones: Object.keys(humanBones),
    rotations,
    hips,
  };
}

export interface VrmaInput {
  readonly fps: number;
  readonly frames: number;
  /** Bone → offset from its parent bone in the T-pose (hips: its position). Hips first. */
  readonly rest: Readonly<Record<string, readonly number[]>>;
  /** Bone → normalized local rotations, 4 floats per frame. */
  readonly rotations: Readonly<Record<string, Float32Array>>;
  /** The hips' position, 3 floats per frame, in the rest's units; none leaves them as they are. */
  readonly hips?: Float32Array;
  readonly generator: string;
}

const pad4 = (n: number) => (n + 3) & ~3;

/** A .vrma file of rotations sampled at a steady rate over a T-pose rest. */
export function writeVrma(input: VrmaInput): Uint8Array {
  const bones = Object.keys(input.rest);
  if (bones[0] !== "hips") throw new Error("The rest must start with hips");
  const index = new Map(bones.map((b, i) => [b, i]));
  const parentIn = (bone: string) => {
    let p = VRM_BONE_PARENTS[bone] ?? null;
    while (p && !index.has(p)) p = VRM_BONE_PARENTS[p] ?? null;
    return p;
  };
  const nodes: GltfNode[] = bones.map((bone) => ({
    name: bone,
    translation: [...(input.rest[bone] ?? [0, 0, 0])].map((x) => Math.round(x * 1e6) / 1e6),
  }));
  for (const bone of bones.slice(1)) {
    const p = parentIn(bone);
    if (!p) throw new Error(`No parent for ${bone}`);
    const parent = nodes[index.get(p)!]!;
    parent.children ??= [];
    parent.children.push(index.get(bone)!);
  }

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: GltfJson["bufferViews"] = [];
  const accessors: (GltfAccessor & { min?: number[]; max?: number[] })[] = [];
  const addAccessor = (
    array: Float32Array,
    type: keyof typeof COMPONENTS,
    extra: { min?: number[]; max?: number[] } = {},
  ) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    chunks.push(bytes);
    const padded = pad4(bytes.length);
    if (padded > bytes.length) chunks.push(new Uint8Array(padded - bytes.length));
    byteLength += padded;
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: 5126,
      count: array.length / COMPONENTS[type],
      type,
      ...extra,
    });
    return accessors.length - 1;
  };
  const times = new Float32Array(input.frames);
  for (let i = 0; i < input.frames; i++) times[i] = i / input.fps;
  const timesInput = addAccessor(times, "SCALAR", {
    min: [0],
    max: [times[input.frames - 1] ?? 0],
  });
  const samplers: GltfSampler[] = [];
  const channels: { sampler: number; target: { node: number; path: string } }[] = [];
  if (input.hips) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < input.hips.length; i++) {
      min[i % 3] = Math.min(min[i % 3]!, input.hips[i]!);
      max[i % 3] = Math.max(max[i % 3]!, input.hips[i]!);
    }
    samplers.push({
      input: timesInput,
      output: addAccessor(input.hips, "VEC3", { min, max }),
      interpolation: "LINEAR",
    });
    channels.push({ sampler: 0, target: { node: 0, path: "translation" } });
  }
  for (const bone of bones) {
    const values = input.rotations[bone];
    if (!values) continue;
    samplers.push({
      input: timesInput,
      output: addAccessor(values, "VEC4"),
      interpolation: "LINEAR",
    });
    channels.push({
      sampler: samplers.length - 1,
      target: { node: index.get(bone)!, path: "rotation" },
    });
  }

  const gltf = {
    asset: { version: "2.0", generator: input.generator },
    extensionsUsed: ["VRMC_vrm_animation"],
    extensions: {
      VRMC_vrm_animation: {
        specVersion: "1.0",
        humanoid: { humanBones: Object.fromEntries(bones.map((b) => [b, { node: index.get(b) }])) },
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    animations: [{ channels, samplers }],
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const json = new Uint8Array(pad4(jsonRaw.length)).fill(0x20);
  json.set(jsonRaw);
  const total = 12 + 8 + json.length + 8 + byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, json.length, true);
  dv.setUint32(16, CHUNK_JSON, true);
  out.set(json, 20);
  let at = 20 + json.length;
  dv.setUint32(at, byteLength, true);
  dv.setUint32(at + 4, CHUNK_BIN, true);
  at += 8;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
