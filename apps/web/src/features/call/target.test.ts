import { describe, expect, test } from "vitest";
import { castMember, DROPPED, HUNG_UP, LIVE, MILKY, MODEL } from "@/test/call";
import { type CallPhase, IDLE, reducePhase } from "./phase";
import {
  barShown,
  type CallTarget,
  callPath,
  chatCallView,
  chatTarget,
  hungUp,
  isUp,
  offerData,
  opensVideo,
  outlived,
  soloCallView,
  soloTarget,
} from "./target";

const STARTING = reducePhase(IDLE, { type: "start", at: 1 });
const CONNECTING = reducePhase(STARTING, { type: "dial" });
const ENDING = reducePhase(LIVE, { type: "hang-up" });
const PHASES = { IDLE, STARTING, CONNECTING, LIVE, ENDING, HUNG_UP, DROPPED };

const HAZEL = castMember("hazel", "榛名", "榛名");
const ROSE = castMember("rose", "玫瑰", "玫瑰");
const SOLO = soloTarget(MILKY);
const CHAT = chatTarget("c1", MILKY, null);

/** The names of what is true in `facts`. */
const truths = (facts: object) =>
  Object.entries(facts)
    .filter(([, fact]) => fact === true)
    .map(([name]) => name);

describe("a call's target", () => {
  test("lives on /call, or on its chat's page", () => {
    expect(callPath(SOLO)).toBe("/call");
    expect(callPath(CHAT)).toBe("/chats/c1");
  });

  test("offers no chat on /call; the host, and group only on a group call, in a chat", () => {
    expect(offerData(SOLO)).toBeUndefined();
    expect(offerData(chatTarget("c1", HAZEL, null))).toEqual({ chatId: "c1", persona: "hazel" });
    expect(offerData(chatTarget("c1", HAZEL, [MILKY, HAZEL]))).toEqual({
      chatId: "c1",
      persona: "hazel",
      group: true,
    });
  });

  test("puts the host first, once, before everyone else", () => {
    expect(chatTarget("c1", HAZEL, null).cast).toEqual([HAZEL]);
    expect(chatTarget("c1", HAZEL, [MILKY, HAZEL, ROSE]).cast).toEqual([HAZEL, MILKY, ROSE]);
  });

  test("opens as video when anyone on it had a model as it was placed", () => {
    const modelled = castMember("hazel", "榛名", "榛名", MODEL);
    expect(opensVideo(chatTarget("c1", MILKY, [MILKY, HAZEL, ROSE]))).toBe(false);
    expect(opensVideo(soloTarget(modelled))).toBe(true);
    expect(opensVideo(chatTarget("c1", MILKY, [MILKY, modelled, ROSE]))).toBe(true);
  });
});

test("a call is up from starting through ending, and hung up only when the viewer ended it", () => {
  const phases = (is: (phase: CallPhase) => boolean) =>
    Object.entries(PHASES)
      .filter(([, phase]) => is(phase))
      .map(([name]) => name);
  expect(phases(isUp)).toEqual(["STARTING", "CONNECTING", "LIVE", "ENDING"]);
  expect(phases(hungUp)).toEqual(["HUNG_UP"]);
});

test("the bar shows a call no view shows, up or ended on its own, until it is closed", () => {
  expect(barShown({ target: null, phase: LIVE, shown: false })).toBe(false);
  for (const [phase, bar] of [
    [IDLE, false],
    [CONNECTING, true],
    [LIVE, true],
    [HUNG_UP, false],
    [DROPPED, true],
  ] as const) {
    expect(barShown({ target: CHAT, phase, shown: false })).toBe(bar);
    expect(barShown({ target: CHAT, phase, shown: true })).toBe(false);
  }
});

test("a /call call is forgotten once it is over and its persona is no longer active", () => {
  expect(outlived({ target: SOLO, phase: HUNG_UP }, "hazel")).toBe(true);
  expect(outlived({ target: SOLO, phase: DROPPED }, "milky-green")).toBe(false);
  expect(outlived({ target: SOLO, phase: LIVE }, "hazel")).toBe(false);
  expect(outlived({ target: CHAT, phase: DROPPED }, "hazel")).toBe(false);
  expect(outlived({ target: null, phase: DROPPED }, "hazel")).toBe(false);
  expect(outlived({ target: SOLO, phase: DROPPED }, null)).toBe(false);
});

test("a chat shows its live call on its screen or in the dock, one elsewhere, and one that ended on its own", () => {
  const view = (
    target: CallTarget | null,
    phase: CallPhase,
    how: { layout?: "screen" | "dock"; video?: boolean } = {},
  ) => truths(chatCallView({ target, phase, layout: "screen", video: true, ...how }, "c1"));
  expect(view(null, IDLE)).toEqual([]);
  expect(view(CHAT, LIVE)).toEqual(["mine", "calling", "video"]);
  expect(view(CHAT, LIVE, { layout: "dock" })).toEqual(["mine", "calling", "docked"]);
  expect(view(CHAT, LIVE, { video: false })).toEqual(["mine", "calling", "docked"]);
  expect(view(chatTarget("c2", MILKY, null), LIVE)).toEqual(["elsewhere"]);
  expect(view(SOLO, LIVE)).toEqual(["elsewhere"]);
  expect(view(CHAT, HUNG_UP)).toEqual(["mine"]);
  expect(view(CHAT, DROPPED)).toEqual(["mine", "docked"]);
});

test("/call shows its own call with the active persona, as video while up with a model, and a chat's elsewhere", () => {
  const view = (target: CallTarget, phase: CallPhase, video = true, persona = "milky-green") =>
    truths(soloCallView({ target, phase, video }, persona));
  expect(view(SOLO, LIVE)).toEqual(["own", "video"]);
  expect(view(SOLO, LIVE, false)).toEqual(["own"]);
  expect(view(SOLO, DROPPED)).toEqual(["own"]);
  expect(view(CHAT, LIVE)).toEqual(["elsewhere"]);
  expect(view(SOLO, HUNG_UP, true, "hazel")).toEqual([]);
});
