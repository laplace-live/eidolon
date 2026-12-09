// The stage with a fake model and a clock the test moves: the loop's pauses, caps and errors, and
// how a direction reaches the model.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Direction, directionOf, directionState } from "../src/avatar/direct.ts";
import { viewFor } from "../src/avatar/framing.ts";
import {
  AvatarError,
  type AvatarModel,
  type ModelInventory,
  resolveSetup,
} from "../src/avatar/model.ts";
import { stageMotions } from "../src/avatar/motions.ts";
import { AvatarStage, type FrameClock } from "../src/avatar/stage.ts";

class FakeClock implements FrameClock {
  #next = 1;
  readonly pending = new Map<number, (now: number) => void>();

  request = (frame: (now: number) => void): number => {
    const handle = this.#next++;
    this.pending.set(handle, frame);
    return handle;
  };

  cancel = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  /** Runs the frames requested so far, at `now`. */
  frame(now: number): void {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const frame of due) frame(now);
  }
}

class FakeCanvas extends EventTarget {
  clientWidth = 400;
  clientHeight = 500;
  getBoundingClientRect() {
    return { left: 100, top: 50, width: 400, height: 500 };
  }
}

const clip = (name: string) => ({
  id: `${name.toLowerCase()}-id`,
  name,
  group: name,
  duration: 1,
  looping: name === "Idle",
});

const INVENTORY: ModelInventory = {
  runtime: "0.1.0",
  generator: null,
  canvas: { width: 2048, height: 2048 },
  clips: ["Idle", "Talk", "Nod", "Shake"].map(clip),
  expressions: ["smile", "sleepy", "sad", "surprised"].map((id) => ({ id, name: id })),
  hitAreas: [{ id: "HitAreaHead", name: "Head" }],
  parameters: [
    { id: "ParamAngleX", min: -30, max: 30, default: 0 },
    { id: "ParamAngleY", min: -30, max: 30, default: 0 },
    { id: "ParamMouthForm", min: -1, max: 1, default: 0 },
    { id: "ParamEyeLSmile", min: -1, max: 1, default: 0 },
  ],
  parts: [],
  poseGroups: [],
  lipSync: true,
  textures: 1,
};

const SETUP = resolveSetup(INVENTORY);

function fakeModel() {
  return {
    kind: "psd2live" as const,
    inventory: INVENTORY,
    setExpressions: vi.fn<AvatarModel["setExpressions"]>(),
    play: vi.fn<AvatarModel["play"]>(),
    mouth: vi.fn<AvatarModel["mouth"]>(),
    lookAt: vi.fn<AvatarModel["lookAt"]>(),
    lookStrength: vi.fn<AvatarModel["lookStrength"]>(),
    advance: vi.fn<NonNullable<AvatarModel["advance"]>>(),
    roleParameters: vi.fn<AvatarModel["roleParameters"]>((role) =>
      role === "AngleX" ? ["ParamAngleX"] : role === "AngleY" ? ["ParamAngleY"] : [],
    ),
    wear: vi.fn<AvatarModel["wear"]>(),
    hold: vi.fn<AvatarModel["hold"]>(),
    bounds: vi.fn<AvatarModel["bounds"]>(() => null),
    update: vi.fn<AvatarModel["update"]>(),
    draw: vi.fn<AvatarModel["draw"]>(),
    hitTest: vi.fn<AvatarModel["hitTest"]>(() => null),
    alphaAt: vi.fn<AvatarModel["alphaAt"]>(() => 0.5),
    dispose: vi.fn<AvatarModel["dispose"]>(),
  } satisfies AvatarModel;
}

const NEUTRAL = directionOf(directionState());

function direction(o: Partial<Direction>): Direction {
  return { ...NEUTRAL, ...o };
}

let clock: FakeClock;
let canvas: FakeCanvas;

beforeEach(() => {
  clock = new FakeClock();
  canvas = new FakeCanvas();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stageOf(o: ConstructorParameters<typeof AvatarStage>[1] = {}): AvatarStage {
  return new AvatarStage(canvas as unknown as HTMLCanvasElement, { clock, ...o });
}

describe("the loop", () => {
  test("draws a frame at a time, at the capped pixel ratio, framing the box", () => {
    vi.stubGlobal("devicePixelRatio", 3);
    const stage = stageOf();
    const model = fakeModel();
    expect(clock.pending.size).toBe(0);
    stage.show(model, SETUP);
    const box = { x: 700, y: 0, width: 660, height: 830 };
    stage.frame(box);
    clock.frame(0);
    expect(model.draw).toHaveBeenLastCalledWith(
      2,
      viewFor(box, INVENTORY.canvas, { width: 400, height: 500 }),
    );
    expect(model.update).toHaveBeenLastCalledWith(0);
    expect(model.play).toHaveBeenCalledWith("idle-id", 0, { loop: true });
    clock.frame(16);
    expect(model.update).toHaveBeenLastCalledWith(0.016);
    expect(model.draw).toHaveBeenCalledTimes(2);
    expect(stage.model).toBe(model);

    vi.stubGlobal("devicePixelRatio", 1.5);
    clock.frame(32);
    expect(model.draw).toHaveBeenLastCalledWith(1.5, expect.anything());
  });

  test("frames the whole canvas until told otherwise", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    clock.frame(0);
    expect(model.draw).toHaveBeenLastCalledWith(1, { zoom: 1, x: 0, y: 0 });
  });

  test("steps at most 0.1 s, and caps frames to its fps", () => {
    const model = fakeModel();
    stageOf().show(model, SETUP);
    clock.frame(0);
    clock.frame(1000);
    expect(model.update).toHaveBeenLastCalledWith(0.1);

    const capped = fakeModel();
    clock = new FakeClock();
    stageOf({ fps: 30 }).show(capped, SETUP);
    for (const now of [0, 16.7, 33.3, 50, 66.7]) clock.frame(now);
    expect(capped.draw).toHaveBeenCalledTimes(3);
    expect(capped.update.mock.calls[1]?.[0]).toBeCloseTo(0.0333);
  });

  test("pauses when paused, hidden or off screen, and steps from zero after", () => {
    const visibility = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", visibility);
    let observed: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          observed = callback;
        }
        observe() {}
        disconnect() {
          observed = null;
        }
      },
    );
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    clock.frame(0);
    expect(clock.pending.size).toBe(1);

    stage.pause();
    expect(clock.pending.size).toBe(0);
    stage.resume();
    expect(clock.pending.size).toBe(1);
    clock.frame(5000);
    expect(model.update).toHaveBeenLastCalledWith(0);

    visibility.hidden = true;
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(clock.pending.size).toBe(0);
    visibility.hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(clock.pending.size).toBe(1);

    (observed as ((entries: { isIntersecting: boolean }[]) => void) | null)?.([
      { isIntersecting: false },
    ]);
    expect(clock.pending.size).toBe(0);
    (observed as ((entries: { isIntersecting: boolean }[]) => void) | null)?.([
      { isIntersecting: true },
    ]);
    expect(clock.pending.size).toBe(1);

    stage.dispose();
    expect(clock.pending.size).toBe(0);
    expect(observed).toBeNull();
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(clock.pending.size).toBe(0);
  });

  test("a hidden page starts paused", () => {
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: true }));
    const stage = stageOf();
    stage.show(fakeModel(), SETUP);
    expect(clock.pending.size).toBe(0);
  });

  test("forwards ResizeObserver dimensions to model.setViewport and frames against them", () => {
    let resized: ((entries: { contentRect: { width: number; height: number } }[]) => void) | null =
      null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(
          callback: (entries: { contentRect: { width: number; height: number } }[]) => void,
        ) {
          resized = callback;
        }
        observe() {}
        disconnect() {
          resized = null;
        }
      },
    );

    const stage = stageOf();
    const box = { x: 700, y: 0, width: 660, height: 830 };
    stage.frame(box);

    (resized as ((entries: { contentRect: { width: number; height: number } }[]) => void) | null)?.(
      [{ contentRect: { width: 640, height: 360 } }],
    );
    const model = {
      ...fakeModel(),
      setViewport: vi.fn<NonNullable<AvatarModel["setViewport"]>>(),
    };
    stage.show(model, SETUP);
    expect(model.setViewport).toHaveBeenCalledWith(640, 360);
    clock.frame(0);
    expect(model.draw).toHaveBeenLastCalledWith(
      1,
      viewFor(box, INVENTORY.canvas, { width: 640, height: 360 }),
    );

    (resized as ((entries: { contentRect: { width: number; height: number } }[]) => void) | null)?.(
      [{ contentRect: { width: 800, height: 600 } }],
    );
    expect(model.setViewport).toHaveBeenLastCalledWith(800, 600);
    clock.frame(16);
    expect(model.draw).toHaveBeenLastCalledWith(
      1,
      viewFor(box, INVENTORY.canvas, { width: 800, height: 600 }),
    );

    // When window resize updates clientWidth/clientHeight before ResizeObserver fires, the next rAF
    // refreshes setViewport and framing immediately without a 1-frame stale draw.
    canvas.clientWidth = 240;
    canvas.clientHeight = 560;
    clock.frame(32);
    expect(model.setViewport).toHaveBeenLastCalledWith(240, 560);
    expect(model.draw).toHaveBeenLastCalledWith(
      1,
      viewFor(box, INVENTORY.canvas, { width: 240, height: 560 }),
    );

    stage.dispose();
    expect(resized).toBeNull();
  });
});

