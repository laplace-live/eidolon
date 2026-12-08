// Server-side .vrma check: a GLB 2.0 file with VRMC_vrm_animation whose first animation moves a
// humanoid bone, read without Three.js. It refuses what @laplace.live/eidolon-sdk/avatar's readVrma
// can't read, and reads the same duration (parity.test.ts).
import { isPlainObject } from "@eidolon/config";
import { cleanText, fail, isVrmFile, parseGlb, Refusal } from "./vrm.ts";

export type MotionCheck =
  | { readonly ok: true; readonly duration: number }
  | {
      readonly ok: false;
      readonly code: "unsupported-media-type" | "invalid-motion";
      readonly message: string;
    };

/** The most values readVrma decodes from a file, summed over every accessor it reads. */
export const MAX_MOTION_VALUES = 2 ** 24;
/** The longest motion readVrma reads. */
export const MAX_MOTION_SECONDS = 600;
const COMPONENTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const COMPONENT_BYTES: Readonly<Record<number, number>> = {
  5126: 4,
  5122: 2,
  5123: 2,
  5120: 1,
  5121: 1,
};

function isIndex(value: unknown, length: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < length;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

interface Accessor {
  /** Values, components counted. */
  readonly length: number;
  /** Its last value, as readVrma reads it; 0 when it has none. */
  readonly last: number;
}

/** Accessor `index`, refused where readVrma's reader throws. */
function accessorOf(
  json: Record<string, unknown>,
  bin: Uint8Array | null,
  index: unknown,
): Accessor {
  const accessors = list(json.accessors);
  const acc = isIndex(index, accessors.length) ? accessors[index] : undefined;
  if (!isPlainObject(acc)) fail(`The file has no accessor ${String(index).slice(0, 16)}`);
  const n = typeof acc.type === "string" ? COMPONENTS[acc.type] : undefined;
  const { count } = acc;
  if (n === undefined || !Number.isSafeInteger(count) || (count as number) < 0) {
    fail(`Accessor ${index} is malformed`);
  }
  const length = (count as number) * n;
  if (acc.bufferView === undefined) return { length, last: 0 };
  if (bin === null) fail("The file's accessors have no BIN chunk");
  const views = list(json.bufferViews);
  const view = isIndex(acc.bufferView, views.length) ? views[acc.bufferView] : undefined;
  if (!isPlainObject(view) || (view.buffer ?? 0) !== 0) fail("Only the GLB buffer is supported");
  const size =
    typeof acc.componentType === "number" ? COMPONENT_BYTES[acc.componentType] : undefined;
  if (size === undefined) fail(`Accessor ${index} has an unsupported component type`);
  if (length === 0) return { length, last: 0 };
  const base = Number(view.byteOffset ?? 0) + Number(acc.byteOffset ?? 0);
  const stride = Number(view.byteStride ?? size * n);
  const at = base + ((count as number) - 1) * stride + (n - 1) * size;
  // readVrma reads every value: with a negative offset or stride, the first can lie outside the BIN
  // chunk while the last, the one checked here, lies inside.
  if (base < 0 || stride < 0 || !Number.isSafeInteger(at) || at < 0 || at + size > bin.byteLength) {
    fail(`Accessor ${index} runs past the BIN chunk`);
  }
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const last =
    acc.componentType === 5126
      ? dv.getFloat32(at, true)
      : acc.componentType === 5122
        ? Math.max(dv.getInt16(at, true) / 32767, -1)
        : acc.componentType === 5123
          ? dv.getUint16(at, true) / 65535
          : acc.componentType === 5120
            ? Math.max(dv.getInt8(at) / 127, -1)
            : dv.getUint8(at) / 255;
  return { length, last };
}

/** What the upload check reads of a .vrma: its length, or why it's refused. */
export function checkVrma(bytes: Uint8Array): MotionCheck {
  if (!isVrmFile(bytes)) {
    return {
      ok: false,
      code: "unsupported-media-type",
      message: "A motion is a VRM Animation (.vrma) file",
    };
  }
  try {
    const { json, bin } = parseGlb(bytes);
    const ext = isPlainObject(json.extensions) ? json.extensions.VRMC_vrm_animation : undefined;
    if (!isPlainObject(ext)) fail("The file has no VRMC_vrm_animation extension");
    const nodes = list(json.nodes);
    const humanBones =
      isPlainObject(ext.humanoid) && isPlainObject(ext.humanoid.humanBones)
        ? ext.humanoid.humanBones
        : {};
    const parentOf = new Map<number, number>();
    for (const [i, node] of nodes.entries()) {
      // readVrma reads every node's children, and throws on a node or children it can't.
      if (!isPlainObject(node) || (node.children !== undefined && !Array.isArray(node.children))) {
        fail(`The file's node ${i} is malformed`);
      }
      for (const child of list(node.children)) {
        if (typeof child === "number") parentOf.set(child, i);
      }
    }
    const boneOf = new Map<number, string>();
    for (const [bone, def] of Object.entries(humanBones)) {
      const node = isPlainObject(def) ? def.node : undefined;
      if (node === undefined) continue;
      if (!isIndex(node, nodes.length)) fail(`The file's ${bone} names no node`);
      for (let up: number | undefined = node, depth = 0; up !== undefined; depth++) {
        if (depth > nodes.length) fail("The file's nodes form a cycle");
        up = parentOf.get(up);
      }
      boneOf.set(node, bone);
    }
    if (!isPlainObject(humanBones.hips) || humanBones.hips.node === undefined) {
      fail("The file names no hips bone");
    }
    const anim = list(json.animations)[0];
    if (!isPlainObject(anim)) fail("The file has no animation");
    if (!Array.isArray(anim.channels) || !Array.isArray(anim.samplers)) {
      fail("The file's animation is malformed");
    }
    let duration = 0;
    let moves = false;
    let decoded = 0;
    const read = (index: unknown): Accessor => {
      const accessor = accessorOf(json, bin, index);
      decoded += accessor.length;
      if (decoded > MAX_MOTION_VALUES) fail("The motion has too many keys");
      return accessor;
    };
    for (const channel of anim.channels) {
      if (!isPlainObject(channel) || !isPlainObject(channel.target)) {
        fail("The file's animation is malformed");
      }
      const { node, path } = channel.target;
      const bone = typeof node === "number" ? boneOf.get(node) : undefined;
      if (bone === undefined) continue;
      const sampler = isIndex(channel.sampler, anim.samplers.length)
        ? anim.samplers[channel.sampler]
        : undefined;
      if (!isPlainObject(sampler)) continue;
      const times = read(sampler.input);
      if (!Number.isFinite(times.last)) fail(`${bone}'s times aren't numbers`);
      duration = Math.max(duration, times.last);
      if (duration > MAX_MOTION_SECONDS) fail("The motion runs past 10 minutes");
      const n = path === "rotation" ? 4 : path === "translation" && bone === "hips" ? 3 : 0;
      if (n === 0) continue;
      let keys = read(sampler.output).length;
      if (sampler.interpolation === "CUBICSPLINE") {
        if (keys % (3 * n) !== 0) fail(`${bone}'s keys don't match its times`);
        keys /= 3;
      }
      if (keys / n !== times.length) fail(`${bone}'s keys don't match its times`);
      moves = true;
    }
    if (!moves) fail("The animation moves no humanoid bone");
    return { ok: true, duration };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const reason = cleanText(error.message).slice(0, 200);
    return { ok: false, code: "invalid-motion", message: reason || "The motion can't be read" };
  }
}
