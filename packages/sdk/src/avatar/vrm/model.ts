// A VRM 0.x / 1.0 3D avatar on the shared AvatarModel interface: framed onto the 2048² virtual
// canvas via PerspectiveCamera.setViewOffset so call bustBox, companionBox, pan and zoom behave
// identically to PSD2Live rigs.
import { type VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  DirectionalLight,
  type Intersection,
  LoopOnce,
  LoopRepeat,
  MathUtils,
  Mesh,
  NoToneMapping,
  type Object3D,
  PerspectiveCamera,
  type Quaternion,
  Raycaster,
  Scene,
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
  avatarErrorOf,
  type CanvasSurface,
  type ModelInventory,
  type ModelOutfitLike,
  type ParameterHold,
  type ViewportSize,
} from "../model.ts";
import { adoptSceneTextures, createGpuTextures, gpuDeviceOf } from "./gpu-textures.ts";
import { EXPRESSION_FADE_MS, nextBlinkSeed, rampToward, specAxisSign, VrmIdle } from "./idle.ts";
import { VRM_CANVAS } from "./inspect.ts";
import {
  disposeVrmScene,
  isMaterialFadedOut,
  type LoadedVrmScene,
  loadVrmScene,
  worldSpaceSpringBones,
} from "./loader.ts";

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

let cachedGpu: unknown;
let bindingLimitsPromise: Promise<Record<string, number> | undefined> | null = null;

