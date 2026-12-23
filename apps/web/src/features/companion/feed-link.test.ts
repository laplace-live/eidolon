import type { Direction } from "@laplace.live/eidolon-sdk/avatar";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import { personasQuery, settingsQuery } from "@/components/settings-form/queries";
import { type CallPhase, IDLE, reducePhase } from "@/features/call/phase";
import { type CallTarget, chatTarget, soloTarget } from "@/features/call/target";
import type { Status } from "@/lib/api";
import { characterModelsQuery } from "@/lib/character-models";
import { statusQuery } from "@/lib/query";
import { castMember, LIVE, MILKY } from "@/test/call";
import { fakePort } from "@/test/port";
import { HEALTHY, withoutKeys } from "@/test/status";
import {
  appearanceChanged,
  FeedLink,
  feedState,
  MOUTH_SEND_MS,
  MOUTH_SLACK_MS,
  mouthLevel,
} from "./feed-link";
import type { ChatFact, CompanionCall, ToApp } from "./protocol";

const CALL: CompanionCall = { up: true, live: true, hers: true, micOn: true, callable: false };

/** A direction made anew at each call, as directionOf makes one. */
function direction(fields: Partial<Direction> = {}): Direction {
  return {
    persona: null,
    mood: ["happy"],
    pulse: null,
    speaking: true,
    listening: false,
    thinking: false,
    looking: "idle",
    gesture: { name: "nod", seq: 1 },
    ...fields,
  };
}

const FACT: ChatFact = {
  type: "said",
  persona: "milky-green",
  chat: "0199a3f2-7c1e-7d40-9b6a-3f5e8c2d1a07",
  seq: 3,
  text: "[开心地] 在呀！",
};

