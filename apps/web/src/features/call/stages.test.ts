import type {
  AvatarModel,
  AvatarStageOptions,
  Direction,
  MouthSource,
  ResolvedSetup,
} from "@laplace.live/eidolon-sdk/avatar";
import { describe, expect, test, vi } from "vitest";
import { castMember, MODEL } from "@/test/call";
import type { LoadedModel } from "./cast";
import { CallStages, type StageLike, type StageLoad, type StageParts } from "./stages";
import { type CallTarget, type CastMember, chatTarget, soloTarget } from "./target";

const [MILKY, HAZEL, ROSE] = ["milky-green", "hazel", "rose"].map((id) =>
  castMember(id, id, id, MODEL),
) as [CastMember, CastMember, CastMember];
/** Has no model, so no stage. */
const ASH = castMember("ash", "ash", "ash");

class FakeStage implements StageLike {
  readonly calls: string[] = [];
  readonly directed: Direction[] = [];
  source: MouthSource | null = null;
  disposed = 0;
  readonly options: AvatarStageOptions;
  constructor(options: AvatarStageOptions) {
    this.options = options;
  }
  show() {
    this.calls.push("show");
  }
  motions() {
    this.calls.push("motions");
  }
  frame() {
    this.calls.push("frame");
  }
  direct(direction: Direction) {
    this.directed.push(direction);
  }
  mouth(source: MouthSource | null) {
    this.calls.push("mouth");
    this.source = source;
  }
  wear() {
    this.calls.push("wear");
  }
  dispose() {
    this.disposed += 1;
  }
}

function fakeSignals() {
  const listeners = new Set<() => void>();
  const speaking = new Set<string>();
  const meter: MouthSource = { read: () => 0.5 };
  return {
    meter,
    speaking,
    mouth: meter as MouthSource | null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    direction: (persona?: string): Direction => ({
      persona: persona ?? null,
      mood: [],
      pulse: null,
      speaking: speaking.has(persona ?? "solo"),
      listening: false,
      thinking: false,
      looking: "idle",
      gesture: null,
    }),
    notify() {
      for (const listener of listeners) listener();
    },
  };
}

