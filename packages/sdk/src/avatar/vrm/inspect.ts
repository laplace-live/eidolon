// Pure GLB 2.0 + VRM 0.x/1.0 inspection without Three.js, shared in behavior with the local
// server's upload check so both sides read identical inventories and refuse identical files.
import {
  AvatarError,
  type ModelClip,
  type ModelInventory,
  type ModelNamed,
  type ModelParameter,
} from "../model.ts";

export const VRM_RUNTIME = "@pixiv/three-vrm 3.6.1";
export const VRM_CANVAS = { width: 2048, height: 2048 } as const;

const HEAD_PARAMETERS: readonly ModelParameter[] = [
  { id: "HeadAngleX", min: -30, max: 30, default: 0 },
  { id: "HeadAngleY", min: -30, max: 30, default: 0 },
  { id: "HeadAngleZ", min: -30, max: 30, default: 0 },
];

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const INVENTORY_BYTES = 1 << 20;
const ENTRY_BYTES = 64;

const SUPPORTED_REQUIRED_EXTENSIONS = new Set([
  "KHR_draco_mesh_compression",
  "KHR_lights_punctual",
  "KHR_materials_anisotropy",
  "KHR_materials_clearcoat",
  "KHR_materials_dispersion",
  "KHR_materials_emissive_strength",
  "KHR_materials_ior",
  "KHR_materials_iridescence",
  "KHR_materials_sheen",
  "KHR_materials_specular",
  "KHR_materials_transmission",
  "KHR_materials_unlit",
  "KHR_materials_variants",
  "KHR_materials_volume",
  "KHR_mesh_quantization",
  "KHR_texture_transform",
  "EXT_lights_image_based",
  "EXT_mesh_gpu_instancing",
  "EXT_meshopt_compression",
  "EXT_texture_webp",
  "VRM",
  "VRMC_vrm",
  "VRMC_materials_mtoon",
  "VRMC_materials_hdr_emissiveMultiplier",
  "VRMC_springBone",
  "VRMC_springBone_extended_collider",
  "VRMC_node_constraint",
  "LAPLACE_outfit",
]);

export const VRM1_PRESETS = new Set([
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
  "blink",
  "blinkLeft",
  "blinkRight",
  "happy",
  "angry",
  "sad",
  "relaxed",
  "surprised",
  "lookUp",
  "lookDown",
  "lookLeft",
  "lookRight",
  "neutral",
]);

const V0_TO_V1: Readonly<Record<string, string>> = {
  a: "aa",
  i: "ih",
  u: "ou",
  e: "ee",
  o: "oh",
  blink: "blink",
  blink_l: "blinkLeft",
  blink_r: "blinkRight",
  joy: "happy",
  angry: "angry",
  sorrow: "sad",
  fun: "relaxed",
  neutral: "neutral",
  lookup: "lookUp",
  lookdown: "lookDown",
  lookleft: "lookLeft",
  lookright: "lookRight",
};

const AUTOMATIC_EXPRESSIONS = new Set([
  "aa",
  "ih",
  "ou",
  "ee",
  "oh",
  "blink",
  "blinkLeft",
  "blinkRight",
  "lookUp",
  "lookDown",
  "lookLeft",
  "lookRight",
  "neutral",
]);

const BLINK_EXPRESSIONS = ["blink", "blinkLeft", "blinkRight"] as const;
const LIP_SYNC_EXPRESSIONS = ["aa", "jawopen"] as const;

const REQUIRED_HUMANOID_BONES = [
  "hips",
  "spine",
  "head",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
] as const;

export interface OutfitMorphDef {
  readonly node: string;
  readonly target: string;
  readonly base?: number;
  readonly value: number;
}

export interface OutfitExpressionDef {
  readonly name: string;
  readonly hide: readonly string[];
  readonly morphs: readonly OutfitMorphDef[];
}

class Oversized extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\p{Cc}/gu, "").trim() : "";
}

export function isSafeExpressionName(name: string): boolean {
  return name.length > 0 && name !== "__proto__" && !(name in Object.prototype);
}

const MAX_IMAGES = 4_096;
const MAX_IMAGE_SCAN_BYTES = 512 * 1024 * 1024;
const MAX_ANIMATION_SAMPLERS = 16_384;
const MAX_ANIMATION_SAMPLES = 1_000_000;

