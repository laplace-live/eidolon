// Group chat replies place the Why Answered button beside the active bubble or photo group
// rather than on a new line below VoiceBubble or HerPhotos, while keeping <audio>'s DOM nesting
// intact for apps/bot/scripts/local-smoke.ts; and her directions show only in Developer Mode.
import type { Attachment } from "@eidolon/chat";
import { createElement } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { setDeveloperMode } from "@/lib/developer-mode";
import { classesOf, markup } from "@/test/app";
import { castMember, MILKY } from "@/test/call";
import { ChatLog } from "./chat-log";
import type { ChatItem } from "./items";
import type { ChatPersona } from "./persona";
import { IDLE, type LiveState } from "./stream";

const KURO = castMember("kuro", "黑川茶茶", "茶茶");

const AUDIO: Extract<Attachment, { readonly kind: "audio" }> = {
  kind: "audio",
  name: `${"a".repeat(64)}.mp3`,
  mime: "audio/mpeg",
  durationMs: 10_000,
};

const IMAGE: Attachment = {
  kind: "image",
  name: `${"b".repeat(64)}.png`,
  mime: "image/png",
};

const GROUP_REASON = {
  source: "model" as const,
  scores: {
    "addressed_milky-green": 0.9,
    "interested_milky-green": 0.8,
    invites_reply: 0.7,
  },
  to: { kind: "user" as const },
};

const SOLO_REASON = {
  source: "single" as const,
  scores: {},
  to: { kind: "user" as const },
};

function renderLog(
  items: readonly ChatItem[],
  personas: readonly ChatPersona[] = [MILKY, KURO],
  live: LiveState = IDLE,
) {
  return markup(
    createElement(ChatLog, {
      chatId: "0199a3f2-7c1e-7d40-9b6a-3f5e8c2d1a07",
      display: "normal",
      personas,
      personaOf: (id) => personas.find((persona) => persona.id === id) ?? MILKY,
      items,
      live,
      next: null,
      lateTools: [],
      retry: null,
      autoPlay: null,
      onAutoPlayEnd: () => {},
      inCall: false,
      call: null,
      onSend: () => {},
      onSendVoice: () => {},
      focusTask: null,
      onFocused: () => {},
      footer: null,
    }),
  );
}

const countOf = (log: string, part: string) => log.split(part).length - 1;

/** The `depth`-th `<div>` around the first `marker`, 0 being its parent. */
function divAround(log: string, marker: string, depth: number): string {
  const markerAt = log.indexOf(marker);
  expect(markerAt).toBeGreaterThan(-1);
  const open: number[] = [];
  const around: string[] = [];
  for (const match of log.matchAll(/<\/?div\b[^>]*>/g)) {
    if (!match[0].startsWith("</")) {
      open.push(match.index);
      continue;
    }
    const start = open.pop() ?? 0;
    if (start <= markerAt && markerAt < match.index) {
      around.push(log.slice(start, match.index + match[0].length));
    }
  }
  const found = around[depth];
  if (found === undefined) throw new Error(`no ${depth}-th div around ${marker}`);
  return found;
}

type PersonaItem = Extract<ChatItem, { readonly kind: "persona" }>;

function personaReply(overrides: Partial<Omit<PersonaItem, "kind">> = {}): PersonaItem {
  return {
    kind: "persona",
    seq: 1,
    persona: MILKY.id,
    text: "",
    images: [],
    voice: null,
    sentAsText: false,
    interrupted: false,
    cutOff: null,
    reason: GROUP_REASON,
    call: false,
    ...overrides,
  };
}

