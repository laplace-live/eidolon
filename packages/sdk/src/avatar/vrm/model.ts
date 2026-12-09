// A VRM 0.x / 1.0 3D avatar on the shared AvatarModel interface: framed onto the 2048² virtual
// canvas via PerspectiveCamera.setViewOffset so call bustBox, companionBox, pan and zoom behave
// identically to PSD2Live rigs.
import { type VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  BackSide,
  Box3,
  type BufferAttribute,
  DirectionalLight,
  DoubleSide,
  Euler,
  InstancedMesh,
  type InterleavedBufferAttribute,
  LoopOnce,
  LoopRepeat,
  type Material,
  MathUtils,
  Matrix3,
  Matrix4,
  Mesh,
  NoToneMapping,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  type Skeleton,
  SkinnedMesh,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from "three";
import { RenderTarget, WebGPURenderer } from "three/webgpu";
import type { Bounds, View } from "../framing.ts";
import { composeParameterOverrides } from "../holds.ts";
import {
  AvatarError,
  type AvatarModel,
  type AvatarMotion,
  avatarErrorOf,
  type CanvasSurface,
  type ModelInventory,
  type ModelOutfitLike,
  type ParameterHold,
  type PlayOptions,
  type ViewportSize,
  viewportOf,
} from "../model.ts";
import {
  adoptSceneTextures,
  createGpuTextures,
  type GpuCanvasContextLike,
  type GpuDeviceLike,
  gpuDeviceOf,
  readCanvasAlpha,
} from "./gpu-textures.ts";
import { EXPRESSION_FADE_MS, nextBlinkSeed, rampToward, specAxisSign, VrmIdle } from "./idle.ts";
import { VRM_CANVAS } from "./inspect.ts";
import {
  disposeVrmScene,
  isMaterialFadedOut,
  type LoadedVrmScene,
  loadVrmScene,
  worldSpaceSpringBones,
} from "./loader.ts";
import { VrmMotionPlayer } from "./motion-player.ts";
import { type TorsoArea, torsoAreaAt, torsoCircle } from "./regions.ts";

const VRM_FOV_DEG = 30;
const MODEL_FIT_FRACTION = 0.85;
const SPRING_STEP_S = 1 / 60;
const GAZE_HEAD_YAW_DEG = 18;
const GAZE_HEAD_PITCH_DEG = 12;
const GAZE_EYE_DEG = 35;
const GAZE_SMOOTH_HZ = 10;
const CHEST_SHARE = 0.15;
const SPINE_SHARE = 0.15;
const TORSO_TILT = 0.5;
const JAW_OPEN_RAD = 0.35;

/** Minimal surface a test can substitute for WebGPURenderer in headless Node suites. */
export interface VrmSurface {
  render(
    pixelRatio: number,
    size: ViewportSize,
    camera: { readonly projectionMatrix: { readonly elements: ArrayLike<number> } },
  ): void;
  alphaAt(px: number, py: number, size: ViewportSize): number | Promise<number>;
  onLost?(handler: () => void): void;
  dispose(): void;
}

export interface LoadVrmModelOptions {
  /** Seeds her blink timing; a fresh seed per model unless given. */
  readonly seed?: number;
  readonly forceWebGL?: boolean;
  readonly surface?: VrmSurface;
}

interface NavigatorGpuLike {
  requestAdapter?: () => Promise<{
    readonly limits?: Readonly<Record<string, unknown>>;
  } | null>;
}

let bindingLimits: Promise<Record<string, number> | undefined> | null = null;

function getBindingLimits(): Promise<Record<string, number> | undefined> {
  const gpu =
    typeof navigator === "object" && navigator !== null
      ? (navigator as Navigator & { readonly gpu?: NavigatorGpuLike }).gpu
      : undefined;
  if (gpu === undefined) return Promise.resolve(undefined);
  bindingLimits ??= (async () => {
    try {
      const adapter = await gpu.requestAdapter?.();
      if (!adapter?.limits) return undefined;
      const limits: Record<string, number> = {};
      for (const key of [
        "maxSampledTexturesPerShaderStage",
        "maxSamplersPerShaderStage",
      ] as const) {
        const value = adapter.limits[key];
        if (typeof value === "number") limits[key] = value;
      }
      return Object.keys(limits).length > 0 ? limits : undefined;
    } catch {
      return undefined;
    }
  })();
  return bindingLimits;
}

class WebgpuVrmSurface implements VrmSurface {
  readonly #renderer: WebGPURenderer;
  readonly #scene: Scene;
  readonly #camera: PerspectiveCamera;
  readonly #ditherOffset: Vector2;
  // WebGPU reads the canvas itself; WebGL 2 draws the pixel again into the 1×1 target.
  readonly #gpu: { readonly device: GpuDeviceLike; readonly context: GpuCanvasContextLike } | null;
  #probeTarget: RenderTarget | null = null;
  #probeCamera: PerspectiveCamera | null = null;
  #lostHandler: (() => void) | null = null;
  #cleanupLost: (() => void) | null = null;
  #width = 0;
  #height = 0;
  #lost = false;
  #disposed = false;

  private constructor(
    renderer: WebGPURenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    ditherOffset: Vector2,
    gpu: { readonly device: GpuDeviceLike; readonly context: GpuCanvasContextLike } | null,
  ) {
    this.#renderer = renderer;
    this.#scene = scene;
    this.#camera = camera;
    this.#ditherOffset = ditherOffset;
    this.#gpu = gpu;
  }

  static async create(
    canvas: CanvasSurface,
    scene: Scene,
    camera: PerspectiveCamera,
    loaded: LoadedVrmScene,
    forceWebGL?: boolean,
  ): Promise<WebgpuVrmSurface> {
    const requiredLimits = forceWebGL ? undefined : await getBindingLimits();
    let renderer: WebGPURenderer | null = null;
    let surface: WebgpuVrmSurface | null = null;
    try {
      renderer = new WebGPURenderer({
        canvas: canvas as HTMLCanvasElement,
        alpha: true,
        antialias: true,
        forceWebGL,
        requiredLimits,
      });
      await renderer.init();
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.toneMapping = NoToneMapping;
      renderer.setClearColor(0x000000, 0);

      const device = gpuDeviceOf(renderer);
      const gpu =
        device === null
          ? null
          : {
              device,
              // The context the renderer configured on this canvas.
              context: (canvas as OffscreenCanvas).getContext(
                "webgpu",
              ) as unknown as GpuCanvasContextLike,
            };
      surface = new WebgpuVrmSurface(renderer, scene, camera, loaded.ditherOffset, gpu);
      const created = surface;
      let uploads: Promise<void> = Promise.resolve();
      if (device !== null) {
        uploads = adoptSceneTextures(createGpuTextures(device), loaded.vrm.scene);
        device.lost?.then((info) => {
          if (!created.#disposed && info.reason !== "destroyed") {
            created.#lost = true;
            created.#lostHandler?.();
          }
        });
      } else {
        const onContextLost = (event: Event): void => {
          event.preventDefault?.();
          if (!created.#disposed) {
            created.#lost = true;
            created.#lostHandler?.();
          }
        };
        const target = canvas as Partial<EventTarget>;
        target.addEventListener?.("webglcontextlost", onContextLost);
        surface.#cleanupLost = () => {
          target.removeEventListener?.("webglcontextlost", onContextLost);
        };
      }

      scene.updateMatrixWorld(true);
      // Shaders compile while the textures' pixels copy in.
      await Promise.all([uploads, renderer.compileAsync(loaded.vrm.scene, camera, scene)]);
      if (surface.#lost) {
        throw new AvatarError("lost", "The GPU context was lost");
      }
      return surface;
    } catch (error) {
      try {
        if (surface) surface.dispose();
        else if (renderer) void Promise.resolve(renderer.dispose()).catch(() => {});
      } catch {}
      throw avatarErrorOf(error, "webgl");
    }
  }

  render(pixelRatio: number, size: ViewportSize): void {
    if (this.#disposed) return;
    if (this.#lost) throw new AvatarError("lost", "The GPU context was lost");
    const pr = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
    const width = Math.max(1, Math.round(size.width * pr));
    const height = Math.max(1, Math.round(size.height * pr));
    if (width !== this.#width || height !== this.#height) {
      this.#width = width;
      this.#height = height;
      this.#renderer.setSize(width, height, false);
    }
    this.#camera.updateMatrixWorld();
    this.#renderer.render(this.#scene, this.#camera);
  }

  alphaAt(px: number, py: number, size: ViewportSize): number | Promise<number> {
    if (
      this.#disposed ||
      this.#lost ||
      this.#width <= 0 ||
      this.#height <= 0 ||
      !(size.width > 0 && size.height > 0) ||
      px < 0 ||
      py < 0 ||
      px >= size.width ||
      py >= size.height
    ) {
      return 0;
    }
    const physX = Math.min(
      this.#width - 1,
      Math.max(0, Math.floor((px / size.width) * this.#width)),
    );
    const physY = Math.min(
      this.#height - 1,
      Math.max(0, Math.floor((py / size.height) * this.#height)),
    );
    // Both start their read before returning, so the next frame's draw can't change what they read.
    const alpha =
      this.#gpu === null
        ? this.#probeAlpha(physX, physY)
        : readCanvasAlpha(this.#gpu.device, this.#gpu.context, physX, physY);
    return alpha.then((value) => (this.#disposed ? 0 : value));
  }

  /** WebGL 2's read: that one pixel drawn again into the 1×1 target, keeping its dither. */
  #probeAlpha(physX: number, physY: number): Promise<number> {
    this.#probeTarget ??= new RenderTarget(1, 1);
    this.#probeCamera ??= new PerspectiveCamera();
    const view = this.#camera.view;
    const fullWidth = view?.enabled ? view.fullWidth : VRM_CANVAS.width;
    const fullHeight = view?.enabled ? view.fullHeight : VRM_CANVAS.height;
    const offsetX = view?.enabled ? view.offsetX : 0;
    const offsetY = view?.enabled ? view.offsetY : 0;
    const width = view?.enabled ? view.width : fullWidth;
    const height = view?.enabled ? view.height : fullHeight;
    const target = this.#probeTarget;
    const probeCam = this.#probeCamera;
    probeCam.copy(this.#camera);
    probeCam.setViewOffset(
      fullWidth,
      fullHeight,
      offsetX + (physX / this.#width) * width,
      offsetY + (physY / this.#height) * height,
      width / this.#width,
      height / this.#height,
    );
    probeCam.updateMatrixWorld();
    const prev = this.#renderer.getRenderTarget();
    this.#renderer.setRenderTarget(target);
    this.#ditherOffset.set(physX, physY);
    try {
      this.#renderer.clear();
      this.#renderer.render(this.#scene, probeCam);
    } finally {
      this.#ditherOffset.set(0, 0);
      this.#renderer.setRenderTarget(prev);
    }
    return this.#renderer
      .readRenderTargetPixelsAsync(target, 0, 0, 1, 1)
      .then((data) =>
        data instanceof Uint8Array || data instanceof Uint8ClampedArray
          ? (data[3] ?? 0) / 255
          : MathUtils.clamp(Number(data[3] ?? 0), 0, 1),
      );
  }

  onLost(handler: () => void): void {
    this.#lostHandler = handler;
    if (this.#lost && !this.#disposed) handler();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cleanupLost?.();
    this.#cleanupLost = null;
    this.#probeTarget?.dispose();
    this.#probeTarget = null;
    void Promise.resolve(this.#renderer.dispose()).catch(() => {});
  }
}

interface LayerAction {
  readonly source: AnimationClip;
  readonly loop: boolean;
  activeClip: AnimationClip | null;
  action: AnimationAction | null;
  trackKey: string;
  left: number | null;
}

interface ProceduralBone {
  readonly raw: Object3D;
  readonly rest: Quaternion;
  readonly restInv: Quaternion;
  readonly delta: Quaternion;
}

interface HumanoidBoneSnapshot {
  readonly raw: Object3D;
  readonly animQuat: Quaternion;
}

interface ExpressionRamp {
  target: number;
  current: number;
}

interface SkeletonBoundsCache {
  readonly skeleton: Skeleton;
  readonly matrices: Float32Array;
  readonly headMask: Uint8Array;
  readonly springMask: Uint8Array;
}

// Gershgorin bound on lambda_max(M^T M): exact sigma_max for orthogonal/TRS matrices, conservative for shear.
function gershgorinNorm3(
  c0x: number,
  c0y: number,
  c0z: number,
  c1x: number,
  c1y: number,
  c1z: number,
  c2x: number,
  c2y: number,
  c2z: number,
): number {
  const d00 = c0x * c0x + c0y * c0y + c0z * c0z;
  const d11 = c1x * c1x + c1y * c1y + c1z * c1z;
  const d22 = c2x * c2x + c2y * c2y + c2z * c2z;
  const d01 = Math.abs(c0x * c1x + c0y * c1y + c0z * c1z);
  const d02 = Math.abs(c0x * c2x + c0y * c2y + c0z * c2z);
  const d12 = Math.abs(c1x * c2x + c1y * c2y + c1z * c2z);
  return Math.sqrt(Math.max(d00 + d01 + d02, d11 + d01 + d12, d22 + d02 + d12));
}

function spectralNormBound3x3(e: ArrayLike<number>): number {
  return gershgorinNorm3(e[0]!, e[1]!, e[2]!, e[3]!, e[4]!, e[5]!, e[6]!, e[7]!, e[8]!);
}

function spectralNormBound4x4Linear(e: ArrayLike<number>, off = 0): number {
  return gershgorinNorm3(
    e[off]!,
    e[off + 1]!,
    e[off + 2]!,
    e[off + 4]!,
    e[off + 5]!,
    e[off + 6]!,
    e[off + 8]!,
    e[off + 9]!,
    e[off + 10]!,
  );
}

/** A mesh's widest drawn MToon outline in each width mode; 0 for none. */
interface OutlineFactors {
  readonly world: number;
  readonly screen: number;
}

interface ActivePositionMorph {
  readonly index: number;
  readonly attr: BufferAttribute | InterleavedBufferAttribute;
  readonly weight: number;
  readonly array: ArrayLike<number> | null;
}

interface BoundMeshEntry {
  readonly mesh: Mesh;
  readonly pos: BufferAttribute | InterleavedBufferAttribute;
  readonly posArray: ArrayLike<number> | null;
  readonly count: number;
  readonly skinned: SkinnedMesh | null;
  readonly instanced: InstancedMesh | null;
  readonly skeletonCache: SkeletonBoundsCache | null;
  readonly skinIndex: BufferAttribute | InterleavedBufferAttribute | null;
  readonly skinWeight: BufferAttribute | InterleavedBufferAttribute | null;
  readonly headSampleIndices: Uint32Array;
  readonly localRestBox: Box3;
  readonly morphedLocalBox: Box3;
  readonly instancedRestBox: Box3 | null;
  readonly instancedNodeBox: Box3 | null;
  instancedMaxScale: number;
  instancedMaxNormalScale: number;
  instancedCachedCount: number;
  instancedCachedVersion: number;
  readonly isStaticMesh: boolean;
  readonly boneIndices: Uint32Array | null;
  readonly boneBoxes: Float32Array | null;
  readonly minWeightSum: number;
  readonly maxWeightSum: number;
  readonly unboundedSkin: boolean;
  readonly morphMaxReady: Uint8Array | null;
  readonly morphMaxLocal: Float32Array | null;
  readonly cullBox: Box3;
  screenOutlineScaledFactor: number;
  cullUnbounded: boolean;
}

let createVrmModel: (
  canvas: CanvasSurface,
  camera: PerspectiveCamera,
  surface: VrmSurface,
  loaded: LoadedVrmScene,
  seed: number,
) => VrmModel;

/** Loads a `.vrm` model to draw on `canvas`. */
export async function loadVrmModel(
  canvas: CanvasSurface,
  bytes: Uint8Array,
  o: LoadVrmModelOptions = {},
): Promise<VrmModel> {
  const loaded = await loadVrmScene(bytes, { requireImageBitmap: o.surface === undefined });
  let surface: VrmSurface | null = null;
  try {
    const scene = new Scene();
    // Recompose world matrices once per render/query instead of re-walking 100+ VRM nodes per pass.
    scene.matrixWorldAutoUpdate = false;
    // MToon divides directional diffuse by PI (BRDF_Lambert), so intensity PI restores unit lit albedo.
    const keyLight = new DirectionalLight(0xffffff, Math.PI);
    keyLight.position.set(1, 1, 1).normalize();
    scene.add(keyLight);
    scene.add(loaded.vrm.scene);

    const camera = new PerspectiveCamera(VRM_FOV_DEG, 1, 0.05, 100);
    surface =
      o.surface ?? (await WebgpuVrmSurface.create(canvas, scene, camera, loaded, o.forceWebGL));
    const seed = o.seed === undefined ? nextBlinkSeed() : o.seed >>> 0;
    return createVrmModel(canvas, camera, surface, loaded, seed);
  } catch (error) {
    try {
      disposeVrmScene(loaded.vrm.scene, loaded.bitmaps);
    } catch {}
    try {
      surface?.dispose();
    } catch {}
    throw avatarErrorOf(error, "webgl");
  }
}

export class VrmModel implements AvatarModel {
  static {
    createVrmModel = (canvas, camera, surface, loaded, seed) =>
      new VrmModel(canvas, camera, surface, loaded, seed);
  }

  readonly kind = "vrm" as const;
  readonly inventory: ModelInventory;
  readonly #canvas: CanvasSurface;
  readonly #camera: PerspectiveCamera;
  readonly #baseCamera: PerspectiveCamera;
  readonly #surface: VrmSurface;
  readonly #vrm: VRM;
  readonly #idle: VrmIdle;
  readonly #player: VrmMotionPlayer;
  readonly #turnEuler = new Euler();
  readonly #turnQuat = new Quaternion();
  readonly #axisSign: 1 | -1;
  readonly #partNodes: ReadonlyMap<string, Object3D>;
  readonly #partRestVisible = new Map<string, boolean>();
  readonly #mouthOverrides: ReadonlySet<string>;
  readonly #bitmaps: readonly ImageBitmap[];
  readonly #normHead: Object3D | null;
  readonly #normChest: Object3D | null;
  readonly #normSpine: Object3D | null;
  readonly #normJaw: Object3D | null;
  readonly #normHips: Object3D | null;
  /** Her feet and toes on the normalized rig, each with its height as she stands at rest. */
  readonly #feet: readonly { readonly node: Object3D; readonly restY: number }[];
  readonly #scratchFoot = new Vector3();
  readonly #procBones: readonly ProceduralBone[];
  readonly #humanoidSnapshots: readonly HumanoidBoneSnapshot[];
  readonly #hipsSnapshot: { readonly raw: Object3D; readonly animPos: Vector3 } | null;
  readonly #mixer: AnimationMixer;
  readonly #clips = new Map<string, AnimationClip>();
  readonly #layers = new Map<0 | 1 | 2, LayerAction>();
  readonly #ramps = new Map<string, ExpressionRamp>();
  readonly #knownExpressions: ReadonlySet<string>;
  readonly #parameterRanges: ReadonlyMap<string, { readonly min: number; readonly max: number }>;
  readonly #hasCombinedBlink: boolean;
  readonly #aaName: string | null;
  readonly #jawMorphName: string | null;
  readonly #raycaster = new Raycaster();
  readonly #ndc = new Vector2();
  readonly #scratchVec = new Vector3();
  readonly #scratchOnCanvas = new Vector3();
  readonly #scratchClosest = new Vector3();
  readonly #scratchHipsAt = new Vector3();
  readonly #scratchChestAt = new Vector3();
  readonly #scratchNeckAt = new Vector3();
  readonly #scratchPad = new Vector3();
  readonly #scratchTriA = new Vector3();
  readonly #scratchTriB = new Vector3();
  readonly #scratchTriC = new Vector3();
  readonly #scratchHit = new Vector3();
  readonly #cullCharWorldBox = new Box3();
  readonly #alphaCharWorldBox = new Box3();
  readonly #scratchBox = new Box3();
  readonly #scratchNormalMat = new Matrix3();
  readonly #scratchMat = new Matrix4();
  readonly #scratchBindMat = new Matrix4();
  readonly #skeletonCaches: readonly SkeletonBoundsCache[];
  readonly #boundMeshes: readonly BoundMeshEntry[];
  readonly #initialSize: ViewportSize | null;
  #skinnedScratch = new Float32Array(0);
  #meshBoneScratch = new Float32Array(0);
  #viewport: ViewportSize | null = null;
  #trapHandler: ((error: AvatarError) => void) | null = null;
  #trapped: AvatarError | null = null;
  #restHeight = 1.6;
  #matricesDirty = true;
  #skeletonMatricesDirty = true;
  #boundsDirty = true;
  #cullBoundsDirty = true;
  #hasUnboundedCullMesh = false;
  #hasScreenOutlineCullMesh = false;
  #cachedCharBounds: Bounds | null = null;
  #cachedHeadBounds: Bounds | null = null;
  #lastView: { ew: number; eh: number; x: number; y: number; zoom: number } | null = null;
  #worn: ModelOutfitLike | null = null;
  #holds: readonly ParameterHold[] = [];
  #overrides = new Map<string, readonly [number, number]>();
  #mouthLevel = 0;
  #lookTargetX = 0;
  #lookTargetY = 0;
  /** Her lean from her hips, as `lean` takes it. */
  #leanZ = 0;
  #leanX = 0;
  #flinch = 0;
  #lookX = 0;
  #lookY = 0;
  #lookStrength = 1;
  #sway = 1;
  #springAcc = 0;
  #disposed = false;

  private constructor(
    canvas: CanvasSurface,
    camera: PerspectiveCamera,
    surface: VrmSurface,
    loaded: LoadedVrmScene,
    seed: number,
  ) {
    this.#canvas = canvas;
    this.#initialSize =
      !("clientWidth" in canvas) &&
      typeof canvas.width === "number" &&
      canvas.width > 0 &&
      typeof canvas.height === "number" &&
      canvas.height > 0
        ? { width: canvas.width, height: canvas.height }
        : null;
    this.#camera = camera;
    this.#surface = surface;
    this.#surface.onLost?.(() => {
      if (this.#disposed) return;
      const error = new AvatarError("lost", "The GPU context was lost");
      if (this.#trapHandler !== null) this.#trapHandler(error);
      else this.#trapped = error;
    });
    this.#vrm = loaded.vrm;
    this.inventory = loaded.inventory;
    this.#partNodes = loaded.partNodes;
    this.#mouthOverrides = loaded.mouthOverrides;
    this.#bitmaps = loaded.bitmaps;
    this.#axisSign = specAxisSign(this.#vrm);
    this.#knownExpressions = new Set(this.inventory.expressions.map(({ id }) => id));
    this.#parameterRanges = new Map(
      this.inventory.parameters.map((p) => [p.id, { min: p.min, max: p.max }]),
    );
    for (const [id, node] of this.#partNodes) {
      this.#partRestVisible.set(id, node.visible);
    }

    const exprMap = this.#vrm.expressionManager?.expressionMap ?? {};
    const boundExprName = (lower: string): string | null => {
      for (const [key, expr] of Object.entries(exprMap)) {
        if (Object.hasOwn(exprMap, key) && key.toLowerCase() === lower && expr.binds.length > 0) {
          return key;
        }
      }
      return null;
    };
    this.#hasCombinedBlink = boundExprName("blink") !== null;
    this.#aaName = boundExprName("aa");
    this.#jawMorphName = boundExprName("jawopen");

    if (this.#vrm.lookAt) this.#vrm.lookAt.autoUpdate = false;

    const springBones = new Set<Object3D>();
    for (const joint of this.#vrm.springBoneManager?.joints ?? []) {
      springBones.add(joint.bone);
    }

    const humanoid = this.#vrm.humanoid;
    const headBones = new Set<Object3D>();
    for (const name of [
      VRMHumanBoneName.Head,
      VRMHumanBoneName.LeftEye,
      VRMHumanBoneName.RightEye,
      VRMHumanBoneName.Jaw,
    ]) {
      const raw = humanoid.getRawBoneNode(name);
      if (raw) headBones.add(raw);
    }

    this.#normHead = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Head);
    this.#normChest = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Chest);
    this.#normSpine = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Spine);
    this.#normJaw = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Jaw);
    this.#normHips = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Hips);
    this.#vrm.scene.updateMatrixWorld(true);
    this.#feet = [
      VRMHumanBoneName.LeftFoot,
      VRMHumanBoneName.RightFoot,
      VRMHumanBoneName.LeftToes,
      VRMHumanBoneName.RightToes,
    ].flatMap((name) => {
      const node = humanoid.getNormalizedBoneNode(name);
      return node === null ? [] : [{ node, restY: node.getWorldPosition(this.#scratchFoot).y }];
    });

    this.#idle = new VrmIdle(this.#vrm, seed);
    this.#player = new VrmMotionPlayer(this.#vrm);
    humanoid.update();
    worldSpaceSpringBones(this.#vrm);

    const procBones: ProceduralBone[] = [];
    for (const name of [
      VRMHumanBoneName.Head,
      VRMHumanBoneName.Chest,
      VRMHumanBoneName.Spine,
      VRMHumanBoneName.Jaw,
      VRMHumanBoneName.Hips,
    ]) {
      const raw = humanoid.getRawBoneNode(name);
      if (!raw) continue;
      const rest = raw.quaternion.clone();
      procBones.push({
        raw,
        rest,
        restInv: rest.clone().invert(),
        delta: rest.clone().identity(),
      });
    }
    this.#procBones = procBones;

    const seenRaw = new Set<Object3D>();
    const humanoidSnapshots: HumanoidBoneSnapshot[] = [];
    for (const name of Object.values(VRMHumanBoneName)) {
      const raw = humanoid.getRawBoneNode(name);
      if (!raw || seenRaw.has(raw)) continue;
      seenRaw.add(raw);
      humanoidSnapshots.push({ raw, animQuat: raw.quaternion.clone() });
    }
    this.#humanoidSnapshots = humanoidSnapshots;
    const rawHips = humanoid.getRawBoneNode(VRMHumanBoneName.Hips);
    this.#hipsSnapshot = rawHips ? { raw: rawHips, animPos: rawHips.position.clone() } : null;

    this.#mixer = new AnimationMixer(this.#vrm.scene);
    for (const [index, anim] of loaded.animations.entries()) {
      this.#clips.set(`anim:${index}`, anim);
    }
    const { skeletonCaches, boundMeshes } = this.#indexBoundMeshes(springBones, headBones);
    this.#skeletonCaches = skeletonCaches;
    this.#boundMeshes = boundMeshes;
    this.#baseCamera = this.#frameRestCamera();
    this.#camera.copy(this.#baseCamera);
  }

  setExpressions(ids: readonly string[]): void {
    this.#run(() => {
      const wanted = new Set(ids.filter((id) => this.#knownExpressions.has(id)));
      if (ids.length > 0 && wanted.size === 0) return;
      for (const [id, ramp] of this.#ramps) {
        if (!wanted.has(id)) ramp.target = 0;
      }
      for (const id of wanted) {
        const existing = this.#ramps.get(id);
        if (existing) existing.target = 1;
        else this.#ramps.set(id, { target: 1, current: 0 });
      }
    });
  }

  motions(list: readonly AvatarMotion[]): void {
    this.#run(() => {
      this.#player.register(list);
      this.#markPoseDirty();
    });
  }

  play(clip: string | null, layer: 0 | 1 | 2, o: PlayOptions = {}): void {
    this.#run(() => {
      if (clip !== null && this.#player.has(clip)) {
        if (this.#layers.has(layer)) this.#playClip(null, layer, false);
        this.#player.play(clip, layer, o);
        this.#markPoseDirty();
        return;
      }
      if (clip !== null && !this.#clips.has(clip)) return;
      // A motion the clip replaces stops at once; one a null stops blends out.
      this.#player.play(null, layer, { fade: clip === null ? o.fade : 0 });
      this.#playClip(clip, layer, o.loop ?? false);
    });
  }

  /** Plays one of the file's own clips through the mixer, null stopping the layer's. */
  #playClip(clip: string | null, layer: 0 | 1 | 2, loop: boolean): void {
    this.#restoreMixerPose();
    this.#stopLayer(layer);
    if (clip !== null) {
      const anim = this.#clips.get(clip)!;
      const authored = this.inventory.clips.find(({ id }) => id === clip);
      const left = !loop && authored !== undefined ? authored.duration : null;
      this.#layers.set(layer, {
        source: anim,
        loop,
        activeClip: null,
        action: null,
        trackKey: "",
        left,
      });
    }
    this.#syncLayerTracks();
    this.#saveMixerPose();
    this.#applyProceduralPose();
    this.#markPoseDirty();
  }

  #restoreMixerPose(): void {
    // PropertyMixer.apply skips unchanged keyframes, so restore the pure mixer pose after humanoid.update().
    for (const snap of this.#humanoidSnapshots) {
      snap.raw.quaternion.copy(snap.animQuat);
    }
    if (this.#hipsSnapshot) {
      this.#hipsSnapshot.raw.position.copy(this.#hipsSnapshot.animPos);
    }
  }

  #saveMixerPose(): void {
    for (const snap of this.#humanoidSnapshots) {
      snap.animQuat.copy(snap.raw.quaternion);
    }
    if (this.#hipsSnapshot) {
      this.#hipsSnapshot.animPos.copy(this.#hipsSnapshot.raw.position);
    }
  }

  #applyProceduralPose(): void {
    for (const bone of this.#procBones) {
      bone.raw.quaternion.premultiply(bone.delta);
    }
  }

  #stopLayer(layer: 0 | 1 | 2): void {
    const prev = this.#layers.get(layer);
    if (!prev) return;
    if (prev.action && prev.activeClip) {
      prev.action.stop();
      this.#mixer.uncacheAction(prev.activeClip, this.#vrm.scene);
      this.#mixer.uncacheClip(prev.activeClip);
    }
    this.#layers.delete(layer);
  }

  #syncLayerTracks(): void {
    const claimed = new Set<string>();
    for (const layer of [2, 1, 0] as const) {
      const entry = this.#layers.get(layer);
      if (!entry) continue;
      const kept = entry.source.tracks.filter((track) => !claimed.has(track.name));
      for (const track of entry.source.tracks) claimed.add(track.name);
      const nextKey = kept.map((track) => track.name).join("\0");
      if (entry.action !== null && entry.trackKey === nextKey) continue;
      const savedTime = entry.action?.time ?? 0;
      if (entry.action && entry.activeClip) {
        entry.action.stop();
        this.#mixer.uncacheAction(entry.activeClip, this.#vrm.scene);
        this.#mixer.uncacheClip(entry.activeClip);
      }
      const masked = new AnimationClip(
        `${entry.source.name}:L${layer}`,
        entry.source.duration,
        kept.map((track) => track.clone()),
      );
      const action = this.#mixer.clipAction(masked);
      action.reset();
      action.setLoop(entry.loop ? LoopRepeat : LoopOnce, entry.loop ? Infinity : 1);
      action.clampWhenFinished = false;
      action.play();
      action.time = savedTime;
      entry.activeClip = masked;
      entry.action = action;
      entry.trackKey = nextKey;
    }
  }

  mouth(level: number): void {
    this.#run(() => {
      this.#mouthLevel = Number.isFinite(level) ? MathUtils.clamp(level, 0, 1) : 0;
    });
  }

  lookAt(x: number, y: number): void {
    this.#run(() => {
      this.#lookTargetX = Number.isFinite(x) ? MathUtils.clamp(x, -1, 1) : 0;
      this.#lookTargetY = Number.isFinite(y) ? MathUtils.clamp(y, -1, 1) : 0;
    });
  }

  lean(z: number, x: number, flinch: number): void {
    this.#run(() => {
      this.#leanZ = Number.isFinite(z) ? z : 0;
      this.#leanX = Number.isFinite(x) ? x : 0;
      this.#flinch = Number.isFinite(flinch) ? flinch : 0;
    });
  }

  lookStrength(strength: number, o?: { readonly sway?: number }): void {
    this.#run(() => {
      if (Number.isFinite(strength) && strength >= 0) {
        this.#lookStrength = MathUtils.clamp(strength, 0, 1);
      }
      if (o?.sway !== undefined && Number.isFinite(o.sway) && o.sway >= 0) {
        this.#sway = o.sway;
      }
    });
  }

  advance(seconds: number): void {
    if (this.#disposed || !Number.isFinite(seconds) || !(seconds > 0)) return;
    this.#run(() => {
      this.#lookX = this.#lookTargetX;
      this.#lookY = this.#lookTargetY;
      for (const [id, ramp] of this.#ramps) {
        ramp.current = ramp.target;
        if (ramp.target === 0) this.#ramps.delete(id);
      }
      this.#stepFrame(seconds, false);
      this.#idle.reseed();
      this.#vrm.scene.updateMatrixWorld(true);
      this.#vrm.springBoneManager?.reset();
      this.#markPoseDirty();
    });
  }

  roleParameters(role: string): readonly string[] {
    if (role === "AngleX") return ["HeadAngleX"];
    if (role === "AngleY") return ["HeadAngleY"];
    if (role === "AngleZ") return ["HeadAngleZ"];
    return [];
  }

  wear(outfit: ModelOutfitLike | null): void {
    this.#run(() => {
      if (this.#worn !== null) {
        for (const id of this.#worn.hiddenParts) {
          const node = this.#partNodes.get(id);
          if (node) node.visible = this.#partRestVisible.get(id) ?? true;
        }
      }
      this.#worn = outfit;
      if (outfit !== null) {
        for (const id of outfit.hiddenParts) {
          const node = this.#partNodes.get(id);
          if (node) node.visible = false;
        }
      }
      this.#composeOverrides();
      this.#markPoseDirty();
    });
  }

  hold(holds: readonly ParameterHold[]): void {
    this.#run(() => {
      this.#holds = holds;
      this.#composeOverrides();
    });
  }

  bounds(area?: string | null): Bounds | null {
    if (this.#disposed) return null;
    return this.#run(() => {
      if (area != null && !this.inventory.hitAreas.some(({ id }) => id === area)) return null;
      this.#ensureBounds();
      if (area === "HitAreaChest" || area === "HitAreaHips") {
        // Her bones stay when every mesh is hidden; nothing drawn has no chest or hips either.
        return this.#cachedCharBounds === null ? null : this.#torsoBounds(area);
      }
      return area === "HitAreaHead" ? this.#cachedHeadBounds : this.#cachedCharBounds;
    });
  }

  setViewport(width: number, height: number): void {
    this.#viewport = viewportOf(width, height);
  }

  onTrap(handler: (error: AvatarError) => void): void {
    if (this.#disposed) return;
    this.#trapHandler = handler;
    if (this.#trapped !== null) {
      const error = this.#trapped;
      this.#trapped = null;
      handler(error);
    }
  }

  update(dt: number): void {
    if (this.#disposed) return;
    this.#run(() => {
      const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
      const smooth = step > 0 ? 1 - Math.exp(-GAZE_SMOOTH_HZ * step) : 1;
      this.#lookX += (this.#lookTargetX - this.#lookX) * smooth;
      this.#lookY += (this.#lookTargetY - this.#lookY) * smooth;
      for (const [id, ramp] of this.#ramps) {
        ramp.current = rampToward(ramp.current, ramp.target, step * 1000, EXPRESSION_FADE_MS);
        if (ramp.target === 0 && ramp.current === 0) this.#ramps.delete(id);
      }
      this.#stepFrame(step, true);
      this.#markPoseDirty();
    });
  }

  draw(pixelRatio: number, view: View): void {
    if (this.#disposed) return;
    this.#run(() => {
      const domCanvas = this.#canvas as Partial<HTMLCanvasElement>;
      const rawW = this.#viewport
        ? this.#viewport.width
        : (domCanvas.clientWidth ?? this.#initialSize?.width ?? 1);
      const rawH = this.#viewport
        ? this.#viewport.height
        : (domCanvas.clientHeight ?? this.#initialSize?.height ?? 1);
      const ew = Math.max(1, rawW || 1);
      const eh = Math.max(1, rawH || 1);
      const zoom = view.zoom > 0 ? view.zoom : 1;
      const last = this.#lastView;
      if (
        last === null ||
        last.ew !== ew ||
        last.eh !== eh ||
        last.x !== view.x ||
        last.y !== view.y ||
        last.zoom !== zoom
      ) {
        const fit = Math.min(ew / VRM_CANVAS.width, eh / VRM_CANVAS.height);
        const scale = fit * zoom;
        this.#camera.aspect = 1;
        this.#camera.setViewOffset(
          VRM_CANVAS.width,
          VRM_CANVAS.height,
          VRM_CANVAS.width / 2 - (ew / 2 + view.x) / scale,
          VRM_CANVAS.height / 2 - (eh / 2 + view.y) / scale,
          ew / scale,
          eh / scale,
        );
        this.#lastView = { ew, eh, x: view.x, y: view.y, zoom };
      }
      this.#syncWorldMatrices();
      this.#surface.render(pixelRatio, { width: ew, height: eh }, this.#camera);
    });
  }

  #localPoint(
    clientX: number,
    clientY: number,
  ): { readonly x: number; readonly y: number; readonly size: ViewportSize } | null {
    const getRect = (this.#canvas as Partial<HTMLCanvasElement>).getBoundingClientRect;
    const rect = typeof getRect === "function" ? getRect.call(this.#canvas) : null;
    const vp =
      this.#viewport !== null
        ? this.#viewport.width > 0 && this.#viewport.height > 0
          ? this.#viewport
          : null
        : rect !== null && rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : this.#initialSize;
    if (vp === null) return null;
    if (rect !== null) {
      const scaleX = rect.width > 0 ? vp.width / rect.width : 1;
      const scaleY = rect.height > 0 ? vp.height / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
        size: vp,
      };
    }
    return { x: clientX, y: clientY, size: vp };
  }

  hitTest(clientX: number, clientY: number): string | null {
    if (this.#disposed) return null;
    return this.#run(() => {
      const local = this.#localPoint(clientX, clientY);
      if (local === null) return null;
      const ndcX = (local.x / local.size.width) * 2 - 1;
      const ndcY = 1 - (local.y / local.size.height) * 2;
      if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) return null;
      this.#ensureCullBounds();
      if (!this.#hasUnboundedCullMesh && this.#cullCharWorldBox.isEmpty()) return null;
      this.#camera.updateMatrixWorld();
      this.#raycaster.setFromCamera(this.#ndc.set(ndcX, ndcY), this.#camera);
      if (
        !this.#hasUnboundedCullMesh &&
        !this.#raycaster.ray.intersectsBox(this.#cullCharWorldBox)
      ) {
        return null;
      }

      const hit = this.#raycastClosest();
      if (hit === null) return null;
      const neckY = this.#neckSplitY();
      if (neckY !== null && hit.y >= neckY) return "HitAreaHead";
      return torsoAreaAt(hit, this.#torsoBones(), this.#restHeight) ?? "HitAreaBody";
    });
  }

  alphaAt(clientX: number, clientY: number): number | Promise<number> {
    if (this.#disposed) return 0;
    return this.#run(() => {
      const local = this.#localPoint(clientX, clientY);
      if (local === null) return 0;
      if (
        this.#surface instanceof WebgpuVrmSurface &&
        !this.#mayCoverPoint(local.x, local.y, local.size)
      ) {
        return 0;
      }
      this.#syncWorldMatrices();
      const result = this.#surface.alphaAt(local.x, local.y, local.size);
      if (typeof result === "number") return result;
      return result.then(
        (alpha) => (this.#disposed ? 0 : alpha),
        (error) => {
          if (this.#disposed) return 0;
          throw avatarErrorOf(error, "trap");
        },
      );
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#mixer.stopAllAction();
      this.#mixer.uncacheRoot(this.#vrm.scene);
    } catch {}
    try {
      disposeVrmScene(this.#vrm.scene, this.#bitmaps);
    } catch {}
    try {
      this.#surface.dispose();
    } catch {}
  }

  #composeOverrides(): void {
    this.#overrides = composeParameterOverrides(
      this.#worn?.parameters,
      this.#holds,
      this.#parameterRanges,
    );
  }

  #overrideOf(base: number, id: string): number {
    const entry = this.#overrides.get(id);
    if (!entry) return base;
    const [value, weight] = entry;
    return base + (value - base) * weight;
  }

  #stepFrame(dt: number, stepSprings: boolean): void {
    const { blink, chestX } = this.#idle.step(dt * 1000, this.#sway);
    // Her gaze and breathing turn a motion's head, chest and spine further, in their parents' frames.
    const posed = this.#player.apply(dt);
    const cs = this.#normChest ? CHEST_SHARE : 0;
    const ss = this.#normSpine ? SPINE_SHARE : 0;
    const headYawShare = 1 - cs - ss;
    const headPitchShare = 1 - (cs + ss) * TORSO_TILT;

    const baseYawDeg = this.#lookX * GAZE_HEAD_YAW_DEG * this.#lookStrength;
    const basePitchDeg = this.#lookY * GAZE_HEAD_PITCH_DEG * this.#lookStrength;
    const yawDeg = this.#overrideOf(baseYawDeg, "HeadAngleX");
    const pitchDeg = this.#overrideOf(basePitchDeg, "HeadAngleY");
    const rollDeg = this.#overrideOf(0, "HeadAngleZ");

    const yawRad = yawDeg * MathUtils.DEG2RAD;
    const pitchRad = this.#axisSign * -pitchDeg * MathUtils.DEG2RAD;
    const rollRad = this.#axisSign * -rollDeg * MathUtils.DEG2RAD;

    this.#turn(
      this.#normHead,
      pitchRad * headPitchShare,
      yawRad * headYawShare,
      rollRad * headPitchShare,
      posed,
    );
    this.#turn(
      this.#normChest,
      chestX + pitchRad * cs * TORSO_TILT,
      yawRad * cs,
      rollRad * cs * TORSO_TILT,
      posed,
    );
    // A poke's flinch turns her upper body from her waist, on screen as her lean does.
    this.#turn(
      this.#normSpine,
      pitchRad * ss * TORSO_TILT,
      yawRad * ss,
      rollRad * ss * TORSO_TILT + this.#axisSign * this.#flinch,
      posed,
    );
    // Her whole body leans from her hips, about their parent's axes, turned on a VRM 0.x model.
    this.#turn(
      this.#normHips,
      this.#axisSign * this.#leanX,
      0,
      this.#axisSign * this.#leanZ,
      posed,
    );
    if (posed) this.#plantFeet(this.#player.planted);
    if (this.#normJaw && this.#aaName === null && this.#jawMorphName === null) {
      this.#normJaw.rotation.set(this.#axisSign * this.#mouthLevel * JAW_OPEN_RAD, 0, 0);
    }

    this.#vrm.humanoid.update();
    for (const bone of this.#procBones) {
      bone.delta.copy(bone.raw.quaternion).multiply(bone.restInv);
    }

    // A motion holds the file's own clips until it ends.
    if (this.#layers.size > 0 && !posed) {
      this.#restoreMixerPose();
      this.#mixer.update(dt);
      let expired = false;
      for (const [layer, active] of this.#layers) {
        if (active.left !== null) {
          active.left -= dt;
          if (active.left <= 0 || (active.action !== null && !active.action.isRunning())) {
            this.#stopLayer(layer);
            expired = true;
          }
        }
      }
      if (expired) {
        this.#syncLayerTracks();
        if (this.#layers.size > 0) this.#mixer.update(0);
      }
      this.#saveMixerPose();
      this.#applyProceduralPose();
    }

    const em = this.#vrm.expressionManager;
    if (em) {
      em.resetValues();
      const blinkVal = this.#overrideOf(blink, "blink");
      if (blinkVal > 0) em.setValue("blink", blinkVal);
      const separateBlink = this.#hasCombinedBlink ? 0 : blink;
      const blinkL = this.#overrideOf(separateBlink, "blinkLeft");
      if (blinkL > 0) em.setValue("blinkLeft", blinkL);
      const blinkR = this.#overrideOf(separateBlink, "blinkRight");
      if (blinkR > 0) em.setValue("blinkRight", blinkR);
      for (const [id, ramp] of this.#ramps) {
        if (!this.#overrides.has(id) && ramp.current > 0) {
          let weight = ramp.current;
          if (this.#mouthLevel > 0 && this.#mouthOverrides.has(id)) {
            weight *= 1 - 0.5 * this.#mouthLevel;
          }
          em.setValue(id, MathUtils.clamp(weight, 0, 1));
        }
      }
      for (const id of this.#overrides.keys()) {
        if (!this.#knownExpressions.has(id)) continue;
        const ramp = this.#ramps.get(id)?.current ?? 0;
        let weight = this.#overrideOf(ramp, id);
        if (weight > 0 && this.#mouthLevel > 0 && this.#mouthOverrides.has(id)) {
          weight *= 1 - 0.5 * this.#mouthLevel;
        }
        if (weight > 0) em.setValue(id, MathUtils.clamp(weight, 0, 1));
      }
      if (this.#mouthLevel > 0) {
        if (this.#aaName !== null) {
          em.setValue(this.#aaName, this.#mouthLevel);
        } else if (this.#jawMorphName !== null) {
          em.setValue(this.#jawMorphName, this.#mouthLevel);
        }
      }
    }

    if (this.#vrm.lookAt) {
      this.#vrm.lookAt.yaw = this.#lookX * GAZE_EYE_DEG * this.#lookStrength;
      // three-vrm's applyYawPitch treats positive pitch as looking down.
      this.#vrm.lookAt.pitch = -this.#lookY * GAZE_EYE_DEG * this.#lookStrength;
    }

    this.#vrm.lookAt?.update(dt);
    em?.update();
    this.#vrm.nodeConstraintManager?.update();

    if (stepSprings && dt > 0) {
      this.#springAcc += dt;
      if (this.#springAcc >= SPRING_STEP_S * 0.9) {
        this.#vrm.springBoneManager?.update(this.#springAcc);
        this.#springAcc = 0;
      }
    }

    for (const material of this.#vrm.materials ?? []) {
      (material as { update?: (delta: number) => void }).update?.(dt);
    }
  }

  /** Sets a normalized bone's rotation, or with `over` turns the pose it has further. */
  /**
   * Raises her, `weight` of the way, as far as her lowest foot has gone below its rest height:
   * motions made on other figures bend her knees or set her hips lower than her legs reach.
   */
  #plantFeet(weight: number): void {
    const hips = this.#normHips;
    if (!(weight > 0) || hips === null) return;
    this.#vrm.humanoid.normalizedHumanBonesRoot.updateMatrixWorld(true);
    let low = 0;
    for (const { node, restY } of this.#feet) {
      low = Math.min(low, this.#scratchFoot.setFromMatrixPosition(node.matrixWorld).y - restY);
    }
    hips.position.y -= low * weight;
  }

  #turn(node: Object3D | null, x: number, y: number, z: number, over: boolean): void {
    if (node === null) return;
    if (!over) {
      node.rotation.set(x, y, z);
      return;
    }
    node.quaternion.premultiply(this.#turnQuat.setFromEuler(this.#turnEuler.set(x, y, z)));
  }

  #markPoseDirty(): void {
    this.#matricesDirty = true;
    this.#skeletonMatricesDirty = true;
    this.#boundsDirty = true;
    this.#cullBoundsDirty = true;
  }

  #indexBoundMeshes(
    springBones: ReadonlySet<Object3D>,
    headBones: ReadonlySet<Object3D>,
  ): {
    readonly skeletonCaches: SkeletonBoundsCache[];
    readonly boundMeshes: BoundMeshEntry[];
  } {
    this.#vrm.scene.updateMatrixWorld(true);
    const skeletonMap = new Map<Skeleton, SkeletonBoundsCache>();
    const boundMeshes: BoundMeshEntry[] = [];
    const ensureSkeleton = (skeleton: Skeleton): SkeletonBoundsCache => {
      let cached = skeletonMap.get(skeleton);
      if (!cached) {
        const len = skeleton.bones.length;
        const headMask = new Uint8Array(len);
        const springMask = new Uint8Array(len);
        for (let b = 0; b < len; b++) {
          const bone = skeleton.bones[b];
          if (!bone) continue;
          if (springBones.has(bone)) springMask[b] = 1;
          else if (headBones.has(bone)) headMask[b] = 1;
        }
        cached = {
          skeleton,
          matrices: new Float32Array(len * 16),
          headMask,
          springMask,
        };
        skeletonMap.set(skeleton, cached);
      }
      return cached;
    };

    this.#vrm.scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const pos = node.geometry.getAttribute("position");
      if (!pos || pos.count <= 0) return;
      const posArray =
        !("isInterleavedBufferAttribute" in pos) && pos.itemSize === 3 && !pos.normalized
          ? (pos.array as ArrayLike<number>)
          : null;
      const skinned = node instanceof SkinnedMesh && node.skeleton ? node : null;
      const instanced = skinned === null && node instanceof InstancedMesh ? node : null;
      const skeletonCache = skinned ? ensureSkeleton(skinned.skeleton) : null;
      const skinIndex = skinned ? (node.geometry.getAttribute("skinIndex") ?? null) : null;
      const skinWeight = skinned ? (node.geometry.getAttribute("skinWeight") ?? null) : null;
      const headMatches: number[] = [];
      const localRestBox = new Box3();
      const isStaticMesh = !(skinned && skeletonCache && skinIndex && skinWeight);
      let boneIndices: Uint32Array | null = null;
      let boneBoxes: Float32Array | null = null;
      let minWeightSum = 1;
      let maxWeightSum = 1;
      let unboundedSkin = false;

      if (!isStaticMesh) {
        const { headMask, springMask, skeleton } = skeletonCache;
        const boneCount = skeleton.bones.length;
        const mins = new Float32Array(boneCount * 3).fill(Infinity);
        const maxs = new Float32Array(boneCount * 3).fill(-Infinity);
        const used = new Uint8Array(boneCount);
        const bm = skinned.bindMatrix.elements;
        let minWSum = Infinity;
        let maxWSum = 0;
        let lx0 = Infinity;
        let ly0 = Infinity;
        let lz0 = Infinity;
        let lx1 = -Infinity;
        let ly1 = -Infinity;
        let lz1 = -Infinity;
        const fastSkin =
          posArray !== null &&
          !("isInterleavedBufferAttribute" in skinIndex) &&
          skinIndex.itemSize === 4 &&
          !("isInterleavedBufferAttribute" in skinWeight) &&
          skinWeight.itemSize === 4 &&
          !skinWeight.normalized;
        const idxArr = fastSkin ? (skinIndex.array as ArrayLike<number>) : null;
        const wArr = fastSkin ? (skinWeight.array as ArrayLike<number>) : null;

        for (let i = 0; i < pos.count; i++) {
          let px: number;
          let py: number;
          let pz: number;
          if (posArray !== null) {
            const p3 = i * 3;
            px = posArray[p3]!;
            py = posArray[p3 + 1]!;
            pz = posArray[p3 + 2]!;
          } else {
            px = pos.getX(i);
            py = pos.getY(i);
            pz = pos.getZ(i);
          }
          if (px < lx0) lx0 = px;
          if (py < ly0) ly0 = py;
          if (pz < lz0) lz0 = pz;
          if (px > lx1) lx1 = px;
          if (py > ly1) ly1 = py;
          if (pz > lz1) lz1 = pz;
          const qx = bm[0]! * px + bm[4]! * py + bm[8]! * pz + bm[12]!;
          const qy = bm[1]! * px + bm[5]! * py + bm[9]! * pz + bm[13]!;
          const qz = bm[2]! * px + bm[6]! * py + bm[10]! * pz + bm[14]!;

          let hw = 0;
          let sw = 0;
          let wSum = 0;
          const s4 = i * 4;
          for (let k = 0; k < 4; k++) {
            const w = wArr !== null ? wArr[s4 + k]! : skinWeight.getComponent(i, k);
            if (!Number.isFinite(w) || w < 0) {
              unboundedSkin = true;
              continue;
            }
            if (!(w > 0)) continue;
            const bi = idxArr !== null ? idxArr[s4 + k]! : skinIndex.getComponent(i, k);
            if (bi < 0 || bi >= boneCount || !skeleton.bones[bi] || !skeleton.boneInverses[bi]) {
              unboundedSkin = true;
              continue;
            }
            wSum += w;
            used[bi] = 1;
            const b3 = bi * 3;
            if (qx < mins[b3]!) mins[b3] = qx;
            if (qy < mins[b3 + 1]!) mins[b3 + 1] = qy;
            if (qz < mins[b3 + 2]!) mins[b3 + 2] = qz;
            if (qx > maxs[b3]!) maxs[b3] = qx;
            if (qy > maxs[b3 + 1]!) maxs[b3 + 1] = qy;
            if (qz > maxs[b3 + 2]!) maxs[b3 + 2] = qz;
            if (springMask[bi]) sw += w;
            else if (headMask[bi]) hw += w;
          }
          if (wSum < minWSum) minWSum = wSum;
          if (wSum > maxWSum) maxWSum = wSum;
          if (hw >= 0.4 && sw < 0.3) headMatches.push(i);
        }
        localRestBox.min.set(lx0, ly0, lz0);
        localRestBox.max.set(lx1, ly1, lz1);

        let usedCount = 0;
        for (let b = 0; b < boneCount; b++) {
          if (used[b]) usedCount++;
        }
        boneIndices = new Uint32Array(usedCount);
        boneBoxes = new Float32Array(usedCount * 6);
        let outIdx = 0;
        for (let b = 0; b < boneCount; b++) {
          if (!used[b]) continue;
          boneIndices[outIdx] = b;
          const b3 = b * 3;
          const o6 = outIdx * 6;
          boneBoxes[o6] = mins[b3]!;
          boneBoxes[o6 + 1] = mins[b3 + 1]!;
          boneBoxes[o6 + 2] = mins[b3 + 2]!;
          boneBoxes[o6 + 3] = maxs[b3]!;
          boneBoxes[o6 + 4] = maxs[b3 + 1]!;
          boneBoxes[o6 + 5] = maxs[b3 + 2]!;
          outIdx++;
        }
        minWeightSum = minWSum;
        maxWeightSum = maxWSum;
      } else {
        for (let i = 0; i < pos.count; i++) {
          localRestBox.expandByPoint(this.#scratchVec.fromBufferAttribute(pos, i));
        }
      }

      let headSampleIndices: Uint32Array;
      if (headMatches.length <= 256) {
        headSampleIndices = Uint32Array.from(headMatches);
      } else {
        const stride = headMatches.length / 256;
        headSampleIndices = new Uint32Array(256);
        for (let s = 0; s < 256; s++) {
          headSampleIndices[s] =
            headMatches[Math.min(headMatches.length - 1, Math.floor(s * stride))]!;
        }
      }
      const morphCount = node.geometry.morphAttributes.position?.length ?? 0;
      boundMeshes.push({
        mesh: node,
        pos,
        posArray,
        count: pos.count,
        skinned,
        instanced,
        skeletonCache,
        skinIndex,
        skinWeight,
        headSampleIndices,
        localRestBox,
        morphedLocalBox: localRestBox.clone(),
        instancedRestBox: instanced !== null ? new Box3() : null,
        instancedNodeBox: instanced !== null ? new Box3() : null,
        instancedMaxScale: 0,
        instancedMaxNormalScale: 0,
        instancedCachedCount: -1,
        instancedCachedVersion: -1,
        isStaticMesh,
        boneIndices,
        boneBoxes,
        minWeightSum,
        maxWeightSum,
        unboundedSkin,
        morphMaxReady: morphCount > 0 ? new Uint8Array(morphCount) : null,
        morphMaxLocal: morphCount > 0 ? new Float32Array(morphCount * 3) : null,
        cullBox: new Box3(),
        screenOutlineScaledFactor: 0,
        cullUnbounded: false,
      });
    });

    return { skeletonCaches: [...skeletonMap.values()], boundMeshes };
  }

  #syncWorldMatrices(): void {
    if (!this.#matricesDirty) return;
    this.#matricesDirty = false;
    this.#vrm.scene.updateMatrixWorld(true);
  }

  #syncSkeletonMatrices(): void {
    this.#syncWorldMatrices();
    if (!this.#skeletonMatricesDirty) return;
    this.#skeletonMatricesDirty = false;
    for (const cache of this.#skeletonCaches) {
      const { bones, boneInverses } = cache.skeleton;
      const out = cache.matrices;
      for (let b = 0; b < bones.length; b++) {
        const bone = bones[b];
        const inv = boneInverses[b];
        if (bone && inv) {
          this.#scratchMat.multiplyMatrices(bone.matrixWorld, inv).toArray(out, b * 16);
        }
      }
    }
  }

  #activePositionMorphs(entry: BoundMeshEntry): readonly ActivePositionMorph[] {
    const morphPositions = entry.mesh.geometry.morphAttributes.position;
    const influences = entry.mesh.morphTargetInfluences;
    if (!morphPositions || !influences) return [];
    const len = Math.min(morphPositions.length, influences.length);
    let active: ActivePositionMorph[] | null = null;
    for (let m = 0; m < len; m++) {
      const weight = influences[m]!;
      if (!Number.isFinite(weight) || weight === 0) continue;
      const attr = morphPositions[m];
      if (!attr) continue;
      const array =
        !("isInterleavedBufferAttribute" in attr) && attr.itemSize === 3 && !attr.normalized
          ? (attr.array as ArrayLike<number>)
          : null;
      active ??= [];
      active.push({ index: m, attr, weight, array });
    }
    return active ?? [];
  }

  #ensureMorphMaxLocal(entry: BoundMeshEntry, morph: ActivePositionMorph): void {
    const ready = entry.morphMaxReady;
    const maxLocal = entry.morphMaxLocal;
    if (!ready || !maxLocal || ready[morph.index]) return;
    const relative = entry.mesh.geometry.morphTargetsRelative;
    const { pos, posArray, count } = entry;
    const { attr, array } = morph;
    const limit = Math.min(count, attr.count);
    let maxX = 0;
    let maxY = 0;
    let maxZ = 0;
    if (array !== null && (relative || posArray !== null)) {
      for (let i = 0; i < limit; i++) {
        const i3 = i * 3;
        const dx = relative ? array[i3]! : array[i3]! - posArray![i3]!;
        const dy = relative ? array[i3 + 1]! : array[i3 + 1]! - posArray![i3 + 1]!;
        const dz = relative ? array[i3 + 2]! : array[i3 + 2]! - posArray![i3 + 2]!;
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        const az = Math.abs(dz);
        if (ax > maxX) maxX = ax;
        if (ay > maxY) maxY = ay;
        if (az > maxZ) maxZ = az;
      }
    } else {
      for (let i = 0; i < limit; i++) {
        const dx = relative ? attr.getX(i) : attr.getX(i) - pos.getX(i);
        const dy = relative ? attr.getY(i) : attr.getY(i) - pos.getY(i);
        const dz = relative ? attr.getZ(i) : attr.getZ(i) - pos.getZ(i);
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        const az = Math.abs(dz);
        if (ax > maxX) maxX = ax;
        if (ay > maxY) maxY = ay;
        if (az > maxZ) maxZ = az;
      }
    }
    const off = morph.index * 3;
    maxLocal[off] = maxX;
    maxLocal[off + 1] = maxY;
    maxLocal[off + 2] = maxZ;
    ready[morph.index] = 1;
  }

  #activeOutlineFactors(mesh: Mesh): OutlineFactors {
    let world = 0;
    let screen = 0;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || isMaterialFadedOut(mat)) continue;
      const mtoon = mat as {
        readonly isOutline?: boolean;
        readonly outlineWidthMode?: string;
        readonly outlineWidthFactor?: number;
      };
      const factor = mtoon.outlineWidthFactor;
      if (mtoon.isOutline !== true || typeof factor !== "number" || !(factor > 0)) continue;
      if (mtoon.outlineWidthMode === "worldCoordinates" && factor > world) world = factor;
      else if (mtoon.outlineWidthMode === "screenCoordinates" && factor > screen) screen = factor;
    }
    return { world, screen };
  }

  #ensureInstancedRestBounds(entry: BoundMeshEntry): void {
    const instanced = entry.instanced;
    const box = entry.instancedRestBox;
    if (!instanced || !box) return;
    const count = instanced.count;
    const version = instanced.instanceMatrix.version;
    if (entry.instancedCachedCount === count && entry.instancedCachedVersion === version) return;
    entry.instancedCachedCount = count;
    entry.instancedCachedVersion = version;
    box.makeEmpty();
    let maxScale = 0;
    let maxNormalScale = 0;
    for (let inst = 0; inst < count; inst++) {
      instanced.getMatrixAt(inst, this.#scratchBindMat);
      this.#scratchBox.copy(entry.localRestBox).applyMatrix4(this.#scratchBindMat);
      box.union(this.#scratchBox);
      const s = spectralNormBound4x4Linear(this.#scratchBindMat.elements);
      if (s > maxScale) maxScale = s;
      const ns = spectralNormBound3x3(
        this.#scratchNormalMat.getNormalMatrix(this.#scratchBindMat).elements,
      );
      if (ns > maxNormalScale) maxNormalScale = ns;
    }
    entry.instancedMaxScale = maxScale;
    entry.instancedMaxNormalScale = maxNormalScale;
  }

  #instancedMorphedNodeBox(entry: BoundMeshEntry, pad: Vector3, out: Box3): boolean {
    this.#ensureInstancedRestBounds(entry);
    const rest = entry.instancedRestBox;
    if (!rest || rest.isEmpty()) {
      out.makeEmpty();
      return false;
    }
    out.copy(rest);
    const morphRadius = Math.hypot(pad.x, pad.y, pad.z) * entry.instancedMaxScale;
    if (morphRadius > 0) out.expandByScalar(morphRadius);
    return true;
  }

  /** How far the active position morphs can move any vertex along each local axis. */
  #morphPad(entry: BoundMeshEntry, morphs: readonly ActivePositionMorph[], out: Vector3): Vector3 {
    out.set(0, 0, 0);
    const maxLocal = entry.morphMaxLocal;
    if (maxLocal === null) return out;
    for (const m of morphs) {
      this.#ensureMorphMaxLocal(entry, m);
      const aw = Math.abs(m.weight);
      const off = m.index * 3;
      out.x += aw * maxLocal[off]!;
      out.y += aw * maxLocal[off + 1]!;
      out.z += aw * maxLocal[off + 2]!;
    }
    return out;
  }

  /** Adds a mesh's cull box to the alpha-probe box, widened by its outline at `scale`. */
  #unionAlphaBox(entry: BoundMeshEntry, outline: OutlineFactors, scale: number): void {
    if (outline.world === 0 && outline.screen === 0) {
      this.#alphaCharWorldBox.union(entry.cullBox);
      return;
    }
    entry.screenOutlineScaledFactor = outline.screen * scale;
    if (entry.screenOutlineScaledFactor > 0) this.#hasScreenOutlineCullMesh = true;
    this.#scratchBox.copy(entry.cullBox).expandByScalar(outline.world * scale);
    this.#alphaCharWorldBox.union(this.#scratchBox);
  }

  // Exact outer enclosure of every vertex across all visible meshes (including non-strided spikes and
  // active morph targets) via rest per-bone AABBs + Arvo affine box transforms, for 0-false-negative culling.
  #ensureCullBounds(): void {
    if (!this.#cullBoundsDirty) return;
    this.#cullBoundsDirty = false;
    this.#syncSkeletonMatrices();
    this.#cullCharWorldBox.makeEmpty();
    this.#alphaCharWorldBox.makeEmpty();
    this.#hasUnboundedCullMesh = false;
    this.#hasScreenOutlineCullMesh = false;

    for (const entry of this.#boundMeshes) {
      entry.cullBox.makeEmpty();
      entry.screenOutlineScaledFactor = 0;
      entry.cullUnbounded = false;
      if (!this.#isMeshVisible(entry.mesh)) continue;

      const pad = this.#morphPad(entry, this.#activePositionMorphs(entry), this.#scratchPad);
      entry.morphedLocalBox.copy(entry.localRestBox).expandByVector(pad);
      const outline = this.#activeOutlineFactors(entry.mesh);
      const outlined = outline.world > 0 || outline.screen > 0;

      if (entry.isStaticMesh) {
        const instancedBox = entry.instancedNodeBox;
        if (instancedBox !== null && !this.#instancedMorphedNodeBox(entry, pad, instancedBox)) {
          continue;
        }
        const mw = entry.mesh.matrixWorld;
        entry.cullBox
          .copy(instancedBox ?? entry.morphedLocalBox)
          .applyMatrix4(mw)
          .expandByScalar(1e-4);
        this.#cullCharWorldBox.union(entry.cullBox);
        let scale = 0;
        if (outlined) {
          scale =
            spectralNormBound3x3(this.#scratchNormalMat.getNormalMatrix(mw).elements) *
            spectralNormBound4x4Linear(mw.elements);
          if (instancedBox !== null) {
            scale = scale * entry.instancedMaxNormalScale * entry.instancedMaxScale;
          }
        }
        this.#unionAlphaBox(entry, outline, scale);
        continue;
      }

      if (
        entry.unboundedSkin ||
        !entry.skinned ||
        !entry.skeletonCache ||
        !entry.boneIndices ||
        !entry.boneBoxes
      ) {
        entry.cullUnbounded = true;
        this.#hasUnboundedCullMesh = true;
        continue;
      }

      const bm = entry.skinned.bindMatrix.elements;
      const { x: padX, y: padY, z: padZ } = pad;
      const bPadX = Math.abs(bm[0]!) * padX + Math.abs(bm[4]!) * padY + Math.abs(bm[8]!) * padZ;
      const bPadY = Math.abs(bm[1]!) * padX + Math.abs(bm[5]!) * padY + Math.abs(bm[9]!) * padZ;
      const bPadZ = Math.abs(bm[2]!) * padX + Math.abs(bm[6]!) * padY + Math.abs(bm[10]!) * padZ;

      const mats = entry.skeletonCache.matrices;
      const { boneIndices, boneBoxes, minWeightSum, maxWeightSum } = entry;
      let uMinX = Infinity;
      let uMinY = Infinity;
      let uMinZ = Infinity;
      let uMaxX = -Infinity;
      let uMaxY = -Infinity;
      let uMaxZ = -Infinity;

      if (boneIndices.length === 0) {
        // No vertex weighs on any bone, so skinning puts every one at the origin.
        uMinX = 0;
        uMinY = 0;
        uMinZ = 0;
        uMaxX = 0;
        uMaxY = 0;
        uMaxZ = 0;
      } else {
        for (let j = 0; j < boneIndices.length; j++) {
          const mOff = boneIndices[j]! * 16;
          const bOff = j * 6;
          const x0 = boneBoxes[bOff]! - bPadX;
          const y0 = boneBoxes[bOff + 1]! - bPadY;
          const z0 = boneBoxes[bOff + 2]! - bPadZ;
          const x1 = boneBoxes[bOff + 3]! + bPadX;
          const y1 = boneBoxes[bOff + 4]! + bPadY;
          const z1 = boneBoxes[bOff + 5]! + bPadZ;

          const m0 = mats[mOff]!;
          const m1 = mats[mOff + 1]!;
          const m2 = mats[mOff + 2]!;
          const m4 = mats[mOff + 4]!;
          const m5 = mats[mOff + 5]!;
          const m6 = mats[mOff + 6]!;
          const m8 = mats[mOff + 8]!;
          const m9 = mats[mOff + 9]!;
          const m10 = mats[mOff + 10]!;

          const xx0 = m0 * x0;
          const xx1 = m0 * x1;
          const xy0 = m4 * y0;
          const xy1 = m4 * y1;
          const xz0 = m8 * z0;
          const xz1 = m8 * z1;
          const bx0 =
            (xx0 < xx1 ? xx0 : xx1) +
            (xy0 < xy1 ? xy0 : xy1) +
            (xz0 < xz1 ? xz0 : xz1) +
            mats[mOff + 12]!;
          const bx1 =
            (xx0 > xx1 ? xx0 : xx1) +
            (xy0 > xy1 ? xy0 : xy1) +
            (xz0 > xz1 ? xz0 : xz1) +
            mats[mOff + 12]!;

          const yx0 = m1 * x0;
          const yx1 = m1 * x1;
          const yy0 = m5 * y0;
          const yy1 = m5 * y1;
          const yz0 = m9 * z0;
          const yz1 = m9 * z1;
          const by0 =
            (yx0 < yx1 ? yx0 : yx1) +
            (yy0 < yy1 ? yy0 : yy1) +
            (yz0 < yz1 ? yz0 : yz1) +
            mats[mOff + 13]!;
          const by1 =
            (yx0 > yx1 ? yx0 : yx1) +
            (yy0 > yy1 ? yy0 : yy1) +
            (yz0 > yz1 ? yz0 : yz1) +
            mats[mOff + 13]!;

          const zx0 = m2 * x0;
          const zx1 = m2 * x1;
          const zy0 = m6 * y0;
          const zy1 = m6 * y1;
          const zz0 = m10 * z0;
          const zz1 = m10 * z1;
          const bz0 =
            (zx0 < zx1 ? zx0 : zx1) +
            (zy0 < zy1 ? zy0 : zy1) +
            (zz0 < zz1 ? zz0 : zz1) +
            mats[mOff + 14]!;
          const bz1 =
            (zx0 > zx1 ? zx0 : zx1) +
            (zy0 > zy1 ? zy0 : zy1) +
            (zz0 > zz1 ? zz0 : zz1) +
            mats[mOff + 14]!;

          if (bx0 < uMinX) uMinX = bx0;
          if (by0 < uMinY) uMinY = by0;
          if (bz0 < uMinZ) uMinZ = bz0;
          if (bx1 > uMaxX) uMaxX = bx1;
          if (by1 > uMaxY) uMaxY = by1;
          if (bz1 > uMaxZ) uMaxZ = bz1;
        }
      }

      const sx0 = minWeightSum * uMinX;
      const sx1 = maxWeightSum * uMinX;
      const sx2 = minWeightSum * uMaxX;
      const sx3 = maxWeightSum * uMaxX;
      const sy0 = minWeightSum * uMinY;
      const sy1 = maxWeightSum * uMinY;
      const sy2 = minWeightSum * uMaxY;
      const sy3 = maxWeightSum * uMaxY;
      const sz0 = minWeightSum * uMinZ;
      const sz1 = maxWeightSum * uMinZ;
      const sz2 = minWeightSum * uMaxZ;
      const sz3 = maxWeightSum * uMaxZ;

      entry.cullBox.min.set(
        Math.min(sx0, sx1, sx2, sx3) - 1e-4,
        Math.min(sy0, sy1, sy2, sy3) - 1e-4,
        Math.min(sz0, sz1, sz2, sz3) - 1e-4,
      );
      entry.cullBox.max.set(
        Math.max(sx0, sx1, sx2, sx3) + 1e-4,
        Math.max(sy0, sy1, sy2, sy3) + 1e-4,
        Math.max(sz0, sz1, sz2, sz3) + 1e-4,
      );
      let postMat: Matrix4 | null = null;
      if (entry.skinned.bindMode !== "attached") {
        postMat = this.#scratchBindMat.multiplyMatrices(
          entry.skinned.matrixWorld,
          entry.skinned.bindMatrixInverse,
        );
        entry.cullBox.applyMatrix4(postMat).expandByScalar(1e-4);
      }
      this.#cullCharWorldBox.union(entry.cullBox);

      let scale = 0;
      if (outlined) {
        let maxBoneNorm = 0;
        for (let j = 0; j < boneIndices.length; j++) {
          const bn = spectralNormBound4x4Linear(mats, boneIndices[j]! * 16);
          if (bn > maxBoneNorm) maxBoneNorm = bn;
        }
        let worldLinearScale = spectralNormBound4x4Linear(bm) * maxBoneNorm * maxWeightSum;
        if (postMat !== null) worldLinearScale *= spectralNormBound4x4Linear(postMat.elements);
        scale =
          spectralNormBound3x3(
            this.#scratchNormalMat.getNormalMatrix(entry.mesh.matrixWorld).elements,
          ) * worldLinearScale;
      }
      this.#unionAlphaBox(entry, outline, scale);
    }
  }

  #isMeshVisible(mesh: Object3D): boolean {
    let cur: Object3D | null = mesh;
    while (cur !== null) {
      if (!cur.visible) return false;
      if (cur === this.#vrm.scene) return true;
      cur = cur.parent;
    }
    return this.#vrm.scene.visible;
  }

  #mayCoverPoint(px: number, py: number, size: ViewportSize): boolean {
    if (
      !(size.width > 0 && size.height > 0) ||
      px < 0 ||
      py < 0 ||
      px >= size.width ||
      py >= size.height
    ) {
      return false;
    }
    this.#ensureCullBounds();
    if (this.#hasUnboundedCullMesh) return true;
    const box = this.#alphaCharWorldBox;
    if (box.isEmpty()) return false;
    this.#camera.updateMatrixWorld();
    let pad = 0;
    if (this.#hasScreenOutlineCullMesh) {
      const clipScale = Math.abs(this.#camera.projectionMatrix.elements[5]!);
      if (!(clipScale > 1e-6)) return true;
      for (const entry of this.#boundMeshes) {
        if (entry.screenOutlineScaledFactor <= 0 || !this.#isMeshVisible(entry.mesh)) continue;
        this.#scratchMat.multiplyMatrices(this.#camera.matrixWorldInverse, entry.mesh.matrixWorld);
        this.#scratchBox
          .copy(entry.instancedNodeBox ?? entry.morphedLocalBox)
          .applyMatrix4(this.#scratchMat);
        const maxDepth = Math.max(0, -this.#scratchBox.min.z);
        const entryPad = (entry.screenOutlineScaledFactor * maxDepth) / clipScale;
        if (entryPad > pad) pad = entryPad;
      }
    }
    const minX = box.min.x - pad;
    const maxX = box.max.x + pad;
    const minY = box.min.y - pad;
    const maxY = box.max.y + pad;
    const minZ = box.min.z - pad;
    const maxZ = box.max.z + pad;
    let nx0 = Infinity;
    let ny0 = Infinity;
    let nx1 = -Infinity;
    let ny1 = -Infinity;
    const corner = this.#scratchVec;
    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) {
          corner.set(x, y, z).project(this.#camera);
          // Any corner clipped past near/far means the camera sits inside or straddles the box.
          if (corner.z < -1 || corner.z > 1) return true;
          if (corner.x < nx0) nx0 = corner.x;
          if (corner.x > nx1) nx1 = corner.x;
          if (corner.y < ny0) ny0 = corner.y;
          if (corner.y > ny1) ny1 = corner.y;
        }
      }
    }
    const ndcMarginX = 4 / size.width;
    const ndcMarginY = 4 / size.height;
    const ndcX = (px / size.width) * 2 - 1;
    const ndcY = 1 - (py / size.height) * 2;
    return (
      ndcX >= nx0 - ndcMarginX &&
      ndcX <= nx1 + ndcMarginX &&
      ndcY >= ny0 - ndcMarginY &&
      ndcY <= ny1 + ndcMarginY
    );
  }

  #applyActiveMorphsToPoint(
    point: Vector3,
    activeMorphs: readonly ActivePositionMorph[],
    relative: boolean,
    i: number,
  ): void {
    const baseX = point.x;
    const baseY = point.y;
    const baseZ = point.z;
    const i3 = i * 3;
    for (let m = 0; m < activeMorphs.length; m++) {
      const morph = activeMorphs[m]!;
      if (i >= morph.attr.count) continue;
      let mx: number;
      let my: number;
      let mz: number;
      if (morph.array !== null) {
        mx = morph.array[i3]!;
        my = morph.array[i3 + 1]!;
        mz = morph.array[i3 + 2]!;
      } else {
        mx = morph.attr.getX(i);
        my = morph.attr.getY(i);
        mz = morph.attr.getZ(i);
      }
      if (relative) {
        point.x += mx * morph.weight;
        point.y += my * morph.weight;
        point.z += mz * morph.weight;
      } else {
        point.x += (mx - baseX) * morph.weight;
        point.y += (my - baseY) * morph.weight;
        point.z += (mz - baseZ) * morph.weight;
      }
    }
  }

  #skinMeshVertices(entry: BoundMeshEntry): Float32Array {
    const { pos, posArray, count, skinned, skeletonCache, skinIndex, skinWeight } = entry;
    if (!(skinned && skeletonCache && skinIndex && skinWeight)) {
      return this.#transformStaticVertices(entry, entry.mesh.matrixWorld);
    }
    const needed = count * 3;
    if (this.#skinnedScratch.length < needed) {
      this.#skinnedScratch = new Float32Array(needed);
    }
    const out = this.#skinnedScratch;
    const point = this.#scratchVec;
    const activeMorphs = this.#activePositionMorphs(entry);
    const hasMorphs = activeMorphs.length > 0;
    const relative = entry.mesh.geometry.morphTargetsRelative;
    const baseMats = skeletonCache.matrices;
    const boneCount = skeletonCache.skeleton.bones.length;
    if (this.#meshBoneScratch.length < boneCount * 16) {
      this.#meshBoneScratch = new Float32Array(boneCount * 16);
    }
    const mats = this.#meshBoneScratch;
    const postMat =
      skinned.bindMode !== "attached"
        ? this.#scratchBindMat.multiplyMatrices(skinned.matrixWorld, skinned.bindMatrixInverse)
        : null;
    for (let b = 0; b < boneCount; b++) {
      this.#scratchMat.fromArray(baseMats, b * 16).multiply(skinned.bindMatrix);
      if (postMat !== null) this.#scratchMat.premultiply(postMat);
      this.#scratchMat.toArray(mats, b * 16);
    }

    const fastArrays =
      posArray !== null &&
      !("isInterleavedBufferAttribute" in skinIndex) &&
      skinIndex.itemSize === 4 &&
      !("isInterleavedBufferAttribute" in skinWeight) &&
      skinWeight.itemSize === 4 &&
      !skinWeight.normalized;

    if (fastArrays && !hasMorphs) {
      const idxArr = skinIndex.array as ArrayLike<number>;
      const wArr = skinWeight.array as ArrayLike<number>;
      for (let i = 0; i < count; i++) {
        const p3 = i * 3;
        const bx = posArray[p3]!;
        const by = posArray[p3 + 1]!;
        const bz = posArray[p3 + 2]!;
        const s4 = i * 4;
        let wx = 0;
        let wy = 0;
        let wz = 0;
        for (let k = 0; k < 4; k++) {
          const w = wArr[s4 + k]!;
          if (!(w > 0)) continue;
          const off = idxArr[s4 + k]! * 16;
          wx += (mats[off]! * bx + mats[off + 4]! * by + mats[off + 8]! * bz + mats[off + 12]!) * w;
          wy +=
            (mats[off + 1]! * bx + mats[off + 5]! * by + mats[off + 9]! * bz + mats[off + 13]!) * w;
          wz +=
            (mats[off + 2]! * bx + mats[off + 6]! * by + mats[off + 10]! * bz + mats[off + 14]!) *
            w;
        }
        out[p3] = wx;
        out[p3 + 1] = wy;
        out[p3 + 2] = wz;
      }
      return out;
    }

    for (let i = 0; i < count; i++) {
      point.fromBufferAttribute(pos, i);
      if (hasMorphs) this.#applyActiveMorphsToPoint(point, activeMorphs, relative, i);
      const bx = point.x;
      const by = point.y;
      const bz = point.z;
      let wx = 0;
      let wy = 0;
      let wz = 0;
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k);
        if (!(w > 0)) continue;
        const off = skinIndex.getComponent(i, k) * 16;
        wx += (mats[off]! * bx + mats[off + 4]! * by + mats[off + 8]! * bz + mats[off + 12]!) * w;
        wy +=
          (mats[off + 1]! * bx + mats[off + 5]! * by + mats[off + 9]! * bz + mats[off + 13]!) * w;
        wz +=
          (mats[off + 2]! * bx + mats[off + 6]! * by + mats[off + 10]! * bz + mats[off + 14]!) * w;
      }
      const dst = i * 3;
      out[dst] = wx;
      out[dst + 1] = wy;
      out[dst + 2] = wz;
    }
    return out;
  }

  #transformStaticVertices(entry: BoundMeshEntry, worldMat: Matrix4): Float32Array {
    const needed = entry.count * 3;
    if (this.#skinnedScratch.length < needed) {
      this.#skinnedScratch = new Float32Array(needed);
    }
    const out = this.#skinnedScratch;
    const point = this.#scratchVec;
    const activeMorphs = this.#activePositionMorphs(entry);
    const hasMorphs = activeMorphs.length > 0;
    const relative = entry.mesh.geometry.morphTargetsRelative;
    const { pos, count } = entry;
    for (let i = 0; i < count; i++) {
      point.fromBufferAttribute(pos, i);
      if (hasMorphs) this.#applyActiveMorphsToPoint(point, activeMorphs, relative, i);
      point.applyMatrix4(worldMat);
      const dst = i * 3;
      out[dst] = point.x;
      out[dst + 1] = point.y;
      out[dst + 2] = point.z;
    }
    return out;
  }

  /**
   * Her hips, chest (or upper chest) and neck in the world, for where a hit lands on her torso; her
   * spine stands in for a chest, which VRM 1.0 leaves optional.
   */
  #torsoBones(): {
    readonly hips: Vector3 | null;
    readonly chest: Vector3 | null;
    readonly neck: Vector3 | null;
  } {
    const humanoid = this.#vrm.humanoid;
    const at = (name: VRMHumanBoneName, out: Vector3) =>
      humanoid.getRawBoneNode(name)?.getWorldPosition(out) ?? null;
    return {
      hips: at(VRMHumanBoneName.Hips, this.#scratchHipsAt),
      chest:
        at(VRMHumanBoneName.UpperChest, this.#scratchChestAt) ??
        at(VRMHumanBoneName.Chest, this.#scratchChestAt) ??
        at(VRMHumanBoneName.Spine, this.#scratchChestAt),
      neck: at(VRMHumanBoneName.Neck, this.#scratchNeckAt),
    };
  }

  /** Her chest's or hips' circle as drawn on the canvas, a ball at her hips' depth, at the last update's pose. */
  #torsoBounds(area: TorsoArea): Bounds | null {
    const bones = this.#torsoBones();
    const circle = torsoCircle(area, bones, this.#restHeight);
    if (circle === null) return null;
    const { x, y, radius: r } = circle;
    const z = bones.hips?.z ?? 0;
    return this.#projectWorldBox({
      min: new Vector3(x - r, y - r, z - r),
      max: new Vector3(x + r, y + r, z + r),
    });
  }

  /** The nearest point of her the hit test's ray meets, in the world; null when it meets none. */
  #raycastClosest(): Vector3 | null {
    const ray = this.#raycaster.ray;
    const nearSq = this.#raycaster.near * this.#raycaster.near;
    const farSq = Number.isFinite(this.#raycaster.far)
      ? this.#raycaster.far * this.#raycaster.far
      : Infinity;
    const vA = this.#scratchTriA;
    const vB = this.#scratchTriB;
    const vC = this.#scratchTriC;
    const hitPoint = this.#scratchHit;
    let closestDistSq = Infinity;
    const closest = this.#scratchClosest;

    const testRange = (
      verts: Float32Array,
      idxArr: ArrayLike<number> | null,
      start: number,
      end: number,
      mat: Material | undefined,
      flipWinding: boolean,
    ): void => {
      if (!mat || isMaterialFadedOut(mat)) return;
      const doubleSide = mat.side === DoubleSide;
      const reverse = !doubleSide && (mat.side === BackSide) !== flipWinding;
      for (let t = start; t + 2 < end; t += 3) {
        const i0 = (idxArr ? idxArr[t]! : t) * 3;
        const i1 = (idxArr ? idxArr[t + 1]! : t + 1) * 3;
        const i2 = (idxArr ? idxArr[t + 2]! : t + 2) * 3;
        vA.set(verts[i0]!, verts[i0 + 1]!, verts[i0 + 2]!);
        vB.set(verts[i1]!, verts[i1 + 1]!, verts[i1 + 2]!);
        vC.set(verts[i2]!, verts[i2 + 1]!, verts[i2 + 2]!);
        const hit = reverse
          ? ray.intersectTriangle(vC, vB, vA, true, hitPoint)
          : ray.intersectTriangle(vA, vB, vC, !doubleSide, hitPoint);
        if (hit === null) continue;
        const distSq = ray.origin.distanceToSquared(hitPoint);
        if (distSq >= nearSq && distSq <= farSq && distSq < closestDistSq) {
          closestDistSq = distSq;
          closest.copy(hitPoint);
        }
      }
    };

    const testMeshTriangles = (
      entry: BoundMeshEntry,
      verts: Float32Array,
      rawMat: Material | Material[],
      flipWinding: boolean,
    ): void => {
      const geom = entry.mesh.geometry;
      const idxArr = geom.index ? (geom.index.array as ArrayLike<number>) : null;
      const total = idxArr ? idxArr.length : entry.count;
      if (Array.isArray(rawMat) && geom.groups.length > 0) {
        for (const group of geom.groups) {
          const groupStart = Math.max(0, group.start);
          const groupEnd = Math.min(total, group.start + group.count);
          testRange(
            verts,
            idxArr,
            groupStart,
            groupEnd,
            rawMat[group.materialIndex ?? 0],
            flipWinding,
          );
        }
      } else {
        testRange(verts, idxArr, 0, total, Array.isArray(rawMat) ? rawMat[0] : rawMat, flipWinding);
      }
    };

    for (const entry of this.#boundMeshes) {
      if (!this.#isMeshVisible(entry.mesh)) continue;
      if (!entry.cullUnbounded && (entry.cullBox.isEmpty() || !ray.intersectsBox(entry.cullBox))) {
        continue;
      }
      const rawMat = entry.mesh.material;
      if (Array.isArray(rawMat)) {
        if (rawMat.every((m) => isMaterialFadedOut(m))) continue;
      } else if (isMaterialFadedOut(rawMat)) {
        continue;
      }

      if (entry.instanced !== null) {
        for (let inst = 0; inst < entry.instanced.count; inst++) {
          entry.instanced.getMatrixAt(inst, this.#scratchBindMat);
          this.#scratchMat.multiplyMatrices(entry.mesh.matrixWorld, this.#scratchBindMat);
          this.#scratchBox
            .copy(entry.morphedLocalBox)
            .applyMatrix4(this.#scratchMat)
            .expandByScalar(1e-4);
          if (!ray.intersectsBox(this.#scratchBox)) continue;
          const verts = this.#transformStaticVertices(entry, this.#scratchMat);
          testMeshTriangles(entry, verts, rawMat, this.#scratchMat.determinant() < 0);
        }
        continue;
      }

      const verts = this.#skinMeshVertices(entry);
      // Matches Three.js WebGPU/WebGL pipeline frontFaceCW (object.isMesh && matrixWorld.determinantAffine() < 0).
      const flipWinding = entry.mesh.matrixWorld.determinant() < 0;
      testMeshTriangles(entry, verts, rawMat, flipWinding);
    }

    return closestDistSq < Infinity ? closest : null;
  }

  /**
   * Her box in the world from a sample of her vertices, and with `includeHead` her head's, and each
   * as drawn on the canvas, point by point: a box's near corners, which perspective draws larger,
   * would put her soles and her crown inside its drawn bounds rather than on them.
   */
  #sampleWorldBoxes(includeHead: boolean): {
    readonly charBox: { readonly min: Vector3; readonly max: Vector3 } | null;
    readonly headBox: { readonly min: Vector3; readonly max: Vector3 } | null;
    readonly headCenter: Vector3 | null;
    readonly charRect: Bounds | null;
    readonly headRect: Bounds | null;
  } {
    this.#syncWorldMatrices();
    let totalVertices = 0;
    for (const entry of this.#boundMeshes) {
      if (!this.#isMeshVisible(entry.mesh)) continue;
      if (entry.instanced !== null && entry.instanced.count <= 0) continue;
      totalVertices += entry.count;
    }
    if (totalVertices === 0) {
      return { charBox: null, headBox: null, headCenter: null, charRect: null, headRect: null };
    }

    this.#syncSkeletonMatrices();

    let headCenter: Vector3 | null = null;
    let floorY = -Infinity;
    if (includeHead) {
      const headNode =
        this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head) ??
        this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Neck);
      if (headNode) {
        headCenter = headNode.getWorldPosition(new Vector3());
        floorY = headCenter.y - this.#restHeight * 0.04;
      }
    }

    // Budget ~1,536 vertex samples across the whole avatar rather than per mesh so 100-part VRMs
    // stay sub-millisecond while small meshes still sample at least 16 vertices (and their end).
    const globalStep = Math.max(1, Math.ceil(totalVertices / 1536));
    const charMin = new Vector3(Infinity, Infinity, Infinity);
    const charMax = new Vector3(-Infinity, -Infinity, -Infinity);
    const headMin = new Vector3(Infinity, Infinity, Infinity);
    const headMax = new Vector3(-Infinity, -Infinity, -Infinity);
    const point = this.#scratchVec;
    let anyChar = false;
    let anyHead = false;
    // On the canvas only for her bounds: the rest camera is framed from her box, before it exists.
    const charRect = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const headRect = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const onCanvas = (at: Vector3, rect: typeof charRect) => {
      if (includeHead) this.#growOnCanvas(at, rect);
    };

    const transformVertex = (
      entry: BoundMeshEntry,
      activeMorphs: readonly ActivePositionMorph[],
      relative: boolean,
      i: number,
    ): void => {
      point.fromBufferAttribute(entry.pos, i);
      if (activeMorphs.length > 0) {
        this.#applyActiveMorphsToPoint(point, activeMorphs, relative, i);
      }
      const { skinned, skeletonCache, skinIndex, skinWeight } = entry;
      if (skinned && skeletonCache && skinIndex && skinWeight) {
        point.applyMatrix4(skinned.bindMatrix);
        const bx = point.x;
        const by = point.y;
        const bz = point.z;
        const mats = skeletonCache.matrices;
        let wx = 0;
        let wy = 0;
        let wz = 0;
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(i, k);
          if (!(w > 0)) continue;
          const off = skinIndex.getComponent(i, k) * 16;
          wx += (mats[off]! * bx + mats[off + 4]! * by + mats[off + 8]! * bz + mats[off + 12]!) * w;
          wy +=
            (mats[off + 1]! * bx + mats[off + 5]! * by + mats[off + 9]! * bz + mats[off + 13]!) * w;
          wz +=
            (mats[off + 2]! * bx + mats[off + 6]! * by + mats[off + 10]! * bz + mats[off + 14]!) *
            w;
        }
        point.set(wx, wy, wz);
        if (skinned.bindMode !== "attached") {
          point.applyMatrix4(skinned.bindMatrixInverse).applyMatrix4(skinned.matrixWorld);
        }
      } else {
        point.applyMatrix4(entry.mesh.matrixWorld);
      }
    };

    for (const entry of this.#boundMeshes) {
      if (!this.#isMeshVisible(entry.mesh)) continue;
      const activeMorphs = this.#activePositionMorphs(entry);
      const relative = entry.mesh.geometry.morphTargetsRelative;
      const step = Math.max(1, Math.min(Math.max(1, Math.floor(entry.count / 16)), globalStep));
      if (entry.instanced !== null) {
        const pad = this.#morphPad(entry, activeMorphs, this.#scratchPad);
        if (this.#instancedMorphedNodeBox(entry, pad, this.#scratchBox)) {
          const box = this.#scratchBox.applyMatrix4(entry.mesh.matrixWorld);
          charMin.min(box.min);
          charMax.max(box.max);
          anyChar = true;
          if (includeHead) this.#projectWorldBox(box, charRect);
        }
        continue;
      }
      let lastVisited = -1;
      for (let i = 0; i < entry.count; i += step) {
        transformVertex(entry, activeMorphs, relative, i);
        charMin.min(point);
        charMax.max(point);
        onCanvas(point, charRect);
        anyChar = true;
        lastVisited = i;
      }
      if (entry.count > 1 && lastVisited !== entry.count - 1) {
        transformVertex(entry, activeMorphs, relative, entry.count - 1);
        charMin.min(point);
        charMax.max(point);
        onCanvas(point, charRect);
        anyChar = true;
      }
      if (includeHead && headCenter !== null && entry.headSampleIndices.length > 0) {
        for (let s = 0; s < entry.headSampleIndices.length; s++) {
          transformVertex(entry, activeMorphs, relative, entry.headSampleIndices[s]!);
          charMin.min(point);
          charMax.max(point);
          onCanvas(point, charRect);
          anyChar = true;
          if (point.y >= floorY) {
            headMin.min(point);
            headMax.max(point);
            onCanvas(point, headRect);
            anyHead = true;
          }
        }
      }
    }

    const drawn = (rect: Bounds) => (rect.x0 <= rect.x1 && rect.y0 <= rect.y1 ? rect : null);
    return {
      charBox: anyChar ? { min: charMin, max: charMax } : null,
      headBox: anyHead ? { min: headMin, max: headMax } : null,
      headCenter,
      charRect: drawn(charRect),
      headRect: drawn(headRect),
    };
  }

  #ensureBounds(): void {
    if (!this.#boundsDirty) return;
    this.#boundsDirty = false;
    const { charBox, headBox, headCenter, charRect, headRect } = this.#sampleWorldBoxes(true);
    this.#cachedCharBounds = charRect;
    if (!headCenter || !charBox) {
      this.#cachedHeadBounds = null;
      return;
    }
    if (headBox && headBox.max.y > headBox.min.y + 0.02) {
      this.#cachedHeadBounds = headRect;
      return;
    }
    const r = this.#restHeight * 0.11;
    this.#cachedHeadBounds = this.#projectWorldBox({
      min: new Vector3(headCenter.x - r, headCenter.y - r * 0.3, headCenter.z - r),
      max: new Vector3(headCenter.x + r, headCenter.y + r * 1.7, headCenter.z + r),
    });
  }

  #frameRestCamera(): PerspectiveCamera {
    const { charBox: box } = this.#sampleWorldBoxes(false);
    const minY = box ? box.min.y : 0;
    const maxY = box ? box.max.y : 1.6;
    const height = Math.max(0.1, maxY - minY);
    this.#restHeight = height;
    const centerX = box ? (box.min.x + box.max.x) / 2 : 0;
    const centerY = (minY + maxY) / 2;
    const centerZ = box ? (box.min.z + box.max.z) / 2 : 0;
    const factor = 2 * Math.tan((VRM_FOV_DEG / 2) * MathUtils.DEG2RAD);
    const distance = Math.max(0.35, height / (MODEL_FIT_FRACTION * factor));
    const cam = new PerspectiveCamera(
      VRM_FOV_DEG,
      1,
      Math.max(0.01, distance * 0.05),
      Math.max(100, distance * 20),
    );
    cam.position.set(centerX, centerY, centerZ + distance);
    cam.lookAt(centerX, centerY, centerZ);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    return cam;
  }

  /** Widens `rect` to take in `at` as drawn on the canvas. */
  #growOnCanvas(at: Vector3, rect: { x0: number; y0: number; x1: number; y1: number }): void {
    const p = this.#scratchOnCanvas.copy(at).project(this.#baseCamera);
    const x = (p.x * 0.5 + 0.5) * VRM_CANVAS.width;
    const y = (0.5 - p.y * 0.5) * VRM_CANVAS.height;
    if (x < rect.x0) rect.x0 = x;
    if (x > rect.x1) rect.x1 = x;
    if (y < rect.y0) rect.y0 = y;
    if (y > rect.y1) rect.y1 = y;
  }

  /** Widens `rect`, a new one unless given, to take in `box`'s corners; null while it is empty. */
  #projectWorldBox(
    box: { readonly min: Vector3; readonly max: Vector3 },
    rect = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
  ): Bounds | null {
    const corner = new Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) this.#growOnCanvas(corner.set(x, y, z), rect);
      }
    }
    return rect.x0 <= rect.x1 && rect.y0 <= rect.y1 ? rect : null;
  }

  #neckSplitY(): number | null {
    const head = this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head);
    const neck = this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Neck);
    const anchor = neck ?? head;
    if (!anchor) return null;
    return anchor.getWorldPosition(this.#scratchVec).y;
  }

  #run<T>(task: () => T): T {
    try {
      return task();
    } catch (error) {
      throw avatarErrorOf(error, "trap");
    }
  }
}
