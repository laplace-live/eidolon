import { afterEach, expect, test, vi } from "vitest";
import type { CallPhase } from "./phase";
import { CallRing, ringing } from "./ring";

const sourceNode = () => ({
  buffer: null as unknown,
  loop: false,
  connect: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
});

function gainNode(context: object) {
  const ramps: string[] = [];
  const gain = {
    value: 1,
    setValueAtTime(value: number, at: number) {
      gain.value = value;
      ramps.push(`set ${value} @${at}`);
    },
    /** As if the ramp had run its course. */
    linearRampToValueAtTime(value: number, at: number) {
      gain.value = value;
      ramps.push(`ramp ${value} @${at}`);
    },
    cancelScheduledValues: (at: number) => ramps.push(`cancel @${at}`),
  };
  return { context, gain, ramps, connect: vi.fn(), disconnect: vi.fn() };
}

/** A ring on an AudioContext at 5 s, with the nodes it makes there. */
function fakeRing() {
  const sources: ReturnType<typeof sourceNode>[] = [];
  const gains: ReturnType<typeof gainNode>[] = [];
  const context = {
    currentTime: 5,
    destination: {},
    createBufferSource() {
      sources.push(sourceNode());
      return sources.at(-1);
    },
    createGain() {
      gains.push(gainNode(context));
      return gains.at(-1);
    },
  };
  const ring = new CallRing();
  const start = () => ring.start(context as unknown as AudioContext);
  return { ring, context, sources, gains, start };
}

const BUFFER = { duration: 2 } as unknown as AudioBuffer;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

test("a call rings from its offer going out until someone answers", () => {
  const cases: [CallPhase, boolean][] = [
    [{ name: "idle" }, false],
    [{ name: "starting", startedAt: 1 }, false],
    [{ name: "connecting", startedAt: 1 }, true],
    [{ name: "live", startedAt: 1, answeredAt: null }, true],
    [{ name: "live", startedAt: 1, answeredAt: 2 }, false],
    [{ name: "ending", startedAt: 1, answeredAt: null }, false],
    [
      { name: "ended", startedAt: 1, answeredAt: null, endedAt: 3, end: { kind: "hung-up" } },
      false,
    ],
  ];
  for (const [phase, rings] of cases)
    expect([phase.name, ringing(phase)]).toEqual([phase.name, rings]);
});

test("it loops its sound once it's ready, from silence, into the speakers", async () => {
  const { ring, context, sources, gains, start } = fakeRing();
  ring.prepare(() => Promise.resolve(BUFFER));
  start();
  // A second start while it rings plays nothing more.
  start();
  await settle();
  start();
  await settle();
  expect(sources).toEqual([expect.objectContaining({ buffer: BUFFER, loop: true })]);
  expect(sources[0]?.start).toHaveBeenCalledWith(5);
  expect(sources[0]?.connect).toHaveBeenCalledWith(gains[0]);
  expect(gains[0]?.connect).toHaveBeenCalledWith(context.destination);
  expect(gains[0]?.ramps).toEqual(["set 0 @5", "ramp 1 @5.01"]);
});

test("stop fades it out and lets go of it, even if the context stops mid-fade", async () => {
  vi.useFakeTimers();
  const { ring, context, sources, gains, start } = fakeRing();
  ring.prepare(() => Promise.resolve(BUFFER));
  start();
  await vi.runOnlyPendingTimersAsync();
  context.currentTime = 9;
  ring.stop();
  const [source, gain] = [sources[0]!, gains[0]!];
  expect(source.stop.mock.calls).toEqual([[9.12]]);
  expect(gain.ramps.slice(2)).toEqual(["cancel @9", "set 1 @9", "ramp 0 @9.12"]);
  expect(gain.disconnect).not.toHaveBeenCalled();
  // A context suspended mid-fade holds both: the source stops as soon as it runs again, unheard.
  vi.advanceTimersByTime(200);
  expect(source.stop.mock.calls).toEqual([[9.12], []]);
  expect(gain.disconnect).toHaveBeenCalledOnce();
  // Stopped twice, as an effect's cleanup may: nothing more happens.
  ring.stop();
  vi.advanceTimersByTime(200);
  expect(source.stop).toHaveBeenCalledTimes(2);
});

test("an answer before the sound is ready keeps the call silent", async () => {
  const { ring, sources, start } = fakeRing();
  const sound = Promise.withResolvers<AudioBuffer>();
  ring.prepare(() => sound.promise);
  start();
  ring.stop();
  sound.resolve(BUFFER);
  await settle();
  expect(sources).toEqual([]);
});

test("a sound set to none, or one that won't load, rings nothing", async () => {
  for (const load of [() => Promise.resolve(null), () => Promise.reject(new Error("decode"))]) {
    const { ring, sources, start } = fakeRing();
    ring.prepare(load);
    start();
    await settle();
    expect(sources).toEqual([]);
  }
});

test("each call rings with the sound it was placed with", async () => {
  const { ring, sources, start } = fakeRing();
  const other = { duration: 3 } as unknown as AudioBuffer;
  for (const sound of [BUFFER, other]) {
    ring.prepare(() => Promise.resolve(sound));
    start();
    await settle();
    ring.stop();
  }
  expect(sources.map((source) => source.buffer)).toEqual([BUFFER, other]);
});