describe("her direction", () => {
  test("shows her mood, talks while she speaks, and plays each gesture once", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(
      direction({ mood: ["lazy", "happy"], speaking: true, gesture: { name: "nod", seq: 1 } }),
    );
    clock.frame(0);
    expect(model.setExpressions).toHaveBeenLastCalledWith(["sleepy", "smile"]);
    expect(model.play).toHaveBeenCalledWith("talk-id", 1, { loop: true });
    expect(model.play).toHaveBeenCalledWith("nod-id", 2, { priority: 2 });

    model.play.mockClear();
    model.setExpressions.mockClear();
    clock.frame(16);
    expect(model.play).not.toHaveBeenCalled();
    expect(model.setExpressions).not.toHaveBeenCalled();

    // A lent mood shows first when two can't fit.
    stage.direct(
      direction({
        mood: ["lazy", "happy"],
        pulse: "surprised",
        gesture: { name: "shake", seq: 2 },
      }),
    );
    clock.frame(32);
    expect(model.setExpressions).toHaveBeenLastCalledWith(["surprised", "sleepy"]);
    expect(model.play).toHaveBeenCalledWith(null, 1, { loop: true });
    expect(model.play).toHaveBeenCalledWith("shake-id", 2, { priority: 2 });
  });

  test("under reduced motion, keeps her face and mouth but plays no clip, idle included", () => {
    const stage = stageOf({ reducedMotion: true });
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ mood: ["sad"], speaking: true, gesture: { name: "nod", seq: 1 } }));
    stage.mouth({ read: () => 0.6 });
    clock.frame(0);
    expect(model.play).not.toHaveBeenCalled();
    expect(model.setExpressions).toHaveBeenLastCalledWith(["sad"]);
    expect(model.mouth).toHaveBeenLastCalledWith(0.6);
    expect(model.lookAt).toHaveBeenLastCalledWith(0, 0);
    stage.direct(direction({ looking: "away" }));
    clock.frame(16);
    expect(model.lookAt).toHaveBeenLastCalledWith(0.35, 0.45);
  });

  test("looks at the viewer, away, or around her", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ looking: "viewer" }));
    clock.frame(0);
    expect(model.lookAt).toHaveBeenLastCalledWith(0, 0);

    stage.direct(direction({ looking: "away" }));
    clock.frame(1000);
    const [x = 0, y = 0] = model.lookAt.mock.lastCall ?? [];
    expect(Math.abs(x - 0.35)).toBeLessThanOrEqual(0.04);
    expect(Math.abs(y - 0.45)).toBeLessThanOrEqual(0.03);

    stage.direct(direction({ looking: "idle" }));
    clock.frame(2000);
    expect(model.lookAt).toHaveBeenLastCalledWith(0.15, 0.15);
    random.mockReturnValue(0);
    clock.frame(6900);
    expect(model.lookAt).toHaveBeenLastCalledWith(0.15, 0.15);
    clock.frame(7000);
    expect(model.lookAt).toHaveBeenLastCalledWith(-0.15, -0.15);

    stage.gaze([0.5, -0.2]);
    clock.frame(7016);
    expect(model.lookAt).toHaveBeenLastCalledWith(0.5, -0.2);
  });

  test("follows the pointer across the canvas", () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.gaze("pointer");
    clock.frame(0);
    expect(model.lookAt).toHaveBeenLastCalledWith(0, 0);
    page.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 500, clientY: 50 }));
    clock.frame(16);
    expect(model.lookAt).toHaveBeenLastCalledWith(1, 1);
    page.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 200, clientY: 425 }));
    clock.frame(32);
    expect(model.lookAt).toHaveBeenLastCalledWith(-0.5, -0.5);
    stage.gaze("direction");
    page.dispatchEvent(Object.assign(new Event("pointermove"), { clientX: 500, clientY: 50 }));
    stage.gaze("pointer");
    clock.frame(48);
    expect(model.lookAt).toHaveBeenLastCalledWith(-0.5, -0.5);
  });

  test("moves her mouth as its source reads, shut without one", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    const read = vi.fn((_dt: number) => 0.7);
    stage.mouth({ read });
    clock.frame(0);
    clock.frame(20);
    expect(read).toHaveBeenLastCalledWith(0.02);
    expect(model.mouth).toHaveBeenLastCalledWith(0.7);
    stage.mouth({
      read: () => {
        throw new Error("the track ended");
      },
    });
    clock.frame(40);
    expect(model.mouth).toHaveBeenLastCalledWith(0);
    expect(model.dispose).not.toHaveBeenCalled();
    stage.mouth(null);
    clock.frame(60);
    expect(model.mouth).toHaveBeenLastCalledWith(0);
  });

  test("a new setup for the model shown changes her face without starting her clips over", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ mood: ["happy"], speaking: true }));
    clock.frame(0);
    expect(model.setExpressions).toHaveBeenLastCalledWith(["smile"]);
    model.play.mockClear();
    model.wear.mockClear();

    stage.show(model, resolveSetup(INVENTORY, { moods: { happy: ["sad"] } }));
    clock.frame(16);
    expect(model.play).not.toHaveBeenCalled();
    expect(model.wear).not.toHaveBeenCalled();
    expect(model.setExpressions).toHaveBeenLastCalledWith(["sad"]);
    expect(model.update).toHaveBeenLastCalledWith(0.016);

    // A clip the setup changed starts in the old one's place.
    stage.show(model, resolveSetup(INVENTORY, { gestures: { idle: "nod-id", talk: "shake-id" } }));
    clock.frame(32);
    expect(model.play.mock.calls).toEqual([
      ["nod-id", 0, { loop: true }],
      ["shake-id", 1, { loop: true }],
    ]);
  });

  test("a clip the new setup takes away stops, even once she has stopped speaking", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ speaking: true }));
    clock.frame(0);
    model.play.mockClear();

    stage.show(model, { ...SETUP, gestures: { ...SETUP.gestures, idle: null, talk: null } });
    clock.frame(16);
    expect(model.play.mock.calls).toEqual([
      [null, 0, { loop: true }],
      [null, 1, { loop: true }],
    ]);

    stage.show(model, SETUP);
    clock.frame(32);
    model.play.mockClear();
    // Her talk clip changes as she stops speaking, before a frame plays the new one.
    stage.show(model, resolveSetup(INVENTORY, { gestures: { talk: "shake-id" } }));
    stage.direct(direction({ speaking: false }));
    clock.frame(48);
    expect(model.play.mock.calls).toEqual([[null, 1, { loop: true }]]);
  });

  test("fades a mood's parameters in and out as PSD2Live fades expressions, over half a second", () => {
    const stage = stageOf();
    const model = fakeModel();
    const mouth = (value: number) => ({ id: "ParamMouthForm", value });
    stage.show(
      model,
      resolveSetup(INVENTORY, {
        moodParameters: {
          happy: [mouth(1)],
          sad: [mouth(-0.8), { id: "ParamEyeLSmile", value: -1 }],
        },
      }),
    );
    clock.frame(0);
    expect(model.hold).not.toHaveBeenCalled();
    const held = () => model.hold.mock.lastCall?.[0] ?? [];
    const weights = () => held().map((hold) => Number(hold.weight.toFixed(3)));

    stage.direct(direction({ mood: ["happy"] }));
    const rising: number[] = [];
    for (const now of [100, 200, 300, 400, 500]) {
      clock.frame(now);
      rising.push(...weights());
    }
    // The runtime's ease, 0.5 - 0.5·cos(π·t/0.5 s), a frame every 0.1 s.
    expect(rising).toEqual([0.095, 0.345, 0.655, 0.905, 1]);
    expect(held()).toEqual([{ ...mouth(1), weight: 1 }]);
    model.hold.mockClear();
    clock.frame(600);
    expect(model.hold).not.toHaveBeenCalled();

    // Another mood moves what both hold from one value to the other, and fades in what it adds.
    stage.direct(direction({ mood: ["sad"] }));
    for (const now of [700, 800, 850]) clock.frame(now);
    expect(held()).toEqual([
      { id: "ParamMouthForm", value: expect.closeTo(0.1, 5), weight: 1 },
      { id: "ParamEyeLSmile", value: -1, weight: expect.closeTo(0.5, 5) },
    ]);
    for (const now of [900, 1000, 1100]) clock.frame(now);
    expect(held()).toEqual([
      { id: "ParamMouthForm", value: -0.8, weight: 1 },
      { id: "ParamEyeLSmile", value: -1, weight: 1 },
    ]);

    // A lent mood's come first: its value wins where both hold a parameter.
    stage.direct(direction({ mood: ["sad"], pulse: "happy" }));
    for (const now of [1200, 1300, 1400, 1500, 1600]) clock.frame(now);
    expect(held()).toEqual([
      { id: "ParamMouthForm", value: 1, weight: 1 },
      { id: "ParamEyeLSmile", value: -1, weight: 1 },
    ]);

    // Neutral lets go of every one, fading out, and holds nothing once they have.
    stage.direct(direction({}));
    for (const now of [1700, 1800, 1850]) clock.frame(now);
    expect(weights()).toEqual([0.5, 0.5]);
    for (const now of [1900, 2000, 2100]) clock.frame(now);
    expect(model.hold).toHaveBeenLastCalledWith([]);
  });

  test("a setup shown in place sets a mood's parameters at once, as the owner edits them", () => {
    const stage = stageOf();
    const model = fakeModel();
    const happy = (value: number) =>
      resolveSetup(INVENTORY, {
        moodParameters: { happy: [{ id: "ParamMouthForm", value }] },
      });
    stage.show(model, happy(1));
    stage.direct(direction({ mood: ["happy"] }));
    clock.frame(0);
    expect(model.hold).toHaveBeenLastCalledWith([{ id: "ParamMouthForm", value: 1, weight: 1 }]);
    stage.show(model, happy(0.25));
    clock.frame(16);
    expect(model.hold).toHaveBeenLastCalledWith([{ id: "ParamMouthForm", value: 0.25, weight: 1 }]);
    stage.show(model, resolveSetup(INVENTORY));
    clock.frame(32);
    expect(model.hold).toHaveBeenLastCalledWith([]);

    // A model shown anew holds nothing until its first frame says so.
    const next = fakeModel();
    stage.show(next, happy(0.5));
    clock.frame(48);
    expect(next.hold.mock.calls).toEqual([[[{ id: "ParamMouthForm", value: 0.5, weight: 1 }]]]);
  });

  test("turns her as far as each setup's look says, applied once per setup shown", () => {
    const stage = stageOf();
    const first = fakeModel();
    stage.show(first, resolveSetup(INVENTORY, { look: 0.4 }));
    clock.frame(0);
    clock.frame(16);
    expect(first.lookStrength.mock.calls).toEqual([[0.4]]);

    stage.show(first, resolveSetup(INVENTORY, { look: 0.4, moods: { happy: ["sad"] } }));
    clock.frame(32);
    stage.show(first, resolveSetup(INVENTORY));
    clock.frame(48);
    expect(first.lookStrength.mock.calls).toEqual([[0.4], [0.4], [1]]);

    const second = fakeModel();
    stage.show(second, resolveSetup(INVENTORY, { look: 0 }));
    clock.frame(64);
    expect(second.lookStrength.mock.calls).toEqual([[0]]);
  });

  test("dresses each model shown in the outfit", () => {
    const stage = stageOf();
    const outfit = { poses: [{ group: 0, entry: 1 }], parameters: [], hiddenParts: [] };
    stage.wear(outfit);
    const first = fakeModel();
    stage.show(first, SETUP);
    clock.frame(0);
    expect(first.wear).toHaveBeenCalledWith(outfit);
    stage.wear(null);
    clock.frame(16);
    expect(first.wear).toHaveBeenLastCalledWith(null);
    const second = fakeModel();
    stage.show(second, SETUP);
    clock.frame(32);
    expect(second.wear).toHaveBeenCalledWith(null);
  });
});