export function embeddedImageMime(
  bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    bytes.byteLength >= 45 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8, false) !== 13 || view.getUint32(12, false) !== 0x49484452) return null;
    let at = 8;
    while (at + 12 <= bytes.byteLength) {
      const len = view.getUint32(at, false);
      const type = view.getUint32(at + 4, false);
      const next = at + 12 + len;
      if (next > bytes.byteLength) return null;
      if (type === 0x49454e44) return len === 0 && next === bytes.byteLength ? "image/png" : null;
      at = next;
    }
    return null;
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let at = 2;
    while (at < bytes.byteLength) {
      if (bytes[at] !== 0xff) return null;
      while (at < bytes.byteLength && bytes[at] === 0xff) at++;
      if (at >= bytes.byteLength) return null;
      const marker = bytes[at]!;
      at++;
      if (marker === 0xd9) return at === bytes.byteLength ? "image/jpeg" : null;
      if (marker === 0x00 || marker === 0xd8) return null;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (at + 2 > bytes.byteLength) return null;
      const segLen = (bytes[at]! << 8) | bytes[at + 1]!;
      if (segLen < 2 || at + segLen > bytes.byteLength) return null;
      at += segLen;
      if (marker === 0xda) {
        while (at < bytes.byteLength) {
          if (bytes[at] !== 0xff) {
            at++;
            continue;
          }
          let probe = at + 1;
          while (probe < bytes.byteLength && bytes[probe] === 0xff) probe++;
          if (probe >= bytes.byteLength) return null;
          const nextMarker = bytes[probe]!;
          if (nextMarker === 0x00 || (nextMarker >= 0xd0 && nextMarker <= 0xd7)) {
            at = probe + 1;
            continue;
          }
          break;
        }
      }
    }
    return null;
  }
  if (
    bytes.byteLength >= 20 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(4, true) + 8 !== bytes.byteLength) return null;
    let at = 12;
    let hasImage = false;
    while (at + 8 <= bytes.byteLength) {
      const fourcc = view.getUint32(at, false);
      if (fourcc === 0x56503820 || fourcc === 0x5650384c || fourcc === 0x56503858) hasImage = true;
      const size = view.getUint32(at + 4, true);
      const next = at + 8 + size + (size & 1);
      if (next > bytes.byteLength) return null;
      at = next;
    }
    return hasImage && at === bytes.byteLength ? "image/webp" : null;
  }
  return null;
}

function isOutfitMorph(morph: unknown): morph is OutfitMorphDef {
  if (!isRecord(morph)) return false;
  return (
    typeof morph.node === "string" &&
    typeof morph.target === "string" &&
    typeof morph.value === "number" &&
    Number.isFinite(morph.value) &&
    (morph.base === undefined || (typeof morph.base === "number" && Number.isFinite(morph.base)))
  );
}

/** Validated `LAPLACE_outfit` declarations from a root extension object. */
export function readOutfitExpressions(payload: unknown): OutfitExpressionDef[] {
  if (!isRecord(payload) || !Array.isArray(payload.expressions)) return [];
  const defs: OutfitExpressionDef[] = [];
  for (const entry of payload.expressions) {
    if (!isRecord(entry)) continue;
    const name = cleanText(entry.name);
    if (!isSafeExpressionName(name)) continue;
    defs.push({
      name,
      hide: Array.isArray(entry.hide)
        ? entry.hide.filter((n): n is string => typeof n === "string")
        : [],
      morphs: Array.isArray(entry.morphs) ? entry.morphs.filter(isOutfitMorph) : [],
    });
  }
  return defs;
}

function targetNames(carrier: unknown): unknown[] | undefined {
  const names =
    isRecord(carrier) && isRecord(carrier.extras) ? carrier.extras.targetNames : undefined;
  return Array.isArray(names) ? names : undefined;
}

function meshTargetNames(mesh: unknown): string[] {
  if (!isRecord(mesh)) return [];
  const list =
    targetNames(mesh) ??
    (Array.isArray(mesh.primitives) ? mesh.primitives.map(targetNames).find(Boolean) : undefined) ??
    [];
  return list.filter((name): name is string => typeof name === "string");
}

/** Copies per-primitive UniVRM 0.x `targetNames` onto `mesh.extras` so Three.js names them. */
export function hoistPrimitiveTargetNames(json: unknown): void {
  if (!isRecord(json) || !Array.isArray(json.meshes)) return;
  for (const mesh of json.meshes) {
    if (!isRecord(mesh) || targetNames(mesh)) continue;
    const names = Array.isArray(mesh.primitives)
      ? mesh.primitives.map(targetNames).find(Boolean)
      : undefined;
    if (names) mesh.extras = { ...(isRecord(mesh.extras) ? mesh.extras : {}), targetNames: names };
  }
}