function getBindingLimits(): Promise<Record<string, number> | undefined> {
  const gpu =
    typeof navigator === "object" && navigator !== null
      ? (navigator as Navigator & { readonly gpu?: NavigatorGpuLike }).gpu
      : undefined;
  if (gpu === undefined) return Promise.resolve(undefined);
  if (bindingLimitsPromise !== null && cachedGpu === gpu) return bindingLimitsPromise;
  cachedGpu = gpu;
  bindingLimitsPromise = (async () => {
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
  return bindingLimitsPromise;
}

class WebgpuVrmSurface implements VrmSurface {
  readonly #renderer: WebGPURenderer;
  readonly #scene: Scene;
  readonly #camera: PerspectiveCamera;
  readonly #ditherOffset: Vector2;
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
  ) {
    this.#renderer = renderer;
    this.#scene = scene;
    this.#camera = camera;
    this.#ditherOffset = ditherOffset;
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

      surface = new WebgpuVrmSurface(renderer, scene, camera, loaded.ditherOffset);
      const created = surface;
      const device = gpuDeviceOf(renderer);
      if (device !== null) {
        await adoptSceneTextures(createGpuTextures(device), loaded.vrm.scene);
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
      await renderer.compileAsync(loaded.vrm.scene, camera, scene);
      if (surface.#lost) {
        throw new AvatarError("lost", "The GPU context was lost");
      }
      return surface;
    } catch (error) {
      try {
        if (surface) surface.dispose();
        else if (renderer?.hasInitialized()) {
          // Renderer.dispose() calls setAnimationLoop(null), which re-runs init() if !hasInitialized().
          void Promise.resolve(renderer.dispose()).catch(() => {});
        }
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
    this.#probeTarget ??= new RenderTarget(1, 1);
    this.#probeCamera ??= new PerspectiveCamera();
    this.#probeCamera.copy(this.#camera);
    const view = this.#camera.view;
    const fullWidth = view?.enabled ? view.fullWidth : VRM_CANVAS.width;
    const fullHeight = view?.enabled ? view.fullHeight : VRM_CANVAS.height;
    const offsetX = view?.enabled ? view.offsetX : 0;
    const offsetY = view?.enabled ? view.offsetY : 0;
    const width = view?.enabled ? view.width : fullWidth;
    const height = view?.enabled ? view.height : fullHeight;
    const physX = Math.min(
      this.#width - 1,
      Math.max(0, Math.floor((px / size.width) * this.#width)),
    );
    const physY = Math.min(
      this.#height - 1,
      Math.max(0, Math.floor((py / size.height) * this.#height)),
    );
    this.#probeCamera.setViewOffset(
      fullWidth,
      fullHeight,
      offsetX + (physX / this.#width) * width,
      offsetY + (physY / this.#height) * height,
      width / this.#width,
      height / this.#height,
    );
    const prev = this.#renderer.getRenderTarget();
    this.#renderer.setRenderTarget(this.#probeTarget);
    this.#ditherOffset.set(physX, physY);
    try {
      this.#renderer.clear();
      this.#renderer.render(this.#scene, this.#probeCamera);
    } finally {
      this.#ditherOffset.set(0, 0);
      this.#renderer.setRenderTarget(prev);
    }
    const target = this.#probeTarget;
    return this.#renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1).then((data) => {
      if (this.#disposed) return 0;
      return data instanceof Uint8Array || data instanceof Uint8ClampedArray
        ? (data[3] ?? 0) / 255
        : MathUtils.clamp(Number(data[3] ?? 0), 0, 1);
    });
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
    if (this.#renderer.hasInitialized()) {
      void Promise.resolve(this.#renderer.dispose()).catch(() => {});
    }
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
  readonly #axisSign: 1 | -1;
  readonly #partNodes: ReadonlyMap<string, Object3D>;
  readonly #partRestVisible = new Map<string, boolean>();
  readonly #mouthOverrides: ReadonlySet<string>;
  readonly #bitmaps: readonly ImageBitmap[];
  readonly #springBoneSet: ReadonlySet<Object3D>;
  readonly #headBoneSet: ReadonlySet<Object3D>;
  readonly #normHead: Object3D | null;
  readonly #normChest: Object3D | null;
  readonly #normSpine: Object3D | null;
  readonly #normJaw: Object3D | null;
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
  readonly #initialSize: ViewportSize | null;
  #viewport: ViewportSize | null = null;
  #trapHandler: ((error: AvatarError) => void) | null = null;
  #trapped: AvatarError | null = null;
  #restHeight = 1.6;
  #lastView: { ew: number; eh: number; x: number; y: number; zoom: number } | null = null;
  #worn: ModelOutfitLike | null = null;
  #holds: readonly ParameterHold[] = [];
  #overrides = new Map<string, readonly [number, number]>();
  #mouthLevel = 0;
  #lookTargetX = 0;
  #lookTargetY = 0;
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
    this.#springBoneSet = springBones;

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
    this.#headBoneSet = headBones;

    this.#normHead = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Head);
    this.#normChest = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Chest);
    this.#normSpine = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Spine);
    this.#normJaw = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Jaw);

    this.#idle = new VrmIdle(this.#vrm, seed);
    humanoid.update();
    worldSpaceSpringBones(this.#vrm);

    const procBones: ProceduralBone[] = [];
    for (const name of [
      VRMHumanBoneName.Head,
      VRMHumanBoneName.Chest,
      VRMHumanBoneName.Spine,
      VRMHumanBoneName.Jaw,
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

  play(
    clip: string | null,
    layer: 0 | 1 | 2,
    o: { readonly loop?: boolean; readonly priority?: number } = {},
  ): void {
    this.#run(() => {
      if (clip !== null && !this.#clips.has(clip)) return;
      this.#restoreMixerPose();
      this.#stopLayer(layer);
      if (clip !== null) {
        const anim = this.#clips.get(clip)!;
        const loop = o.loop ?? false;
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
    });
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
      if (area !== undefined && area !== null) {
        if (!this.inventory.hitAreas.some(({ id }) => id === area)) return null;
        if (area === "HitAreaHead") return this.#headBounds();
      }
      return this.#characterBounds();
    });
  }

  setViewport(width: number, height: number): void {
    if (Number.isFinite(width) && width >= 0 && Number.isFinite(height) && height >= 0) {
      this.#viewport = { width, height };
    } else {
      this.#viewport = null;
    }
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
      this.#vrm.scene.updateMatrixWorld(true);
      const meshes: Mesh[] = [];
      const collect = (node: Object3D): void => {
        if (!node.visible) return;
        if (node instanceof Mesh) {
          if (Array.isArray(node.material) || !isMaterialFadedOut(node.material)) {
            meshes.push(node);
          }
        }
        for (const child of node.children) collect(child);
      };
      collect(this.#vrm.scene);
      if (meshes.length === 0) return null;
      this.#raycaster.setFromCamera(this.#ndc.set(ndcX, ndcY), this.#camera);
      const hits = this.#raycaster.intersectObjects(meshes, false);
      const hit = hits.find((entry) => this.#isHitFaceVisible(entry));
      if (!hit) return null;
      const neckY = this.#neckSplitY();
      if (neckY !== null && hit.point.y >= neckY) return "HitAreaHead";
      return "HitAreaBody";
    });
  }

  #isHitFaceVisible(entry: Intersection): boolean {
    if (entry.object instanceof Mesh && Array.isArray(entry.object.material)) {
      const material = entry.object.material[entry.face?.materialIndex ?? 0];
      if (isMaterialFadedOut(material)) return false;
    }
    return true;
  }

  alphaAt(clientX: number, clientY: number): number | Promise<number> {
    if (this.#disposed) return 0;
    return this.#run(() => {
      const local = this.#localPoint(clientX, clientY);
      if (local === null) return 0;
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

    this.#normHead?.rotation.set(
      pitchRad * headPitchShare,
      yawRad * headYawShare,
      rollRad * headPitchShare,
    );
    this.#normChest?.rotation.set(
      chestX + pitchRad * cs * TORSO_TILT,
      yawRad * cs,
      rollRad * cs * TORSO_TILT,
    );
    this.#normSpine?.rotation.set(
      pitchRad * ss * TORSO_TILT,
      yawRad * ss,
      rollRad * ss * TORSO_TILT,
    );
    if (this.#normJaw && this.#aaName === null && this.#jawMorphName === null) {
      this.#normJaw.rotation.set(this.#axisSign * this.#mouthLevel * JAW_OPEN_RAD, 0, 0);
    }

    this.#vrm.humanoid.update();
    for (const bone of this.#procBones) {
      bone.delta.copy(bone.raw.quaternion).multiply(bone.restInv);
    }

    if (this.#layers.size > 0) {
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

  #frameRestCamera(): PerspectiveCamera {
    this.#vrm.scene.updateMatrixWorld(true);
    const box = this.#worldBox();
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

  #worldBox(
    acceptMeshVertex?: (mesh: Mesh, vertexIndex: number) => boolean,
    acceptWorld?: (worldPos: Vector3) => boolean,
  ): { readonly min: Vector3; readonly max: Vector3 } | null {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    const point = new Vector3();
    let any = false;
    const walk = (node: Object3D): void => {
      if (!node.visible) return;
      if (node instanceof Mesh) {
        const pos = node.geometry.getAttribute("position");
        if (pos && pos.count > 0) {
          // Stride huge meshes slightly so bounds() stays sub-millisecond on 100k-vertex avatars.
          const step = Math.max(1, Math.floor(pos.count / 4096));
          for (let i = 0; i < pos.count; i += step) {
            if (acceptMeshVertex && !acceptMeshVertex(node, i)) continue;
            if (node instanceof SkinnedMesh) node.getVertexPosition(i, point);
            else point.fromBufferAttribute(pos, i);
            node.localToWorld(point);
            if (acceptWorld && !acceptWorld(point)) continue;
            min.min(point);
            max.max(point);
            any = true;
          }
        }
      }
      for (const child of node.children) walk(child);
    };
    walk(this.#vrm.scene);
    return any ? { min, max } : null;
  }

  #projectWorldBox(box: { readonly min: Vector3; readonly max: Vector3 }): Bounds | null {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const corner = new Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          corner.set(x, y, z).project(this.#baseCamera);
          const cx = (corner.x * 0.5 + 0.5) * VRM_CANVAS.width;
          const cy = (0.5 - corner.y * 0.5) * VRM_CANVAS.height;
          if (cx < x0) x0 = cx;
          if (cx > x1) x1 = cx;
          if (cy < y0) y0 = cy;
          if (cy > y1) y1 = cy;
        }
      }
    }
    return x0 <= x1 && y0 <= y1 ? { x0, y0, x1, y1 } : null;
  }

  #characterBounds(): Bounds | null {
    this.#vrm.scene.updateMatrixWorld(true);
    const box = this.#worldBox();
    return box ? this.#projectWorldBox(box) : null;
  }

  #neckSplitY(): number | null {
    const head = this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head);
    const neck = this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Neck);
    const anchor = neck ?? head;
    if (!anchor) return null;
    return anchor.getWorldPosition(this.#scratchVec).y;
  }

  #headBounds(): Bounds | null {
    this.#vrm.scene.updateMatrixWorld(true);
    const headNode =
      this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head) ??
      this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Neck);
    if (!headNode) return null;
    const headPos = headNode.getWorldPosition(this.#scratchVec);
    const headX = headPos.x;
    const headY = headPos.y;
    const headZ = headPos.z;
    const avatarHeight = this.#restHeight;
    const floorY = headY - avatarHeight * 0.04;

    let cachedMesh: Mesh | null = null;
    let skinIndex: ReturnType<Mesh["geometry"]["getAttribute"]> | undefined;
    let skinWeight: ReturnType<Mesh["geometry"]["getAttribute"]> | undefined;
    const skinnedHead = this.#worldBox(
      (mesh, vertexIndex) => {
        if (!(mesh instanceof SkinnedMesh) || !mesh.skeleton) return false;
        if (mesh !== cachedMesh) {
          cachedMesh = mesh;
          skinIndex = mesh.geometry.getAttribute("skinIndex");
          skinWeight = mesh.geometry.getAttribute("skinWeight");
        }
        if (!skinIndex || !skinWeight) return false;
        let headWeight = 0;
        let springWeight = 0;
        for (let k = 0; k < 4; k++) {
          const w = skinWeight.getComponent(vertexIndex, k);
          if (!(w > 0)) continue;
          const bone = mesh.skeleton.bones[skinIndex.getComponent(vertexIndex, k)];
          if (!bone) continue;
          if (this.#springBoneSet.has(bone)) springWeight += w;
          else if (this.#headBoneSet.has(bone)) headWeight += w;
        }
        return headWeight >= 0.4 && springWeight < 0.3;
      },
      (worldPos) => worldPos.y >= floorY,
    );

    if (skinnedHead && skinnedHead.max.y > skinnedHead.min.y + 0.02) {
      return this.#projectWorldBox(skinnedHead);
    }

    const r = avatarHeight * 0.11;
    return this.#projectWorldBox({
      min: new Vector3(headX - r, headY - r * 0.3, headZ - r),
      max: new Vector3(headX + r, headY + r * 1.7, headZ + r),
    });
  }

  #run<T>(task: () => T): T {
    try {
      return task();
    } catch (error) {
      throw avatarErrorOf(error, "trap");
    }
  }
}
