import type { Direction } from "@laplace.live/eidolon-sdk/avatar";
import { describe, expect, test } from "vitest";
import {
  CompanionDirector,
  DOZE_MS,
  PAT_MS,
  PAT_TURNS,
  PICK_UP_MS,
  POKE_REST_MS,
  PULSE_MS,
  REACT_GAP_MS,
  STROKE_PX,
  Strokes,
  stanceOf,
} from "./director";
import { type CompanionCall, NO_COMPANION_CALL } from "./protocol";

const CHAT = "0b7f5f2e-3c1d-4e8a-9f60-1a2b3c4d5e6f";
const HERS: CompanionCall = { up: true, live: true, hers: true, micOn: true, callable: false };
const OTHERS: CompanionCall = { ...HERS, hers: false };

const message = (seq: number, text: string) => ({ chat: CHAT, seq, text });

function callDirection(change: Partial<Direction> = {}): Direction {
  return {
    persona: null,
    mood: [],
    pulse: null,
    speaking: false,
    listening: false,
    thinking: false,
    looking: "idle",
    gesture: null,
    ...change,
  };
}

const seqOf = (direction: Direction): number => direction.gesture?.seq ?? 0;

describe("her replies", () => {
  test("a reply's opening direction sets her mood", () => {
    const director = new CompanionDirector(0);
    director.said(message(1, "[开心地] 在呀，就在你屏幕边上！"), 10);
    expect(director.direction(10).mood).toEqual(["happy"]);
  });

  test("a cue lends its mood and nods once, however often the same reply is told", () => {
    const director = new CompanionDirector(0);
    const before = seqOf(director.direction(0));
    director.said(message(2, "[chuckling] 嘿嘿"), 10);
    const after = director.direction(10);
    expect(after.pulse).toBe("happy");
    expect(after.gesture?.name).toBe("nod");
    expect(seqOf(after)).toBe(before + 1);
    director.said(message(2, "[chuckling] 嘿嘿"), 20);
    expect(seqOf(director.direction(20))).toBe(before + 1);
  });

  test("a voice message she said speaks without nodding again; another is made as it plays", () => {
    const director = new CompanionDirector(0);
    director.said(message(3, "[chuckling] 嘿嘿"), 10);
    const nodded = seqOf(director.direction(10));
    director.voice(message(3, "[chuckling] 嘿嘿"), true, 20);
    expect(director.voicing).toEqual({ chat: CHAT, seq: 3 });
    expect(director.direction(20).speaking).toBe(true);
    expect(seqOf(director.direction(20))).toBe(nodded);

    director.voice(message(4, "[难过地] 好吧"), true, 30);
    expect(director.direction(30).mood).toEqual(["sad"]);
    expect(director.direction(30).speaking).toBe(true);
    // The first message's end changes nothing: the second plays now.
    director.voice(message(3, "[chuckling] 嘿嘿"), false, 40);
    expect(director.direction(40).speaking).toBe(true);
    director.voice(message(4, "[难过地] 好吧"), false, 50);
    expect(director.direction(50).speaking).toBe(false);
    expect(director.voicing).toBeNull();
  });

  test("a reply's later cues land at her pace, on the ticks", () => {
    const director = new CompanionDirector(0);
    director.said(message(5, "你好呀朋友们[chuckling]"), 0);
    expect(director.direction(0).pulse).toBeNull();
    for (let at = 100; at <= 2_000; at += 100) director.tick(at);
    expect(seqOf(director.direction(2_000))).toBe(1);
  });
});