describe("a nod or a shake with no clip", () => {
  const CLIPLESS = { ...SETUP, gestures: { ...SETUP.gestures, nod: null, shake: null } };
  const held = (model: ReturnType<typeof fakeModel>) => model.hold.mock.lastCall?.[0] ?? [];

  test("a nod dips her head's AngleY and brings it back in half a second, then lets go", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, CLIPLESS);
    stage.direct(direction({ gesture: { name: "nod", seq: 1 } }));
    clock.frame(1000);
    expect(model.hold).not.toHaveBeenCalled();
    clock.frame(1062.5);
    expect(held(model)).toEqual([
      { id: "ParamAngleY", value: -10.5, weight: expect.closeTo(0.146, 3) },
    ]);
    for (const now of [1125, 1187.5, 1250]) clock.frame(now);
    expect(held(model)).toEqual([{ id: "ParamAngleY", value: -10.5, weight: 1 }]);
    for (const now of [1312.5, 1375]) clock.frame(now);
    expect(held(model)).toEqual([
      { id: "ParamAngleY", value: -10.5, weight: expect.closeTo(0.5, 5) },
    ]);
    for (const now of [1437.5, 1500]) clock.frame(now);
    expect(model.hold).toHaveBeenLastCalledWith([]);
    // The gesture layer is stopped, and no clip plays on it.
    expect(model.play.mock.calls.filter(([, layer]) => layer === 2)).toEqual([[null, 2]]);
    expect(model.roleParameters.mock.calls).toEqual([["AngleY"]]);
  });

  test("a pause holds a nod where it is, as it holds her clips", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, CLIPLESS);
    stage.direct(direction({ gesture: { name: "nod", seq: 1 } }));
    for (const now of [0, 62.5, 125]) clock.frame(now);
    const before = held(model);
    stage.pause();
    stage.resume();
    clock.frame(60_000);
    expect(held(model)).toEqual(before);
    for (const now of [60_062.5, 60_125, 60_187.5, 60_250, 60_312.5]) clock.frame(now);
    expect(held(model)).not.toEqual([]);
    clock.frame(60_375);
    expect(model.hold).toHaveBeenLastCalledWith([]);
  });

  test("a shake turns her AngleX side to side twice in 0.7 s, then lets go", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, CLIPLESS);
    stage.direct(direction({ gesture: { name: "shake", seq: 1 } }));
    clock.frame(0);
    // Frames 87.5 ms apart, under the 0.1 s a frame steps her at most.
    let time = 0;
    const until = (now: number) => {
      while (time < now) {
        time = Math.min(time + 87.5, now);
        clock.frame(time);
      }
    };
    const at = (now: number) => {
      until(now);
      const [hold] = held(model);
      return [hold?.id, Number(hold?.value.toFixed(2)), Number(hold?.weight.toFixed(3))];
    };
    // A quarter turn's swing is the deepest; the turns at either end start and end softly.
    expect(at(87.5)).toEqual(["ParamAngleX", 10.5, 0.383]);
    expect(at(262.5)).toEqual(["ParamAngleX", -10.5, 0.924]);
    expect(at(437.5)).toEqual(["ParamAngleX", 10.5, 0.924]);
    expect(at(612.5)).toEqual(["ParamAngleX", -10.5, 0.383]);
    until(700);
    expect(model.hold).toHaveBeenLastCalledWith([]);
  });

  test("a new gesture replaces one still playing, a clip of the gesture layer included", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, CLIPLESS);
    // A clip a page played on the gesture layer, as Studio's Test tab does, stops as well.
    model.play("shake-id", 2, { priority: 2 });
    stage.direct(direction({ gesture: { name: "nod", seq: 1 } }));
    clock.frame(0);
    expect(model.play).toHaveBeenLastCalledWith(null, 2);
    clock.frame(100);
    stage.direct(direction({ gesture: { name: "shake", seq: 2 } }));
    clock.frame(200);
    clock.frame(300);
    expect(held(model).map(({ id }) => id)).toEqual(["ParamAngleX"]);

    // Her nod has a clip but her shake none: each ends the other.
    stage.show(model, { ...SETUP, gestures: { ...SETUP.gestures, shake: null } });
    stage.direct(direction({ gesture: { name: "nod", seq: 3 } }));
    clock.frame(400);
    expect(model.play).toHaveBeenLastCalledWith("nod-id", 2, { priority: 2 });
    expect(model.hold).toHaveBeenLastCalledWith([]);
    stage.direct(direction({ gesture: { name: "shake", seq: 4 } }));
    clock.frame(500);
    expect(model.play).toHaveBeenLastCalledWith(null, 2);
    clock.frame(600);
    expect(held(model).map(({ id }) => id)).toEqual(["ParamAngleX"]);
  });

  test("goes over a mood that holds her head", () => {
    const stage = stageOf();
    const model = fakeModel();
    stage.show(model, {
      ...CLIPLESS,
      moodParameters: { ...CLIPLESS.moodParameters, shy: [{ id: "ParamAngleY", value: -5 }] },
    });
    stage.direct(direction({ mood: ["shy"], gesture: { name: "nod", seq: 1 } }));
    for (const now of [0, 100, 200, 250]) clock.frame(now);
    expect(held(model)).toEqual([
      { id: "ParamAngleY", value: -5, weight: 1 },
      { id: "ParamAngleY", value: -10.5, weight: 1 },
    ]);
  });

  test("none of its own under reduced motion, but one a page asks for, clip or none", () => {
    const stage = stageOf({ reducedMotion: true });
    const model = fakeModel();
    stage.show(model, CLIPLESS);
    stage.direct(direction({ gesture: { name: "nod", seq: 1 } }));
    clock.frame(0);
    clock.frame(100);
    expect(model.hold).not.toHaveBeenCalled();

    stage.gesture("shake");
    clock.frame(200);
    clock.frame(300);
    expect(held(model).map(({ id }) => id)).toEqual(["ParamAngleX"]);
    stage.show(model, SETUP);
    stage.gesture("nod");
    clock.frame(400);
    expect(model.play).toHaveBeenLastCalledWith("nod-id", 2, { priority: 2 });
    // The idle and talk gestures have no head movement to fall back on.
    stage.show(model, { ...SETUP, gestures: { ...SETUP.gestures, idle: null } });
    model.play.mockClear();
    stage.gesture("idle");
    clock.frame(500);
    expect(model.play).not.toHaveBeenCalled();
  });
});

