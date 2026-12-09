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

/** Each circle's radius in metres on a 1.6 m figure. */
export const CHEST_RADIUS = 0.11;
export const HIPS_RADIUS = 0.12;
/** How far below her hips bone their circle sits: her pelvis, not her waist. */
export const HIPS_DROP = 0.04;
const FIGURE_M = 1.6;

/** Her chest or her hips under a hit at `at`, in world metres, on a figure `height` tall; else null. */
export function torsoAreaAt(at: Point, bones: TorsoBones, height: number): TorsoArea | null {
  const scale = height > 0 ? height / FIGURE_M : 1;
  const within = (x: number, y: number, radius: number) =>
    Math.hypot(at.x - x, at.y - y) <= radius * scale;
  const { hips, chest, neck } = bones;
  if (hips !== null && within(hips.x, hips.y - HIPS_DROP * scale, HIPS_RADIUS)) {
    return "HitAreaHips";
  }
  if (chest !== null && neck !== null && within(chest.x, (chest.y + neck.y) / 2, CHEST_RADIUS)) {
    return "HitAreaChest";
  }
  return null;
}