describe("taps", () => {
  test("her head: shy and its tap, which nods with no motion, for PULSE_MS", () => {
    const director = new CompanionDirector(0);
    director.tap("head", 1_000);
    const tapped = director.direction(1_000);
    expect(tapped.pulse).toBe("shy");
    expect(tapped.gesture).toEqual({ name: "tap-head", seq: 1 });
    director.tick(1_000 + PULSE_MS - 1);
    expect(director.direction(1_000 + PULSE_MS - 1).pulse).toBe("shy");
    director.tick(1_000 + PULSE_MS);
    expect(director.direction(1_000 + PULSE_MS).pulse).toBeNull();
  });

  test("her body: surprised, for PULSE_MS, and its tap", () => {
    const director = new CompanionDirector(0);
    director.tap("body", 1_000);
    expect(director.direction(1_000).pulse).toBe("surprised");
    expect(director.direction(1_000).gesture).toEqual({ name: "tap-body", seq: 1 });
    expect(director.direction(1_000 + PULSE_MS).pulse).toBeNull();
  });

  test("her chest or her hips: a pout, for PULSE_MS, and its own tap", () => {
    const director = new CompanionDirector(0);
    director.tap("chest", 1_000);
    expect(director.direction(1_000).pulse).toBe("pout");
    expect(director.direction(1_000).gesture).toEqual({ name: "tap-chest", seq: 1 });
    director.tap("hips", 1_000 + REACT_GAP_MS);
    expect(director.direction(1_000 + REACT_GAP_MS).pulse).toBe("pout");
    expect(director.direction(1_000 + REACT_GAP_MS).gesture).toEqual({ name: "tap-hips", seq: 2 });
    const last = 1_000 + REACT_GAP_MS + PULSE_MS;
    director.tick(last - 1);
    expect(director.direction(last - 1).pulse).toBe("pout");
    director.tick(last);
    expect(director.direction(last).pulse).toBeNull();
  });

  test("a second tap within the gap brings nothing new", () => {
    const director = new CompanionDirector(0);
    director.tap("head", 1_000);
    director.tap("body", 1_300);
    const after = director.direction(1_300);
    expect(after.pulse).toBe("shy");
    expect(after.gesture).toEqual({ name: "tap-head", seq: 1 });
    director.tap("body", 1_000 + REACT_GAP_MS);
    expect(director.direction(1_000 + REACT_GAP_MS).pulse).toBe("surprised");
  });

  test("five pokes within 2 s: a pout and annoyed, which shakes her head with no motion, held, then a rest", () => {
    const director = new CompanionDirector(0);
    for (const at of [1_000, 1_500, 2_000, 2_500]) director.tap("head", at);
    const nods = seqOf(director.direction(2_500));
    director.tap("head", 3_000);
    const poked = director.direction(3_000);
    expect(poked.pulse).toBe("pout");
    expect(poked.gesture).toEqual({ name: "annoyed", seq: nods + 1 });
    expect(director.direction(3_000 + POKE_REST_MS - 1).pulse).toBe("pout");
    // A sixth in the rest brings nothing, and the pout ends on time.
    director.tap("head", 4_000);
    expect(director.direction(4_000).gesture).toEqual({ name: "annoyed", seq: nods + 1 });
    expect(director.direction(3_000 + POKE_REST_MS).pulse).toBeNull();
    // After it the count starts over: a tap is one tap.
    director.tap("head", 3_000 + POKE_REST_MS);
    expect(director.direction(3_000 + POKE_REST_MS).pulse).toBe("shy");
  });

  test("pokes count only within POKE_WINDOW_MS: five a second apart are five taps", () => {
    const director = new CompanionDirector(0);
    for (const at of [1_000, 2_000, 3_000, 4_000, 5_000]) director.tap("body", at);
    const fifth = director.direction(5_000);
    expect(fifth.pulse).toBe("surprised");
    expect(fifth.gesture).toEqual({ name: "tap-body", seq: 5 });
  });
});

