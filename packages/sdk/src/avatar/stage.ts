// A canvas her model lives on: the frame loop, which pauses while nobody can see her, and the
// direction, mouth, gaze, outfit and motions applied to the model each frame. A model that fails is
// disposed and reported once, so the page can show her picture instead.
import type { Direction } from "./direct.ts";
import { type Box, viewFor } from "./framing.ts";
import { HEAD_GESTURES, type HeadGesture, headGestureHolds, MoodHolds } from "./holds.ts";
import {
  AvatarError,
  type AvatarModel,
  type AvatarMotion,
  avatarErrorOf,
  type ModelOutfitLike,
  moodExpressions,
  moodSettings,
  motionClip,
  type ParameterHold,
  type PlayOptions,
  type ResolvedSetup,
  type ViewportSize,
} from "./model.ts";
import type { MoodTag } from "./moods.ts";
import { type AvatarStageMotion, AWAY } from "./motions.ts";
import type { MouthSource } from "./mouth.ts";
import {
  type GestureName,
  isReaction,
  type MotionCategory,
  REACTION_FALLBACKS,
  ShuffleBag,
  STANCE_FADES,
  type Stance,
} from "./pools.ts";
import { terminateCanvasWorker } from "./worker-client.ts";

/** Animation frames, which tests replace with a clock of their own. */
export interface FrameClock {
  /** Calls `frame` once, at the next frame, with a time in milliseconds. */
  request(frame: (now: number) => void): unknown;
  cancel(handle: unknown): void;
}

export interface AvatarStageOptions extends AvatarStageMotion {
  /** The most device pixels drawn per CSS pixel; 2 unless given. */
  readonly maxPixelRatio?: number;
  /** Frames a second at most; 0 (the default) draws every animation frame. */
  readonly fps?: number;
  /**
   * Plays no clip, idle included, and no nod or shake of its own, and leaves out the eyes' saccades;
   * her face and mouth still move.
   */
  readonly reducedMotion?: boolean;
  /** Called once a model fails, after the stage disposed it. */
  readonly onError?: (error: AvatarError) => void;
  readonly clock?: FrameClock;
}

const ANIMATION_FRAMES: FrameClock = {
  request: (frame) => requestAnimationFrame(frame),
  cancel: (handle) => cancelAnimationFrame(handle as number),
};

/** The longest step a frame advances her by, so a stalled tab resumes without a jump. */
const MAX_DT = 0.1;
/** Slack for an fps cap, since animation frames land a little early or late. */
const FPS_SLACK_MS = 2;
const MIN_PACE = 0.25;
const MAX_PACE = 4;
const IDLE = 0;
const TALK = 1;
const GESTURE = 2;
/** Seconds a motion blends over the one before it, unless it is a stance's or an idle's. */
const MOTION_FADE = 0.25;
/** Seconds between her idle motions, and how long one takes to blend into the next. */
const IDLE_SWITCH_MIN_S = 10;
const IDLE_SWITCH_MAX_S = 16;
const IDLE_FADE_MIN_S = 2;
const IDLE_FADE_MAX_S = 3;
/**
 * Her lean from her hips (`swing`) and a poke's flinch of her upper body from her waist (`poke`)
 * are damped springs: each swings past its mark a little and settles in about a second.
 */
const LEAN_HZ = 2.2;
const LEAN_DAMPING = 0.3;
/** Radians of lean per DIP a second her window moves, side to side and fore and aft; the most. */
const LEAN_PER_SPEED = 0.0002;
const LEAN_MAX = 0.21;
const PITCH_PER_SPEED = 0.0001;
const PITCH_MAX = 0.1;
/**
 * How fast, in radians a second, a poke at her edge starts her flinching. Her upper body turns
 * alone: a turn from her hips would swing her legs toward the finger and slide her feet.
 */
const POKE_SPIN = 1.6;
/** Below this, in radians and radians a second, her lean has settled. */
const LEAN_REST = 1e-4;
/** How far idle eyes wander from the viewer, and how long they rest between moves. */
const SACCADE = 0.15;
const SACCADE_MIN_MS = 2000;
const SACCADE_MAX_MS = 5000;

const NEUTRAL: Direction = {
  persona: null,
  mood: [],
  pulse: null,
  speaking: false,
  listening: false,
  thinking: false,
  looking: "idle",
  gesture: null,
};

const between = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

function clamp(value: number, limit: number): number {
  return Math.min(Math.max(value, -limit), limit);
}

function sameHolds(a: readonly ParameterHold[], b: readonly ParameterHold[]): boolean {
  return (
    a.length === b.length &&
    a.every((hold, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        hold.id === other.id &&
        hold.value === other.value &&
        hold.weight === other.weight
      );
    })
  );
}