describe("models and errors", () => {
  test("showing a model disposes the one before", () => {
    const stage = stageOf();
    const first = fakeModel();
    const second = fakeModel();
    stage.show(first, SETUP);
    stage.show(second, SETUP);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(stage.model).toBe(second);
    stage.show(second, SETUP);
    expect(second.dispose).not.toHaveBeenCalled();
    stage.dispose();
    expect(second.dispose).toHaveBeenCalledTimes(1);
    const late = fakeModel();
    stage.show(late, SETUP);
    expect(late.dispose).toHaveBeenCalledTimes(1);
    expect(stage.model).toBeNull();
  });

  test("a model that throws is disposed and reported once", () => {
    const onError = vi.fn();
    const stage = stageOf({ onError });
    const model = fakeModel();
    model.update.mockImplementation(() => {
      throw new AvatarError("trap", "unreachable");
    });
    stage.show(model, SETUP);
    clock.frame(0);
    expect(model.dispose).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "trap" }));
    expect(stage.model).toBeNull();
    expect(clock.pending.size).toBe(0);

    const plain = fakeModel();
    plain.draw.mockImplementation(() => {
      throw new TypeError("detached");
    });
    stage.show(plain, SETUP);
    clock.frame(16);
    const error = onError.mock.lastCall?.[0] as AvatarError;
    expect(error).toBeInstanceOf(AvatarError);
    expect([error.code, error.message]).toEqual(["trap", "detached"]);
  });

  test("a lost WebGL context counts the same", () => {
    const onError = vi.fn();
    const stage = stageOf({ onError });
    const model = fakeModel();
    stage.show(model, SETUP);
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(model.dispose).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "lost" }));
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test("alphaAt reads right after the next draw, and 0 with no model", async () => {
    const stage = stageOf();
    expect(await stage.alphaAt(1, 2)).toBe(0);
    const model = fakeModel();
    stage.show(model, SETUP);
    const alpha = stage.alphaAt(300, 200);
    clock.frame(0);
    expect(await alpha).toBe(0.5);
    expect(model.alphaAt).toHaveBeenCalledWith(300, 200);
    const [drawn] = model.draw.mock.invocationCallOrder;
    const [read] = model.alphaAt.mock.invocationCallOrder;
    expect(read).toBeGreaterThan(drawn ?? Number.POSITIVE_INFINITY);

    const pending = stage.alphaAt(300, 200);
    stage.dispose();
    expect(await pending).toBe(0);
  });

  test("alphaAt awaits Promise<number> models and resolves 0 on model swap or rejection", async () => {
    const stage = stageOf();
    let resolveAlpha!: (value: number) => void;
    const model = fakeModel();
    model.alphaAt.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolveAlpha = resolve;
        }),
    );
    stage.show(model, SETUP);

    const first = stage.alphaAt(220, 180);
    clock.frame(0);
    resolveAlpha(0.85);
    expect(await first).toBe(0.85);

    const stale = stage.alphaAt(220, 180);
    clock.frame(16);
    const resolveStale = resolveAlpha;
    const next = fakeModel();
    next.alphaAt.mockImplementation(() => Promise.reject(new Error("readback lost")));
    stage.show(next, SETUP);
    resolveStale(0.95);
    expect(await stale).toBe(0);

    const rejected = stage.alphaAt(220, 180);
    clock.frame(32);
    expect(await rejected).toBe(0);
    stage.dispose();
  });

  test("hitTest awaits sync or async model.hitTest and reports failures once", async () => {
    const onError = vi.fn();
    const stage = stageOf({ onError });
    expect(await stage.hitTest(200, 150)).toBeNull();

    const syncModel = fakeModel();
    syncModel.hitTest.mockReturnValue("HitAreaHead");
    stage.show(syncModel, SETUP);
    expect(await stage.hitTest(200, 150)).toBe("HitAreaHead");
    expect(syncModel.hitTest).toHaveBeenCalledWith(200, 150);

    syncModel.hitTest.mockImplementation(() => {
      throw new Error("sync hit failure");
    });
    expect(await stage.hitTest(200, 150)).toBeNull();
    expect(syncModel.dispose).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: "trap", message: "sync hit failure" }),
    );

    let resolveHit!: (area: string | null) => void;
    const asyncModel = fakeModel();
    asyncModel.hitTest.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveHit = resolve;
        }),
    );
    stage.show(asyncModel, SETUP);
    const hit = stage.hitTest(310, 240);
    expect(asyncModel.hitTest).toHaveBeenCalledWith(310, 240);
    resolveHit("HitAreaHead");
    expect(await hit).toBe("HitAreaHead");

    const superseded = stage.hitTest(310, 240);
    const finishSuperseded = resolveHit;
    const failingAsync = fakeModel();
    failingAsync.hitTest.mockImplementation(() =>
      Promise.reject(new AvatarError("trap", "worker unreachable")),
    );
    stage.show(failingAsync, SETUP);
    finishSuperseded("HitAreaHead");
    expect(await superseded).toBeNull();

    expect(await stage.hitTest(100, 100)).toBeNull();
    expect(failingAsync.dispose).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: "trap", message: "worker unreachable" }),
    );
  });

  test("model.onTrap routes asynchronous 'lost' and 'trap' errors to onError once", async () => {
    const onError = vi.fn();
    const stage = stageOf({ onError });

    let triggerFirst!: (error: AvatarError) => void;
    const first = {
      ...fakeModel(),
      onTrap: vi.fn<NonNullable<AvatarModel["onTrap"]>>((handler) => {
        triggerFirst = handler;
      }),
    };
    stage.show(first, SETUP);
    const pendingAlpha = stage.alphaAt(120, 140);
    expect(clock.pending.size).toBe(1);

    triggerFirst(new AvatarError("lost", "The GPU context was lost"));
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(stage.model).toBeNull();
    expect(clock.pending.size).toBe(0);
    expect(await pendingAlpha).toBe(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: "lost", message: "The GPU context was lost" }),
    );
    triggerFirst(new AvatarError("lost", "duplicate"));
    expect(onError).toHaveBeenCalledTimes(1);

    let triggerReplaced!: (error: AvatarError) => void;
    const replaced = {
      ...fakeModel(),
      onTrap: vi.fn<NonNullable<AvatarModel["onTrap"]>>((handler) => {
        triggerReplaced = handler;
      }),
    };
    let triggerActive!: (error: AvatarError) => void;
    const active = {
      ...fakeModel(),
      onTrap: vi.fn<NonNullable<AvatarModel["onTrap"]>>((handler) => {
        triggerActive = handler;
      }),
    };
    stage.show(replaced, SETUP);
    stage.show(active, SETUP);

    triggerReplaced(new AvatarError("trap", "stale worker trap"));
    expect(stage.model).toBe(active);
    expect(onError).toHaveBeenCalledTimes(1);

    triggerActive(new AvatarError("trap", "wasm unreachable"));
    expect(active.dispose).toHaveBeenCalledTimes(1);
    expect(stage.model).toBeNull();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: "trap", message: "wasm unreachable" }),
    );
  });
});

