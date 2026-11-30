// Loads a validated .vrm into a Three.js scene with @pixiv/three-vrm, decoding embedded images
// straight from their GLB bufferViews (no blob: URLs, which CSP connect-src 'self' blocks) and
// normalizing VRM 0.x/1.0 rigs as laplace-persona does.
import {
  MToonMaterialLoaderPlugin,
  type VRM,
  VRMExpression,
  type VRMExpressionBind,
  VRMExpressionManager,
  VRMExpressionMaterialColorBind,
  VRMExpressionMorphTargetBind,
  VRMExpressionTextureTransformBind,
  VRMHumanBoneName,
  VRMLoaderPlugin,
  VRMMetaLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import {
  type AnimationClip,
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearMipmapNearestFilter,
  type MagnificationTextureFilter,
  type Material,
  Mesh,
  type MinificationTextureFilter,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapLinearFilter,
  NearestMipmapNearestFilter,
  type Object3D,
  RepeatWrapping,
  Texture,
  Vector2,
  type Wrapping,
} from "three";
import type { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import {
  type GLTF,
  GLTFLoader,
  type GLTFLoaderPlugin,
  type GLTFParser,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { float, interleavedGradientNoise, screenCoordinate, uniform } from "three/tsl";
import type { Node, NodeMaterial } from "three/webgpu";
import { AvatarError, avatarErrorOf, type ModelInventory } from "../model.ts";
import { closeBitmapOnce, releaseSceneTextures } from "./gpu-textures.ts";
import {
  cleanText,
  embeddedImageMime,
  hoistPrimitiveTargetNames,
  isRecord,
  isSafeExpressionName,
  parseVrm,
  readOutfitExpressions,
  VRM1_PRESETS,
} from "./inspect.ts";

const WEBGL_WRAPPINGS: Readonly<Record<number, Wrapping>> = {
  33071: ClampToEdgeWrapping,
  33648: MirroredRepeatWrapping,
  10497: RepeatWrapping,
};

const WEBGL_MAG_FILTERS: Readonly<Record<number, MagnificationTextureFilter>> = {
  9728: NearestFilter,
  9729: LinearFilter,
};

const WEBGL_MIN_FILTERS: Readonly<Record<number, MinificationTextureFilter>> = {
  9728: NearestFilter,
  9729: LinearFilter,
  9984: NearestMipmapNearestFilter,
  9985: LinearMipmapNearestFilter,
  9986: NearestMipmapLinearFilter,
  9987: LinearMipmapLinearFilter,
};

const CANONICAL_VRM0_BONES = new Map<string, string>(
  [...Object.values(VRMHumanBoneName), "leftThumbIntermediate", "rightThumbIntermediate"].map(
    (name) => [name.toLowerCase(), name],
  ),
);

let dracoLoaderPromise: Promise<DRACOLoader> | null = null;

function sharedDracoLoader(): Promise<DRACOLoader> {
  dracoLoaderPromise ??= import("three/examples/jsm/loaders/DRACOLoader.js").then(
    ({ DRACO_GLTF_CONFIG, DRACOLoader: Loader }) => new Loader().setDecoderPath(DRACO_GLTF_CONFIG),
    (error) => {
      dracoLoaderPromise = null;
      throw avatarErrorOf(error, "runtime");
    },
  );
  return dracoLoaderPromise;
}

function embeddedTexturePlugin(
  parser: GLTFParser,
  bin: Uint8Array | null,
  bitmaps: ImageBitmap[],
  requireImageBitmap: boolean,
): GLTFLoaderPlugin {
  const baseTextures = new Map<string, Promise<Texture>>();
  return {
    // Replaces GLTFLoader's built-in EXT_texture_webp plugin, which fetches blob: URLs blocked by CSP.
    name: "EXT_texture_webp",
    async loadTexture(textureIndex: number): Promise<Texture> {
      const json = parser.json as unknown as Record<string, unknown>;
      const textures = Array.isArray(json.textures) ? json.textures : [];
      const images = Array.isArray(json.images) ? json.images : [];
      const views = Array.isArray(json.bufferViews) ? json.bufferViews : [];
      const samplers = Array.isArray(json.samplers) ? json.samplers : [];
      const textureDef = textures[textureIndex];
      if (!isRecord(textureDef)) throw new Error(`Missing texture ${textureIndex}`);
      const webpExt =
        isRecord(textureDef.extensions) && isRecord(textureDef.extensions.EXT_texture_webp)
          ? textureDef.extensions.EXT_texture_webp
          : null;
      const sourceIndex = typeof webpExt?.source === "number" ? webpExt.source : textureDef.source;
      if (typeof sourceIndex !== "number") throw new Error(`Texture ${textureIndex} has no image`);
      const imageDef = images[sourceIndex];
      if (!isRecord(imageDef) || typeof imageDef.bufferView !== "number" || bin === null) {
        throw new Error(`Image ${sourceIndex} has no embedded bufferView`);
      }
      const bv = views[imageDef.bufferView];
      if (!isRecord(bv) || typeof bv.byteLength !== "number") {
        throw new Error(`Malformed bufferView for image ${sourceIndex}`);
      }
      const offset = (bv.byteOffset as number | undefined) ?? 0;
      const length = bv.byteLength;
      const rangeKey = `${offset}:${length}`;
      let basePending = baseTextures.get(rangeKey);
      if (!basePending) {
        basePending = (async () => {
          const slice = bin.subarray(offset, offset + length);
          const mime = embeddedImageMime(slice);
          if (!mime) throw new Error(`Image ${sourceIndex} is not a valid PNG, JPEG, or WebP`);
          if (typeof createImageBitmap !== "function") {
            if (requireImageBitmap) {
              throw new AvatarError("runtime", "createImageBitmap is not available");
            }
            return new Texture();
          }
          const base = new Texture();
          const copy = new Uint8Array(slice.byteLength);
          copy.set(slice);
          const blob = new Blob([copy], { type: mime });
          const bitmap = await createImageBitmap(blob, {
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
          });
          bitmaps.push(bitmap);
          base.image = bitmap;
          base.flipY = false;
          base.needsUpdate = true;
          return base;
        })();
        baseTextures.set(rangeKey, basePending);
      }
      const base = await basePending;
      const texture = base.clone();
      if (base.image) texture.needsUpdate = true;
      if (typeof textureDef.name === "string") texture.name = textureDef.name;
      const sampler =
        typeof textureDef.sampler === "number" && isRecord(samplers[textureDef.sampler])
          ? (samplers[textureDef.sampler] as Record<string, unknown>)
          : null;
      texture.magFilter = WEBGL_MAG_FILTERS[sampler?.magFilter as number] ?? LinearFilter;
      texture.minFilter =
        WEBGL_MIN_FILTERS[sampler?.minFilter as number] ?? LinearMipmapLinearFilter;
      texture.generateMipmaps =
        texture.minFilter !== NearestFilter && texture.minFilter !== LinearFilter;
      texture.wrapS = WEBGL_WRAPPINGS[sampler?.wrapS as number] ?? RepeatWrapping;
      texture.wrapT = WEBGL_WRAPPINGS[sampler?.wrapT as number] ?? RepeatWrapping;
      parser.associations.set(texture, { textures: textureIndex });
      return texture;
    },
  };
}

const DEFAULT_VRM1_LICENSE = "https://vrm.dev/licenses/1.0/";

function acceptedLicenseUrls(json: unknown): string[] {
  const ext = isRecord(json) && isRecord(json.extensions) ? json.extensions : null;
  const v1 = ext && isRecord(ext.VRMC_vrm) ? ext.VRMC_vrm : null;
  const meta = v1 && isRecord(v1.meta) ? v1.meta : null;
  const url = typeof meta?.licenseUrl === "string" && meta.licenseUrl ? meta.licenseUrl : null;
  return url && url !== DEFAULT_VRM1_LICENSE ? [DEFAULT_VRM1_LICENSE, url] : [DEFAULT_VRM1_LICENSE];
}

function vrmCompatPlugin(parser: GLTFParser): GLTFLoaderPlugin {
  return {
    name: "EidolonVrmCompat",
    beforeRoot() {
      hoistPrimitiveTargetNames(parser.json);
      const raw = parser.json as unknown as Record<string, unknown>;
      if (!isRecord(raw.extensions)) return null;
      const used = Array.isArray(raw.extensionsUsed) ? [...raw.extensionsUsed] : [];
      for (const key of ["VRMC_vrm", "VRM", "VRMC_springBone", "VRMC_node_constraint"]) {
        if (isRecord(raw.extensions[key]) && !used.includes(key)) used.push(key);
      }
      raw.extensionsUsed = used;

      if (isRecord(raw.extensions.VRMC_vrm)) {
        const v1 = raw.extensions.VRMC_vrm;
        if (!isRecord(v1.meta)) {
          v1.meta = { name: "", authors: [], licenseUrl: DEFAULT_VRM1_LICENSE };
        } else if (typeof v1.meta.licenseUrl !== "string" || !v1.meta.licenseUrl) {
          v1.meta.licenseUrl = DEFAULT_VRM1_LICENSE;
        }
        if (isRecord(v1.expressions)) {
          if (isRecord(v1.expressions.preset)) {
            const preset = Object.create(null) as Record<string, unknown>;
            for (const [key, def] of Object.entries(v1.expressions.preset)) {
              if (isSafeExpressionName(key) && VRM1_PRESETS.has(key) && isRecord(def)) {
                preset[key] = def;
              }
            }
            v1.expressions.preset = preset;
          }
          if (isRecord(v1.expressions.custom)) {
            const custom = Object.create(null) as Record<string, unknown>;
            for (const [key, def] of Object.entries(v1.expressions.custom)) {
              const clean = cleanText(key);
              if (
                isSafeExpressionName(clean) &&
                !VRM1_PRESETS.has(clean) &&
                isRecord(def) &&
                !(clean in custom)
              ) {
                custom[clean] = def;
              }
            }
            v1.expressions.custom = custom;
          }
        }
      } else if (isRecord(raw.extensions.VRM)) {
        const v0 = raw.extensions.VRM;
        if (!isRecord(v0.meta)) v0.meta = {};
        if (isRecord(v0.humanoid) && Array.isArray(v0.humanoid.humanBones)) {
          for (const entry of v0.humanoid.humanBones) {
            if (!isRecord(entry) || typeof entry.bone !== "string") continue;
            const canonical = CANONICAL_VRM0_BONES.get(entry.bone.toLowerCase());
            if (canonical) entry.bone = canonical;
          }
        }
        if (isRecord(v0.blendShapeMaster) && Array.isArray(v0.blendShapeMaster.blendShapeGroups)) {
          v0.blendShapeMaster.blendShapeGroups = v0.blendShapeMaster.blendShapeGroups.filter(
            (group) => {
              if (!isRecord(group)) return false;
              if (typeof group.presetName === "string") {
                group.presetName = cleanText(group.presetName).toLowerCase();
              }
              if (typeof group.name === "string") {
                const clean = cleanText(group.name);
                if (clean && !isSafeExpressionName(clean)) return false;
                group.name = clean;
              }
              return true;
            },
          );
        }
      }
      return null;
    },
  };
}

function ensureExpressionManager(vrm: VRM): VRMExpressionManager {
  if (!vrm.expressionManager) {
    (vrm as { expressionManager?: VRMExpressionManager }).expressionManager =
      new VRMExpressionManager();
  }
  return vrm.expressionManager!;
}

interface OutfitFadeUniform {
  value: number;
}

interface MaterialRest {
  readonly material: Material;
  readonly isNode: boolean;
  readonly fade: OutfitFadeUniform | null;
  readonly opacity: number;
  readonly transparent: boolean;
  readonly depthWrite: boolean;
}

function isNodeMaterial(mat: Material): mat is NodeMaterial {
  return "isNodeMaterial" in mat && mat.isNodeMaterial === true;
}

function outfitFadeOf(material: Material): OutfitFadeUniform | undefined {
  return (material.userData as { __eidolonOutfitFade?: OutfitFadeUniform }).__eidolonOutfitFade;
}

class OutfitOpacityBind implements VRMExpressionBind {
  readonly #materials: readonly MaterialRest[];

  constructor(
    materials: readonly Material[],
    ditherNoise: () => ReturnType<typeof interleavedGradientNoise>,
  ) {
    this.#materials = materials.map((material) => {
      const isNode = isNodeMaterial(material);
      let fade: OutfitFadeUniform | null = null;
      if (isNode && !material.transparent) {
        const existing = outfitFadeOf(material);
        if (existing !== undefined) {
          fade = existing;
        } else if (material.maskNode === null) {
          // Dithered discard keeps non-blended MToon parts in the opaque queue without pipeline
          // recompiles; already-transparent parts fade once through alpha blending instead.
          const fadeNode = uniform(1);
          fade = fadeNode;
          (material.userData as { __eidolonOutfitFade?: OutfitFadeUniform }).__eidolonOutfitFade =
            fadeNode;
          material.maskNode = ditherNoise().lessThan(fadeNode as unknown as Node<"float">);
          if (material.alphaTest > 0) {
            material.opacityNode = float(1);
          }
        }
      }
      return {
        material,
        isNode,
        fade,
        opacity: material.opacity,
        transparent: material.transparent,
        depthWrite: material.depthWrite,
      };
    });
  }

  applyWeight(weight: number): void {
    if (!(weight > 0)) return;
    for (const rest of this.#materials) {
      const { material, fade } = rest;
      if (fade !== null) {
        fade.value = Math.min(fade.value, 1 - weight);
      }
      const next = Math.min(material.opacity, rest.opacity * (1 - weight));
      material.opacity = next;
      if (!rest.isNode && next < 1) {
        if (!material.transparent) {
          material.transparent = true;
          material.needsUpdate = true;
        }
        material.depthWrite = false;
      }
    }
  }

  clearAppliedWeight(): void {
    for (const rest of this.#materials) {
      const { material, fade } = rest;
      if (fade !== null) {
        fade.value = 1;
      }
      material.opacity = rest.opacity;
      if (!rest.isNode) {
        material.depthWrite = rest.depthWrite;
        if (material.transparent !== rest.transparent) {
          material.transparent = rest.transparent;
          material.needsUpdate = true;
        }
      }
    }
  }
}

export function isMaterialFadedOut(material: Material | undefined): boolean {
  if (!material) return false;
  const fade = outfitFadeOf(material);
  if (fade !== undefined) return fade.value <= 0.01;
  return material.transparent && material.opacity <= 0.01;
}

class MorphOffsetBind implements VRMExpressionBind {
  readonly #mesh: Mesh;
  readonly #index: number;
  readonly #base: number;
  readonly #value: number;

  constructor(mesh: Mesh, index: number, base: number, value: number) {
    this.#mesh = mesh;
    this.#index = index;
    this.#base = base;
    this.#value = value;
  }

  applyWeight(weight: number): void {
    const influences = this.#mesh.morphTargetInfluences;
    if (influences && this.#index < influences.length) {
      influences[this.#index] =
        (influences[this.#index] ?? 0) + weight * (this.#value - this.#base);
    }
  }

  clearAppliedWeight(): void {
    const influences = this.#mesh.morphTargetInfluences;
    if (influences && this.#index < influences.length) influences[this.#index] = this.#base;
  }
}

function ownedMaterials(
  roots: readonly Object3D[],
  cloned: Map<Mesh, Material[]>,
  clonesByOriginal: Map<Material, Material[]>,
): Material[] {
  const owned: Material[] = [];
  for (const object of roots) {
    object.traverse((child) => {
      if (!(child instanceof Mesh)) return;
      const existing = cloned.get(child);
      if (existing) {
        owned.push(...existing);
        return;
      }
      const list = (Array.isArray(child.material) ? child.material : [child.material]).map((m) => {
        const copy = m.clone();
        const group = clonesByOriginal.get(m);
        if (group) group.push(copy);
        else clonesByOriginal.set(m, [copy]);
        return copy;
      });
      child.material = Array.isArray(child.material) ? list : list[0]!;
      cloned.set(child, list);
      owned.push(...list);
    });
  }
  return owned;
}

function retargetClonedMaterials(vrm: VRM, clonesByOriginal: Map<Material, Material[]>): void {
  if (clonesByOriginal.size === 0) return;
  const liveMaterials = new Set<Material>();
  vrm.scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const list = Array.isArray(object.material) ? object.material : [object.material];
    for (const mat of list) if (mat) liveMaterials.add(mat);
  });

  for (const expression of vrm.expressionManager?.expressions ?? []) {
    for (const bind of [...expression.binds]) {
      if (bind instanceof VRMExpressionMaterialColorBind) {
        const clones = clonesByOriginal.get(bind.material);
        if (!clones) continue;
        for (const copy of clones) {
          expression.addBind(
            new VRMExpressionMaterialColorBind({
              material: copy,
              type: bind.type,
              targetValue: bind.targetValue.clone(),
              targetAlpha: bind.targetAlpha,
            }),
          );
        }
        if (!liveMaterials.has(bind.material)) expression.deleteBind(bind);
      } else if (bind instanceof VRMExpressionTextureTransformBind) {
        const clones = clonesByOriginal.get(bind.material);
        if (!clones) continue;
        for (const copy of clones) {
          expression.addBind(
            new VRMExpressionTextureTransformBind({
              material: copy,
              scale: bind.scale.clone(),
              offset: bind.offset.clone(),
            }),
          );
        }
        if (!liveMaterials.has(bind.material)) expression.deleteBind(bind);
      }
    }
  }

  if (vrm.materials) {
    const kept = vrm.materials.filter((mat) => liveMaterials.has(mat as unknown as Material));
    const have = new Set<unknown>(kept);
    for (const clones of clonesByOriginal.values()) {
      for (const copy of clones) {
        if (!have.has(copy)) {
          have.add(copy);
          kept.push(copy as unknown as NonNullable<VRM["materials"]>[number]);
        }
      }
    }
    vrm.materials.splice(0, vrm.materials.length, ...kept);
  }
}

function registerOutfitExpressions(
  vrm: VRM,
  rawJson: Record<string, unknown>,
  gltfNodes: readonly Object3D[],
  ditherOffset: Vector2,
): void {
  const extensions = isRecord(rawJson.extensions) ? rawJson.extensions : null;
  if (!extensions || !isRecord(extensions.LAPLACE_outfit)) return;
  const rawNodes = Array.isArray(rawJson.nodes) ? rawJson.nodes : [];
  // GLTFLoader sanitizes Object3D.name (stripping "." and turning spaces into "_"), so index raw
  // glTF node names first to match inspectVrm/checkVrm.
  const rawByName = new Map<string, Object3D[]>();
  for (const [index, entry] of rawNodes.entries()) {
    const node = gltfNodes[index];
    if (!node || !isRecord(entry) || typeof entry.name !== "string") continue;
    const list = rawByName.get(entry.name);
    if (list) list.push(node);
    else rawByName.set(entry.name, [node]);
  }
  const nodesByName = (name: string): readonly Object3D[] => {
    const matched = rawByName.get(name);
    if (matched && matched.length > 0) return matched;
    const fallback = vrm.scene.getObjectByName(name);
    return fallback ? [fallback] : [];
  };
  const cloned = new Map<Mesh, Material[]>();
  const clonesByOriginal = new Map<Material, Material[]>();
  let sharedNoise: ReturnType<typeof interleavedGradientNoise> | null = null;
  const ditherNoise = () => {
    sharedNoise ??= interleavedGradientNoise(screenCoordinate.xy.add(uniform(ditherOffset)));
    return sharedNoise;
  };
  for (const def of readOutfitExpressions(extensions.LAPLACE_outfit)) {
    const existingMap = vrm.expressionManager?.expressionMap;
    if (existingMap && Object.hasOwn(existingMap, def.name)) continue;
    const binds: VRMExpressionBind[] = [];
    const materials: Material[] = [];
    for (const target of def.hide) {
      materials.push(...ownedMaterials(nodesByName(target), cloned, clonesByOriginal));
    }
    if (materials.length > 0) binds.push(new OutfitOpacityBind(materials, ditherNoise));
    for (const morph of def.morphs) {
      for (const root of nodesByName(morph.node)) {
        root.traverse((child) => {
          if (!(child instanceof Mesh)) return;
          const index = child.morphTargetDictionary?.[morph.target];
          if (index !== undefined) {
            binds.push(new MorphOffsetBind(child, index, morph.base ?? 0, morph.value));
          }
        });
      }
    }
    if (binds.length === 0) continue;
    const expression = new VRMExpression(def.name);
    expression.isBinary = false;
    for (const bind of binds) expression.addBind(bind);
    ensureExpressionManager(vrm).registerExpression(expression);
  }
  retargetClonedMaterials(vrm, clonesByOriginal);
}

function registerJawMorphExpression(vrm: VRM): void {
  const exprMap = vrm.expressionManager?.expressionMap ?? {};
  const hasBoundExpr = (lower: string): boolean =>
    Object.entries(exprMap).some(
      ([name, expr]) =>
        Object.hasOwn(exprMap, name) && name.toLowerCase() === lower && expr.binds.length > 0,
    );
  if (hasBoundExpr("aa") || hasBoundExpr("jawopen")) return;

  const meshes: [Mesh, Map<string, number>][] = [];
  vrm.scene.traverse((object) => {
    if (!(object instanceof Mesh) || !object.morphTargetDictionary) return;
    meshes.push([
      object,
      new Map(
        Object.entries(object.morphTargetDictionary).map(([name, index]) => [
          name.toLowerCase(),
          index,
        ]),
      ),
    ]);
  });
  for (const lower of ["jawopen", "mouthopen"] as const) {
    const binds: VRMExpressionMorphTargetBind[] = [];
    for (const [mesh, byLower] of meshes) {
      const index = byLower.get(lower);
      if (index !== undefined) {
        binds.push(new VRMExpressionMorphTargetBind({ primitives: [mesh], index, weight: 1 }));
      }
    }
    if (binds.length === 0) continue;
    const existing = vrm.expressionManager?.getExpression("jawOpen");
    if (existing) vrm.expressionManager?.unregisterExpression(existing);
    const expression = new VRMExpression("jawOpen");
    for (const bind of binds) expression.addBind(bind);
    vrm.scene.add(expression);
    ensureExpressionManager(vrm).registerExpression(expression);
    return;
  }
}

function fadeMaterialExpressions(vrm: VRM): void {
  for (const expression of vrm.expressionManager?.expressions ?? []) {
    if (
      expression.binds.length > 0 &&
      expression.binds.every(
        (bind) =>
          bind instanceof VRMExpressionMaterialColorBind ||
          bind instanceof VRMExpressionTextureTransformBind,
      )
    ) {
      expression.isBinary = false;
    }
  }
}

export function worldSpaceSpringBones(vrm: VRM): void {
  const springs = vrm.springBoneManager;
  if (!springs) return;
  for (const joint of springs.joints) joint.center = null;
  vrm.scene.updateMatrixWorld(true);
  springs.setInitState();
}

export function disposeVrmScene(root: Object3D | null, bitmaps: readonly ImageBitmap[]): void {
  for (const bitmap of bitmaps) {
    try {
      closeBitmapOnce(bitmap);
    } catch {}
  }
  if (root) {
    releaseSceneTextures(root);
    VRMUtils.deepDispose(root);
  }
}

// @pixiv/three-vrm's MToonNodeMaterial sets isMToonNodeMaterial, whereas VRMExpressionMaterialColorBind
// and VRMExpressionTextureTransformBind look up MToon property maps by isMToonMaterial.
class VrmMToonNodeMaterial extends MToonNodeMaterial {
  readonly isMToonMaterial = true as const;
}

export interface LoadedVrmScene {
  readonly vrm: VRM;
  readonly inventory: ModelInventory;
  readonly animations: readonly AnimationClip[];
  readonly partNodes: ReadonlyMap<string, Object3D>;
  readonly mouthOverrides: ReadonlySet<string>;
  readonly bitmaps: readonly ImageBitmap[];
  readonly ditherOffset: Vector2;
}

export async function loadVrmScene(
  bytes: Uint8Array,
  o: { readonly requireImageBitmap?: boolean } = {},
): Promise<LoadedVrmScene> {
  const { inventory, json: parsedJson, bin, parts } = parseVrm(bytes);
  const usedExtensions = new Set(
    Array.isArray(parsedJson.extensionsUsed)
      ? parsedJson.extensionsUsed.filter((ext): ext is string => typeof ext === "string")
      : [],
  );
  const bitmaps: ImageBitmap[] = [];
  let gltf: GLTF | null = null;
  try {
    const loader = new GLTFLoader();
    loader.register(vrmCompatPlugin);
    loader.register(
      (parser) =>
        new VRMLoaderPlugin(parser, {
          metaPlugin: new VRMMetaLoaderPlugin(parser, {
            acceptLicenseUrls: acceptedLicenseUrls(parser.json),
          }),
          mtoonMaterialPlugin: new MToonMaterialLoaderPlugin(parser, {
            materialType: VrmMToonNodeMaterial,
          }),
        }),
    );
    loader.register((parser) =>
      embeddedTexturePlugin(parser, bin, bitmaps, o.requireImageBitmap ?? true),
    );
    if (usedExtensions.has("KHR_draco_mesh_compression")) {
      loader.setDRACOLoader(await sharedDracoLoader());
    }
    if (usedExtensions.has("EXT_meshopt_compression")) {
      try {
        const { MeshoptDecoder } = await import(
          "three/examples/jsm/libs/meshopt_decoder.module.js"
        );
        await MeshoptDecoder.ready;
        loader.setMeshoptDecoder(MeshoptDecoder);
      } catch (error) {
        throw avatarErrorOf(error, "runtime");
      }
    }
    const buffer =
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : (bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer);
    gltf = await loader.parseAsync(buffer, "");
    const vrm = gltf.userData.vrm as VRM | undefined;
    if (!vrm) throw new Error("The file produced no VRM instance");

    VRMUtils.rotateVRM0(vrm);
    VRMUtils.combineSkeletons(gltf.scene);
    const rawJson = gltf.parser.json as unknown as Record<string, unknown>;
    const gltfNodes = (await gltf.parser.getDependencies("node")) as Object3D[];
    const ditherOffset = new Vector2(0, 0);
    registerJawMorphExpression(vrm);
    registerOutfitExpressions(vrm, rawJson, gltfNodes, ditherOffset);
    fadeMaterialExpressions(vrm);

    const mouthOverrides = new Set<string>();
    for (const expression of vrm.expressionManager?.expressions ?? []) {
      if (expression.overrideMouth !== "none") {
        mouthOverrides.add(expression.expressionName);
        // Handled explicitly during mouth() so overrideMouth="block" on happy doesn't mute speech.
        expression.overrideMouth = "none";
      }
    }

    vrm.scene.traverse((object) => {
      object.frustumCulled = false;
    });

    const partNodes = new Map<string, Object3D>();
    for (const part of parts) {
      const node = gltfNodes[part.nodeIndex];
      if (node) partNodes.set(part.id, node);
    }

    return {
      vrm,
      inventory,
      animations: gltf.animations ?? [],
      partNodes,
      mouthOverrides,
      bitmaps,
      ditherOffset,
    };
  } catch (error) {
    disposeVrmScene(gltf?.scene ?? null, bitmaps);
    throw avatarErrorOf(error, "rig");
  }
}
