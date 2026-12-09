import { describe, expect, test } from "vitest";
import { MAX_MOTION_BYTES, motionFileOf } from "./motion-files";

const MUSCLES = [
  "Spine Front-Back",
  "Spine Left-Right",
  "Spine Twist Left-Right",
  "Chest Front-Back",
  "Neck Nod Down-Up",
  "Head Nod Down-Up",
  "Left Upper Leg Front-Back",
  "Right Upper Leg Front-Back",
  "Left Lower Leg Stretch",
  "Right Lower Leg Stretch",
];

/** A Unity humanoid clip holding ten muscles still for a second. */
const ANIM = [
  "AnimationClip:",
  "  m_FloatCurves:",
  ...MUSCLES.flatMap((muscle) => [
    "  - curve:",
    ...[0, 1].flatMap((time) => [
      `      - time: ${time}`,
      "        value: 0",
      "        inSlope: 0",
      "        outSlope: 0",
    ]),
    `    attribute: ${muscle}`,
    "    path: ",
  ]),
  "  m_PPtrCurves: []",
].join("\n");

/** `file` reporting `size` bytes, so a test needn't fill them. */
function sized(file: File, size: number): File {
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("motionFileOf", () => {
  test("holds a Unity clip to the limit as the .vrma it makes, not as its YAML", async () => {
    const long = sized(new File([ANIM], "idle__long.anim"), MAX_MOTION_BYTES + 1);
    expect(await motionFileOf(long)).toMatchObject({ filename: "long.anim", category: "idle" });
    const vrma = sized(new File([], "long.vrma"), MAX_MOTION_BYTES + 1);
    expect(await motionFileOf(vrma)).toBe("size");
  });
});