describe("motion variation across stages", () => {
  test("pace scales updates, fades, gestures and saccades while mouth stays on real time", () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    const stage = stageOf({ pace: 0.8, offset: 5, sway: 1.1, away: [-0.3, 0.4] });
    const model = fakeModel();
    const read = vi.fn((_dt: number) => 0.5);
    stage.mouth({ read });
    stage.show(
      model,
      resolveSetup(INVENTORY, {
        look: 0.6,
        moodParameters: { happy: [{ id: "ParamMouthForm", value: 1 }] },
      }),
    );
    clock.frame(0);
    // Idle starts before advance so both her Idle clip and her breathing jump to the offset.
    const [played] = model.play.mock.invocationCallOrder;
    const [advanced] = model.advance.mock.invocationCallOrder;
    expect(advanced).toBeGreaterThan(played ?? Number.POSITIVE_INFINITY);
    expect(model.advance).toHaveBeenCalledTimes(1);
    expect(model.advance).toHaveBeenCalledWith(5);
    expect(model.lookStrength).toHaveBeenCalledWith(0.6, { sway: 1.1 });

    // A setup edited in place does not advance her phase again.
    stage.show(model, resolveSetup(INVENTORY, { look: 0.6 }));
    clock.frame(50);
    expect(model.advance).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith(0.05);
    expect(model.update).toHaveBeenLastCalledWith(expect.closeTo(0.04, 6));

    // At pace 0.8, the 5 s max saccade dwell lasts 6250 ms.
    expect(model.lookAt).toHaveBeenLastCalledWith(0.15, 0.15);
    vi.spyOn(Math, "random").mockReturnValue(0);
    clock.frame(6200);
    expect(model.lookAt).toHaveBeenLastCalledWith(0.15, 0.15);
    clock.frame(6300);
    expect(model.lookAt).toHaveBeenLastCalledWith(-0.15, -0.15);

    stage.direct(direction({ looking: "away" }));
    clock.frame(6400);
    const [ax = 0, ay = 0] = model.lookAt.mock.lastCall ?? [];
    expect(Math.abs(ax - -0.3)).toBeLessThanOrEqual(0.04);
    expect(Math.abs(ay - 0.4)).toBeLessThanOrEqual(0.03);
  });

  test("skips offset under reduced motion and aims away without drifting", () => {
    const stage = stageOf({ reducedMotion: true, offset: 6, away: [-0.32, 0.48] });
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ looking: "away" }));
    clock.frame(0);
    clock.frame(100);
    expect(model.advance).not.toHaveBeenCalled();
    expect(model.lookAt).toHaveBeenLastCalledWith(-0.32, 0.48);
  });

  test("reaction delays listener gestures in real time while speaking and asked ones fire at once", () => {
    const stage = stageOf({ pace: 0.8, reaction: 0.2 });
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ gesture: { name: "nod", seq: 1 } }));
    clock.frame(0);
    model.play.mockClear();

    clock.frame(100);
    clock.frame(190);
    expect(model.play).not.toHaveBeenCalled();
    clock.frame(200);
    expect(model.play).toHaveBeenCalledWith("nod-id", 2, { priority: 2 });

    // Speaking cues land with her voice, without waiting out listener reaction time.
    model.play.mockClear();
    stage.direct(direction({ speaking: true, gesture: { name: "nod", seq: 2 } }));
    clock.frame(220);
    expect(model.play).toHaveBeenCalledWith("nod-id", 2, { priority: 2 });

    // Studio's Play fires immediately too, cancelling any pending listener reaction.
    stage.direct(direction({ speaking: false, gesture: { name: "nod", seq: 3 } }));
    clock.frame(240);
    model.play.mockClear();
    stage.gesture("shake");
    clock.frame(260);
    expect(model.play).toHaveBeenCalledWith("shake-id", 2, { priority: 2 });
    model.play.mockClear();
    clock.frame(360);
    clock.frame(460);
    expect(model.play).not.toHaveBeenCalled();

    // Starting to speak, or a reset clearing gesture to null, drops a pending listener reaction.
    stage.direct(direction({ speaking: false, gesture: { name: "nod", seq: 4 } }));
    clock.frame(500);
    model.play.mockClear();
    stage.direct(direction({ speaking: true, gesture: { name: "nod", seq: 4 } }));
    for (const now of [550, 650, 750]) clock.frame(now);
    expect(model.play).not.toHaveBeenCalledWith("nod-id", 2, { priority: 2 });

    stage.direct(direction({ speaking: false, gesture: { name: "nod", seq: 5 } }));
    clock.frame(800);
    model.play.mockClear();
    stage.direct(direction({ speaking: false, gesture: null }));
    for (const now of [900, 1000, 1100]) clock.frame(now);
    expect(model.play).not.toHaveBeenCalledWith("nod-id", 2, { priority: 2 });
  });

  test("a gesture queued on frame 0 starts after offset advances idle", () => {
    const stage = stageOf({ offset: 5, away: [Number.NaN, 0.45] });
    const model = fakeModel();
    stage.show(model, SETUP);
    stage.direct(direction({ looking: "away", speaking: true, gesture: { name: "nod", seq: 1 } }));
    clock.frame(0);
    const nodOrder =
      model.play.mock.invocationCallOrder[
        model.play.mock.calls.findIndex(([clip]) => clip === "nod-id")
      ];
    const [advanced] = model.advance.mock.invocationCallOrder;
    expect(nodOrder).toBeGreaterThan(advanced ?? Number.POSITIVE_INFINITY);
    const [ax = 0, ay = 0] = model.lookAt.mock.lastCall ?? [];
    expect(Number.isFinite(ax) && Number.isFinite(ay)).toBe(true);
  });

  test("stageMotions spreads pace, phase, sway, away side and reaction across a cast", () => {
    expect(stageMotions(0)).toEqual([]);
    expect(stageMotions(0.5)).toEqual([]);
    expect(stageMotions(Number.POSITIVE_INFINITY)).toEqual([]);
    let state = 12345;
    const random = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
    const solo = stageMotions(1, random);
    expect(solo).toHaveLength(1);
    expect(solo[0]?.reaction).toBe(0);

    for (let trial = 0; trial < 20; trial++) {
      const pair = stageMotions(2, random);
      const [a, b] = pair;
      expect(Math.abs((a?.pace ?? 1) - (b?.pace ?? 1))).toBeGreaterThan(0.05);
      const phaseGap = Math.abs((a?.offset ?? 0) - (b?.offset ?? 0));
      expect(Math.min(phaseGap, 12 - phaseGap)).toBeGreaterThan(1.5);
      expect(Math.abs((a?.sway ?? 1) - (b?.sway ?? 1))).toBeGreaterThan(0.05);
      expect(Math.sign(a?.away?.[0] ?? 0)).toBe(-Math.sign(b?.away?.[0] ?? 0));
      expect(Math.abs((a?.reaction ?? 0) - (b?.reaction ?? 0))).toBeGreaterThan(0.02);
    }

    const six = stageMotions(6, random);
    expect(six).toHaveLength(6);
    expect(new Set(six.map((m) => m.pace)).size).toBe(6);
    expect(new Set(six.map((m) => m.sway)).size).toBe(6);
    expect(six.filter((m) => (m.away?.[0] ?? 0) < 0)).toHaveLength(3);
    expect(six.filter((m) => (m.away?.[0] ?? 0) > 0)).toHaveLength(3);
  });
});

