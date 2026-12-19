import { describe, expect, test } from "vitest";
import { changed, fitted, greys, MAX_EDGE, screenProblemOf } from "./screen-share";

describe("a shared screen", () => {
  test("is sent at MAX_EDGE on its longest side, and never scaled up", () => {
    expect(fitted(2880, 1800)).toEqual({ width: MAX_EDGE, height: 800 });
    expect(fitted(1080, 1920)).toEqual({ width: 720, height: MAX_EDGE });
    expect(fitted(800, 600)).toEqual({ width: 800, height: 600 });
  });

  test("counts as changed when a character appears, not while it stays the same", () => {
    const blank = greys(new Uint8ClampedArray(128 * 72 * 4).fill(255));
    const typed = new Uint8ClampedArray(128 * 72 * 4).fill(255);
    // A character, dark on white, darkening the one thumbnail pixel it falls in.
    typed.set([200, 200, 200, 255], 4 * 100);
    expect(changed(null, blank)).toBe(true);
    expect(changed(blank, blank)).toBe(false);
    expect(changed(blank, greys(typed))).toBe(true);
  });

  test("a picker the viewer closed is no problem; a refusal by macOS or a failure is", () => {
    expect(screenProblemOf(new DOMException("Permission denied", "NotAllowedError"))).toBeNull();
    expect(screenProblemOf(new DOMException("", "AbortError"))).toBeNull();
    expect(
      screenProblemOf(new DOMException("Permission denied by system", "NotAllowedError")),
    ).toBe("failed");
    expect(
      screenProblemOf(new DOMException("Could not start video source", "NotReadableError")),
    ).toBe("failed");
  });
});
