import { expect, test } from "vitest";
import { announce, progress, said, speaking, spoke, transcriptOf } from "@/test/transcript";
import { captionOf, latestSelfie } from "./captions";
import type { TranscriptEvent } from "./transcript";

test("the viewer's words as they are heard, until her first sentence takes their place", () => {
  const heard = [said("你好", false), said("你好。"), said("在吗", false)];
  expect(captionOf(transcriptOf(...heard), false)).toEqual({
    kind: "you",
    said: "你好。",
    hearing: "在吗",
    live: true,
  });
  const english = transcriptOf(said("Hello there."), said("How", false));
  expect(captionOf(english, false)).toMatchObject({ said: "Hello there.", hearing: " How" });
  expect(captionOf(transcriptOf(...heard, announce(1, "在的。")), true)).toEqual({
    kind: "her",
    speaker: null,
    text: "在的。",
    live: true,
  });
});

test("her sentence without its directions, cues or tags, live while she speaks and kept after", () => {
  const directed = "[温暖，带着怀念] 小时候上美术课<emphasis>老高兴了</emphasis>，";
  const caption = { kind: "her", speaker: null, text: "小时候上美术课老高兴了，" };
  const announced = announce(7, directed);
  expect(captionOf(transcriptOf(announced), true)).toEqual({ ...caption, live: true });
  expect(captionOf(transcriptOf(announced, spoke(7, directed)), false)).toEqual({
    ...caption,
    live: false,
  });
  // The spaces a cue leaves collapse.
  const cued = announce(1, "我一般都能得A [chuckling] 嘿嘿 [break] 就觉得挺好的。");
  expect(captionOf(transcriptOf(cued), true)).toMatchObject({
    text: "我一般都能得A 嘿嘿 就觉得挺好的。",
  });
});

test("her second sentence takes the first's place once it is announced, not before", () => {
  const first = announce(1, "第一句。");
  for (const [events, text] of [
    [[progress(1, "第一句。", "第一")], "第一句。"],
    [[spoke(1, "第一句。")], "第一句。"],
    [[spoke(1, "第一句。"), announce(2, "第二句。")], "第二句。"],
  ] as const) {
    expect(captionOf(transcriptOf(first, ...events), true)).toMatchObject({ text });
  }
});

test("a line with nothing to show leaves the caption on the one before it, or none", () => {
  const note = announce(2, "[note] 只给你看的字", false);
  const cue = announce(1, "[笑]");
  expect(captionOf(transcriptOf(), false)).toBeNull();
  expect(captionOf(transcriptOf(note), true)).toBeNull();
  expect(captionOf(transcriptOf(cue), true)).toBeNull();
  expect(captionOf(transcriptOf(announce(1, "你好呀。"), note), true)).toMatchObject({
    kind: "her",
    text: "你好呀。",
  });
  expect(captionOf(transcriptOf(said("你好"), cue), true)).toEqual({
    kind: "you",
    said: "你好",
    hearing: "",
    live: false,
  });
});

test("a typed line is a caption, never one still being heard, unless it never went", () => {
  const typed = [
    announce(1, "在的。"),
    { type: "typed", key: "k1", text: "看得到我吗" } as TranscriptEvent,
  ];
  expect(captionOf(transcriptOf(...typed), true)).toEqual({
    kind: "you",
    said: "看得到我吗",
    hearing: "",
    live: false,
  });
  expect(
    captionOf(transcriptOf(...typed, { type: "typed-failed", key: "k1" }), false),
  ).toMatchObject({ kind: "her", text: "在的。" });
});

test("a group call's caption says who said it", () => {
  const call = transcriptOf(said("你们好"), speaking("mint", "薄荷"), announce(1, "我也在。"));
  expect(captionOf(call, true)).toMatchObject({
    speaker: { persona: "mint", name: "薄荷" },
    text: "我也在。",
  });
});

test("a photo leaves her caption, and is the call's newest", () => {
  expect(latestSelfie(transcriptOf(said("拍一张")))).toBeNull();
  const shot = transcriptOf(
    { type: "selfie", paths: ["/api/selfie/a.png"] },
    announce(1, "等我拍一张。"),
    { type: "selfie", paths: ["/api/selfie/b.png"], persona: "mint" },
  );
  expect(captionOf(shot, false)).toMatchObject({ kind: "her", text: "等我拍一张。" });
  expect(latestSelfie(shot)).toMatchObject({ paths: ["/api/selfie/b.png"], persona: "mint" });
});