describe("dozing", () => {
  test("untouched for DOZE_MS she dozes, lazy and still; a tap wakes her, surprised", () => {
    const director = new CompanionDirector(0);
    expect(director.dozing(DOZE_MS - 1)).toBe(false);
    expect(director.follows(DOZE_MS - 1)).toBe(true);
    director.tick(DOZE_MS);
    expect(director.dozing(DOZE_MS)).toBe(true);
    expect(director.direction(DOZE_MS).mood).toEqual(["lazy"]);
    expect(director.follows(DOZE_MS)).toBe(false);

    director.tap("head", DOZE_MS + 10);
    expect(director.dozing(DOZE_MS + 10)).toBe(false);
    const woken = director.direction(DOZE_MS + 10);
    expect(woken.pulse).toBe("surprised");
    expect(woken.mood).toEqual([]);
    // Waking is all a tap does then.
    expect(woken.gesture).toEqual({ name: "wake", seq: 1 });
  });

  test("the tap that wakes her is no poke: four more within POKE_WINDOW_MS bring no pout", () => {
    const director = new CompanionDirector(0);
    director.tap("body", DOZE_MS);
    for (const at of [600, 1_200, 1_800, 2_400]) director.tap("body", DOZE_MS + at);
    const fourth = director.direction(DOZE_MS + 2_400);
    expect(fourth.pulse).toBe("surprised");
    expect(fourth.gesture).toEqual({ name: "tap-body", seq: 5 });
  });

  test("every tap puts her dozing off, not only one that wakes her", () => {
    const director = new CompanionDirector(0);
    director.tap("body", 200_000);
    expect(director.dozing(200_000 + DOZE_MS - 1)).toBe(false);
    expect(director.dozing(200_000 + DOZE_MS)).toBe(true);
  });

  test("never while a call is up or a voice message plays", () => {
    const director = new CompanionDirector(0);
    director.call(OTHERS, 0);
    expect(director.dozing(DOZE_MS * 2)).toBe(false);
    director.call(NO_COMPANION_CALL, DOZE_MS * 2);
    expect(director.dozing(DOZE_MS * 2 + 1)).toBe(false);
    expect(director.dozing(DOZE_MS * 3)).toBe(true);

    director.voice(message(6, "嗯"), true, DOZE_MS * 3);
    expect(director.dozing(DOZE_MS * 5)).toBe(false);
  });

  test("a reply, a menu or a pick-up wakes her", () => {
    const director = new CompanionDirector(0);
    director.said(message(7, "[开心地] 在呢"), DOZE_MS);
    expect(director.dozing(DOZE_MS)).toBe(false);
    director.touch(DOZE_MS * 2);
    expect(director.dozing(DOZE_MS * 2 + 1)).toBe(false);
    director.pickUp(DOZE_MS * 3 + 1);
    expect(director.dozing(DOZE_MS * 3 + 2)).toBe(false);
  });
});

describe("calls", () => {
  test("a call of hers directs her, each of its gestures played once under her own numbers", () => {
    const director = new CompanionDirector(0);
    director.tap("head", 10);
    expect(seqOf(director.direction(10))).toBe(1);

    director.call(HERS, 100);
    expect(director.follows(100)).toBe(false);
    director.callDirection(callDirection({ speaking: true, mood: ["gentle"] }));
    expect(director.direction(100)).toMatchObject({ speaking: true, mood: ["gentle"] });

    director.callDirection(callDirection({ gesture: { name: "nod", seq: 1 } }));
    expect(director.direction(200).gesture).toEqual({ name: "nod", seq: 2 });
    director.callDirection(callDirection({ gesture: { name: "nod", seq: 1 }, speaking: true }));
    expect(director.direction(300).gesture).toEqual({ name: "nod", seq: 2 });

    // Her own replies told during the call never come back as gestures once it ends.
    director.said(message(8, "[chuckling] 哈"), 350);
    director.call(NO_COMPANION_CALL, 400);
    const after = director.direction(400);
    expect(after.speaking).toBe(false);
    expect(after.gesture).toEqual({ name: "nod", seq: 2 });
    expect(director.follows(400)).toBe(true);

    // A second call numbers its gestures from 1 again, as the first did.
    director.call(HERS, 500);
    director.callDirection(callDirection({ gesture: { name: "shake", seq: 1 } }));
    expect(director.direction(500).gesture).toEqual({ name: "shake", seq: 3 });
  });

  test("another persona starts her over with none of the last one's gestures", () => {
    const director = new CompanionDirector(0);
    director.tap("head", 10);
    expect(director.direction(10).gesture?.name).toBe("tap-head");
    director.newPersona(20);
    expect(director.direction(20).gesture).toBeNull();
  });

  test("a page that joins a call of hers under way plays none of its gestures from before, and the next", () => {
    const director = new CompanionDirector(0);
    director.joined();
    director.call(HERS, 100);
    // The call's direction keeps its last gesture until the next one: this nod came before her page.
    director.callDirection(callDirection({ gesture: { name: "nod", seq: 1 } }));
    expect(director.direction(100).gesture).toBeNull();
    director.callDirection(callDirection({ gesture: { name: "shake", seq: 2 } }));
    expect(director.direction(200).gesture).toEqual({ name: "shake", seq: 1 });
  });

  test("a page linked before a call of hers comes up plays its first gesture", () => {
    const director = new CompanionDirector(0);
    director.joined();
    director.call(NO_COMPANION_CALL, 0);
    director.call(HERS, 100);
    director.callDirection(callDirection({ gesture: { name: "nod", seq: 1 } }));
    expect(director.direction(100).gesture).toEqual({ name: "nod", seq: 1 });
  });

  test("her own gestures wait out a call of hers, and none comes once it ends", () => {
    const director = new CompanionDirector(0);
    director.call(HERS, 0);
    director.callDirection(callDirection({ speaking: true }));
    director.said(message(13, "[chuckling] 嘿嘿"), 10);
    expect(director.direction(10).gesture).toBeNull();
    director.call(NO_COMPANION_CALL, 20);
    expect(director.direction(20).gesture).toBeNull();
  });

  test("a call's direction is dropped once it ends, and one that comes after is ignored", () => {
    const director = new CompanionDirector(0);
    director.said(message(9, "[开心地] 好呀"), 0);
    director.call(HERS, 10);
    director.callDirection(callDirection({ mood: ["sad"] }));
    expect(director.direction(10).mood).toEqual(["sad"]);
    director.call(NO_COMPANION_CALL, 20);
    director.callDirection(callDirection({ mood: ["angry"] }));
    expect(director.direction(20).mood).toEqual(["happy"]);
    // A new call of hers starts from her own until its first direction comes.
    director.call(HERS, 30);
    expect(director.direction(30).mood).toEqual(["happy"]);
  });

  test("a call of hers stops a voice message's speaking, and none plays during it", () => {
    const director = new CompanionDirector(0);
    director.voice(message(10, "嗯"), true, 0);
    director.call(HERS, 10);
    expect(director.voicing).toBeNull();
    expect(director.direction(10).speaking).toBe(false);
    director.voice(message(11, "[难过地] 唉"), true, 20);
    expect(director.voicing).toBeNull();
    director.call(NO_COMPANION_CALL, 30);
    expect(director.direction(30).mood).toEqual([]);
  });

  test("a call not hers leaves her own direction, and her eyes free", () => {
    const director = new CompanionDirector(0);
    director.said(message(12, "[开心地] 去吧"), 0);
    director.call(OTHERS, 10);
    director.callDirection(callDirection({ speaking: true, mood: ["sad"] }));
    expect(director.direction(10)).toMatchObject({ speaking: false, mood: ["happy"] });
    expect(director.follows(10)).toBe(true);
  });
});