export interface MeshNodePart {
  readonly nodeIndex: number;
  readonly id: string;
  readonly name: string;
}

/** Mesh-bearing glTF nodes, named by node name where unique or `node:<index>` when shared/unnamed. */
export function meshNodeParts(json: Record<string, unknown>, onEntry?: () => void): MeshNodePart[] {
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const raw: { nodeIndex: number; nodeName: string; label: string }[] = [];
  const counts = new Map<string, number>();
  for (const [nodeIndex, node] of nodes.entries()) {
    if (!isRecord(node) || typeof node.mesh !== "number") continue;
    if (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshes.length) continue;
    onEntry?.();
    const nodeName = cleanText(node.name);
    const mesh = meshes[node.mesh];
    const meshName = isRecord(mesh) ? cleanText(mesh.name) : "";
    const label = nodeName || meshName || `Mesh ${nodeIndex}`;
    if (nodeName) counts.set(nodeName, (counts.get(nodeName) ?? 0) + 1);
    raw.push({ nodeIndex, nodeName, label });
  }
  return raw.map(({ nodeIndex, nodeName, label }) => ({
    nodeIndex,
    id: nodeName && counts.get(nodeName) === 1 ? nodeName : `node:${nodeIndex}`,
    name: label,
  }));
}

/** Whether `bytes` start with a GLB 2.0 header, as `.vrm` files do. */
export function isVrmHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === GLB_MAGIC && view.getUint32(4, true) === GLB_VERSION;
}

function fail(message: string): never {
  throw new AvatarError("rig", message);
}

interface ParsedGlb {
  readonly json: Record<string, unknown>;
  readonly bin: Uint8Array | null;
}

function parseGlb(bytes: Uint8Array): ParsedGlb {
  if (!isVrmHeader(bytes)) fail("A VRM model is a Binary glTF 2.0 (.vrm) file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalLength = view.getUint32(8, true);
  if (totalLength < 20 || totalLength !== bytes.byteLength) {
    fail("The GLB header length does not match the file size");
  }
  const jsonLength = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== JSON_CHUNK || jsonLength === 0 || 20 + jsonLength > totalLength) {
    fail("The GLB file has no valid JSON chunk");
  }
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(20, 20 + jsonLength),
    );
    parsed = JSON.parse(text);
  } catch {
    fail("The GLB JSON chunk is not valid UTF-8 JSON");
  }
  if (!isRecord(parsed)) fail("The GLB JSON root must be an object");
  if (isRecord(parsed.asset) && typeof parsed.asset.version === "string") {
    if (!/^2\./.test(parsed.asset.version)) {
      fail(`Unsupported glTF asset version ${cleanText(parsed.asset.version).slice(0, 32)}`);
    }
  }
  let offset = 20 + jsonLength;
  let bin: Uint8Array | null = null;
  while (offset < totalLength) {
    if (offset + 8 > totalLength) fail("The GLB file has a truncated chunk header");
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLength > totalLength) fail("The GLB file has a truncated chunk body");
    if (chunkType === JSON_CHUNK) fail("The GLB file has duplicate JSON chunks");
    if (chunkType === BIN_CHUNK) {
      if (bin !== null) fail("The GLB file has duplicate binary chunks");
      bin = bytes.subarray(offset, offset + chunkLength);
    }
    offset += chunkLength;
  }
  return { json: parsed, bin };
}

