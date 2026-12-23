import { describe, expect, test } from "vitest";
import {
  type CallPhase,
  connectEnd,
  endOf,
  IDLE,
  IDLE_TIMEOUT_MS,
  type PhaseEvent,
  reducePhase,
  sessionErrorSince,
} from "./phase";

const START: PhaseEvent = { type: "start", at: 1 };
const DIAL: PhaseEvent = { type: "dial" };
const READY: PhaseEvent = { type: "ready" };
const HANG_UP: PhaseEvent = { type: "hang-up" };

function run(...events: PhaseEvent[]): CallPhase {
  return events.reduce(reducePhase, IDLE);
}

const dropped = { kind: "dropped", byBot: false } as const;
const refused = { kind: "connect", status: 500, detail: "HTTP 500" } as const;

describe("reducePhase", () => {
  test("a call goes from starting to live, is answered once, ends, and can start again", () => {
    expect(run(START)).toEqual({ name: "starting", startedAt: 1 });
    expect(run(START, DIAL, READY)).toEqual({ name: "live", startedAt: 1, answeredAt: null });
    const answered = run(
      START,
      DIAL,
      READY,
      { type: "answered", at: 5 },
      { type: "answered", at: 9 },
    );
    expect(answered).toEqual({ name: "live", startedAt: 1, answeredAt: 5 });
    expect(reducePhase(answered, HANG_UP)).toEqual({
      name: "ending",
      startedAt: 1,
      answeredAt: 5,
    });
    const ended = reducePhase(answered, { type: "disconnected", at: 20, end: dropped });
    expect(ended).toEqual({
      name: "ended",
      startedAt: 1,
      answeredAt: 5,
      endedAt: 20,
      end: dropped,
    });
    expect(reducePhase(ended, { type: "start", at: 30 })).toEqual({
      name: "starting",
      startedAt: 30,
    });
  });

  test("a call that fails, or whose session drops, before it is live says why; the first end wins", () => {
    const mic = { kind: "mic", problem: "denied" } as const;
    expect(run(START, { type: "failed", at: 2, end: mic })).toMatchObject({
      name: "ended",
      end: mic,
    });
    expect(run(START, DIAL, { type: "failed", at: 3, end: refused })).toMatchObject({
      name: "ended",
      end: refused,
    });
    const gone = run(START, DIAL, { type: "disconnected", at: 2, end: dropped });
    expect(gone).toEqual({
      name: "ended",
      startedAt: 1,
      answeredAt: null,
      endedAt: 2,
      end: dropped,
    });
    expect(reducePhase(gone, { type: "failed", at: 3, end: refused })).toBe(gone);
    expect(reducePhase(gone, { type: "disconnected", at: 3, end: { kind: "silence" } })).toBe(gone);
  });

  test("a hang-up at any stage ends as hung up, whatever the transport says next", () => {
    for (const before of [[START], [START, DIAL], [START, DIAL, READY]]) {
      const ending = run(...before, HANG_UP);
      expect(ending.name).toBe("ending");
      for (const type of ["failed", "disconnected"] as const) {
        expect(reducePhase(ending, { type, at: 9, end: refused })).toMatchObject({
          name: "ended",
          end: { kind: "hung-up" },
        });
      }
    }
  });

  test("events out of turn change nothing", () => {
    expect(run(DIAL, READY, HANG_UP)).toBe(IDLE);
    const live = run(START, DIAL, READY);
    expect(reducePhase(live, { type: "start", at: 5 })).toBe(live);
    expect(reducePhase(live, { type: "failed", at: 5, end: dropped })).toBe(live);
  });
});

test("the bot leaving after five quiet minutes is the idle timeout; sooner, or a drop, isn't", () => {
  expect(endOf(true, IDLE_TIMEOUT_MS)).toEqual({ kind: "silence" });
  expect(endOf(true, IDLE_TIMEOUT_MS - 10_000)).toEqual({ kind: "silence" });
  expect(endOf(true, 60_000)).toEqual({ kind: "dropped", byBot: true });
  expect(endOf(false, IDLE_TIMEOUT_MS * 2)).toEqual({ kind: "dropped", byBot: false });
});

test("a refused offer ends with its status, or without one with the error's message", () => {
  const rejected = new Error("WebRTC offer rejected with status 401");
  expect(connectEnd(Object.assign(rejected, { status: 401 }))).toEqual({
    kind: "connect",
    status: 401,
    detail: "HTTP 401",
  });
  expect(connectEnd(new Error("Offer request failed."))).toEqual({
    kind: "connect",
    status: null,
    detail: "Offer request failed.",
  });
  expect(connectEnd("nope")).toEqual({ kind: "connect", status: null, detail: "" });
});

test("only a session that failed during the call explains it", () => {
  const started = Date.parse("2026-11-05T10:00:00.500Z");
  const message = "SONIOX_API_KEY environment variable is required";
  for (const [at, explains] of [
    ["2026-11-05T10:00:03.000Z", true],
    // The bot's clock may be cut to whole seconds.
    ["2026-11-05T10:00:00Z", true],
    ["2026-11-05T09:59:00Z", false],
    ["yesterday", false],
  ] as const) {
    expect([at, sessionErrorSince({ message, at }, started)]).toEqual([
      at,
      explains ? message : null,
    ]);
  }
  expect(sessionErrorSince(null, started)).toBeNull();
});
