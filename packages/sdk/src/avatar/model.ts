// What the stage asks of any kind of model, and how a model's setup (mood → expressions and
// parameters, gesture → clip) resolves against what its file holds: the owner's choices first, then
// the standard names PSD2Live gives a generated rig.
import type { Bounds, View } from "./framing.ts";
import { MOOD_TAGS, type MoodTag } from "./moods.ts";
import { type MotionPools, motionPools } from "./pools.ts";

/** Every character model format the stage loads. */
export const CHARACTER_MODEL_KINDS = ["psd2live", "vrm"] as const;

export type CharacterModelKind = (typeof CHARACTER_MODEL_KINDS)[number];

const P2LRT_MAGIC = [0x50, 0x32, 0x4c, 0x52, 0x54, 0, 0, 0] as const;

export function isPsd2liveHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= P2LRT_MAGIC.length &&
    P2LRT_MAGIC.every((byte, index) => bytes[index] === byte)
  );
}

/** What a model does on its own clips: idles, talks while she speaks, and nods or shakes her head. */
export const GESTURES = ["idle", "talk", "nod", "shake"] as const;

export type Gesture = (typeof GESTURES)[number];

/** The clip a gesture plays unless the owner picks one: matched by group, then name, then id. */
const GESTURE_CLIPS: Readonly<Record<Gesture, string>> = {
  idle: "Idle",
  talk: "Talk",
  nod: "Nod",
  shake: "Shake",
};

export interface ModelClip {
  readonly id: string;
  readonly name: string;
  readonly group: string;
  /** Seconds. */
  readonly duration: number;
  readonly looping: boolean;
}

export interface ModelNamed {
  readonly id: string;
  readonly name: string;
}

export interface ModelParameter {
  readonly id: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
}

/** What the runtime read from a model's file. */
export interface ModelInventory {
  /** The version of the runtime that read it. */
  readonly runtime: string;
  /** What made the file, e.g. "psd2live 3.8.4"; null when it doesn't say. */
  readonly generator: string | null;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly clips: readonly ModelClip[];
  readonly expressions: readonly ModelNamed[];
  readonly hitAreas: readonly ModelNamed[];
  readonly parameters: readonly ModelParameter[];
  readonly parts: readonly ModelNamed[];
  /** How many parts each pose group switches between. */
  readonly poseGroups: readonly number[];
  /** Whether a parameter has the LipSync role, which her mouth moves. */
  readonly lipSync: boolean;
  readonly textures: number;
}

/** A parameter held at a value, as an outfit or a mood holds it. */
export interface ParameterSetting {
  readonly id: string;
  readonly value: number;
}

/** A parameter moved from what the layers below give it toward a value, by a weight 0..1. */
export interface ParameterHold extends ParameterSetting {
  readonly weight: number;
}

/** An outfit: pose entries shown, parameters held at a value, and parts hidden. */
export interface ModelOutfit {
  readonly id: string;
  readonly name: string;
  readonly poses: readonly { readonly group: number; readonly entry: number }[];
  readonly parameters: readonly ParameterSetting[];
  readonly hiddenParts: readonly string[];
}

export type ModelOutfitLike = Pick<ModelOutfit, "poses" | "parameters" | "hiddenParts">;

export type CanvasSurface = HTMLCanvasElement | OffscreenCanvas;

/** A VRM Animation (.vrma) file a VRM model plays as the clip `motion:<id>`. */
export interface AvatarMotion {
  readonly id: string;
  readonly bytes: Uint8Array;
}

export const motionClip = (id: string): string => `motion:${id}`;