function validateResources(json: Record<string, unknown>, bin: Uint8Array | null): number {
  if (Array.isArray(json.extensionsRequired)) {
    for (const ext of json.extensionsRequired) {
      if (typeof ext === "string" && !SUPPORTED_REQUIRED_EXTENSIONS.has(ext)) {
        fail(`Unsupported required glTF extension ${cleanText(ext).slice(0, 64)}`);
      }
    }
  }
  const buffers = Array.isArray(json.buffers) ? json.buffers : [];
  if (buffers.length > 1) fail("Its buffers must be embedded inside the single GLB binary chunk");
  if (buffers.length === 1) {
    const buf = buffers[0];
    if (!isRecord(buf) || typeof buf.uri === "string") {
      fail("Its buffers must be embedded inside the .vrm file");
    }
    const byteLength = buf.byteLength;
    if (
      typeof byteLength !== "number" ||
      !Number.isInteger(byteLength) ||
      byteLength < 0 ||
      bin === null ||
      byteLength > bin.byteLength
    ) {
      fail("The GLB binary buffer is missing or truncated");
    }
  }
  const views = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  for (const bv of views) {
    if (!isRecord(bv)) fail("Malformed bufferView in GLB JSON");
    const bufferIndex = bv.buffer ?? 0;
    const byteOffset = bv.byteOffset ?? 0;
    const byteLength = bv.byteLength;
    if (
      bufferIndex !== 0 ||
      typeof byteOffset !== "number" ||
      !Number.isInteger(byteOffset) ||
      byteOffset < 0 ||
      typeof byteLength !== "number" ||
      !Number.isInteger(byteLength) ||
      byteLength < 0 ||
      bin === null ||
      byteOffset + byteLength > bin.byteLength
    ) {
      fail("A bufferView points outside the GLB binary chunk");
    }
  }
  const images = Array.isArray(json.images) ? json.images : [];
  if (images.length > MAX_IMAGES) {
    fail("Texture image count exceeds inspection limit");
  }
  const checkedImageRanges = new Set<string>();
  const maxImageScanBytes = bin !== null ? Math.min(MAX_IMAGE_SCAN_BYTES, bin.byteLength * 2) : 0;
  let scannedImageBytes = 0;
  for (const image of images) {
    if (!isRecord(image) || typeof image.uri === "string") {
      fail("Its textures must be PNG, JPEG, or WebP images embedded inside the .vrm file");
    }
    const viewIndex = image.bufferView;
    if (
      typeof viewIndex !== "number" ||
      !Number.isInteger(viewIndex) ||
      viewIndex < 0 ||
      viewIndex >= views.length ||
      bin === null
    ) {
      fail("Every image in the .vrm file must reference an embedded bufferView");
    }
    const bv = views[viewIndex] as Record<string, unknown>;
    const offset = (bv.byteOffset as number | undefined) ?? 0;
    const length = bv.byteLength as number;
    const rangeKey = `${offset}:${length}`;
    if (checkedImageRanges.has(rangeKey)) continue;
    scannedImageBytes += length;
    if (scannedImageBytes > maxImageScanBytes) {
      fail("Embedded texture bytes exceed inspection limit");
    }
    if (embeddedImageMime(bin.subarray(offset, offset + length)) === null) {
      fail("Its textures must be PNG, JPEG, or WebP images embedded inside the .vrm file");
    }
    checkedImageRanges.add(rangeKey);
  }
  return images.length;
}

function validateHumanoid(
  spec: "0.x" | "1.0",
  ext: Record<string, unknown>,
  nodeCount: number,
): boolean {
  const validNode = (n: unknown): boolean =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n < nodeCount;
  const humanoid = isRecord(ext.humanoid) ? ext.humanoid : null;
  if (!humanoid) fail("The VRM humanoid definition is missing");
  if (spec === "1.0") {
    const bones = isRecord(humanoid.humanBones) ? humanoid.humanBones : null;
    if (!bones) fail("The VRM humanoid has no humanBones map");
    const missing = REQUIRED_HUMANOID_BONES.filter(
      (bone) => !isRecord(bones[bone]) || !validNode((bones[bone] as Record<string, unknown>).node),
    );
    if (missing.length > 0) {
      fail(`The VRM humanoid is missing required bones: ${missing.join(", ")}`);
    }
    return isRecord(bones.jaw) && validNode(bones.jaw.node);
  }
  const list = Array.isArray(humanoid.humanBones) ? humanoid.humanBones : [];
  const present = new Set<string>();
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry.bone !== "string" || !validNode(entry.node)) continue;
    present.add(entry.bone.toLowerCase());
  }
  const missing = REQUIRED_HUMANOID_BONES.filter((bone) => !present.has(bone.toLowerCase()));
  if (missing.length > 0) {
    fail(`The VRM humanoid is missing required bones: ${missing.join(", ")}`);
  }
  return present.has("jaw");
}

