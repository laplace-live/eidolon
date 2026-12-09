import { describe, expect, test } from "vitest";
import { acrossFraming, eyePoint, GAZE_REACH, gazeToward, HEAD_REACH, nearHead } from "./gaze";

describe("gazeToward", () => {
  const eye = { x: 120, y: 80 };

  test("the cursor on her eyes is straight ahead", () => {
    expect(gazeToward(eye, eye)).toEqual([0, 0]);
  });

  test("its reach to the right turns her about three quarters of the way", () => {
    const [x, y] = gazeToward({ x: eye.x + GAZE_REACH, y: eye.y }, eye);
    expect(x).toBeCloseTo(Math.tanh(1));
    expect(y).toBeCloseTo(0);
  });

  test("far above her is y up, near 1; below and to the left, both negative", () => {
    const [, up] = gazeToward({ x: eye.x, y: eye.y - 5_000 }, eye);
    expect(up).toBeGreaterThan(0.99);
    const [left, down] = gazeToward({ x: eye.x - 200, y: eye.y + 200 }, eye);
    expect(left).toBeCloseTo(-Math.tanh(0.5));
    expect(down).toBeCloseTo(-Math.tanh(0.5));
  });
});

describe("eyePoint", () => {
  test("a head centred in a box that fills the window is the window's centre", () => {
    const box = { x: 100, y: 200, width: 400, height: 800 };
    const head = { x0: 250, y0: 550, x1: 350, y1: 650 };
    expect(eyePoint(head, box, { width: 200, height: 400 })).toEqual({ x: 100, y: 200 });
  });

  test("a head is placed through the box's scale and offset", () => {
    const box = { x: 100, y: 200, width: 400, height: 800 };
    const head = { x0: 260, y0: 260, x1: 340, y1: 340 };
    // Half scale: the head's centre (300, 300) is 0 across and 300 up from the box's (300, 600).
    expect(eyePoint(head, box, { width: 200, height: 400 })).toEqual({ x: 100, y: 50 });
  });

  test("a box letterboxed in a wider window keeps her centred across", () => {
    const box = { x: 0, y: 0, width: 400, height: 800 };
    const head = { x0: 150, y0: 100, x1: 250, y1: 200 };
    // The box's height fits, at half scale; the window is 100 px wider than the box drawn in it.
    expect(eyePoint(head, box, { width: 300, height: 400 })).toEqual({ x: 150, y: 75 });
  });

  test("with no head, a sixth of the way down, centred", () => {
    const box = { x: 50, y: 0, width: 300, height: 600 };
    expect(eyePoint(null, box, { width: 150, height: 300 })).toEqual({ x: 75, y: 50 });
  });
});

describe("acrossFraming", () => {
  test("in a window wider than her framing, her framing's edges are -1 and 1, not the window's", () => {
    // Drawn at half scale, 200 px wide, in the middle of a window with 150 px past each side.
    const box = { x: 0, y: 0, width: 400, height: 800 };
    const size = { width: 500, height: 400 };
    expect(acrossFraming({ x: 150, y: 200 }, box, size)).toBe(-1);
    expect(acrossFraming({ x: 250, y: 200 }, box, size)).toBe(0);
    expect(acrossFraming({ x: 300, y: 200 }, box, size)).toBe(0.5);
    expect(acrossFraming({ x: 350, y: 200 }, box, size)).toBe(1);
  });
});

describe("nearHead", () => {
  // Drawn at half scale, 150 px wide: her eyes, with no head to go by, at (75, 50).
  const box = { x: 50, y: 0, width: 300, height: 600 };
  const size = { width: 150, height: 300 };
  const reach = HEAD_REACH * 150;

  test("within a quarter of her drawn width of her eyes, around them", () => {
    expect(HEAD_REACH).toBe(0.25);
    for (const [x, y] of [
      [75, 50],
      [75 + reach, 50],
      [75, 50 + reach],
      [75 - 0.7 * reach, 50 - 0.7 * reach],
    ] as const) {
      expect([x, y, nearHead({ x, y }, null, box, size)]).toEqual([x, y, true]);
    }
    for (const [x, y] of [
      [75 + reach + 1, 50],
      [75, 50 + reach + 1],
      [75, 250],
    ] as const) {
      expect([x, y, nearHead({ x, y }, null, box, size)]).toEqual([x, y, false]);
    }
  });

  test("around a head's centre where there is one, through the box's scale", () => {
    const head = { x0: 160, y0: 300, x1: 240, y1: 380 };
    // The head's centre (200, 340) is drawn at (75, 170).
    expect(nearHead({ x: 75, y: 170 }, head, box, size)).toBe(true);
    expect(nearHead({ x: 75, y: 50 }, head, box, size)).toBe(false);
  });
});