describe("ChatLog group decision info alignment", () => {
  const WHY = 'aria-label="Why 奶绿 Answered"';

  test("places Why Answered beside the voice player pill above Show Transcript and keeps audio nesting", () => {
    const log = renderLog([personaReply({ text: "听我说哦", voice: AUDIO, interrupted: true })]);
    expect(countOf(log, WHY)).toBe(1);
    expect(divAround(log, "<audio ", 0)).toContain('aria-label="Play Voice Message"');

    // A second column beside the player, over the transcript's row in the first.
    const voice = divAround(log, "<audio ", 1);
    expect(classesOf(voice)).toContain("grid-cols-[minmax(0,16rem)_auto]");
    expect(classesOf(divAround(voice, "Show Transcript", 0))).toContain("col-start-1");
    // As the keyboard goes: Play, Why Answered, Show Transcript.
    const player = voice.indexOf("Play Voice Message");
    expect(voice.indexOf(WHY)).toBeGreaterThan(player);
    expect(voice.indexOf("Show Transcript")).toBeGreaterThan(voice.indexOf(WHY));

    expect(divAround(log, "<audio ", 3)).toContain("Interrupted");
  });

  test("omits the second grid column for solo voice replies and viewer voice messages", () => {
    const solo = renderLog(
      [personaReply({ text: "听我说哦", voice: AUDIO, reason: SOLO_REASON })],
      [MILKY],
    );
    const viewer = renderLog([
      { kind: "user", seq: 2, text: "我发了一条语音", voice: AUDIO, call: false },
    ]);
    for (const log of [solo, viewer]) {
      expect(classesOf(divAround(log, "<audio ", 1))).toContain("grid-cols-[minmax(0,16rem)]");
      expect(log).not.toContain("Why ");
    }
  });

  test("keeps Why Answered beside text bubbles even when status badges follow", () => {
    const log = renderLog([personaReply({ text: "别催啦", sentAsText: true, cutOff: "length" })]);
    expect(countOf(log, WHY)).toBe(1);
    expect(divAround(log, "别催啦", 1)).toContain(WHY);

    const badges = divAround(log, "Sent as text", 0);
    expect(badges).toContain("Cut off");
    expect(badges).not.toContain(WHY);
  });

  test("places Why Answered beside photo-only replies and does not repeat it beside mixed replies", () => {
    const photoOnly = renderLog([personaReply({ images: [IMAGE] })]);
    expect(countOf(photoOnly, WHY)).toBe(1);
    const photos = divAround(photoOnly, "<img ", 2);
    expect(photos.indexOf(WHY)).toBeGreaterThan(photos.indexOf("<img "));

    const voiceWithPhoto = renderLog([personaReply({ seq: 2, images: [IMAGE], voice: AUDIO })]);
    expect(countOf(voiceWithPhoto, WHY)).toBe(1);
    expect(divAround(voiceWithPhoto, "<audio ", 1)).toContain(WHY);
    expect(divAround(voiceWithPhoto, "<img ", 2)).not.toContain(WHY);

    const textWithPhoto = renderLog([personaReply({ seq: 3, text: "看看这张", images: [IMAGE] })]);
    expect(countOf(textWithPhoto, WHY)).toBe(1);
    expect(divAround(textWithPhoto, "看看这张", 1)).toContain(WHY);
    expect(divAround(textWithPhoto, "<img ", 2)).not.toContain(WHY);
  });

  test("falls back to the badge row when a cut-off reply has no text, voice, or photos", () => {
    const log = renderLog([personaReply({ cutOff: "refusal" })]);
    expect(countOf(log, WHY)).toBe(1);
    expect(divAround(log, "Cut off", 0)).toContain(WHY);
  });
});

describe("her directions", () => {
  afterEach(() => setDeveloperMode(false));

  const REPLY = "[懒洋洋的，带点笑意] 嗯，<emphasis>你来啦</emphasis> [chuckling] 嘿嘿";

  test("stay out of her lines while Developer Mode is off, her cues and tags as they were", () => {
    const hidden = renderLog([personaReply({ text: REPLY, reason: SOLO_REASON })], [MILKY]);
    expect(hidden).not.toContain("懒洋洋的");
    expect(hidden).toContain('奶绿: </span><span class="">嗯，</span>');
    expect(hidden).toContain('<span class="font-semibold">你来啦</span>');
    expect(hidden).toContain('aria-label="chuckling"');

    setDeveloperMode(true);
    const shown = renderLog([personaReply({ text: REPLY, reason: SOLO_REASON })], [MILKY]);
    expect(shown).toContain('title="懒洋洋的，带点笑意"');
    expect(shown).toContain('<span class=""> 嗯，</span>');
  });

  test("a voice message whose transcript is her direction alone has none to show while it is off", () => {
    const voice = [personaReply({ text: "[温柔地]", voice: AUDIO, reason: SOLO_REASON })];
    expect(renderLog(voice, [MILKY])).not.toContain("Show Transcript");
    setDeveloperMode(true);
    expect(renderLog(voice, [MILKY])).toContain("Show Transcript");
  });

  test("a reply streaming in that is so far her direction keeps the thinking dots", () => {
    const streaming = (text: string): LiveState => ({
      ...IDLE,
      turn: { id: "t1", persona: MILKY.id, after: 0, text, tool: null },
    });
    const opening = renderLog([], [MILKY], streaming("[懒洋洋的，带点笑意] "));
    expect(opening).toContain("奶绿 is thinking…");
    expect(opening).not.toContain("懒洋洋的");

    const words = renderLog([], [MILKY], streaming("[懒洋洋的，带点笑意] 嗯"));
    expect(words).not.toContain("is thinking…");
    expect(words).toContain('奶绿: </span><span class="">嗯</span>');
    expect(words).not.toContain("懒洋洋的");
  });
});
