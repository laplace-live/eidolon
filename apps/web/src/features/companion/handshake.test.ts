import { describe, expect, test } from "vitest";
import type { CompanionShape, WindowSize } from "@/lib/desktop";
import { companionShape, type HandshakeSteps, handshake, MAX_ROOM } from "./handshake";

const BOX = { x: 0, y: 0, width: 42, height: 100 };
const MODEL = companionShape("model", BOX, null, 0);
const PICTURE = companionShape("picture", null, null, 0);

/**
 * Steps that record their calls; `shape` answers as given, and `sized` and `frame` run inside their
 * step, before it resolves.
 */
function recorded(
  o: {
    readonly hidden?: boolean;
    readonly shape?: (shape: CompanionShape) => Promise<WindowSize>;
    readonly sized?: () => void;
    readonly frame?: () => void;
  } = {},
) {
  const calls: unknown[][] = [];
  const steps: HandshakeSteps = {
    shape: (shape) => {
      calls.push(["shape", shape]);
      return o.shape?.(shape) ?? Promise.resolve({ width: 202, height: 480 });
    },
    sized: async (size) => {
      calls.push(["sized", size]);
      o.sized?.();
    },
    hidden: () => o.hidden ?? false,
    frame: async (view) => {
      calls.push(["frame", view]);
      o.frame?.();
    },
    drawn: (view) => {
      calls.push(["drawn", view]);
    },
  };
  return { calls, steps };
}

describe("handshake", () => {
  test("her model: shaped by its box, sized, a frame drawn, then drawn, in that order", async () => {
    const { calls, steps } = recorded();
    await handshake(MODEL, steps, new AbortController().signal);
    expect(calls).toEqual([
      ["shape", { kind: "model", aspect: 0.42, above: 0, below: 0, side: 0 }],
      ["sized", { width: 202, height: 480 }],
      ["frame", "model"],
      ["drawn", "model"],
    ]);
  });

  test("her picture: shaped as one", async () => {
    const { calls, steps } = recorded();
    await handshake(PICTURE, steps, new AbortController().signal);
    expect(calls).toEqual([
      ["shape", { kind: "picture" }],
      ["sized", { width: 202, height: 480 }],
      ["frame", "picture"],
      ["drawn", "picture"],
    ]);
  });

  test("a hidden window waits for no frame, which it would never draw", async () => {
    const { calls, steps } = recorded({ hidden: true });
    await handshake(MODEL, steps, new AbortController().signal);
    expect(calls.map(([step]) => step)).toEqual(["shape", "sized", "drawn"]);
  });

  test("an abort once the shape is answered stops it there", async () => {
    const controller = new AbortController();
    const { calls, steps } = recorded({
      shape: async () => {
        controller.abort();
        return { width: 202, height: 480 };
      },
    });
    await handshake(MODEL, steps, controller.signal);
    expect(calls.map(([step]) => step)).toEqual(["shape"]);
  });

  test("an abort while her window takes its size stops it there", async () => {
    const controller = new AbortController();
    const { calls, steps } = recorded({ sized: () => controller.abort() });
    await handshake(MODEL, steps, controller.signal);
    expect(calls.map(([step]) => step)).toEqual(["shape", "sized"]);
  });

  test("an abort while a frame of her is drawn never says she is", async () => {
    const controller = new AbortController();
    const { calls, steps } = recorded({ frame: () => controller.abort() });
    await handshake(MODEL, steps, controller.signal);
    expect(calls.map(([step]) => step)).toEqual(["shape", "sized", "frame"]);
  });

  test("an abort before it starts asks nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { calls, steps } = recorded();
    await handshake(MODEL, steps, controller.signal);
    expect(calls).toEqual([]);
  });

  test("a shape main refuses says nothing, and the handshake resolves", async () => {
    const { calls, steps } = recorded({
      shape: () => Promise.reject(new Error("refused")),
    });
    await expect(handshake(MODEL, steps, new AbortController().signal)).resolves.toBe(undefined);
    expect(calls.map(([step]) => step)).toEqual(["shape"]);
  });
});

describe("companionShape", () => {
  test("her box's aspect, clamped into what her window takes", () => {
    const none = { above: 0, below: 0, side: 0 };
    expect(companionShape("model", { x: 0, y: 0, width: 10, height: 1000 }, null, 0)).toEqual({
      kind: "model",
      aspect: 0.1,
      ...none,
    });
    expect(companionShape("model", { x: 0, y: 0, width: 1000, height: 100 }, null, 0)).toEqual({
      kind: "model",
      aspect: 4,
      ...none,
    });
    expect(companionShape("model", BOX, BOX, 0)).toEqual({ kind: "model", aspect: 0.42, ...none });
    expect(companionShape("picture", BOX, BOX, 0.5)).toEqual({ kind: "picture" });
  });

  test("the room her box keeps above and below her standing, and her window's reach past its sides, as shares of its height", () => {
    const standing = { x: 0, y: 25, width: 42, height: 50 };
    // A reach of her height from her middle goes 29 past each side of the box 42 wide.
    const shape = companionShape("model", BOX, standing, 1);
    expect(shape).toMatchObject({ above: 0.5, below: 0.5 });
    expect(shape.kind === "model" && shape.side).toBeCloseTo((50 - 21) / 50);
    // Framed wider than she reaches: no room past the box.
    expect(companionShape("model", BOX, standing, 0.4)).toMatchObject({ side: 0 });
    // Framed tighter than she stands: no room, and never past MAX_ROOM.
    expect(companionShape("model", BOX, { x: 0, y: -10, width: 42, height: 120 }, 0)).toMatchObject(
      {
        above: 0,
        below: 0,
        side: 0,
      },
    );
    expect(companionShape("model", BOX, { x: 0, y: 90, width: 42, height: 5 }, 9)).toMatchObject({
      above: MAX_ROOM,
      below: 1,
      side: MAX_ROOM,
    });
  });
});