describe("another persona", () => {
  test("shows none of the last one's mood, voice message or lent mood; her numbers go on", () => {
    const director = new CompanionDirector(0);
    director.said(message(13, "[chuckling] 嘿嘿"), 0);
    expect(director.direction(0).gesture).toEqual({ name: "nod", seq: 1 });
    director.said(message(14, "[生气] 哼，不理你了！"), 10);
    director.voice(message(14, "[生气] 哼，不理你了！"), true, 20);
    director.tap("body", 30);
    expect(director.direction(30)).toMatchObject({
      mood: ["angry"],
      pulse: "surprised",
      speaking: true,
    });

    director.newPersona(40);
    expect(director.direction(40)).toMatchObject({ mood: [], pulse: null, speaking: false });
    expect(director.voicing).toBeNull();
    director.said(message(15, "[chuckling] 哈哈"), 50);
    // After the body tap's.
    expect(director.direction(50).gesture).toEqual({ name: "nod", seq: 3 });
  });

  test("starts her taps over: one at once, after pokes or their pout, is her first", () => {
    const director = new CompanionDirector(0);
    for (const at of [1_000, 1_500, 2_000, 2_500]) director.tap("body", at);
    director.newPersona(2_600);
    director.tap("body", 2_700);
    expect(director.direction(2_700).pulse).toBe("surprised");

    for (const at of [3_200, 3_700, 4_200, 4_700]) director.tap("body", at);
    expect(director.direction(4_700).pulse).toBe("pout");
    director.newPersona(4_800);
    director.tap("body", 4_900);
    expect(director.direction(4_900).pulse).toBe("surprised");
  });

  test("comes awake, and a message told before her is told again when it plays", () => {
    const director = new CompanionDirector(0);
    director.said(message(16, "[开心地] 回来啦"), 0);
    expect(director.dozing(DOZE_MS)).toBe(true);
    director.newPersona(DOZE_MS);
    expect(director.dozing(DOZE_MS + 1)).toBe(false);
    expect(director.direction(DOZE_MS + 1).mood).toEqual([]);

    director.voice(message(16, "[开心地] 回来啦"), true, DOZE_MS + 2);
    expect(director.direction(DOZE_MS + 2)).toMatchObject({ mood: ["happy"], speaking: true });
  });
});