function loadedModel() {
  return {
    model: { dispose: vi.fn() } as unknown as AvatarModel,
    setup: {} as ResolvedSetup,
    box: { x: 0, y: 0, width: 100, height: 120 },
    outfit: null,
    motions: [],
  } satisfies LoadedModel;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A call's stages over fakes, each member's model settled by the test. */
function call({ code = Promise.resolve() }: { code?: Promise<void> } = {}) {
  const removed: string[] = [];
  const stages: FakeStage[] = [];
  const parts: StageParts = {
    canvas: (persona) => ({ remove: () => removed.push(persona) }) as unknown as HTMLCanvasElement,
    stage: async (_canvas, options) => {
      await code;
      const stage = new FakeStage(options);
      stages.push(stage);
      return stage;
    },
  };
  const signals = fakeSignals();
  const cast = new CallStages(signals, parts);
  const models = new Map<string, PromiseWithResolvers<LoadedModel | null>>();
  return {
    cast,
    signals,
    stages,
    removed,
    models,
    async place(target: CallTarget, how: Partial<StageLoad> = {}) {
      cast.load(target, {
        reducedMotion: false,
        load: ({ id }) => {
          const model = Promise.withResolvers<LoadedModel | null>();
          models.set(id, model);
          return model.promise;
        },
        ...how,
      });
      await settle();
    },
    /** Settles `id`'s load: with a model of hers, with null for none, or with an error. */
    async bring(id: string, model: LoadedModel | null | Error = loadedModel()) {
      if (model instanceof Error) models.get(id)?.reject(model);
      else models.get(id)?.resolve(model);
      await settle();
    },
  };
}

describe("CallStages", () => {
  test("held, no stage runs a frame, one already asked for included; released, each runs once", async () => {
    let next = 0;
    const frames = new Map<number, (now: number) => void>();
    vi.stubGlobal("requestAnimationFrame", (frame: (now: number) => void) => {
      next += 1;
      frames.set(next, frame);
      return next;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => frames.delete(handle));
    const runAll = (now: number) => {
      const due = [...frames.values()];
      frames.clear();
      for (const frame of due) frame(now);
    };
    try {
      const { cast, stages, place } = call();
      await place(soloTarget(MILKY));
      const clock = stages[0]?.options.clock;
      if (clock === undefined) throw new Error("no clock");
      const ran: string[] = [];
      clock.request(() => ran.push("asked before"));
      cast.hold(true);
      clock.request(() => ran.push("asked while held"));
      runAll(16);
      expect(ran).toEqual([]);
      expect(cast.get("milky-green")?.frames).toBe(0);
      cast.hold(false);
      runAll(33);
      expect(ran).toEqual(["asked before", "asked while held"]);
      expect(cast.get("milky-green")?.frames).toBe(2);
      // Cancelled while held, a frame never runs; disposed while held, nothing waits.
      cast.hold(true);
      clock.cancel(clock.request(() => ran.push("cancelled")));
      clock.request(() => ran.push("disposed"));
      cast.dispose();
      cast.hold(false);
      runAll(50);
      expect(ran).toEqual(["asked before", "asked while held"]);
      expect(frames.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("makes a member's stage at once, and shows her model once it loads", async () => {
    const { cast, stages, place, bring } = call();
    const before = cast.version();
    const placed = place(soloTarget(MILKY), { reducedMotion: true });
    expect(cast.get("milky-green")).toMatchObject({ state: "loading", frames: 0 });
    expect(cast.version()).toBeGreaterThan(before);
    await placed;
    // At most 60 frames a second, however fast the display.
    expect(stages[0]?.options).toMatchObject({ reducedMotion: true, fps: 60 });
    const loading = cast.version();
    await bring("milky-green");
    expect(stages[0]?.calls).toEqual(["show", "motions", "frame", "wear", "mouth"]);
    expect(stages[0]?.source).toBe(cast.get("milky-green")?.tap);
    expect(cast.get("milky-green")?.state).toBe("ready");
    expect(cast.version()).toBeGreaterThan(loading);
  });

  test("disposes a call's stages, and routes the next call's", async () => {
    const { cast, signals, stages, removed, place, bring } = call();
    await place(soloTarget(MILKY));
    await bring("milky-green");
    cast.dispose();
    expect(stages[0]?.disposed).toBe(1);
    expect(removed).toEqual(["milky-green"]);
    expect(cast.get("milky-green")).toBeUndefined();

    await place(chatTarget("c1", HAZEL, null));
    await bring("hazel");
    const directed = stages[1]!.directed.length;
    const tap = cast.get("hazel")!.tap;
    tap.source = null;
    signals.notify();
    expect(stages[1]!.directed.length).toBe(directed + 1);
    expect(stages[1]!.directed.at(-1)?.persona).toBeNull();
    expect(tap.source).toBe(signals.meter);
    expect(stages[0]?.directed.length).toBe(1);
  });

  test("steers each stage on a group call by its member, and gives the mouth only to whoever speaks", async () => {
    const { cast, signals, stages, place, bring } = call();
    await place(chatTarget("c1", MILKY, [HAZEL]));
    await bring("milky-green");
    await bring("hazel");
    const taps = () => [cast.get("milky-green")?.tap.source, cast.get("hazel")?.tap.source];

    signals.speaking.add("hazel");
    signals.notify();
    expect(stages.map((stage) => stage.directed.at(-1)?.persona)).toEqual(["milky-green", "hazel"]);
    expect(taps()).toEqual([null, signals.meter]);
    signals.speaking.delete("hazel");
    signals.speaking.add("milky-green");
    signals.notify();
    expect(taps()).toEqual([signals.meter, null]);
  });

  test("gives each stage on a group call a motion pace and timing of its own, and one alone the default", async () => {
    const { stages, place } = call();
    await place(soloTarget(MILKY));
    await place(chatTarget("c1", MILKY, [ASH]));
    await place(chatTarget("c1", MILKY, [HAZEL]));
    const [solo, alone, first, second] = stages.map(({ options }) => options);
    for (const options of [solo, alone]) {
      expect(options).not.toHaveProperty("pace");
      expect(options).not.toHaveProperty("offset");
      expect(options).not.toHaveProperty("reaction");
    }
    for (const each of ["pace", "offset", "sway", "reaction"] as const) {
      expect(first?.[each]).toBeDefined();
      expect(first?.[each]).not.toBe(second?.[each]);
    }
    expect(Math.sign(first?.away?.[0] ?? 0)).toBe(-Math.sign(second?.away?.[0] ?? 0));
  });

  test("is blank once every stage made found no model or failed", async () => {
    const { cast, stages, place, bring } = call();
    expect(cast.blank).toBe(false);

    await place(chatTarget("c1", MILKY, [HAZEL]));
    expect(cast.blank).toBe(false);
    await bring("milky-green", null);
    expect(cast.get("milky-green")?.state).toBe("none");
    expect(stages[0]?.disposed).toBe(1);
    expect(cast.blank).toBe(false);
    await bring("hazel", new Error("no WebGL"));
    expect(cast.get("hazel")?.state).toBe("failed");
    expect(stages[1]?.disposed).toBe(1);
    expect(cast.blank).toBe(true);

    await place(chatTarget("c1", MILKY, [HAZEL, ROSE, ASH]));
    expect(cast.get("ash")).toBeUndefined();
    await bring("milky-green", null);
    await bring("hazel", new Error("trap"));
    await bring("rose");
    expect(cast.blank).toBe(false);

    await place(soloTarget(ASH));
    expect(cast.blank).toBe(false);
  });

  test("a load that settles after the call is over changes nothing, and its model is dropped", async () => {
    for (const late of [loadedModel(), new DOMException("aborted", "AbortError") as Error]) {
      const { cast, stages, place, bring } = call();
      await place(soloTarget(MILKY));
      const entry = cast.get("milky-green")!;
      cast.dispose();
      const version = cast.version();
      await bring("milky-green", late);
      if ("model" in late) expect(late.model.dispose).toHaveBeenCalledOnce();
      expect(stages[0]?.calls).not.toContain("show");
      expect(entry.state).toBe("loading");
      expect(cast.version()).toBe(version);
    }
  });

  test("disposes a stage made after the call is over, and loads no model on it", async () => {
    const code = Promise.withResolvers<void>();
    const { cast, stages, models, place } = call({ code: code.promise });
    await place(soloTarget(MILKY));
    cast.dispose();
    code.resolve();
    await settle();
    expect(stages[0]?.disposed).toBe(1);
    expect(models.size).toBe(0);
  });

  test("fails a stage whose model fails after it showed", async () => {
    const { cast, stages, place, bring } = call();
    await place(soloTarget(MILKY));
    await bring("milky-green");
    expect(cast.get("milky-green")?.state).toBe("ready");
    stages[0]?.options.onError?.(new Error("lost") as never);
    expect(cast.get("milky-green")?.state).toBe("failed");
    expect(stages[0]?.disposed).toBe(1);
    expect(cast.blank).toBe(true);
    cast.dispose();
    expect(stages[0]?.disposed).toBe(1);
  });
});