/** What was applied to the model, so a frame applies only what changed. */
interface Applied {
  /** The model's own clip the stage plays on the idle layer; null for none. */
  idle: string | null;
  /** What a pool plays on the idle layer, by category and pool; empty to play anew; null for none. */
  base: string | null;
  expressions: string | null;
  /** The model's own clip the stage plays on the talk layer; null for none. */
  talk: string | null;
  /** What a pool plays on the talk layer, by category and pool; empty to play anew; null for none. */
  speech: string | null;
  outfit: boolean;
  /** How far her gaze turns her; null until a setup's is applied. */
  look: number | null;
}

const NOTHING_APPLIED: Applied = {
  idle: null,
  base: null,
  expressions: null,
  talk: null,
  speech: null,
  outfit: false,
  look: null,
};

export class AvatarStage {
  readonly #canvas: HTMLCanvasElement;
  readonly #maxPixelRatio: number;
  readonly #fps: number;
  readonly #reducedMotion: boolean;
  readonly #pace: number;
  readonly #offset: number;
  readonly #sway: number;
  readonly #away: readonly [number, number];
  readonly #reaction: number;
  readonly #onError: ((error: AvatarError) => void) | undefined;
  readonly #clock: FrameClock;
  #model: AvatarModel | null = null;
  #setup: ResolvedSetup | null = null;
  #box: Box | null = null;
  #direction: Direction = NEUTRAL;
  #applied: Applied = { ...NOTHING_APPLIED };
  #moods = new MoodHolds();
  /** A model was shown anew since the last frame: its starting offset is applied once. */
  #fresh = false;
  /** A setup was shown since the last frame: its moods' parameters take their values at once. */
  #settle = true;
  /** What the model was last told to hold. */
  #held: readonly ParameterHold[] = [];
  #gestureSeq: number | null = null;
  /** A non-speaking direction gesture waiting out `#reaction`. */
  #delayed: { readonly name: GestureName; readonly at: number } | null = null;
  /** A gesture a page asked for, and a motion it previews, made at the next frame. */
  #asked: GestureName | null = null;
  #askedMotion: { readonly id: string; readonly seat: boolean } | null = null;
  /** The motions a VRM model's pools play, and whether the model shown has been given them. */
  #motionList: readonly AvatarMotion[] = [];
  #motionIds: ReadonlySet<string> = new Set();
  #motionsSent = false;
  /** The stance a page asked for, and the one a pool plays on the idle layer now. */
  #stance: { readonly name: Stance; readonly mirror: boolean } | null = null;
  #stanceShown: Stance | null = null;
  /** Each category's bag, and the pool it was made for, joined. */
  #bags = new Map<MotionCategory, { readonly key: string; readonly bag: ShuffleBag }>();
  /** When her idle motion gives way to the next, on `#time`. */
  #idleSwitchAt = 0;
  /** The moods shown last frame, so a mood that comes plays its motion once. */
  #moodsShown: readonly MoodTag[] = [];
  /** Her window's velocity while dragged, DIP a second, which her lean leans against. */
  #swing: readonly [number, number] = [0, 0];
  /** Her lean, side to side (z) and fore and aft (x), her flinch (f), and how fast each changes. */
  #lean = { z: 0, x: 0, f: 0, vz: 0, vx: 0, vf: 0 };
  /** The lean and flinch her model was last given. */
  #leanSent: readonly [number, number, number] = [0, 0, 0];
  /** Seconds of frames applied, scaled by `#pace`, so a pause holds it as it holds the clips. */
  #time = 0;
  /** A nod or a shake the stage plays through her head's parameters, from a `#time`. */
  #motion: { readonly name: HeadGesture; readonly at: number } | null = null;
  /** The model's role parameters, as asked for. */
  #roles = new Map<string, readonly string[]>();
  #mouth: MouthSource | null = null;
  #gaze: "direction" | "pointer" | readonly [number, number] = "direction";
  #pointer: readonly [number, number] | null = null;
  #saccade: { readonly x: number; readonly y: number; readonly until: number } | null = null;
  #outfit: ModelOutfitLike | null = null;
  #reads: { readonly x: number; readonly y: number; readonly done: (alpha: number) => void }[] = [];
  #handle: unknown = null;
  #last: number | null = null;
  #paused = false;
  #hidden = false;
  #offscreen = false;
  #disposed = false;
  #viewport: ViewportSize | null = null;
  #observedClient: ViewportSize | null = null;
  readonly #observer: IntersectionObserver | null = null;
  readonly #resizeObserver: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement, o: AvatarStageOptions = {}) {
    this.#canvas = canvas;
    this.#maxPixelRatio = o.maxPixelRatio ?? 2;
    this.#fps = o.fps ?? 0;
    this.#reducedMotion = o.reducedMotion ?? false;
    this.#pace =
      o.pace !== undefined && Number.isFinite(o.pace) && o.pace > 0
        ? Math.min(Math.max(o.pace, MIN_PACE), MAX_PACE)
        : 1;
    this.#offset =
      o.offset !== undefined && Number.isFinite(o.offset) && o.offset > 0 ? o.offset : 0;
    this.#sway = o.sway !== undefined && Number.isFinite(o.sway) && o.sway >= 0 ? o.sway : 1;
    this.#away =
      o.away !== undefined && Number.isFinite(o.away[0]) && Number.isFinite(o.away[1])
        ? [clamp(o.away[0], 1), clamp(o.away[1], 1)]
        : AWAY;
    this.#reaction =
      o.reaction !== undefined && Number.isFinite(o.reaction) && o.reaction > 0 ? o.reaction : 0;
    this.#onError = o.onError;
    this.#clock = o.clock ?? ANIMATION_FRAMES;
    canvas.addEventListener("webglcontextlost", this.#onContextLost);
    if (typeof document !== "undefined") {
      this.#hidden = document.hidden;
      document.addEventListener("visibilitychange", this.#onVisibility);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.#observer = new IntersectionObserver((entries) => {
        const entry = entries.at(-1);
        if (entry === undefined) return;
        this.#offscreen = !entry.isIntersecting;
        this.#reschedule();
      });
      this.#observer.observe(canvas);
    }
    if (typeof ResizeObserver !== "undefined") {
      this.#resizeObserver = new ResizeObserver((entries) => {
        const entry = entries.at(-1);
        if (entry === undefined) return;
        const { width, height } = entry.contentRect;
        this.#viewport = width > 0 && height > 0 ? { width, height } : null;
        this.#observedClient = {
          width: this.#canvas.clientWidth,
          height: this.#canvas.clientHeight,
        };
        this.#model?.setViewport?.(width, height);
      });
      this.#resizeObserver.observe(canvas);
    }
  }

  /** The model shown, for controls that drive it directly. */
  get model(): AvatarModel | null {
    return this.#model;
  }

  /** The stance a pool holds her in now; null while none does, a stance with no motion included. */
  get shownStance(): Stance | null {
    return this.#stanceShown;
  }

  /**
   * Shows `model`, disposing the one shown before. Shown again, the same model takes `setup` in
   * place, and a clip it plays goes on unless `setup` changed it.
   */
  show(model: AvatarModel, setup: ResolvedSetup): void {
    if (this.#disposed) {
      model.dispose();
      return;
    }
    const same = this.#model === model;
    if (!same) {
      this.#drop();
      this.#last = null;
      this.#moods = new MoodHolds();
      this.#held = [];
      this.#delayed = null;
      this.#motion = null;
      this.#roles = new Map();
      this.#fresh = true;
      this.#motionsSent = false;
      this.#stanceShown = null;
      this.#lean = { z: 0, x: 0, f: 0, vz: 0, vx: 0, vf: 0 };
      this.#leanSent = [0, 0, 0];
    }
    this.#model = model;
    this.#setup = setup;
    this.#settle = true;
    const was = this.#applied;
    this.#applied = {
      ...NOTHING_APPLIED,
      idle: same ? was.idle : null,
      base: same ? was.base : null,
      talk: same ? was.talk : null,
      speech: same ? was.speech : null,
      outfit: was.outfit && same,
    };
    if (!same) {
      if (this.#viewport !== null) {
        model.setViewport?.(this.#viewport.width, this.#viewport.height);
      } else if (this.#observedClient !== null) {
        model.setViewport?.(0, 0);
      }
      model.onTrap?.((error) => this.#fail(model, error));
    }
    this.#reschedule();
  }

  /** Frames `box`, a region of the rig's canvas, filling the canvas element whatever its size. */
  frame(box: Box): void {
    this.#box = box;
  }

  /** The direction to follow from the next frame; the latest wins. */
  direct(direction: Direction): void {
    this.#direction = direction;
  }

  /** What her mouth follows, read once a frame; null keeps it shut. */
  mouth(source: MouthSource | null): void {
    this.#mouth = source;
  }

  /** Where she looks: as her direction says, at the pointer, or at a fixed point (each axis -1..1, y up). */
  gaze(mode: "direction" | "pointer" | readonly [number, number]): void {
    const following = this.#gaze === "pointer";
    this.#gaze = mode;
    if (typeof window === "undefined" || following === (mode === "pointer")) return;
    if (mode === "pointer") window.addEventListener("pointermove", this.#onPointer);
    else window.removeEventListener("pointermove", this.#onPointer);
  }

  wear(outfit: ModelOutfitLike | null): void {
    this.#outfit = outfit;
    this.#applied.outfit = false;
  }

  /**
   * Makes a gesture at the next frame, outside her direction and under reduced motion too: a motion
   * from its pool, else its clip once over her idle and talking, or for a nod or a head shake with
   * no clip, a turn of her head. A reaction with no motion falls back to its nod or shake, if any.
   */
  gesture(name: GestureName): void {
    this.#asked = name;
  }

  /**
   * Plays motion `id` once over what she does at the next frame, as a gesture would: a preview; with
   * `seat`, seated as her sit stance plays it.
   */
  playMotion(id: string, o: { readonly seat?: boolean } = {}): void {
    this.#askedMotion = { id, seat: o.seat ?? false };
  }

  /**
   * The motions her pools play, a VRM model's only, from the next frame; the latest list wins, and
   * the same ids with the same bytes again change nothing. Under reduced motion none plays.
   */
  motions(list: readonly AvatarMotion[]): void {
    const last = this.#motionList;
    if (
      list.length === last.length &&
      list.every(({ id, bytes }, i) => id === last[i]?.id && bytes === last[i]?.bytes)
    ) {
      return;
    }
    this.#motionList = list;
    this.#motionIds = new Set(list.map(({ id }) => id));
    this.#motionsSent = false;
  }

  /**
   * Holds her in a stance from the next frame, one of its pool's motions on her idle layer, until
   * another or null: a reaction still moving her body stops as it comes, and while it holds her
   * her reactions show on her face alone. A stance with no motion leaves her as she was.
   */
  stance(name: Stance | null, o: { readonly mirror?: boolean } = {}): void {
    this.#stance = name === null ? null : { name, mirror: o.mirror ?? false };
  }

  /**
   * Her window's velocity while she is dragged, in DIP a second: her body leans from her hips
   * against it, on a spring; (0, 0) lets her settle. A VRM model's only, not under reduced motion.
   */
  swing(vx: number, vy: number): void {
    this.#swing = [Number.isFinite(vx) ? vx : 0, Number.isFinite(vy) ? vy : 0];
  }

  /**
   * A poke at `x` across her, -1 her left on screen to 1 her right: her upper body flinches away
   * from it from her waist. A VRM model's only, not under reduced motion.
   */
  poke(x: number): void {
    if (!Number.isFinite(x)) return;
    this.#lean.vf += POKE_SPIN * clamp(x, 1);
  }

  /** Hits a model area under a point of the page, resolving asynchronously for worker models. */
  async hitTest(clientX: number, clientY: number): Promise<string | null> {
    if (this.#disposed || this.#model === null) return null;
    const model = this.#model;
    try {
      this.#syncViewport(model);
      const area = await model.hitTest(clientX, clientY);
      return this.#model === model && !this.#disposed ? area : null;
    } catch (error) {
      this.#fail(model, error);
      return null;
    }
  }

  /** The drawn alpha, 0..1, under a point of the page after the next draw; 0 without a model. */
  alphaAt(clientX: number, clientY: number): Promise<number> {
    if (this.#disposed || this.#model === null) return Promise.resolve(0);
    return new Promise((done) => {
      this.#reads.push({ x: clientX, y: clientY, done });
      this.#reschedule();
    });
  }

  pause(): void {
    this.#paused = true;
    this.#reschedule();
  }

  resume(): void {
    this.#paused = false;
    this.#reschedule();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#reschedule();
    this.#canvas.removeEventListener("webglcontextlost", this.#onContextLost);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.#onVisibility);
    }
    this.#observer?.disconnect();
    this.#resizeObserver?.disconnect();
    this.gaze("direction");
    this.#drop();
    terminateCanvasWorker(this.#canvas);
  }

  readonly #onVisibility = (): void => {
    this.#hidden = document.hidden;
    this.#reschedule();
  };

  readonly #onPointer = (event: PointerEvent): void => {
    this.#pointer = [event.clientX, event.clientY];
  };

  readonly #onContextLost = (): void => {
    const model = this.#model;
    if (model !== null) this.#fail(model, new AvatarError("lost", "The WebGL context was lost"));
  };

  #running(): boolean {
    return (
      this.#model !== null && !this.#paused && !this.#hidden && !this.#offscreen && !this.#disposed
    );
  }

  /** Requests the next frame while the loop should run, and cancels it while it shouldn't. */
  #reschedule(): void {
    if (this.#running()) {
      if (this.#handle === null) this.#handle = this.#clock.request(this.#frame);
      return;
    }
    if (this.#handle !== null) {
      this.#clock.cancel(this.#handle);
      this.#handle = null;
    }
    this.#last = null;
  }

  readonly #frame = (now: number): void => {
    this.#handle = null;
    const model = this.#model;
    if (model === null || !this.#running()) return;
    const last = this.#last;
    if (this.#fps > 0 && last !== null && now - last < 1000 / this.#fps - FPS_SLACK_MS) {
      this.#reschedule();
      return;
    }
    const dt = last === null ? 0 : Math.min(Math.max((now - last) / 1000, 0), MAX_DT);
    const step = dt * this.#pace;
    this.#last = now;
    const reads = this.#reads.splice(0);
    const advancing = this.#fresh && !this.#reducedMotion && this.#offset > 0;
    this.#fresh = false;
    try {
      this.#apply(model, now, step, !advancing);
      model.mouth(this.#level(dt));
      model.update(step);
      if (advancing) {
        model.advance?.(this.#offset);
        if (this.#setup !== null) this.#gestures(model, this.#setup);
      }
      this.#syncViewport(model);
      model.draw(this.#pixelRatio(), this.#view(model));
      // The drawing buffer is cleared once the page composites the frame, so it is read now.
      for (const read of reads) {
        Promise.resolve(model.alphaAt(read.x, read.y)).then(
          (alpha) => read.done(this.#model === model && !this.#disposed ? alpha : 0),
          () => read.done(0),
        );
      }
    } catch (error) {
      for (const read of reads) read.done(0);
      this.#fail(model, error);
      return;
    }
    this.#reschedule();
  };

  #level(dt: number): number {
    try {
      return this.#mouth?.read(dt) ?? 0;
    } catch {
      return 0;
    }
  }

  #pixelRatio(): number {
    const ratio =
      typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1;
    return Math.min(ratio, this.#maxPixelRatio);
  }

  #syncViewport(model: AvatarModel): void {
    // ResizeObserver runs after window resize and rAF in the same rendering turn, so refresh
    // #viewport immediately when canvas client dimensions already changed.
    if (this.#observedClient === null) return;
    const cw = this.#canvas.clientWidth;
    const ch = this.#canvas.clientHeight;
    if (cw === this.#observedClient.width && ch === this.#observedClient.height) return;
    this.#observedClient = { width: cw, height: ch };
    this.#viewport = cw > 0 && ch > 0 ? { width: cw, height: ch } : null;
    model.setViewport?.(cw, ch);
  }

  #view(model: AvatarModel) {
    const { width, height } = model.inventory.canvas;
    return viewFor(
      this.#box ?? { x: 0, y: 0, width, height },
      { width, height },
      this.#viewport ?? { width: this.#canvas.clientWidth, height: this.#canvas.clientHeight },
    );
  }

  #apply(model: AvatarModel, now: number, step: number, gestures: boolean): void {
    this.#time += step;
    const setup = this.#setup;
    if (setup === null) return;
    const direction = this.#direction;
    const applied = this.#applied;
    if (!applied.outfit) {
      model.wear(this.#outfit);
      applied.outfit = true;
    }
    if (setup.look !== applied.look) {
      if (this.#sway === 1) model.lookStrength(setup.look);
      else model.lookStrength(setup.look, { sway: this.#sway });
      applied.look = setup.look;
    }
    const moving = this.#moving(model);
    this.#applyBase(model, setup, moving);
    // A lent mood shows over the reply's when the two can't both.
    const tags = direction.pulse === null ? direction.mood : [direction.pulse, ...direction.mood];
    const expressions = moodExpressions(setup, tags);
    const key = expressions.join("\n");
    if (key !== applied.expressions) {
      model.setExpressions(expressions);
      applied.expressions = key;
    }
    this.#applySpeech(model, setup, moving);
    if (gestures) {
      const made = this.#gestures(model, setup);
      this.#moodMotion(model, setup, tags, moving, made);
    }
    this.#moods.set(moodSettings(setup, tags), this.#settle);
    this.#settle = false;
    // The head's turn goes over a mood that holds the same parameter.
    const holds = [...this.#moods.step(step), ...this.#motionHolds(model)];
    if (!sameHolds(holds, this.#held)) {
      model.hold(holds);
      this.#held = holds;
    }
    const [x, y] = this.#lookTarget(direction, now);
    model.lookAt(x, y);
    this.#applyLean(model, step);
  }

  /**
   * Steps her lean's spring toward the lean her window's speed sets and her flinch's toward upright,
   * and gives them her model.
   */
  #applyLean(model: AvatarModel, step: number): void {
    if (this.#reducedMotion || model.kind !== "vrm" || model.lean === undefined) return;
    const lean = this.#lean;
    const [vx, vy] = this.#swing;
    // `|| 0`: still, her target is 0, not -0.
    const z = clamp(-vx * LEAN_PER_SPEED, LEAN_MAX) || 0;
    const x = clamp(vy * PITCH_PER_SPEED, PITCH_MAX);
    const omega = 2 * Math.PI * LEAN_HZ;
    // In steps of a 60th of a second at most, a late frame's quarter-second at most, so a frame
    // that comes late can't throw the spring.
    for (let left = Math.min(step, 0.25); left > 0; left -= 1 / 60) {
      const dt = Math.min(left, 1 / 60);
      lean.vz += (omega * omega * (z - lean.z) - 2 * LEAN_DAMPING * omega * lean.vz) * dt;
      lean.z += lean.vz * dt;
      lean.vx += (omega * omega * (x - lean.x) - 2 * LEAN_DAMPING * omega * lean.vx) * dt;
      lean.x += lean.vx * dt;
      lean.vf += (-omega * omega * lean.f - 2 * LEAN_DAMPING * omega * lean.vf) * dt;
      lean.f += lean.vf * dt;
    }
    const settled =
      Math.abs(lean.z - z) < LEAN_REST &&
      Math.abs(lean.x - x) < LEAN_REST &&
      Math.abs(lean.f) < LEAN_REST &&
      Math.abs(lean.vz) < LEAN_REST &&
      Math.abs(lean.vx) < LEAN_REST &&
      Math.abs(lean.vf) < LEAN_REST;
    if (settled) {
      lean.z = z;
      lean.x = x;
      lean.f = 0;
      lean.vz = 0;
      lean.vx = 0;
      lean.vf = 0;
    }
    const [sentZ, sentX, sentF] = this.#leanSent;
    if (lean.z === sentZ && lean.x === sentX && lean.f === sentF) return;
    model.lean(lean.z, lean.x, lean.f);
    this.#leanSent = [lean.z, lean.x, lean.f];
  }

  /**
   * Whether the model plays her pools' motions: a VRM model, not under reduced motion, given the
   * motions the stage has. The first time a model is asked, it is given them.
   */
  #moving(model: AvatarModel): boolean {
    if (this.#reducedMotion || model.kind !== "vrm" || model.motions === undefined) return false;
    if (!this.#motionsSent) {
      this.#motionsSent = true;
      model.motions(this.#motionList);
      // Played again from the motions the model has now, or let go if its pool has none now.
      if (this.#applied.base !== null) this.#applied.base = "";
      if (this.#applied.speech !== null) this.#applied.speech = "";
    }
    return this.#motionIds.size > 0;
  }

  /** A category's motions the stage has. */
  #pool(setup: ResolvedSetup, category: MotionCategory): readonly string[] {
    const ids = this.#motionIds;
    return setup.motions[category].filter((id) => ids.has(id));
  }

  /** Plays the next of a pool's motions on a layer. */
  #playPool(
    model: AvatarModel,
    category: MotionCategory,
    pool: readonly string[],
    layer: 0 | 1 | 2,
    o: PlayOptions & { readonly fade: number },
  ): void {
    const key = pool.join("\n");
    let drawn = this.#bags.get(category);
    if (drawn === undefined || drawn.key !== key) {
      drawn = { key, bag: new ShuffleBag(pool) };
      this.#bags.set(category, drawn);
    }
    const id = drawn.bag.draw();
    if (id !== null) model.play(motionClip(id), layer, o);
  }

  /**
   * Her idle layer: the stance asked for, from its pool; else her idle pool's motions, one after
   * another; else the model's own idle clip.
   */
  #applyBase(model: AvatarModel, setup: ResolvedSetup, moving: boolean): void {
    const applied = this.#applied;
    const left = this.#stanceShown;
    const stance = moving ? this.#stance : null;
    const stancePool = stance === null ? [] : this.#pool(setup, stance.name);
    if (stance !== null && stancePool.length > 0) {
      const key = `${stance.name}:${stance.mirror ? "mirror" : "plain"}:${stancePool.join(",")}`;
      if (key === applied.base) return;
      const fade = Math.max(STANCE_FADES[stance.name], left === null ? 0 : STANCE_FADES[left]);
      this.#playPool(model, stance.name, stancePool, IDLE, {
        loop: true,
        fade,
        mirror: stance.mirror,
        seat: stance.name === "sit",
      });
      // The gesture layer plays over this one: a reaction still playing would hide the stance, a
      // tap's as she is picked up.
      model.play(null, GESTURE, { fade });
      applied.base = key;
      applied.idle = null;
      this.#stanceShown = stance.name;
      return;
    }
    const idlePool = moving ? this.#pool(setup, "idle") : [];
    if (idlePool.length > 0) {
      const key = `idle:${idlePool.join(",")}`;
      const rotating = key === applied.base;
      if (rotating && this.#time < this.#idleSwitchAt) return;
      this.#idleSwitchAt = this.#time + between(IDLE_SWITCH_MIN_S, IDLE_SWITCH_MAX_S);
      if (rotating && idlePool.length === 1) return;
      const fade = rotating
        ? between(IDLE_FADE_MIN_S, IDLE_FADE_MAX_S)
        : left === null
          ? MOTION_FADE
          : STANCE_FADES[left];
      this.#playPool(model, "idle", idlePool, IDLE, { loop: true, fade, plant: true });
      applied.base = key;
      applied.idle = null;
      this.#stanceShown = null;
      return;
    }
    const idle = this.#reducedMotion ? null : setup.gestures.idle;
    if (applied.base !== null) {
      const fade = left === null ? MOTION_FADE : STANCE_FADES[left];
      model.play(idle, IDLE, idle === null ? { loop: true, fade } : { loop: true });
      applied.base = null;
      applied.idle = idle;
      this.#stanceShown = null;
    } else if (idle !== applied.idle) {
      model.play(idle, IDLE, { loop: true });
      applied.idle = idle;
    }
  }

  /**
   * Her talk layer, while no stance holds her: her talk pool's motions while she speaks, a new one
   * each time she starts, and her thinking pool's while she thinks; else the model's talk clip.
   */
  #applySpeech(model: AvatarModel, setup: ResolvedSetup, moving: boolean): void {
    const applied = this.#applied;
    const direction = this.#direction;
    const held = this.#stanceShown !== null;
    const category =
      !moving || held ? null : direction.speaking ? "talk" : direction.thinking ? "thinking" : null;
    const pool = category === null ? [] : this.#pool(setup, category);
    if (category !== null && pool.length > 0) {
      const key = `${category}:${pool.join(",")}`;
      if (key === applied.speech) return;
      this.#playPool(model, category, pool, TALK, { loop: true, fade: MOTION_FADE, plant: true });
      applied.speech = key;
      applied.talk = null;
      return;
    }
    const talk = direction.speaking && !this.#reducedMotion && !held ? setup.gestures.talk : null;
    if (applied.speech !== null) {
      model.play(talk, TALK, talk === null ? { loop: true, fade: MOTION_FADE } : { loop: true });
      applied.speech = null;
      applied.talk = talk;
    } else if (talk !== applied.talk) {
      model.play(talk, TALK, { loop: true });
      applied.talk = talk;
    }
  }

  /** A mood that comes plays one of its pool's motions once, unless a gesture came with it. */
  #moodMotion(
    model: AvatarModel,
    setup: ResolvedSetup,
    tags: readonly MoodTag[],
    moving: boolean,
    made: boolean,
  ): void {
    const shown = this.#moodsShown;
    this.#moodsShown = tags;
    if (!moving || this.#stanceShown !== null || made) return;
    for (const tag of tags) {
      if (shown.includes(tag)) continue;
      const pool = this.#pool(setup, tag);
      if (pool.length === 0) continue;
      this.#playPool(model, tag, pool, GESTURE, { fade: MOTION_FADE, plant: true });
      return;
    }
  }

  /** Makes the gestures due now; true when it made one, or played a motion a page asked for. */
  #gestures(model: AvatarModel, setup: ResolvedSetup): boolean {
    let made = false;
    const direction = this.#direction;
    const gesture = direction.gesture;
    if (gesture !== null && gesture.seq !== this.#gestureSeq) {
      this.#gestureSeq = gesture.seq;
      if (!this.#reducedMotion) {
        if (!direction.speaking && this.#reaction > 0) {
          this.#delayed = { name: gesture.name, at: this.#time + this.#reaction * this.#pace };
        } else {
          this.#delayed = null;
          this.#make(model, setup, gesture.name);
          made = true;
        }
      }
    }
    if (gesture === null || direction.speaking) this.#delayed = null;
    if (this.#delayed !== null && this.#time >= this.#delayed.at) {
      const { name } = this.#delayed;
      this.#delayed = null;
      this.#make(model, setup, name);
      made = true;
    }
    if (this.#asked !== null) {
      this.#delayed = null;
      this.#make(model, setup, this.#asked);
      this.#asked = null;
      made = true;
    }
    const tried = this.#askedMotion;
    this.#askedMotion = null;
    if (tried !== null && this.#moving(model) && this.#motionIds.has(tried.id)) {
      this.#delayed = null;
      this.#motion = null;
      model.play(motionClip(tried.id), GESTURE, {
        fade: MOTION_FADE,
        seat: tried.seat,
        plant: !tried.seat,
      });
      made = true;
    }
    return made;
  }

  /**
   * A motion from the gesture's pool once on the gesture layer (while a stance holds her, none), else
   * its clip (none while her pools' motions pose her), or for a nod or a head shake with no clip, a
   * turn of her head; a reaction with neither makes its fallback's. Either replaces a gesture still
   * playing.
   */
  #make(model: AvatarModel, setup: ResolvedSetup, name: GestureName): void {
    const fallback = isReaction(name) ? (REACTION_FALLBACKS[name] ?? null) : null;
    const faceOnly = this.#stanceShown !== null;
    if (this.#moving(model) && !faceOnly) {
      for (const category of fallback === null ? [name] : [name, fallback]) {
        const pool = this.#pool(setup, category);
        if (pool.length === 0) continue;
        this.#motion = null;
        this.#playPool(model, category, pool, GESTURE, { fade: MOTION_FADE, plant: true });
        return;
      }
    }
    const gesture = isReaction(name) ? fallback : name;
    if (gesture === null) return;
    // The model holds its own clips while her pools' motions pose her, her idle's or her talk's.
    const posed = this.#applied.base !== null || this.#applied.speech !== null;
    const clip = faceOnly || posed ? null : setup.gestures[gesture];
    if (clip !== null) {
      this.#motion = null;
      model.play(clip, GESTURE, { priority: 2 });
      return;
    }
    if (gesture !== "nod" && gesture !== "shake") return;
    model.play(null, GESTURE);
    this.#motion = { name: gesture, at: this.#time };
  }

  /** What the nod or shake under way holds now on her head's parameters; none once it is over. */
  #motionHolds(model: AvatarModel): ParameterHold[] {
    const motion = this.#motion;
    if (motion === null) return [];
    const { role, seconds } = HEAD_GESTURES[motion.name];
    const t = (this.#time - motion.at) / seconds;
    if (!(t < 1)) {
      this.#motion = null;
      return [];
    }
    let ids = this.#roles.get(role);
    if (ids === undefined) {
      ids = model.roleParameters(role);
      this.#roles.set(role, ids);
    }
    const turned = new Set(ids);
    const parameters = model.inventory.parameters.filter(({ id }) => turned.has(id));
    return headGestureHolds(motion.name, t, parameters).filter(({ weight }) => weight > 0);
  }

  #lookTarget(direction: Direction, now: number): readonly [number, number] {
    const gaze = this.#gaze;
    if (gaze === "pointer") return this.#pointerTarget();
    if (gaze !== "direction") return gaze;
    if (direction.looking === "viewer") return [0, 0];
    if (direction.looking === "away") {
      if (this.#reducedMotion) return this.#away;
      const t = this.#offset + this.#time;
      return [this.#away[0] + 0.04 * Math.sin(t * 0.9), this.#away[1] + 0.03 * Math.sin(t * 1.3)];
    }
    if (this.#reducedMotion) return [0, 0];
    const saccade = this.#saccade;
    if (saccade !== null && saccade.until > now) return [saccade.x, saccade.y];
    const dwell = (SACCADE_MIN_MS + Math.random() * (SACCADE_MAX_MS - SACCADE_MIN_MS)) / this.#pace;
    const next = {
      x: (Math.random() * 2 - 1) * SACCADE,
      y: (Math.random() * 2 - 1) * SACCADE,
      until: now + dwell,
    };
    this.#saccade = next;
    return [next.x, next.y];
  }

  #pointerTarget(): readonly [number, number] {
    const pointer = this.#pointer;
    if (pointer === null) return [0, 0];
    const rect = this.#canvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return [0, 0];
    return [
      clamp((pointer[0] - (rect.left + rect.width / 2)) / (rect.width / 2), 1),
      clamp(-(pointer[1] - (rect.top + rect.height / 2)) / (rect.height / 2), 1),
    ];
  }

  /** Disposes a model that threw and reports it, once. */
  #fail(model: AvatarModel, error: unknown): void {
    if (this.#model !== model) return;
    this.#drop();
    this.#reschedule();
    this.#onError?.(avatarErrorOf(error, "trap"));
  }

  #drop(): void {
    const model = this.#model;
    this.#model = null;
    this.#setup = null;
    for (const read of this.#reads.splice(0)) read.done(0);
    if (model === null) return;
    try {
      model.dispose();
    } catch {}
  }
}