test("a stage made anew gets no gesture made before it, a tap's or a call's, until her next", () => {
  const director = new CompanionDirector(0);
  director.tap("head", 1_000);
  expect(director.direction(1_000).gesture).toEqual({ name: "tap-head", seq: 1 });
  director.newStage();
  expect(director.direction(1_100).gesture).toBeNull();
  director.tap("head", 1_000 + REACT_GAP_MS);
  expect(director.direction(1_000 + REACT_GAP_MS).gesture).toEqual({ name: "tap-head", seq: 2 });

  director.call(HERS, 2_000);
  director.callDirection(callDirection({ gesture: { name: "shake", seq: 1 } }));
  expect(director.direction(2_000).gesture).toEqual({ name: "shake", seq: 3 });
  director.newStage();
  expect(director.direction(2_100).gesture).toBeNull();
});

test("a pick-up lends surprised for PICK_UP_MS", () => {
  const director = new CompanionDirector(0);
  director.pickUp(1_000);
  expect(director.direction(1_000).pulse).toBe("surprised");
  expect(director.direction(1_000 + PICK_UP_MS - 1).pulse).toBe("surprised");
  expect(director.direction(1_000 + PICK_UP_MS).pulse).toBeNull();
});

describe("her body on the desktop", () => {
  test("a drop lands her; strokes across her head pat her, or wake her dozing", () => {
    const director = new CompanionDirector(0);
    director.putDown(1_000);
    expect(director.direction(1_000).gesture).toEqual({ name: "land", seq: 1 });
    director.pat(2_000);
    expect(director.direction(2_000)).toMatchObject({
      pulse: "happy",
      gesture: { name: "pat-head", seq: 2 },
    });
    // Within the gap, nothing new.
    director.pat(2_000 + REACT_GAP_MS - 1);
    expect(seqOf(director.direction(2_400))).toBe(2);
    // Each stroke touched her: she dozes DOZE_MS after the last.
    const late = 2_000 + REACT_GAP_MS - 1 + DOZE_MS;
    expect(director.dozing(late)).toBe(true);
    director.pat(late);
    expect(director.direction(late).gesture).toEqual({ name: "wake", seq: 3 });
    expect(director.dozing(late + 1)).toBe(false);
  });

  test("held she is dragged, left alone she dozes, else she sits or peeks where she was put", () => {
    const at = { dozing: false, place: "stand", dozes: true } as const;
    expect(stanceOf({ ...at, dragging: true, place: "sit" })).toEqual({
      name: "drag",
      mirror: false,
    });
    expect(stanceOf({ ...at, dragging: false, dozing: true, place: "sit" })).toEqual({
      name: "doze",
      mirror: false,
    });
    // No bundled motion dozes: with none of the owner's in, she dozes where she sits.
    expect(stanceOf({ ...at, dragging: false, dozing: true, place: "sit", dozes: false })).toEqual({
      name: "sit",
      mirror: false,
    });
    expect(stanceOf({ ...at, dragging: false, place: "sit" })).toEqual({
      name: "sit",
      mirror: false,
    });
    expect(stanceOf({ ...at, dragging: false, place: "peek-right" })).toEqual({
      name: "peek",
      mirror: false,
    });
    expect(stanceOf({ ...at, dragging: false, place: "peek-left" })).toEqual({
      name: "peek",
      mirror: true,
    });
    expect(stanceOf({ ...at, dragging: false })).toBeNull();
  });

  test("PAT_TURNS turns of the pointer's way across her head within PAT_MS pat her", () => {
    const strokes = new Strokes();
    const across = (xs: readonly number[], from: number, step: number) =>
      xs.map((x, i) => strokes.move(x, from + i * step));
    // Wobbles under STROKE_PX are no strokes.
    expect(across([100, 103, 100, 104, 101], 0, 50)).not.toContain(true);
    strokes.leave();
    expect(across([100, 130, 100, 130, 100], 0, 100)).toEqual([false, false, false, false, true]);
    // Too slow: the first turn is past PAT_MS by the third.
    strokes.leave();
    expect(across([100, 130, 100, 130, 100], 0, PAT_MS / 2)).not.toContain(true);
    expect(PAT_TURNS).toBe(3);
    expect(STROKE_PX).toBeGreaterThan(4);
  });
});
