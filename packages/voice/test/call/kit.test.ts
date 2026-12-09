import { consoleSink, logger } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  CallKit,
  type CallSetup,
  IDLE_TIMEOUT_MS,
  type LoopEvent,
  runCall,
} from "../../src/call/kit.ts";
import { memoryCallLog } from "../../src/call/log.ts";
import type { CallPlan, CloseReason, Speaker } from "../../src/types.ts";
import { FakeClock } from "../input/clock.ts";
import { FakeTransport, HEADER, HOST, settle, VIEWER } from "./harness.ts";

let logs: string[];
beforeEach(() => {
  logs = [];
  logger.setSink((record) => logs.push(record.message));
});
afterEach(() => {
  logger.setSink(consoleSink);
});

/** Everything posted so far, read the way the Floor reads it. */
async function posted(kit: CallKit, count: number): Promise<LoopEvent[]> {
  const events: LoopEvent[] = [];
  if (count === 0) return events;
  for await (const event of kit.events) {
    events.push(event);
    if (events.length === count) break;
  }
  return events;
}

describe("CallKit", () => {
  test("a timer posts when it fires, and only its latest arming counts", async () => {
    const clock = new FakeClock(0);
    const kit = new CallKit(clock);
    kit.arm("drain-fallback", 3_000);
    clock.advance(3_000);
    kit.arm("drain-fallback", 3_000);
    clock.advance(3_000);
    const [stale, latest] = (await posted(kit, 2)) as Extract<LoopEvent, { source: "timer" }>[];
    expect(stale?.timer).toBe("drain-fallback");
    expect(kit.fired(stale as Extract<LoopEvent, { source: "timer" }>)).toBe(false);
    expect(kit.fired(latest as Extract<LoopEvent, { source: "timer" }>)).toBe(true);
    // Once handled, it is no longer armed.
    expect(kit.fired(latest as Extract<LoopEvent, { source: "timer" }>)).toBe(false);
  });

  test("a cancelled timer never posts", () => {
    const clock = new FakeClock(0);
    const kit = new CallKit(clock);
    kit.arm("disconnect", 10_000);
    kit.cancel("disconnect");
    expect(clock.pending).toBe(0);
  });

  test("the idle timeout counts from the last activity, with one timer", async () => {
    const clock = new FakeClock(0);
    const kit = new CallKit(clock);
    kit.active();
    clock.advance(200_000);
    kit.active();
    kit.active();
    expect(clock.pending).toBe(1);
    clock.advance(100_000);
    const [first] = (await posted(kit, 1)) as Extract<LoopEvent, { source: "timer" }>[];
    expect(kit.fired(first as Extract<LoopEvent, { source: "timer" }>)).toBe(true);
    expect(kit.idle()).toBe(false);
    clock.advance(IDLE_TIMEOUT_MS - 100_000 - 1);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    const [second] = (await posted(kit, 1)) as Extract<LoopEvent, { source: "timer" }>[];
    expect(kit.fired(second as Extract<LoopEvent, { source: "timer" }>)).toBe(true);
    expect(kit.idle()).toBe(true);
  });

  test("once stopped, nothing posted reaches the Floor and no timer waits", async () => {
    const clock = new FakeClock(0);
    const kit = new CallKit(clock);
    kit.active();
    kit.stop();
    kit.post({ source: "shutdown" });
    expect(kit.stopped).toBe(true);
    expect(clock.pending).toBe(0);
    expect(await posted(kit, 1)).toEqual([]);
  });

  test("closes every stream it owns, and logs one that fails", async () => {
    const kit = new CallKit(new FakeClock(0));
    const closed: string[] = [];
    kit.own("her hearing", {
      close: async () => {
        closed.push("stt");
      },
    });
    kit.own("her voice", {
      close: async () => {
        throw new Error("socket gone");
      },
    });
    await kit.close();
    expect(closed).toEqual(["stt"]);
    expect(logs).toEqual(["[voice] Closing her voice failed: socket gone"]);
    await kit.close();
    expect(closed).toEqual(["stt"]);
  });
});

describe("runCall", () => {
  /** A call whose floor only ends it when the client leaves, and the Speaker it was opened on. */
  async function running(plan: Partial<CallPlan>) {
    const transport = new FakeTransport();
    const opened = Promise.withResolvers<Speaker>();
    const floor = {
      finished: null as CloseReason | null,
      handle(event: LoopEvent): void {
        if (event.source === "transport") this.finished = "client";
      },
    };
    const done = runCall(
      transport,
      {
        id: "call-1",
        host: HOST,
        viewer: VIEWER,
        log: memoryCallLog(HEADER),
        greet: false,
        realtime: false,
        ...plan,
      },
      new FakeClock(0),
      new AbortController().signal,
      async ({ speaker }: CallSetup) => {
        opened.resolve(speaker);
        return { floor, listen: () => {} };
      },
    );
    const speaker = await opened.promise;
    await settle();
    const hangUp = async (): Promise<void> => {
      transport.leave();
      await done;
    };
    return { transport, speaker, hangUp };
  }

  const mouth = (levels: readonly number[], persona?: string) => ({
    label: "rtvi-ai",
    type: "server-message",
    data: { type: "mouth", levels, ...(persona === undefined ? {} : { persona }) },
  });

  test("a plan that asks for her audio's levels has the transport send them as mouth server messages", async () => {
    const c = await running({ mouthLevels: true });
    c.speaker.enqueue({ reply: "r1", persona: HOST, seg: 1 }, new Int16Array(240).fill(1));
    c.speaker.pull(240);
    expect(c.transport.mouth?.([-21, -18, -100])).toEqual(mouth([-21, -18, -100]));
    await c.hangUp();

    const plain = await running({});
    expect(plain.transport.mouth).toBeNull();
    await plain.hangUp();
  });

  test("on a group call they name whoever's audio the cursor last reached, a barge-in's last batch too", async () => {
    const c = await running({ group: true, mouthLevels: true });
    const audio = new Int16Array(480).fill(1);
    c.speaker.enqueue({ reply: "r1", persona: "ann", seg: 1 }, audio);
    c.speaker.pull(240);
    expect(c.transport.mouth?.([-20, -20, -20])).toEqual(mouth([-20, -20, -20], "ann"));
    c.speaker.pull(240);
    c.speaker.pull(240);
    expect(c.transport.mouth?.([-100])).toEqual(mouth([-100], "ann"));

    c.speaker.enqueue({ reply: "r2", persona: "bea", seg: 1 }, audio);
    c.speaker.pull(240);
    expect(c.transport.mouth?.([-30, -25, -22])).toEqual(mouth([-30, -25, -22], "bea"));
    c.speaker.clear();
    c.speaker.pull(240);
    expect(c.transport.mouth?.([-100, -100])).toEqual(mouth([-100, -100], "bea"));
    await c.hangUp();
  });
});
