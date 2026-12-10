// The pools her VRM models play, by motion id, apart from the bundled motions' files
// (bundled-motions.ts): the phone's avatar page sets a model up from this, and bundles none of the
// web app's assets.
import { type MotionCategory, REACTIONS, STANCES } from "@laplace.live/eidolon-sdk/avatar";
import type { BuiltInMotion, CharacterModel } from "./api";

/** The pools each bundled motion plays in where the owner chose none, in BUILT_IN_MOTIONS' order. */
const BUNDLED_CATEGORIES: Readonly<Record<BuiltInMotion, readonly MotionCategory[]>> = {
  "chatvrm-idle": ["idle"],
  "staystill-idle-21": ["idle"],
  "staystill-idle-06": ["idle"],
};

/** Category → the bundled motions its pool plays while the owner chose none. */
export const DEFAULT_POOLS: Readonly<Record<string, readonly string[]>> = (() => {
  const pools: Record<string, string[]> = {};
  for (const [id, categories] of Object.entries(BUNDLED_CATEGORIES)) {
    for (const category of categories) pools[category] = [...(pools[category] ?? []), id];
  }
  return pools;
})();

export type Pools = Readonly<Record<string, readonly string[]>>;

/**
 * The pools a VRM model plays: the owner's, and the bundled defaults for each category left out;
 * none for a model of another kind.
 */
export function poolsOf(model: Pick<CharacterModel, "kind" | "motions">): Pools {
  return model.kind === "vrm" ? { ...DEFAULT_POOLS, ...model.motions } : {};
}

/** The pools only her desktop companion plays, which Studio groups apart and a call leaves out. */
export const COMPANION_CATEGORIES: readonly MotionCategory[] = [...STANCES, ...REACTIONS];