export interface PlayOptions {
  readonly loop?: boolean;
  readonly priority?: number;
  /**
   * Seconds a motion blends in over what the layer played, which blends out as long; a null clip
   * blends the layer's motion out as long. Clips other than motions start and stop at once.
   */
  readonly fade?: number;
  /** Plays a motion mirrored, left for right. */
  readonly mirror?: boolean;
  /** Plays a motion seated: its hips lowered until their lowest rests on her seat, at her feet' floor. */
  readonly seat?: boolean;
  /**
   * Plays a motion she stands in: while it shows, her lowest foot is kept from going below where
   * her feet rest, her body raised as far as the motion would sink it and never lowered, so a hop
   * still leaves the floor. Each layer's plays cover those below as they fade in.
   */
  readonly plant?: boolean;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** The size `setViewport` keeps; null (the canvas's own box) for a non-finite or negative one. */
export function viewportOf(width: number, height: number): ViewportSize | null {
  return Number.isFinite(width) && Number.isFinite(height) && width >= 0 && height >= 0
    ? { width, height }
    : null;
}

/** A model the stage draws. Every method may throw an AvatarError, after which it is unusable. */
export interface AvatarModel {
  readonly kind: CharacterModelKind;
  readonly inventory: ModelInventory;
  /** Shows exactly these expressions; an id the model lacks is ignored, and a list of only those changes nothing. */
  setExpressions(ids: readonly string[]): void;
  /**
   * Plays a clip on a layer over those below it, null stopping the layer; an id the model lacks
   * changes nothing. `loop` replays a clip that ends by itself until the layer plays another;
   * without it, a clip above layer 0 stops as it ends, or after one pass of a clip authored to
   * loop, so the layers below show through again.
   */
  play(clip: string | null, layer: 0 | 1 | 2, o?: PlayOptions): void;
  /**
   * The motions it can play, replacing those it had; one it can't read is left out. Only a VRM
   * model plays motions.
   */
  motions?(list: readonly AvatarMotion[]): void;
  /** How far her mouth is open, 0..1. */
  mouth(level: number): void;
  /** Where she looks, each axis -1..1 (x right, y up). */
  lookAt(x: number, y: number): void;
  /**
   * How far her gaze turns her head, body and eyes (0 not at all, 1 as far as the runtime does),
   * and optionally how strongly breathing sways her (1 unless given).
   */
  lookStrength(strength: number, o?: { readonly sway?: number }): void;
  /**
   * Leans her whole body from her hips over whatever she plays, in radians: `z` turns her on
   * screen, positive counterclockwise, and `x` tips her, positive forward; `flinch` turns her
   * upper body alone from her waist the way `z` does. A VRM model's only.
   */
  lean?(z: number, x: number, flinch: number): void;
  /** Advances her clips and idle behaviors by `seconds`, settling physics at that pose. */
  advance?(seconds: number): void;
  /** The ids of the parameters a role such as AngleX moves; none when the model gives it none. */
  roleParameters(role: string): readonly string[];
  wear(outfit: ModelOutfitLike | null): void;
  /**
   * Holds parameters over her clips, expressions and outfit: each moves from what those give it
   * toward its value by its weight, a later hold over an earlier one, and a parameter left out of
   * the next call is let go.
   */
  hold(holds: readonly ParameterHold[]): void;
  /**
   * A hit area's bounds, or with none every mesh drawn, at the last update; null for nothing. A
   * worker model's are its worker's last snapshot, which a read asks the next frame to refresh.
   */
  bounds(area?: string | null): Bounds | null;
  /** Sets the CSS viewport size the model draws at, overriding the canvas's own layout box while set. */
  setViewport?(width: number, height: number): void;
  update(dt: number): void;
  draw(pixelRatio: number, view: View): void;
  hitTest(clientX: number, clientY: number): string | null | Promise<string | null>;
  /** The drawn alpha, 0..1, at a point of the page, read right after a draw. */
  alphaAt(clientX: number, clientY: number): number | Promise<number>;
  /** Subscribes to asynchronous worker or GPU failures. */
  onTrap?(handler: (error: AvatarError) => void): void;
  dispose(): void;
}

export type AvatarErrorCode = "runtime" | "rig" | "webgl" | "lost" | "trap";

/**
 * Why a model can't be shown: the runtime didn't load (`runtime`), the file isn't a rig it reads
 * (`rig`), WebGL can't draw it (`webgl`), the browser took the GPU context back (`lost`), or the
 * runtime failed while it ran (`trap`).
 */
export class AvatarError extends Error {
  override name = "AvatarError";
  readonly code: AvatarErrorCode;

  constructor(code: AvatarErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

/** `error` as an AvatarError: as it is when it is one, else under `code`. */
export function avatarErrorOf(error: unknown, code: AvatarErrorCode): AvatarError {
  if (error instanceof AvatarError) return error;
  return new AvatarError(code, error instanceof Error ? error.message : String(error), {
    cause: error,
  });
}

/**
 * The owner's choices for a model: mood → expression ids and parameters it holds, gesture → clip
 * id, how far she turns, and the motions each category picks from.
 */
export interface SetupOverrides {
  readonly moods?: Readonly<Record<string, readonly string[]>>;
  readonly moodParameters?: Readonly<Record<string, readonly ParameterSetting[]>>;
  readonly gestures?: Readonly<Record<string, string>>;
  /** How far her gaze turns her, 0..1; 1 unless given. */
  readonly look?: number;
  /** Category → the motions it picks from at random; a VRM model's only. */
  readonly motions?: Readonly<Record<string, readonly string[]>>;
}

/**
 * A model's setup against its file: the expressions each mood shows and the parameters it holds,
 * the clip each gesture plays, and how far her gaze turns her.
 */
export interface ResolvedSetup {
  readonly moods: Readonly<Record<MoodTag, readonly string[]>>;
  readonly moodParameters: Readonly<Record<MoodTag, readonly ParameterSetting[]>>;
  readonly gestures: Readonly<Record<Gesture, string | null>>;
  /** 0..1 of the runtime's turn. */
  readonly look: number;
  /** Each category's motion ids, which the stage plays once it has the motions. */
  readonly motions: MotionPools;
}

const MAX_EXPRESSIONS = 2;
const MAX_MOOD_PARAMETERS = 8;

/**
 * Default expression candidates per mood slot: PSD2Live's generated ids come first in every slot,
 * followed by VRM 1.0 / 0.x presets and common VRoid / Blender custom names when those are absent.
 */
const DEFAULT_MOOD_CANDIDATES: Readonly<Record<MoodTag, readonly (readonly string[])[]>> = {
  happy: [["smile", "happy"]],
  gentle: [["smile", "relaxed", "happy"]],
  lazy: [["sleepy", "困", "relaxed"]],
  pout: [["angry", "pout", "撅嘴"]],
  wry: [["sad"], ["smile", "relaxed", "happy"]],
  shy: [["shy", "害羞", "脸红"]],
  sad: [["sad"]],
  angry: [["angry"]],
  surprised: [["surprised", "惊"]],
  gloom: [["gloom", "黑脸", "阴沉"]],
  thinking: [],
};

/** The clip a group, name or id names, tried in that order, whatever its case; null for none. */
export function clipFor(clips: readonly ModelClip[], wanted: string): string | null {
  const key = wanted.toLowerCase();
  const clip =
    clips.find((each) => each.group.toLowerCase() === key) ??
    clips.find((each) => each.name.toLowerCase() === key) ??
    clips.find((each) => each.id.toLowerCase() === key);
  return clip?.id ?? null;
}

/**
 * Each mood's expressions, the owner's where they made a choice, else the defaults, kept to those
 * the file has, and the parameters the owner has it hold, kept to the file's within their ranges;
 * each gesture's clip, the owner's where the file has it, else the default it has; and the owner's
 * look, kept within 0..1.
 */
export function resolveSetup(
  inventory: ModelInventory,
  overrides: SetupOverrides = {},
): ResolvedSetup {
  const expressions = new Set(inventory.expressions.map(({ id }) => id));
  const byLower = new Map<string, string>();
  for (const { id } of inventory.expressions) {
    const key = id.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, id);
  }
  const known = (ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => expressions.has(id)).slice(0, MAX_EXPRESSIONS);
  const defaultFor = (tag: MoodTag): string[] => {
    const picked: string[] = [];
    for (const slot of DEFAULT_MOOD_CANDIDATES[tag]) {
      let match: string | undefined;
      for (const candidate of slot) {
        match = expressions.has(candidate) ? candidate : byLower.get(candidate.toLowerCase());
        if (match !== undefined) break;
      }
      if (match !== undefined && !picked.includes(match) && picked.length < MAX_EXPRESSIONS) {
        picked.push(match);
      }
    }
    return picked;
  };
  const ranges = new Map(inventory.parameters.map((parameter) => [parameter.id, parameter]));
  const held = (settings: readonly ParameterSetting[]) => {
    const kept: ParameterSetting[] = [];
    for (const { id, value } of settings) {
      const range = ranges.get(id);
      if (range === undefined || !Number.isFinite(value) || kept.some((each) => each.id === id)) {
        continue;
      }
      kept.push({ id, value: Math.min(range.max, Math.max(range.min, value)) });
    }
    return kept.slice(0, MAX_MOOD_PARAMETERS);
  };
  const moods = {} as Record<MoodTag, readonly string[]>;
  const moodParameters = {} as Record<MoodTag, readonly ParameterSetting[]>;
  for (const tag of MOOD_TAGS) {
    const chosen = overrides.moods !== undefined && Object.hasOwn(overrides.moods, tag);
    moods[tag] = chosen ? known(overrides.moods?.[tag] ?? []) : defaultFor(tag);
    const parameters = overrides.moodParameters;
    moodParameters[tag] = held(
      parameters !== undefined && Object.hasOwn(parameters, tag) ? (parameters[tag] ?? []) : [],
    );
  }
  const clips = new Set(inventory.clips.map(({ id }) => id));
  const gestures = {} as Record<Gesture, string | null>;
  for (const gesture of GESTURES) {
    const chosen =
      overrides.gestures !== undefined && Object.hasOwn(overrides.gestures, gesture)
        ? overrides.gestures[gesture]
        : undefined;
    gestures[gesture] =
      chosen !== undefined && clips.has(chosen)
        ? chosen
        : clipFor(inventory.clips, GESTURE_CLIPS[gesture]);
  }
  const { look } = overrides;
  return {
    moods,
    moodParameters,
    gestures,
    look: look !== undefined && Number.isFinite(look) ? Math.min(Math.max(look, 0), 1) : 1,
    motions: motionPools(overrides.motions),
  };
}

/** The expressions a set of moods shows: each one's in order, without repeats, at most two. */
export function moodExpressions(setup: ResolvedSetup, tags: readonly MoodTag[]): string[] {
  const ids: string[] = [];
  for (const tag of tags) {
    for (const id of setup.moods[tag]) {
      if (ids.length < MAX_EXPRESSIONS && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** The parameters a set of moods holds: each one's in order, a parameter at its first mood's value. */
export function moodSettings(setup: ResolvedSetup, tags: readonly MoodTag[]): ParameterSetting[] {
  const settings: ParameterSetting[] = [];
  for (const tag of tags) {
    for (const setting of setup.moodParameters[tag]) {
      if (!settings.some(({ id }) => id === setting.id)) settings.push(setting);
    }
  }
  return settings;
}