function readClips(
  json: Record<string, unknown>,
  bin: Uint8Array | null,
  onEntry: () => void,
): ModelClip[] {
  const animations = Array.isArray(json.animations) ? json.animations : [];
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  const views = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  const accessorMax = new Map<number, number>();
  let totalSamplers = 0;
  let scannedSamples = 0;
  const durationOfAccessor = (inputIndex: number): number => {
    const cached = accessorMax.get(inputIndex);
    if (cached !== undefined) return cached;
    const accessor = accessors[inputIndex];
    if (!isRecord(accessor)) {
      accessorMax.set(inputIndex, 0);
      return 0;
    }
    if (
      Array.isArray(accessor.max) &&
      typeof accessor.max[0] === "number" &&
      Number.isFinite(accessor.max[0])
    ) {
      const val = Math.max(0, accessor.max[0]);
      accessorMax.set(inputIndex, val);
      return val;
    }
    let maxTime = 0;
    if (
      bin !== null &&
      accessor.componentType === 5126 &&
      accessor.type === "SCALAR" &&
      typeof accessor.bufferView === "number" &&
      Number.isInteger(accessor.bufferView) &&
      accessor.bufferView >= 0 &&
      accessor.bufferView < views.length &&
      typeof accessor.count === "number" &&
      Number.isInteger(accessor.count) &&
      accessor.count > 0
    ) {
      scannedSamples += accessor.count;
      if (scannedSamples > MAX_ANIMATION_SAMPLES) {
        fail("Animation keyframe count exceeds inspection limit");
      }
      const bv = views[accessor.bufferView];
      const accOffset = accessor.byteOffset ?? 0;
      const rawStride = isRecord(bv) ? bv.byteStride : undefined;
      const stride = rawStride === undefined ? 4 : rawStride;
      if (
        isRecord(bv) &&
        typeof bv.byteLength === "number" &&
        typeof accOffset === "number" &&
        Number.isInteger(accOffset) &&
        accOffset >= 0 &&
        typeof stride === "number" &&
        Number.isInteger(stride) &&
        stride >= 4 &&
        stride <= 252
      ) {
        const bvOffset = (bv.byteOffset as number | undefined) ?? 0;
        const span = (accessor.count - 1) * stride + 4;
        if (accOffset + span <= bv.byteLength && bvOffset + accOffset + span <= bin.byteLength) {
          const dv = new DataView(bin.buffer, bin.byteOffset + bvOffset + accOffset, span);
          for (let i = 0; i < accessor.count; i++) {
            const t = dv.getFloat32(i * stride, true);
            if (Number.isFinite(t) && t > maxTime) maxTime = t;
          }
        }
      }
    }
    accessorMax.set(inputIndex, maxTime);
    return maxTime;
  };
  return animations.flatMap((anim, index): ModelClip[] => {
    if (!isRecord(anim)) return [];
    onEntry();
    let duration = 0;
    const samplers = Array.isArray(anim.samplers) ? anim.samplers : [];
    totalSamplers += samplers.length;
    if (totalSamplers > MAX_ANIMATION_SAMPLERS) {
      fail("Animation sampler count exceeds inspection limit");
    }
    for (const sampler of samplers) {
      if (!isRecord(sampler) || typeof sampler.input !== "number") continue;
      if (
        !Number.isInteger(sampler.input) ||
        sampler.input < 0 ||
        sampler.input >= accessors.length
      ) {
        continue;
      }
      duration = Math.max(duration, durationOfAccessor(sampler.input));
    }
    const rawName = cleanText(anim.name);
    const id = `anim:${index}`;
    const name = rawName || id;
    return [
      {
        id,
        name,
        group: rawName,
        duration: Math.max(0, duration),
        looping: /^(?:idle|talk|breath|loop)\b/i.test(rawName),
      },
    ];
  });
}

