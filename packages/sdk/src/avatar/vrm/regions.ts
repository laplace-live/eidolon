// Where a hit lands on her below her head: circles around her bones as seen from the front, sized
// for a 1.6 m figure and scaled to hers. Her chest lies between her chest bone and her neck, her
// hips around and just below her hips bone; anywhere else is her body.

export type TorsoArea = "HitAreaChest" | "HitAreaHips";

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Bones in the world, each null when the model lacks it. */
export interface TorsoBones {
  readonly hips: Point | null;
  readonly chest: Point | null;
  readonly neck: Point | null;
}

/** A circle in world metres, as seen from the front. */
export interface Circle {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/** Each circle's radius in metres on a 1.6 m figure. */
const CHEST_RADIUS = 0.11;
const HIPS_RADIUS = 0.12;
/** How far below her hips bone their circle sits: her pelvis, not her waist. */
const HIPS_DROP = 0.04;
const FIGURE_M = 1.6;

/**
 * Her chest's or her hips' circle on a figure `height` tall; null when the model lacks the bones.
 * A model without a neck, which VRM 1.0 leaves optional, centres her chest on its bone.
 */
export function torsoCircle(area: TorsoArea, bones: TorsoBones, height: number): Circle | null {
  const scale = height / FIGURE_M;
  const { hips, chest, neck } = bones;
  if (area === "HitAreaHips") {
    return hips === null
      ? null
      : { x: hips.x, y: hips.y - HIPS_DROP * scale, radius: HIPS_RADIUS * scale };
  }
  if (chest === null) return null;
  const top = neck ?? chest;
  return { x: (chest.x + top.x) / 2, y: (chest.y + top.y) / 2, radius: CHEST_RADIUS * scale };
}

/** Her chest or her hips under a hit at `at`, in world metres, on a figure `height` tall; else null. */
export function torsoAreaAt(at: Point, bones: TorsoBones, height: number): TorsoArea | null {
  for (const area of ["HitAreaHips", "HitAreaChest"] as const) {
    const circle = torsoCircle(area, bones, height);
    if (circle !== null && Math.hypot(at.x - circle.x, at.y - circle.y) <= circle.radius) {
      return area;
    }
  }
  return null;
}
