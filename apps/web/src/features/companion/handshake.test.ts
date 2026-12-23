import { describe, expect, test } from "vitest";
import { companionShape, type HandshakeSteps, handshake, MAX_ROOM } from "./handshake";

const BOX = { x: 0, y: 0, width: 42, height: 100 };
const MODEL = companionShape("model", BOX, null, 0);

describe("handshake", () => {
  /** The steps a handshake takes, each with what it is given; `during` runs inside one, before it resolves. */
  async function taken(
    shape: typeof MODEL,
    o: {
      readonly hidden?: boolean;
      readonly signal?: AbortSignal;
      readonly during?: (step: string) => void;
    } = {},
  ): Promise<unknown[][]> {
    const calls: unknown[][] = [];
    const step = async (name: string, given: unknown) => {
      calls.push([name, given]);
      o.during?.(name);
    };
    const steps: HandshakeSteps = {
      shape: async (given) => {
        await step("shape", given);
        return { width: 202, height: 480 };
      },
      sized: (size) => step("sized", size),
      hidden: () => o.hidden ?? false,
      frame: (view) => step("frame", view),
      drawn: (view) => void calls.push(["drawn", view]),
    };
    await handshake(shape, steps, o.signal ?? new AbortController().signal);
    return calls;
  }
  const names = (calls: unknown[][]) => calls.map(([name]) => name);

  test("she is shaped, sized, a frame of her drawn, then drawn, in that order", async () => {
    for (const shape of [MODEL, companionShape("picture", null, null, 0)]) {
      expect(await taken(shape)).toEqual([
        ["shape", shape],
        ["sized", { width: 202, height: 480 }],
        ["frame", shape.kind],
        ["drawn", shape.kind],
      ]);
    }
  });

  test("a hidden window waits for no frame, which it would never draw", async () => {
    expect(names(await taken(MODEL, { hidden: true }))).toEqual(["shape", "sized", "drawn"]);
  });

  test("an abort stops it after the step it comes in, and never says she is drawn", async () => {
    expect(await taken(MODEL, { signal: AbortSignal.abort() })).toEqual([]);
    const steps = ["shape", "sized", "frame"];
    for (const [index, last] of steps.entries()) {
      const controller = new AbortController();
      const during = (step: string) => {
        if (step === last) controller.abort();
      };
      const calls = await taken(MODEL, { signal: controller.signal, during });
      expect(names(calls)).toEqual(steps.slice(0, index + 1));
    }
  });

  test("a shape main refuses says nothing, and the handshake resolves", async () => {
    const during = () => {
      throw new Error("refused");
    };
    expect(names(await taken(MODEL, { during }))).toEqual(["shape"]);
  });
});

describe("companionShape", () => {
  test("her box's aspect, clamped into what her window takes, or her picture", () => {
    const aspect = (width: number, height: number) =>
      companionShape("model", { x: 0, y: 0, width, height }, null, 0);
    const none = { above: 0, below: 0, side: 0 };
    expect(aspect(42, 100)).toEqual({ kind: "model", aspect: 0.42, ...none });
    expect(aspect(10, 1000)).toEqual({ kind: "model", aspect: 0.1, ...none });
    expect(aspect(1000, 100)).toEqual({ kind: "model", aspect: 4, ...none });
    expect(companionShape("picture", BOX, BOX, 0.5)).toEqual({ kind: "picture" });
  });

  test("the room her box keeps above and below her standing, and her window's reach past its sides, as shares of its height", () => {
    const standing = { x: 0, y: 25, width: 42, height: 50 };
    // A reach of her height from her middle goes 29 past each side of the box 42 wide.
    expect(companionShape("model", BOX, standing, 1)).toMatchObject({
      above: 0.5,
      below: 0.5,
      side: expect.closeTo((50 - 21) / 50),
    });
    // Framed wider than she reaches: no room past the box.
    expect(companionShape("model", BOX, standing, 0.4)).toMatchObject({ side: 0 });
    // Framed tighter than she stands: no room, and never past MAX_ROOM.
    const tight = { x: 0, y: -10, width: 42, height: 120 };
    expect(companionShape("model", BOX, tight, 0)).toMatchObject({ above: 0, below: 0, side: 0 });
    const low = { x: 0, y: 90, width: 42, height: 5 };
    expect(companionShape("model", BOX, low, 9)).toMatchObject({
      above: MAX_ROOM,
      below: 1,
      side: MAX_ROOM,
    });
  });
});
