// Loads a validated .vrm into a Three.js scene with @pixiv/three-vrm, decoding embedded images
// straight from their GLB bufferViews (no blob: URLs, which CSP connect-src 'self' blocks) and
// normalizing VRM 0.x/1.0 rigs as laplace-persona does.
import {
  type VRM,
  VRMExpression,
  type VRMExpressionBind,
  VRMExpressionManager,
  VRMExpressionMaterialColorBind,
  VRMExpressionMorphTargetBind,
  VRMExpressionTextureTransformBind,
  VRMLoaderPlugin,
  VRMMetaLoaderPlugin,
  VRMUtils,
} from "@pixiv/three-vrm";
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
  type Wrapping,
} from "three";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DRACO_GLTF_CONFIG, DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import {
  type GLTF,
  GLTFLoader,
  type GLTFLoaderPlugin,
  type GLTFParser,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { avatarErrorOf, type ModelInventory } from "../model.ts";
import {
  embeddedImageMime,
  hoistPrimitiveTargetNames,
  inspectVrm,
  isRecord,
  meshNodeParts,
  readOutfitExpressions,
} from "./inspect.ts";

const ARKIT_SHAPES = [
  "browDownLeft",
  "browDownRight",
  "browInnerUp",
  "browOuterUpLeft",
  "browOuterUpRight",
  "cheekPuff",
  "cheekSquintLeft",
  "cheekSquintRight",
  "eyeBlinkLeft",
  "eyeBlinkRight",
  "eyeLookDownLeft",
  "eyeLookDownRight",
  "eyeLookInLeft",
  "eyeLookInRight",
  "eyeLookOutLeft",
  "eyeLookOutRight",
  "eyeLookUpLeft",
  "eyeLookUpRight",
  "eyeSquintLeft",
  "eyeSquintRight",
  "eyeWideLeft",
  "eyeWideRight",
  "jawForward",
  "jawLeft",
  "jawOpen",
  "jawRight",
  "mouthClose",
  "mouthDimpleLeft",
  "mouthDimpleRight",
  "mouthFrownLeft",
  "mouthFrownRight",
  "mouthFunnel",
  "mouthLeft",
  "mouthLowerDownLeft",
  "mouthLowerDownRight",
  "mouthPressLeft",
  "mouthPressRight",
  "mouthPucker",
  "mouthRight",
  "mouthRollLower",
  "mouthRollUpper",
  "mouthShrugLower",
  "mouthShrugUpper",
  "mouthSmileLeft",
  "mouthSmileRight",
  "mouthStretchLeft",
  "mouthStretchRight",
  "mouthUpperUpLeft",
  "mouthUpperUpRight",
  "noseSneerLeft",
  "noseSneerRight",
  "tongueOut",
] as const;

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

let dracoLoader: DRACOLoader | null = null;

function sharedDracoLoader(): DRACOLoader {
  dracoLoader ??= new DRACOLoader().setDecoderPath(DRACO_GLTF_CONFIG);
  return dracoLoader;
}

function mimeTypeOf(bytes: Uint8Array, declared: unknown): string {
  return typeof declared === "string" && declared.startsWith("image/")
    ? declared
    : (embeddedImageMime(bytes) ?? "image/png");
}

function embeddedTexturePlugin(parser: GLTFParser, bitmaps: ImageBitmap[]): GLTFLoaderPlugin {
  const decoded = new Map<number, Promise<ImageBitmap | null>>();
  return {
    name: "EidolonEmbeddedTextures",
    async loadTexture(textureIndex: number): Promise<Texture> {
      const json = parser.json as unknown as Record<string, unknown>;
      const textures = Array.isArray(json.textures) ? json.textures : [];
      const images = Array.isArray(json.images) ? json.images : [];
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
      if (!isRecord(imageDef) || typeof imageDef.bufferView !== "number") {
        throw new Error(`Image ${sourceIndex} has no embedded bufferView`);
      }
      const viewIndex = imageDef.bufferView;
      let pending = decoded.get(sourceIndex);
      if (!pending) {
        pending = (async () => {
          const bufferView = (await parser.getDependency("bufferView", viewIndex)) as ArrayBuffer;
          if (typeof createImageBitmap !== "function") return null;
          const bytes = new Uint8Array(bufferView);
          const blob = new Blob([bytes], { type: mimeTypeOf(bytes, imageDef.mimeType) });
          const bitmap = await createImageBitmap(blob, {
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
          });
          bitmaps.push(bitmap);
          return bitmap;
        })();
        decoded.set(sourceIndex, pending);
      }
      const bitmap = await pending;
      const texture = new Texture();
      if (bitmap) {
        texture.image = bitmap;
        texture.flipY = false;
        texture.needsUpdate = true;
      }
      if (typeof textureDef.name === "string") texture.name = textureDef.name;
      const sampler =
        typeof textureDef.sampler === "number" && isRecord(samplers[textureDef.sampler])
          ? (samplers[textureDef.sampler] as Record<string, unknown>)
          : null;
      texture.magFilter = WEBGL_MAG_FILTERS[sampler?.magFilter as number] ?? LinearFilter;
      texture.minFilter =
        WEBGL_MIN_FILTERS[sampler?.minFilter as number] ?? LinearMipmapLinearFilter;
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
  const url = typeof meta?.licenseUrl === "string" ? meta.licenseUrl : null;
  return url && url !== DEFAULT_VRM1_LICENSE ? [DEFAULT_VRM1_LICENSE, url] : [DEFAULT_VRM1_LICENSE];
}

function vrmCompatPlugin(parser: GLTFParser): GLTFLoaderPlugin {
  return {
    name: "EidolonVrmCompat",
    beforeRoot() {
      hoistPrimitiveTargetNames(parser.json);
      const raw = parser.json as unknown as Record<string, unknown>;
      if (isRecord(raw.extensions)) {
        const used = Array.isArray(raw.extensionsUsed) ? [...raw.extensionsUsed] : [];
        for (const key of ["VRMC_vrm", "VRM", "VRMC_springBone", "VRMC_node_constraint"]) {
          if (isRecord(raw.extensions[key]) && !used.includes(key)) used.push(key);
        }
        raw.extensionsUsed = used;
        if (isRecord(raw.extensions.VRMC_vrm) && !isRecord(raw.extensions.VRMC_vrm.meta)) {
          raw.extensions.VRMC_vrm.meta = {
            name: "",
            authors: [],
            licenseUrl: DEFAULT_VRM1_LICENSE,
          };
        } else if (isRecord(raw.extensions.VRM) && !isRecord(raw.extensions.VRM.meta)) {
          raw.extensions.VRM.meta = {};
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

class OutfitOpacityBind implements VRMExpressionBind {
  readonly #materials: readonly { readonly material: Material; readonly rest: number }[];

  constructor(materials: readonly Material[]) {
    this.#materials = materials.map((material) => ({ material, rest: material.opacity }));
  }

  applyWeight(weight: number): void {
    for (const { material, rest } of this.#materials) {
      material.opacity = Math.min(material.opacity, rest * (1 - weight));
    }
  }

  clearAppliedWeight(): void {
    for (const { material, rest } of this.#materials) material.opacity = rest;
  }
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

function ownedMaterials(roots: readonly Object3D[], cloned: Map<Mesh, Material[]>): Material[] {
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
        copy.transparent = true;
        return copy;
      });
      child.material = Array.isArray(child.material) ? list : list[0]!;
      cloned.set(child, list);
      owned.push(...list);
    });
  }
  return owned;
}

function registerOutfitExpressions(
  vrm: VRM,
  rawJson: Record<string, unknown>,
  gltfNodes: readonly Object3D[],
): void {
  const extensions = isRecord(rawJson.extensions) ? rawJson.extensions : null;
  if (!extensions || !isRecord(extensions.LAPLACE_outfit)) return;
  const rawNodes = Array.isArray(rawJson.nodes) ? rawJson.nodes : [];
  // GLTFLoader sanitizes Object3D.name (stripping "." and turning spaces into "_"), so resolve
  // against raw glTF node names first to match inspectVrm/checkVrm.
  const nodesByName = (name: string): Object3D[] => {
    const matched: Object3D[] = [];
    for (const [index, entry] of rawNodes.entries()) {
      const node = gltfNodes[index];
      if (node && isRecord(entry) && entry.name === name) matched.push(node);
    }
    if (matched.length > 0) return matched;
    const fallback = vrm.scene.getObjectByName(name);
    return fallback ? [fallback] : [];
  };
  const cloned = new Map<Mesh, Material[]>();
  for (const def of readOutfitExpressions(extensions.LAPLACE_outfit)) {
    if (vrm.expressionManager?.getExpression(def.name) != null) continue;
    const binds: VRMExpressionBind[] = [];
    const materials: Material[] = [];
    for (const target of def.hide) {
      materials.push(...ownedMaterials(nodesByName(target), cloned));
    }
    if (materials.length > 0) binds.push(new OutfitOpacityBind(materials));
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
  const clones = [...cloned.values()].flat();
  vrm.materials?.push(...(clones as unknown as NonNullable<VRM["materials"]>));
}

function registerMorphExpressions(vrm: VRM): void {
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
  const have = new Set(
    Object.keys(vrm.expressionManager?.expressionMap ?? {}).map((name) => name.toLowerCase()),
  );
  const allNames = new Set([...have, ...meshes.flatMap(([, byLower]) => [...byLower.keys()])]);
  const fullArkit = ARKIT_SHAPES.every((shape) => allNames.has(shape.toLowerCase()));
  const register = (shape: string, lower: string) => {
    if (have.has(lower)) return;
    const expression = new VRMExpression(shape);
    let count = 0;
    for (const [mesh, byLower] of meshes) {
      const index = byLower.get(lower);
      if (index !== undefined) {
        expression.addBind(
          new VRMExpressionMorphTargetBind({ primitives: [mesh], index, weight: 1 }),
        );
        count++;
      }
    }
    if (count === 0) return;
    have.add(lower);
    vrm.scene.add(expression);
    ensureExpressionManager(vrm).registerExpression(expression);
  };
  if (fullArkit) {
    for (const shape of ARKIT_SHAPES) register(shape, shape.toLowerCase());
  } else if (!have.has("aa")) {
    register("jawOpen", "jawopen");
    if (!have.has("jawopen")) register("jawOpen", "mouthopen");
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
      bitmap.close();
    } catch {}
  }
  if (!root) return;
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if (value instanceof Texture) {
          (value.source?.data as { close?: () => void } | null)?.close?.();
        }
      }
    }
  });
  VRMUtils.deepDispose(root);
}

export interface LoadedVrmScene {
  readonly vrm: VRM;
  readonly inventory: ModelInventory;
  readonly animations: readonly AnimationClip[];
  readonly partNodes: ReadonlyMap<string, Object3D>;
  readonly mouthOverrides: ReadonlySet<string>;
  readonly bitmaps: readonly ImageBitmap[];
}

export async function loadVrmScene(bytes: Uint8Array): Promise<LoadedVrmScene> {
  const inventory = inspectVrm(bytes);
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
        }),
    );
    loader.register((parser) => embeddedTexturePlugin(parser, bitmaps));
    loader.setDRACOLoader(sharedDracoLoader()).setMeshoptDecoder(MeshoptDecoder);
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
    registerMorphExpressions(vrm);
    registerOutfitExpressions(vrm, rawJson, gltfNodes);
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
    for (const part of meshNodeParts(rawJson)) {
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
    };
  } catch (error) {
    disposeVrmScene(gltf?.scene ?? null, bitmaps);
    throw avatarErrorOf(error, "rig");
  }
}