function outfitBindableChecker(
  json: Record<string, unknown>,
): (def: OutfitExpressionDef) => boolean {
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const nodesByName = new Map<string, number[]>();
  for (const [idx, node] of nodes.entries()) {
    if (!isRecord(node) || typeof node.name !== "string") continue;
    const list = nodesByName.get(node.name);
    if (list) list.push(idx);
    else nodesByName.set(node.name, [idx]);
  }
  const hasMeshCache = new Map<number, boolean>();
  const targetsCache = new Map<number, ReadonlySet<string>>();
  const subtreeMatches = (
    rootIndex: number,
    matchMesh: (meshIndex: number) => boolean,
  ): boolean => {
    const visited = new Set<number>();
    const stack = [rootIndex];
    while (stack.length > 0) {
      const idx = stack.pop()!;
      if (visited.has(idx) || idx < 0 || idx >= nodes.length) continue;
      visited.add(idx);
      const node = nodes[idx];
      if (!isRecord(node)) continue;
      if (
        typeof node.mesh === "number" &&
        node.mesh >= 0 &&
        node.mesh < meshes.length &&
        matchMesh(node.mesh)
      ) {
        return true;
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) if (typeof child === "number") stack.push(child);
      }
    }
    return false;
  };
  const nodeHasMesh = (rootIndex: number): boolean => {
    const cached = hasMeshCache.get(rootIndex);
    if (cached !== undefined) return cached;
    const found = subtreeMatches(rootIndex, () => true);
    hasMeshCache.set(rootIndex, found);
    return found;
  };
  const targetsForMesh = (meshIndex: number): ReadonlySet<string> => {
    let names = targetsCache.get(meshIndex);
    if (!names) {
      names = new Set(meshTargetNames(meshes[meshIndex]));
      targetsCache.set(meshIndex, names);
    }
    return names;
  };
  return (def) => {
    for (const targetName of def.hide) {
      const indices = nodesByName.get(targetName);
      if (indices?.some(nodeHasMesh)) return true;
    }
    for (const morph of def.morphs) {
      const indices = nodesByName.get(morph.node);
      if (
        indices?.some((idx) =>
          subtreeMatches(idx, (meshIndex) => targetsForMesh(meshIndex).has(morph.target)),
        )
      ) {
        return true;
      }
    }
    return false;
  };
}

export interface ParsedVrm {
  readonly inventory: ModelInventory;
  readonly json: Record<string, unknown>;
  readonly bin: Uint8Array | null;
  readonly parts: readonly MeshNodePart[];
}