describe("motion pools on a VRM model", () => {
  const BYTES = new Uint8Array([1]);
  const MOTIONS = ["calm", "sway", "perch", "chat", "bow", "beam"].map((id) => ({
    id,
    bytes: BYTES,
  }));

  function vrmModel() {
    return {
      ...fakeModel(),
      kind: "vrm" as const,
      motions: vi.fn<NonNullable<AvatarModel["motions"]>>(),
    };
  }

  const POOLED = resolveSetup(INVENTORY, {
    motions: {
      idle: ["calm", "sway"],
      sit: ["perch"],
      talk: ["chat"],
      nod: ["bow"],
      happy: ["beam"],
    },
  });

  const layerCalls = (model: ReturnType<typeof vrmModel>, layer: number) =>
    model.play.mock.calls.filter(([, at]) => at === layer);

  test("her idle pool plays in place of the model's own idle, the next one after a while", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    stage.show(model, POOLED);
    clock.frame(0);
    expect(model.motions).toHaveBeenCalledWith(MOTIONS);
    const [first] = layerCalls(model, 0);
    expect(first?.[0]).toMatch(/^motion:(calm|sway)$/);
    expect(first?.[2]).toEqual({ loop: true, fade: 0.25, plant: true });
    model.play.mockClear();
    for (let now = 100; now <= 17_000; now += 100) clock.frame(now);
    const [next] = layerCalls(model, 0);
    expect(next?.[0]).toMatch(/^motion:(calm|sway)$/);
    expect(next?.[0]).not.toBe(first?.[0]);
    expect((next![2] as { fade: number }).fade).toBeGreaterThanOrEqual(2);
  });

  test("a previewed motion plays once on the gesture layer, seated as her sit stance would", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    stage.show(model, POOLED);
    clock.frame(0);
    stage.playMotion("perch", { seat: true });
    clock.frame(100);
    expect(layerCalls(model, 2)).toEqual([
      ["motion:perch", 2, { fade: 0.25, seat: true, plant: false }],
    ]);
  });

  test("a stance holds her body: no talk motion, and while she sits her reactions show on her face", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    stage.show(model, POOLED);
    stage.stance("sit");
    stage.direct(direction({ speaking: true }));
    clock.frame(0);
    expect(model.play).toHaveBeenCalledWith("motion:perch", 0, {
      loop: true,
      fade: 0.45,
      mirror: false,
      seat: true,
    });
    expect(layerCalls(model, 1)).toEqual([]);
    stage.gesture("tap-head");
    clock.frame(100);
    // The nod pool's motion would move her body: her head nods by itself.
    expect(layerCalls(model, 2)).toEqual([
      [null, 2, { fade: 0.45 }],
      [null, 2],
    ]);
    stage.stance(null);
    clock.frame(200);
    expect(layerCalls(model, 0).at(-1)?.[2]).toEqual({ loop: true, fade: 0.45, plant: true });
    expect(layerCalls(model, 1)).toEqual([
      ["motion:chat", 1, { loop: true, fade: 0.25, plant: true }],
    ]);
  });

  test("a stance stops a reaction still moving her body, and holds it through the next", () => {
    const held = resolveSetup(INVENTORY, {
      motions: { drag: ["perch"], doze: ["perch"], sit: ["perch"], peek: ["perch"], nod: ["bow"] },
    });
    for (const [stance, fade] of [
      ["drag", 0.25],
      ["doze", 1],
      ["sit", 0.45],
      ["peek", 0.25],
    ] as const) {
      clock = new FakeClock();
      const stage = stageOf();
      const model = vrmModel();
      stage.motions(MOTIONS);
      stage.show(model, held);
      clock.frame(0);
      stage.gesture("tap-head");
      clock.frame(100);
      expect(layerCalls(model, 2)).toEqual([["motion:bow", 2, { fade: 0.25, plant: true }]]);
      // Picked up, dozing, or dropped on an edge while the tap's reaction plays.
      stage.stance(stance);
      clock.frame(200);
      expect(layerCalls(model, 2).at(-1)).toEqual([null, 2, { fade }]);
      stage.gesture("tap-head");
      clock.frame(300);
      expect(layerCalls(model, 2).at(-1)).toEqual([null, 2]);
    }
  });

  test("a stance shows while its pool has a motion, and one deleted as she sits lets her go", () => {
    const stage = stageOf();
    const model = vrmModel();
    // A model with no clips of its own, and no idle motion chosen for it.
    const perched = resolveSetup(
      { ...INVENTORY, clips: [] },
      { motions: { idle: [], sit: ["perch"] } },
    );
    stage.motions(MOTIONS);
    stage.show(model, perched);
    stage.stance("peek");
    clock.frame(0);
    expect(stage.shownStance).toBeNull();
    stage.stance("sit");
    clock.frame(100);
    expect(stage.shownStance).toBe("sit");
    stage.motions(MOTIONS.filter(({ id }) => id !== "perch"));
    clock.frame(200);
    expect(stage.shownStance).toBeNull();
    expect(layerCalls(model, 0).at(-1)).toEqual([null, 0, { loop: true, fade: 0.45 }]);
  });

  test("while her pools' motions pose her, a nod turns her head in place of the model's own clip", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    // Her idle pool plays, and her nod has none: the model's Nod clip would wait under it.
    stage.show(model, resolveSetup(INVENTORY, { motions: { idle: ["calm"] } }));
    clock.frame(0);
    stage.gesture("nod");
    clock.frame(100);
    expect(layerCalls(model, 2)).toEqual([[null, 2]]);
    clock.frame(200);
    expect(model.hold.mock.lastCall?.[0]).toEqual([
      expect.objectContaining({ id: "ParamAngleY", value: -10.5 }),
    ]);
    // With no idle motion, the model's own idle and nod clips play.
    const own = vrmModel();
    stage.show(own, resolveSetup(INVENTORY, { motions: { idle: [] } }));
    clock.frame(300);
    stage.gesture("nod");
    clock.frame(400);
    expect(layerCalls(own, 2)).toEqual([[SETUP.gestures.nod, 2, { priority: 2 }]]);
    // With no idle motion either, her talk pool's motion poses her while she speaks.
    const talking = vrmModel();
    stage.show(talking, resolveSetup(INVENTORY, { motions: { idle: [], talk: ["chat"] } }));
    stage.direct(direction({ speaking: true }));
    clock.frame(500);
    stage.gesture("nod");
    clock.frame(600);
    expect(layerCalls(talking, 1)).toEqual([["motion:chat", 1, expect.any(Object)]]);
    expect(layerCalls(talking, 2)).toEqual([[null, 2]]);
  });

  test("a reaction with no motions falls back to its nod; one with no fallback does nothing", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    stage.show(model, POOLED);
    clock.frame(0);
    stage.gesture("pat-head");
    clock.frame(100);
    expect(layerCalls(model, 2)).toEqual([["motion:bow", 2, { fade: 0.25, plant: true }]]);
    model.play.mockClear();
    stage.gesture("tap-body");
    clock.frame(200);
    expect(layerCalls(model, 2)).toEqual([]);
  });

  test("a mood that comes plays its motion once, unless a gesture comes with it", () => {
    const stage = stageOf();
    const model = vrmModel();
    stage.motions(MOTIONS);
    stage.show(model, POOLED);
    clock.frame(0);
    stage.direct(direction({ mood: ["happy"] }));
    clock.frame(100);
    clock.frame(200);
    expect(layerCalls(model, 2)).toEqual([["motion:beam", 2, { fade: 0.25, plant: true }]]);
    model.play.mockClear();
    stage.direct(direction({ mood: [] }));
    clock.frame(300);
    stage.direct(direction({ mood: ["happy"], gesture: { name: "nod", seq: 1 } }));
    clock.frame(400);
    expect(layerCalls(model, 2)).toEqual([["motion:bow", 2, { fade: 0.25, plant: true }]]);
  });

  test("under reduced motion, or on a model of another kind, the pools play nothing", () => {
    const reduced = stageOf({ reducedMotion: true });
    const model = vrmModel();
    reduced.motions(MOTIONS);
    reduced.show(model, POOLED);
    reduced.stance("sit");
    clock.frame(0);
    expect(model.motions).not.toHaveBeenCalled();
    expect(model.play).not.toHaveBeenCalled();

    const stage = stageOf();
    const psd2live = fakeModel();
    stage.motions(MOTIONS);
    stage.show(psd2live, POOLED);
    clock.frame(100);
    expect(psd2live.play.mock.calls).toEqual([["idle-id", 0, { loop: true }]]);
  });
});

