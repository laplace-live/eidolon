import { afterEach, expect, test, vi } from "vitest";
import type { CallPhase } from "./phase";
import { CallRing, ringing } from "./ring";

class FakeParam {
  value = 1;
  readonly events: string[] = [];
  setValueAtTime(value: number, at: number) {
    this.value = value;
    this.events.push(`set ${value} @${at}`);
  }
  /** As if the ramp had run its course. */
  linearRampToValueAtTime(value: number, at: number) {
    this.value = value;
    this.events.push(`ramp ${value} @${at}`);
  }
  cancelScheduledValues(at: number) {
    this.events.push(`cancel @${at}`);
  }
}

class FakeNode {
  readonly connected: unknown[] = [];
  disconnected = false;
  readonly context: FakeContext;
  constructor(context: FakeContext) {
    this.context = context;
  }
  connect(node: unknown) {
    this.connected.push(node);
    return node;
  }
  disconnect() {
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  started: number | null = null;
  /** Each stop's time; undefined for one that stops now. */
  readonly stops: (number | undefined)[] = [];
  start(at: number) {
    this.started = at;
  }
  stop(at?: number) {
    this.stops.push(at);
  }
}

class FakeContext {
  currentTime = 5;
  readonly destination = { kind: "destination" };
  readonly sources: FakeSource[] = [];
  readonly gains: FakeGain[] = [];
  createBufferSource() {
    const source = new FakeSource(this);
    this.sources.push(source);
    return source;
  }
  createGain() {
    const gain = new FakeGain(this);
    this.gains.push(gain);
    return gain;
  }
}

const BUFFER = { duration: 2 } as unknown as AudioBuffer;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const asContext = (context: FakeContext) => context as unknown as AudioContext;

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
  const context = new FakeContext();
  const ring = new CallRing();
  ring.prepare(() => Promise.resolve(BUFFER));
  ring.start(asContext(context));
  // A second start while it rings plays nothing more.
  ring.start(asContext(context));
  await settle();
  expect(context.sources).toHaveLength(1);
  const [source] = context.sources as [FakeSource];
  const [gain] = context.gains as [FakeGain];
  expect([source.buffer, source.loop, source.started]).toEqual([BUFFER, true, 5]);
  expect(source.connected).toEqual([gain]);
  expect(gain.connected).toEqual([context.destination]);
  expect(gain.gain.events).toEqual(["set 0 @5", "ramp 1 @5.01"]);
});

test("stop fades it out and lets go of it, even if the context stops mid-fade", async () => {
  vi.useFakeTimers();
  const context = new FakeContext();
  const ring = new CallRing();
  ring.prepare(() => Promise.resolve(BUFFER));
  ring.start(asContext(context));
  await vi.runOnlyPendingTimersAsync();
  context.currentTime = 9;
  ring.stop();
  const [source] = context.sources as [FakeSource];
  const [gain] = context.gains as [FakeGain];
  expect(source.stops).toEqual([9.12]);
  expect(gain.gain.events.slice(2)).toEqual(["cancel @9", "set 1 @9", "ramp 0 @9.12"]);
  expect(gain.disconnected).toBe(false);
  // A context suspended mid-fade holds both: the source stops as soon as it runs again, unheard.
  vi.advanceTimersByTime(200);
  expect(source.stops).toEqual([9.12, undefined]);
  expect(gain.disconnected).toBe(true);
  // Stopped twice, as an effect's cleanup may: nothing more happens.
  ring.stop();
  expect(context.sources).toHaveLength(1);
});

test("an answer before the sound is ready keeps the call silent", async () => {
  const context = new FakeContext();
  const ring = new CallRing();
  let resolve: (buffer: AudioBuffer) => void = () => {};
  ring.prepare(() => new Promise((done) => (resolve = done)));
  ring.start(asContext(context));
  ring.stop();
  resolve(BUFFER);
  await settle();
  expect(context.sources).toEqual([]);
});

test("a sound set to none, or one that won't load, rings nothing", async () => {
  for (const load of [() => Promise.resolve(null), () => Promise.reject(new Error("decode"))]) {
    const context = new FakeContext();
    const ring = new CallRing();
    ring.prepare(load);
    ring.start(asContext(context));
    await settle();
    expect(context.sources).toEqual([]);
  }
});

test("each call rings with the sound it was placed with", async () => {
  const context = new FakeContext();
  const ring = new CallRing();
  const other = { duration: 3 } as unknown as AudioBuffer;
  ring.prepare(() => Promise.resolve(BUFFER));
  ring.start(asContext(context));
  await settle();
  ring.stop();
  ring.prepare(() => Promise.resolve(other));
  ring.start(asContext(context));
  await settle();
  expect(context.sources.map((source) => source.buffer)).toEqual([BUFFER, other]);
});