export function parseVrm(bytes: Uint8Array): ParsedVrm {
  const { json, bin } = parseGlb(bytes);
  const textures = validateResources(json, bin);
  const extensions = isRecord(json.extensions) ? json.extensions : null;
  const v1 = extensions && isRecord(extensions.VRMC_vrm) ? extensions.VRMC_vrm : null;
  const v0 = !v1 && extensions && isRecord(extensions.VRM) ? extensions.VRM : null;
  if (!v1 && !v0) fail("The GLB file has no VRM 0.x or 1.0 avatar extension");
  if (v1 && v1.specVersion !== "1.0" && v1.specVersion !== "1.0-beta") {
    const shown = typeof v1.specVersion === "string" ? cleanText(v1.specVersion).slice(0, 32) : "";
    fail(shown ? `Unsupported VRMC_vrm specVersion ${shown}` : "Missing VRMC_vrm specVersion");
  }

  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const hasJaw = validateHumanoid(v1 ? "1.0" : "0.x", (v1 ?? v0)!, nodes.length);

  let left = INVENTORY_BYTES;
  const spend = (amount: number) => {
    left -= amount;
    if (left < 0) throw new Oversized();
  };
  const spendText = (text: string) => {
    spend(text.length * 3);
    return text;
  };
  const spendEntry = <T>(entry: T): T => {
    spend(ENTRY_BYTES);
    return entry;
  };

  try {
    const allExpressions = new Set<string>();
    const expressions: ModelNamed[] = [];
    const addExpression = (id: string, name: string) => {
      if (!isSafeExpressionName(id) || allExpressions.has(id)) return;
      allExpressions.add(id);
      if (AUTOMATIC_EXPRESSIONS.has(id)) return;
      expressions.push(spendEntry({ id: spendText(id), name: spendText(name || id) }));
    };

    if (v1) {
      if (v1.expressions !== undefined && v1.expressions !== null && !isRecord(v1.expressions)) {
        fail("The VRM expressions definition must be an object");
      }
      const exprs = isRecord(v1.expressions) ? v1.expressions : null;
      if (exprs?.preset !== undefined && exprs.preset !== null) {
        if (!isRecord(exprs.preset)) fail("The VRM preset expressions map must be an object");
        for (const [key, def] of Object.entries(exprs.preset)) {
          if (def === null || def === undefined) continue;
          if (!isRecord(def)) fail("Malformed VRM preset expression");
          if (VRM1_PRESETS.has(key)) addExpression(key, key);
        }
      }
      if (exprs?.custom !== undefined && exprs.custom !== null) {
        if (!isRecord(exprs.custom)) fail("The VRM custom expressions map must be an object");
        for (const [key, def] of Object.entries(exprs.custom)) {
          if (!isRecord(def)) fail("Malformed VRM custom expression");
          const clean = cleanText(key);
          if (clean && !VRM1_PRESETS.has(clean)) addExpression(clean, clean);
        }
      }
    } else if (v0) {
      const master = isRecord(v0.blendShapeMaster) ? v0.blendShapeMaster : null;
      const groups =
        master && Array.isArray(master.blendShapeGroups) ? master.blendShapeGroups : [];
      for (const group of groups) {
        if (!isRecord(group)) fail("Malformed VRM 0.x blendShapeGroup");
        const rawPreset = cleanText(group.presetName).toLowerCase();
        const rawName = cleanText(group.name);
        if (!rawPreset || rawPreset === "unknown") {
          if (rawName) addExpression(rawName, rawName);
          continue;
        }
        const mapped = Object.hasOwn(V0_TO_V1, rawPreset) ? V0_TO_V1[rawPreset] : rawName;
        if (mapped) addExpression(mapped, rawName || mapped);
      }
    }

    if (extensions && isRecord(extensions.LAPLACE_outfit)) {
      const defs = readOutfitExpressions(extensions.LAPLACE_outfit);
      if (defs.length > 0) {
        const bindable = outfitBindableChecker(json);
        for (const def of defs) {
          if (!allExpressions.has(def.name) && bindable(def)) {
            addExpression(def.name, def.name);
          }
        }
      }
    }

    const lowerExprs = new Set([...allExpressions].map((n) => n.toLowerCase()));
    const meshes = Array.isArray(json.meshes) ? json.meshes : [];
    const lipSync =
      hasJaw ||
      LIP_SYNC_EXPRESSIONS.some((key) => lowerExprs.has(key)) ||
      meshes.some((mesh) =>
        meshTargetNames(mesh).some((name) => {
          const lower = name.toLowerCase();
          return lower === "jawopen" || lower === "mouthopen";
        }),
      );

    const parameters: ModelParameter[] = HEAD_PARAMETERS.map((p) =>
      spendEntry({ id: spendText(p.id), min: p.min, max: p.max, default: p.default }),
    );
    for (const blink of BLINK_EXPRESSIONS) {
      if (allExpressions.has(blink)) {
        parameters.push(spendEntry({ id: spendText(blink), min: 0, max: 1, default: 0 }));
      }
    }
    for (const expr of expressions) {
      parameters.push(spendEntry({ id: spendText(expr.id), min: 0, max: 1, default: 0 }));
    }

    const rawParts = meshNodeParts(json, () => spend(ENTRY_BYTES));
    const parts = rawParts.map(({ id, name }) => ({
      id: spendText(id),
      name: spendText(name),
    }));
    const clips = readClips(json, bin, () => spend(ENTRY_BYTES)).map((clip) => ({
      id: spendText(clip.id),
      name: spendText(clip.name),
      group: spendText(clip.group),
      duration: clip.duration,
      looping: clip.looping,
    }));
    const hitAreas: ModelNamed[] = [
      spendEntry({ id: spendText("HitAreaHead"), name: spendText("Head") }),
      spendEntry({ id: spendText("HitAreaChest"), name: spendText("Chest") }),
      spendEntry({ id: spendText("HitAreaHips"), name: spendText("Hips") }),
      spendEntry({ id: spendText("HitAreaBody"), name: spendText("Body") }),
    ];

    const assetGen = isRecord(json.asset) ? cleanText(json.asset.generator) : "";
    const v0Exporter = v0 ? cleanText(v0.exporterVersion) : "";
    const generator = assetGen || v0Exporter || null;
    if (generator !== null) spendText(generator);

    return {
      inventory: {
        runtime: VRM_RUNTIME,
        generator,
        canvas: { ...VRM_CANVAS },
        clips,
        expressions,
        hitAreas,
        parameters,
        parts,
        poseGroups: [],
        lipSync,
        textures,
      },
      json,
      bin,
      parts: rawParts,
    };
  } catch (error) {
    if (error instanceof Oversized) {
      fail("Its inventory passes 1 MiB, far more than any VRM export holds");
    }
    throw error;
  }
}

/** What a `.vrm` file holds, validated without WebGL or Three.js. */
export function inspectVrm(bytes: Uint8Array): ModelInventory {
  return parseVrm(bytes).inventory;
}