describe("her lean", () => {
  function leaning() {
    return {
      ...fakeModel(),
      kind: "vrm" as const,
      lean: vi.fn<NonNullable<AvatarModel["lean"]>>(),
    };
  }

  /**
   * Her side lean (or with `at` 2, her flinch) the model was last given, each frame from `from`
   * until `to`, 30 a second.
   */
  function framesUntil(
    model: ReturnType<typeof leaning>,
    from: number,
    to: number,
    at: 0 | 2 = 0,
  ): number[] {
    const seen: number[] = [];
    for (let now = from; now <= to; now += 1000 / 30) {
      clock.frame(now);
      seen.push(model.lean.mock.calls.at(-1)?.[at] ?? 0);
    }
    return seen;
  }

  test("dragged, she leans against her window's speed on a spring, and settles once let go", () => {
    const stage = stageOf();
    const model = leaning();
    stage.show(model, SETUP);
    // Dragged right at 1000 DIP a second: she turns clockwise, her feet trailing.
    stage.swing(1000, 0);
    framesUntil(model, 0, 2000);
    expect(model.lean.mock.calls.at(-1)?.[0]).toBeCloseTo(-0.2, 2);
    stage.swing(0, 0);
    const after = framesUntil(model, 2000 + 1000 / 30, 6000);
    // She swings past upright before she settles there.
    expect(Math.max(...after)).toBeGreaterThan(0.02);
    expect(model.lean.mock.calls.at(-1)).toEqual([0, 0, 0]);
  });

  test("a poke at her right flinches her upper body away from it, counterclockwise, her lean left be", () => {
    const stage = stageOf();
    const model = leaning();
    stage.show(model, SETUP);
    clock.frame(0);
    stage.poke(1);
    const seen = framesUntil(model, 1000 / 30, 4000, 2);
    expect(Math.max(...seen)).toBeGreaterThan(0.05);
    expect(model.lean.mock.calls.every(([z, x]) => z === 0 && x === 0)).toBe(true);
    expect(model.lean.mock.calls.at(-1)).toEqual([0, 0, 0]);
  });

  test("under reduced motion she never leans", () => {
    const stage = stageOf({ reducedMotion: true });
    const model = leaning();
    stage.show(model, SETUP);
    stage.swing(1000, 0);
    stage.poke(1);
    framesUntil(model, 0, 1000);
    expect(model.lean).not.toHaveBeenCalled();
  });
});
