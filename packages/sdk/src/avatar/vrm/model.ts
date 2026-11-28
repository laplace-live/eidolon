// A VRM 0.x / 1.0 3D avatar on the shared AvatarModel interface: framed onto the 2048² virtual
// canvas via PerspectiveCamera.setViewOffset so call bustBox, companionBox, pan and zoom behave
// identically to PSD2Live rigs.
import { type VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import {
  type AnimationAction,
  type AnimationClip,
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
  Raycaster,
  Scene,
  SkinnedMesh,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import type { Bounds, View } from "../framing.ts";
import {
  AvatarError,
  type AvatarModel,
  avatarErrorOf,
  type ModelInventory,
  type ModelOutfitLike,
  type ParameterHold,
} from "../model.ts";
import { EXPRESSION_FADE_MS, nextBlinkSeed, rampToward, specAxisSign, VrmIdle } from "./idle.ts";
import { VRM_CANVAS } from "./inspect.ts";
import {
  disposeVrmScene,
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

/** Minimal surface a test can substitute for WebGLRenderer in headless Node suites. */
export interface VrmSurface {
  render(
    pixelRatio: number,
    size: { readonly width: number; readonly height: number },
    camera: { readonly projectionMatrix: { readonly elements: ArrayLike<number> } },
  ): void;
  alphaAt(
    px: number,
    py: number,
    size: { readonly width: number; readonly height: number },
  ): number;
  dispose(): void;
}

export interface LoadVrmModelOptions {
  /** Seeds her blink timing; a fresh seed per model unless given. */
  readonly seed?: number;
  readonly surface?: VrmSurface;
}

class WebglVrmSurface implements VrmSurface {
  readonly #renderer: WebGLRenderer;
  readonly #scene: Scene;
  readonly #camera: PerspectiveCamera;
  readonly #pixel = new Uint8Array(4);
  #width = 0;
  #height = 0;

  constructor(canvas: HTMLCanvasElement, scene: Scene, camera: PerspectiveCamera) {
    const context = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
    });
    if (!context) throw new AvatarError("webgl", "WebGL2 is not available");
    this.#renderer = new WebGLRenderer({
      canvas,
      context,
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
    });
    this.#renderer.outputColorSpace = SRGBColorSpace;
    this.#renderer.toneMapping = NoToneMapping;
    this.#renderer.setClearColor(0x000000, 0);
    this.#scene = scene;
    this.#camera = camera;
  }

  render(pixelRatio: number, size: { readonly width: number; readonly height: number }): void {
    const width = Math.max(1, Math.round(size.width * pixelRatio));
    const height = Math.max(1, Math.round(size.height * pixelRatio));
    if (width !== this.#width || height !== this.#height) {
      this.#width = width;
      this.#height = height;
      this.#renderer.setSize(width, height, false);
    }
    this.#renderer.render(this.#scene, this.#camera);
  }

  alphaAt(
    px: number,
    py: number,
    size: { readonly width: number; readonly height: number },
  ): number {
    if (
      this.#width <= 0 ||
      this.#height <= 0 ||
      px < 0 ||
      py < 0 ||
      px >= size.width ||
      py >= size.height
    ) {
      return 0;
    }
    const gl = this.#renderer.getContext();
    const x = Math.min(this.#width - 1, Math.max(0, Math.floor((px / size.width) * this.#width)));
    const y = Math.min(
      this.#height - 1,
      Math.max(0, Math.floor(((size.height - py) / size.height) * this.#height)),
    );
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.#pixel);
    return (this.#pixel[3] ?? 0) / 255;
  }

  dispose(): void {
    this.#renderer.dispose();
  }
}

interface LayerAction {
  readonly action: AnimationAction;
  left: number | null;
}

interface ExpressionRamp {
  target: number;
  current: number;
}

let createVrmModel: (
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  surface: VrmSurface,
  loaded: LoadedVrmScene,
  seed: number,
) => VrmModel;

/** Loads a `.vrm` model to draw on `canvas`. */
export async function loadVrmModel(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  o: LoadVrmModelOptions = {},
): Promise<VrmModel> {
  const loaded = await loadVrmScene(bytes);
  let surface: VrmSurface | null = null;
  try {
    const scene = new Scene();
    // MToon divides directional diffuse by PI (BRDF_Lambert), so intensity PI restores unit lit albedo.
    const keyLight = new DirectionalLight(0xffffff, Math.PI);
    keyLight.position.set(1, 1, 1).normalize();
    scene.add(keyLight);
    scene.add(loaded.vrm.scene);

    const camera = new PerspectiveCamera(VRM_FOV_DEG, 1, 0.05, 100);
    surface = o.surface ?? new WebglVrmSurface(canvas, scene, camera);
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
  readonly #canvas: HTMLCanvasElement;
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
  readonly #mixer: AnimationMixer;
  readonly #clips = new Map<string, AnimationClip>();
  readonly #layers = new Map<0 | 1 | 2, LayerAction>();
  readonly #ramps = new Map<string, ExpressionRamp>();
  readonly #knownExpressions: ReadonlySet<string>;
  readonly #parameterRanges: ReadonlyMap<string, { readonly min: number; readonly max: number }>;
  readonly #aaName: string | null;
  readonly #jawMorphName: string | null;
  readonly #raycaster = new Raycaster();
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
    canvas: HTMLCanvasElement,
    camera: PerspectiveCamera,
    surface: VrmSurface,
    loaded: LoadedVrmScene,
    seed: number,
  ) {
    this.#canvas = canvas;
    this.#camera = camera;
    this.#surface = surface;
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
    const byLower = new Map(Object.keys(exprMap).map((k) => [k.toLowerCase(), k]));
    this.#aaName = byLower.get("aa") ?? null;
    this.#jawMorphName = byLower.get("jawopen") ?? null;

    if (this.#vrm.lookAt) this.#vrm.lookAt.autoUpdate = false;

    const springBones = new Set<Object3D>();
    for (const joint of this.#vrm.springBoneManager?.joints ?? []) {
      springBones.add(joint.bone);
    }
    this.#springBoneSet = springBones;

    const headBones = new Set<Object3D>();
    for (const name of [
      VRMHumanBoneName.Head,
      VRMHumanBoneName.LeftEye,
      VRMHumanBoneName.RightEye,
      VRMHumanBoneName.Jaw,
    ]) {
      const raw = this.#vrm.humanoid.getRawBoneNode(name);
      if (raw) headBones.add(raw);
    }
    this.#headBoneSet = headBones;

    this.#idle = new VrmIdle(this.#vrm, seed);
    this.#vrm.humanoid.update();
    worldSpaceSpringBones(this.#vrm);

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
      const prev = this.#layers.get(layer);
      if (clip === null) {
        if (prev) {
          prev.action.stop();
          this.#layers.delete(layer);
        }
        return;
      }
      const anim = this.#clips.get(clip);
      if (!anim) return;
      if (prev) prev.action.stop();
      const loop = o.loop ?? false;
      const action = this.#mixer.clipAction(anim);
      action.reset();
      action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1);
      action.clampWhenFinished = false;
      action.play();
      const authored = this.inventory.clips.find(({ id }) => id === clip);
      const left = !loop && authored !== undefined ? authored.duration : null;
      this.#layers.set(layer, { action, left });
    });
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
    if (role === "LipSync" && this.inventory.lipSync) {
      return this.#aaName !== null ? [this.#aaName] : [];
    }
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
      const ew = Math.max(1, this.#canvas.clientWidth || 1);
      const eh = Math.max(1, this.#canvas.clientHeight || 1);
      const fit = Math.min(ew / VRM_CANVAS.width, eh / VRM_CANVAS.height);
      const scale = fit * (view.zoom > 0 ? view.zoom : 1);
      this.#camera.aspect = 1;
      this.#camera.setViewOffset(
        VRM_CANVAS.width,
        VRM_CANVAS.height,
        VRM_CANVAS.width / 2 - (ew / 2 + view.x) / scale,
        VRM_CANVAS.height / 2 - (eh / 2 + view.y) / scale,
        ew / scale,
        eh / scale,
      );
      this.#surface.render(pixelRatio, { width: ew, height: eh }, this.#camera);
    });
  }

  hitTest(clientX: number, clientY: number): string | null {
    if (this.#disposed) return null;
    return this.#run(() => {
      const rect = this.#canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return null;
      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
      if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) return null;
      this.#vrm.scene.updateMatrixWorld(true);
      this.#raycaster.setFromCamera(new Vector2(ndcX, ndcY), this.#camera);
      const hits = this.#raycaster.intersectObject(this.#vrm.scene, true);
      const hit = hits.find((entry) => this.#isHitVisible(entry));
      if (!hit) return null;
      const neckY = this.#neckSplitY();
      if (neckY !== null && hit.point.y >= neckY) return "HitAreaHead";
      return "HitAreaBody";
    });
  }

  #isHitVisible(entry: Intersection): boolean {
    // Raycaster.intersectObject recurses into children even when an ancestor Group is hidden.
    let curr: Object3D | null = entry.object;
    while (curr !== null) {
      if (!curr.visible) return false;
      if (curr === this.#vrm.scene) break;
      curr = curr.parent;
    }
    if (entry.object instanceof Mesh) {
      const material = Array.isArray(entry.object.material)
        ? entry.object.material[entry.face?.materialIndex ?? 0]
        : entry.object.material;
      if (material?.transparent && material.opacity <= 0.01) return false;
    }
    return true;
  }

  alphaAt(clientX: number, clientY: number): number {
    if (this.#disposed) return 0;
    return this.#run(() => {
      const rect = this.#canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return 0;
      return this.#surface.alphaAt(clientX - rect.left, clientY - rect.top, {
        width: rect.width,
        height: rect.height,
      });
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
    const next = new Map<string, readonly [number, number]>();
    for (const { id, value } of this.#worn?.parameters ?? []) {
      const range = this.#parameterRanges.get(id);
      if (range) next.set(id, [MathUtils.clamp(value, range.min, range.max), 1]);
    }
    for (const { id, value, weight } of this.#holds) {
      const range = this.#parameterRanges.get(id);
      const w2 = Math.min(weight, 1);
      if (!range || !(w2 > 0)) continue;
      const clamped = MathUtils.clamp(value, range.min, range.max);
      const below = next.get(id);
      if (below === undefined) {
        next.set(id, [clamped, w2]);
        continue;
      }
      const [a, w1] = below;
      const w = 1 - (1 - w1) * (1 - w2);
      next.set(id, [(a * w1 * (1 - w2) + clamped * w2) / w, w]);
    }
    this.#overrides = next;
  }

  #overrideOf(base: number, id: string): number {
    const entry = this.#overrides.get(id);
    if (!entry) return base;
    const [value, weight] = entry;
    return base + (value - base) * weight;
  }

  #stepFrame(dt: number, stepSprings: boolean): void {
    const bodyDriven = this.#layers.size > 0;
    if (bodyDriven) {
      this.#mixer.update(dt);
      for (const [layer, active] of this.#layers) {
        if (active.left !== null) {
          active.left -= dt;
          if (active.left <= 0 || !active.action.isRunning()) {
            active.action.stop();
            this.#layers.delete(layer);
          }
        }
      }
    }

    const { blink, chestX } = this.#idle.step(dt * 1000, this.#sway);
    const humanoid = this.#vrm.humanoid;
    const head = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Head);
    const chest = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Chest);
    const spine = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Spine);
    const cs = chest ? CHEST_SHARE : 0;
    const ss = spine ? SPINE_SHARE : 0;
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

    if (head) {
      head.rotation.set(pitchRad * headPitchShare, yawRad * headYawShare, rollRad * headPitchShare);
    }
    if (chest) {
      chest.rotation.x = (bodyDriven ? chest.rotation.x : 0) + chestX + pitchRad * cs * TORSO_TILT;
      chest.rotation.y = (bodyDriven ? chest.rotation.y : 0) + yawRad * cs;
      chest.rotation.z = (bodyDriven ? chest.rotation.z : 0) + rollRad * cs * TORSO_TILT;
    }
    if (spine) {
      spine.rotation.x = (bodyDriven ? spine.rotation.x : 0) + pitchRad * ss * TORSO_TILT;
      spine.rotation.y = (bodyDriven ? spine.rotation.y : 0) + yawRad * ss;
      spine.rotation.z = (bodyDriven ? spine.rotation.z : 0) + rollRad * ss * TORSO_TILT;
    }

    const jaw = humanoid.getNormalizedBoneNode(VRMHumanBoneName.Jaw);
    if (jaw && this.#aaName === null && this.#jawMorphName === null) {
      jaw.rotation.set(this.#axisSign * this.#mouthLevel * JAW_OPEN_RAD, 0, 0);
    }

    const em = this.#vrm.expressionManager;
    if (em) {
      em.resetValues();
      em.setValue("blink", this.#overrideOf(blink, "blink"));
      em.setValue("blinkLeft", this.#overrideOf(0, "blinkLeft"));
      em.setValue("blinkRight", this.#overrideOf(0, "blinkRight"));
      for (const { id } of this.inventory.expressions) {
        const ramp = this.#ramps.get(id)?.current ?? 0;
        let weight = this.#overrideOf(ramp, id);
        if (weight > 0 && this.#mouthLevel > 0 && this.#mouthOverrides.has(id)) {
          weight *= 1 - 0.5 * this.#mouthLevel;
        }
        em.setValue(id, MathUtils.clamp(weight, 0, 1));
      }
      if (this.#aaName !== null) {
        em.setValue(this.#aaName, this.#mouthLevel);
      } else if (this.#jawMorphName !== null) {
        em.setValue(this.#jawMorphName, this.#mouthLevel);
      }
    }

    if (this.#vrm.lookAt) {
      this.#vrm.lookAt.yaw = this.#lookX * GAZE_EYE_DEG * this.#lookStrength;
      // three-vrm's applyYawPitch treats positive pitch as looking down.
      this.#vrm.lookAt.pitch = -this.#lookY * GAZE_EYE_DEG * this.#lookStrength;
    }

    humanoid.update();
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
    return anchor.getWorldPosition(new Vector3()).y;
  }

  #headBounds(): Bounds | null {
    this.#vrm.scene.updateMatrixWorld(true);
    const headNode =
      this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Head) ??
      this.#vrm.humanoid.getRawBoneNode(VRMHumanBoneName.Neck);
    if (!headNode) return null;
    const headPos = headNode.getWorldPosition(new Vector3());
    const full = this.#worldBox();
    const avatarHeight = full ? Math.max(0.1, full.max.y - full.min.y) : 1.6;
    const floorY = headPos.y - avatarHeight * 0.04;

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
      min: new Vector3(headPos.x - r, headPos.y - r * 0.3, headPos.z - r),
      max: new Vector3(headPos.x + r, headPos.y + r * 1.7, headPos.z + r),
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
