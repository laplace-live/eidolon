// Her motions by what they are for: each model keeps a pool of motions per category, and a category
// plays one of its pool's at random each time. Stances hold her body while they last, reactions and
// moods play once over whatever she does, and a reaction with an empty pool falls back to a nod or a
// shake of her head.
import type { Gesture } from "./model.ts";
import { MOOD_TAGS } from "./moods.ts";
import { shuffle } from "./motions.ts";

/** What holds her whole body while it lasts: dragged, dozing, sitting on an edge, peeking in. */
export const STANCES = ["drag", "doze", "sit", "peek"] as const;

export type Stance = (typeof STANCES)[number];

/** What she does once, at something that happens to her. */
export const REACTIONS = [
  "appear",
  "land",
  "wake",
  "tap-head",
  "pat-head",
  "tap-chest",
  "tap-hips",
  "tap-body",
  "annoyed",
] as const;

export type Reaction = (typeof REACTIONS)[number];

/** A gesture a direction or a page asks for: a model's own, or a reaction. */
export type GestureName = Gesture | Reaction;

/** Every category a motion pool can fill, in the order a page lists them. */
export const MOTION_CATEGORIES = [
  "idle",
  "talk",
  ...STANCES,
  ...REACTIONS,
  "nod",
  "shake",
  ...MOOD_TAGS,
] as const;

export type MotionCategory = (typeof MOTION_CATEGORIES)[number];

const CATEGORY_SET: ReadonlySet<string> = new Set(MOTION_CATEGORIES);

export function isMotionCategory(value: unknown): value is MotionCategory {
  return typeof value === "string" && CATEGORY_SET.has(value);
}

export function isReaction(value: unknown): value is Reaction {
  return (REACTIONS as readonly unknown[]).includes(value);
}

/** The head gesture a reaction makes when its own pool is empty. */
export const REACTION_FALLBACKS: Readonly<Partial<Record<Reaction, "nod" | "shake">>> = {
  "tap-head": "nod",
  "pat-head": "nod",
  annoyed: "shake",
};

/** Seconds a stance takes to blend in from what she did before, and back out. */
export const STANCE_FADES: Readonly<Record<Stance, number>> = {
  drag: 0.25,
  doze: 1,
  sit: 0.45,
  peek: 0.25,
};

/** The most motions one category keeps. */
export const MAX_POOL_MOTIONS = 16;

/** The id a motion is known by: lowercase letters, digits, `_` and `-`, at most 64. */
export const MOTION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export type MotionPools = Readonly<Record<MotionCategory, readonly string[]>>;

/** Pools kept to the known categories and well-formed ids, each without repeats, at most 16. */
export function motionPools(pools?: Readonly<Record<string, readonly string[]>>): MotionPools {
  const out = {} as Record<MotionCategory, readonly string[]>;
  for (const category of MOTION_CATEGORIES) {
    const ids = pools !== undefined && Object.hasOwn(pools, category) ? pools[category] : undefined;
    out[category] = Array.isArray(ids)
      ? [
          ...new Set(
            ids.filter((id): id is string => typeof id === "string" && MOTION_ID.test(id)),
          ),
        ].slice(0, MAX_POOL_MOTIONS)
      : [];
  }
  return out;
}

/**
 * Draws a pool's motions in shuffled rounds, each once a round, never the same one twice in a row
 * across rounds.
 */
export class ShuffleBag {
  readonly #ids: readonly string[];
  readonly #random: () => number;
  #round: string[] = [];
  #last: string | null = null;

  constructor(ids: readonly string[], random: () => number = Math.random) {
    this.#ids = [...ids];
    this.#random = random;
  }

  /** The next motion; null for an empty pool. */
  draw(): string | null {
    if (this.#ids.length === 0) return null;
    if (this.#round.length === 0) {
      const round = shuffle([...this.#ids], this.#random);
      // The round is drawn from its end: its last can't be the one the previous round ended on.
      if (round.length > 1 && round.at(-1) === this.#last) {
        [round[0], round[round.length - 1]] = [round[round.length - 1]!, round[0]!];
      }
      this.#round = round;
    }
    const next = this.#round.pop() ?? null;
    this.#last = next;
    return next;
  }
}