describe("FeedLink", () => {
  function feedLink() {
    let now = 0;
    const received: ToApp[] = [];
    const link = new FeedLink(
      (message) => received.push(message),
      () => now,
    );
    /** Links a new port, and hands back what is posted to it. */
    const connect = () => {
      const port = fakePort();
      link.connect(port.port);
      return port;
    };
    return { link, received, connect, at: (ms: number) => (now = ms) };
  }

  test("sends nothing before a port, then the last persona and call told", () => {
    const { link, connect } = feedLink();
    link.persona("milky-green", "tml:abc:1", 0);
    link.call({ ...CALL, live: false });
    link.call(CALL);
    link.direction(direction());
    link.mouth(0.5);
    link.chat(FACT);
    expect(link.linked).toBe(false);
    const { posted } = connect();
    expect(link.linked).toBe(true);
    expect(posted).toEqual([
      { type: "persona", id: "milky-green", stamp: "tml:abc:1", picture: 0 },
      { type: "call", call: CALL },
    ]);
  });

  test("sends a persona only when it changed, her picture's version included", () => {
    const { link, connect } = feedLink();
    const { posted } = connect();
    link.persona("milky-green", "", 0);
    link.persona("milky-green", "", 0);
    link.persona("milky-green", "tml:abc:1", 0);
    link.persona("milky-green", "tml:abc:1", 1);
    expect(posted).toEqual([
      { type: "persona", id: "milky-green", stamp: "", picture: 0 },
      { type: "persona", id: "milky-green", stamp: "tml:abc:1", picture: 0 },
      { type: "persona", id: "milky-green", stamp: "tml:abc:1", picture: 1 },
    ]);
  });

  test("sends a call only when any one of its fields changes", () => {
    for (const field of ["up", "live", "hers", "micOn", "callable"] as const) {
      const { link, connect } = feedLink();
      const { posted } = connect();
      const next = { ...CALL, [field]: !CALL[field] };
      for (const call of [CALL, { ...CALL }, next, { ...next }]) link.call(call);
      expect(posted).toEqual([
        { type: "call", call: CALL },
        { type: "call", call: next },
      ]);
    }
  });

  test("sends a direction only when any one field differs from the last sent to this port", () => {
    const changes: readonly Partial<Direction>[] = [
      { persona: "milky-green" },
      { mood: ["sad"] },
      { mood: ["happy", "shy"] },
      { mood: [] },
      { pulse: "shy" },
      { speaking: false },
      { listening: true },
      { thinking: true },
      { looking: "viewer" },
      { gesture: { name: "shake", seq: 1 } },
      { gesture: { name: "nod", seq: 2 } },
      { gesture: null },
    ];
    for (const change of changes) {
      const { link, connect } = feedLink();
      const first = connect();
      for (const fields of [{}, {}, change, change]) link.direction(direction(fields));
      expect(first.posted).toEqual([
        { type: "direction", direction: direction() },
        { type: "direction", direction: direction(change) },
      ]);
      const second = connect();
      link.direction(direction(change));
      expect(second.posted).toEqual([{ type: "direction", direction: direction(change) }]);
    }
  });

  test("sends the widest mouth level since the last, once MOUTH_SEND_MS has passed", () => {
    const { link, connect, at } = feedLink();
    const { posted } = connect();
    for (const [ms, level] of [
      [0, 0.2],
      [20, 0.7],
      [MOUTH_SEND_MS, 0.1],
      [40, 0.3],
      [50, 0.1],
      [2 * MOUTH_SEND_MS, 0],
    ] as const) {
      at(ms);
      link.mouth(level);
    }
    expect(posted).toEqual([0.2, 0.7, 0.3].map((level) => ({ type: "mouth", level })));
  });

  test("keeps about 30 a second on a timer whose runs come 28 and 38 ms apart, and no more on a faster one", () => {
    /** When a timer whose runs come `gaps` apart, in turn, sent her mouth in one second. */
    const sent = (gaps: readonly number[]): number[] => {
      const { link, connect, at } = feedLink();
      const { posted } = connect();
      const times: number[] = [];
      for (let now = 0, run = 0; now < 1000; now += gaps[run++ % gaps.length]) {
        at(now);
        const before = posted.length;
        link.mouth(0.5);
        if (posted.length > before) times.push(now);
      }
      return times;
    };
    expect(sent([28, 38]).length).toBeGreaterThanOrEqual(29);
    // One sent early never pulls the next earlier.
    const fast = sent([5]);
    expect(fast.length).toBeLessThanOrEqual(31);
    const closest = Math.min(...fast.slice(1).map((time, index) => time - fast[index]));
    expect(closest).toBeGreaterThanOrEqual(MOUTH_SEND_MS - MOUTH_SLACK_MS);
  });

  test("sends the chat facts of the persona told alone, as told", () => {
    const { link, connect } = feedLink();
    const { posted } = connect();
    link.chat(FACT);
    link.persona("milky-green", "", 0);
    link.chat(FACT);
    link.chat({ ...FACT, persona: "hazel" });
    expect(posted).toEqual([{ type: "persona", id: "milky-green", stamp: "", picture: 0 }, FACT]);
  });

  test("tells a new port her voice message still playing, from where it is by then", () => {
    const { link, connect, at } = feedLink();
    link.persona("milky-green", "", 0);
    const voice: ChatFact = {
      type: "voice",
      persona: "milky-green",
      chat: FACT.chat,
      seq: 5,
      text: "嗯嗯",
      file: "voice-5.mp3",
      state: "playing",
      position: 1,
    };
    at(10_000);
    link.chat(voice);
    at(12_500);
    expect(connect().posted.at(-1)).toEqual({ ...voice, position: 3.5 });
    // Another message's stop, as playing this one paused the last, forgets nothing.
    link.chat({ ...voice, seq: 4, state: "paused", position: 2 });
    link.chat({ ...voice, chat: "other", state: "ended", position: 2 });
    expect(connect().posted.at(-1)).toEqual({ ...voice, position: 3.5 });
    // Once it stops, a new port hears nothing of it.
    link.chat({ ...voice, state: "ended", position: 9 });
    expect(connect().posted).toEqual([
      { type: "persona", id: "milky-green", stamp: "", picture: 0 },
    ]);
  });

  test("hands on what reads as the companion's page's own message", () => {
    const { received, connect } = feedLink();
    const { deliver } = connect();
    deliver({ type: "appearance", persona: "milky-green" });
    deliver({ type: "mic", on: false });
    expect(received).toEqual([{ type: "appearance", persona: "milky-green" }]);
  });

  test("unlinks at the other end's close or a disconnect, and sends nothing until the next port", () => {
    const { link, connect } = feedLink();
    const one = connect();
    one.end();
    expect(link.linked).toBe(false);
    link.call(CALL);
    link.direction(direction());
    link.mouth(0.5);
    link.chat(FACT);
    expect(one.posted).toEqual([]);
    const two = connect();
    expect(two.posted).toEqual([{ type: "call", call: CALL }]);
    link.disconnect();
    expect(two.closed).toBe(true);
    expect(link.linked).toBe(false);
    link.persona("milky-green", "", 0);
    expect(two.posted).toHaveLength(1);
  });

  test("a second port closes the first, whose messages and close then do nothing", () => {
    const { link, received, connect } = feedLink();
    const one = connect();
    const two = connect();
    expect(one.closed).toBe(true);
    one.deliver({ type: "appearance", persona: "milky-green" });
    one.end();
    expect(received).toEqual([]);
    expect(link.linked).toBe(true);
    link.persona("milky-green", "", 0);
    link.chat(FACT);
    expect(two.posted.at(-1)).toEqual(FACT);
    expect(one.posted).toEqual([]);
  });
});

