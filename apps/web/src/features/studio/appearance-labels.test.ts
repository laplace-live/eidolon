import { MOTION_CATEGORIES } from "@laplace.live/eidolon-sdk/avatar";
import { expect, test } from "vitest";
import { MODEL_KIND_LABELS, motionCategoryLabel } from "./appearance-labels";

test("every motion category has a name of its own", () => {
  const names = MOTION_CATEGORIES.map((category) => motionCategoryLabel(category).message);
  expect(new Set(names).size).toBe(MOTION_CATEGORIES.length);
});

test("no kind of model is called Live2D, which is Live2D Inc.'s trademark for Cubism models", () => {
  for (const label of Object.values(MODEL_KIND_LABELS)) {
    expect(label.message).not.toMatch(/live2d/i);
  }
});