describe("feedState", () => {
  const HAZEL = castMember("hazel", "Hazel", "Hazel");
  const STARTING = reducePhase(IDLE, { type: "start", at: 1 });
  const ENDING = reducePhase(LIVE, { type: "hang-up" });
  const GROUP = chatTarget("c1", HAZEL, [HAZEL, MILKY]);

  test("says whether a call is up, live and hers, and feeds her only while one of hers is up", () => {
    const words = (status: Status | undefined, target: CallTarget | null, phase: CallPhase) => {
      const { call, key, feeding } = feedState(status, {
        target,
        phase,
        up: phase !== IDLE,
        micOn: false,
      });
      const said = Object.entries({ ...call, key, feeding });
      return said.flatMap(([word, on]) => (on ? [word] : [])).join(" ");
    };
    expect(words(undefined, null, IDLE)).toBe("");
    expect(words(undefined, soloTarget(MILKY), LIVE)).toBe("up live");
    expect(words(HEALTHY, null, IDLE)).toBe("callable");
    expect(words(withoutKeys("fish"), null, IDLE)).toBe("");
    expect(words(HEALTHY, soloTarget(MILKY), STARTING)).toBe("up hers feeding");
    expect(words(HEALTHY, soloTarget(MILKY), LIVE)).toBe("up live hers feeding");
    expect(words(HEALTHY, soloTarget(MILKY), ENDING)).toBe("up hers feeding");
    // The call she had, over: its screen still up.
    expect(words(HEALTHY, soloTarget(MILKY), IDLE)).toBe("hers callable");
    expect(words(HEALTHY, GROUP, LIVE)).toBe("up live hers key feeding");
    expect(words(HEALTHY, chatTarget("c1", HAZEL, null), LIVE)).toBe("up live");
  });

  test("names the active persona, her direction's key in a group chat, and the microphone", () => {
    const call = { target: GROUP, phase: LIVE, up: true };
    expect(feedState(undefined, { ...call, micOn: true })).toMatchObject({
      persona: null,
      key: undefined,
      call: { micOn: true },
    });
    expect(feedState(HEALTHY, { ...call, micOn: false })).toMatchObject({
      persona: "milky-green",
      key: "milky-green",
      call: { micOn: false },
    });
  });
});

test("her mouth is the meter's alone on a call of one, and on a group call only while she speaks", () => {
  expect(mouthLevel(0.6, undefined, () => false)).toBe(0.6);
  expect(mouthLevel(0.6, "milky-green", () => false)).toBe(0);
  expect(mouthLevel(0.6, "milky-green", (key) => key === "milky-green")).toBe(0.6);
});

test("her appearance changed: her models, the personas, status and her settings are read again", () => {
  const queryClient = new QueryClient();
  const keys: readonly (readonly unknown[])[] = [
    characterModelsQuery("milky-green").queryKey,
    personasQuery.queryKey,
    statusQuery.queryKey,
    settingsQuery("milky-green").queryKey,
    settingsQuery().queryKey,
  ];
  const kept = characterModelsQuery("hazel").queryKey;
  for (const key of [...keys, kept]) queryClient.setQueryData<unknown>(key, {});
  appearanceChanged(queryClient, "milky-green");
  for (const key of keys) {
    expect([key, queryClient.getQueryState(key)?.isInvalidated]).toEqual([key, true]);
  }
  expect(queryClient.getQueryState(kept)?.isInvalidated).toBe(false);
});
