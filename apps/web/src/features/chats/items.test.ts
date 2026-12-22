import type { ChatEvent, ChatEventOf, Speaker } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { BotRun } from "@/features/call/transcript";
import type { StartTaskFinal } from "@/lib/api";
import {
  chatItems,
  displayedItems,
  herRuns,
  itemKey,
  manyVoices,
  previewText,
  retryLine,
  startsRun,
} from "./items";

const IMAGE = { kind: "image", name: `${"a".repeat(64)}.png`, mime: "image/png" } as const;

const EVENTS: ChatEvent[] = [
  { type: "kickoff", seq: 1, at: 1, persona: "mio", turn: "t1", content: "打个招呼" },
  {
    type: "context",
    seq: 2,
    at: 1,
    persona: "mio",
    turn: "t1",
    position: 0,
    role: "system",
    content: "recall",
  },
  {
    type: "message",
    seq: 3,
    at: 2,
    id: "m3",
    speaker: { kind: "persona", id: "mio" },
    text: "你好呀",
  },
  { type: "message", seq: 4, at: 3, id: "m4", speaker: { kind: "user" }, text: "拍张照" },
  {
    type: "decision",
    seq: 5,
    at: 3,
    after: 4,
    replies: [{ persona: "mio", mode: "text" }],
    source: "single",
  },
  {
    type: "tool-call",
    seq: 6,
    at: 4,
    persona: "mio",
    turn: "t2",
    callId: "c1",
    name: "take_selfie",
    arguments: {},
  },
  { type: "tool-result", seq: 7, at: 5, persona: "mio", turn: "t2", callId: "c1", result: {} },
  {
    type: "message",
    seq: 8,
    at: 6,
    id: "m8",
    speaker: { kind: "persona", id: "mio" },
    text: "",
    attachments: [IMAGE, { kind: "audio", name: "x.ogg", mime: "audio/ogg", durationMs: 1 }],
    interrupted: true,
  },
  { type: "title", seq: 9, at: 7, title: "照片" },
  { type: "message", seq: 10, at: 8, id: "m10", speaker: { kind: "user" }, text: "再来一张" },
  { type: "turn-failed", seq: 11, at: 9, persona: "mio", turn: "t3", error: "Timed out" },
];

describe("chatItems", () => {
  test("shows the lines said and the failures, and hides everything else", () => {
    const single = { source: "single", scores: {}, to: { kind: "user" } } as const;
    expect(chatItems(EVENTS)).toEqual([
      {
        kind: "persona",
        seq: 3,
        persona: "mio",
        text: "你好呀",
        images: [],
        voice: null,
        sentAsText: false,
        interrupted: false,
        cutOff: null,
        reason: null,
        call: false,
      },
      { kind: "user", seq: 4, text: "拍张照", voice: null, call: false },
      {
        kind: "persona",
        seq: 8,
        persona: "mio",
        text: "",
        images: [IMAGE],
        voice: null,
        sentAsText: false,
        interrupted: true,
        cutOff: null,
        reason: single,
        call: false,
      },
      { kind: "user", seq: 10, text: "再来一张", voice: null, call: false },
      { kind: "failed", seq: 11, persona: "mio", error: "Timed out" },
    ]);
  });

  test("drops her empty message when it carries no picture", () => {
    const empty: ChatEvent = {
      type: "message",
      seq: 1,
      at: 1,
      id: "m",
      speaker: { kind: "persona", id: "mio" },
      text: "",
      interrupted: true,
    };
    expect(chatItems([empty])).toEqual([]);
  });

  test("keeps her message her provider cut off, even with no words", () => {
    const cut = (seq: number, text: string, cutOff: "length" | "refusal"): ChatEvent => ({
      type: "message",
      seq,
      at: seq,
      id: `m${seq}`,
      speaker: { kind: "persona", id: "mio" },
      text,
      cutOff,
    });
    expect(chatItems([cut(1, "说到一", "length"), cut(2, "", "refusal")])).toMatchObject([
      { kind: "persona", seq: 1, text: "说到一", cutOff: "length" },
      { kind: "persona", seq: 2, text: "", cutOff: "refusal" },
    ]);
  });
});

describe("voice messages", () => {
  const AUDIO = { kind: "audio", name: `${"b".repeat(64)}.mp3`, mime: "audio/mpeg" } as const;
  const voice = (seq: number, speaker: Speaker, text: string) =>
    ({
      type: "message",
      seq,
      at: seq,
      id: `v${seq}`,
      speaker,
      text,
      modality: "voice",
      attachments: [AUDIO],
    }) as const satisfies ChatEvent;
  const userLine = (seq: number, text: string): ChatEvent => ({
    type: "message",
    seq,
    at: seq,
    id: `u${seq}`,
    speaker: { kind: "user" },
    text,
  });

  test("carry their audio and transcript, even when nothing in the viewer's could be heard", () => {
    expect(
      chatItems([
        voice(1, { kind: "user" }, ""),
        voice(2, { kind: "persona", id: "mio" }, "[笑]好呀"),
      ]),
    ).toMatchObject([
      { kind: "user", seq: 1, text: "", voice: AUDIO },
      { kind: "persona", seq: 2, text: "[笑]好呀", voice: AUDIO, sentAsText: false },
    ]);
  });

  test("audio on a message that isn't a voice message plays no part", () => {
    const [item] = chatItems([{ ...voice(1, { kind: "user" }, "hi"), modality: "text" }]);
    expect(item).toEqual({ kind: "user", seq: 1, text: "hi", voice: null, call: false });
    expect(chatItems([{ ...voice(2, { kind: "user" }, ""), modality: "text" }])).toEqual([]);
  });

  test("a voice that couldn't be made badges her message as sent as text, not a failure", () => {
    const her: ChatEvent = {
      type: "message",
      seq: 2,
      at: 2,
      id: "m2",
      speaker: { kind: "persona", id: "mio" },
      text: "好呀",
    };
    const failed = (seq: number, persona: string): ChatEvent => ({
      type: "turn-failed",
      seq,
      at: seq,
      persona,
      turn: "t1",
      error: "Fish Audio answered 402",
      code: "voice-failed",
    });
    const items = chatItems([userLine(1, "唱首歌"), her, failed(3, "mio")]);
    expect(items).toMatchObject([
      { kind: "user" },
      { kind: "persona", seq: 2, voice: null, sentAsText: true },
    ]);
    expect(retryLine(items)).toBeNull();
    // Another persona's, or one with no message of hers right before it, badges nothing.
    expect(chatItems([her, failed(3, "ken")])).toMatchObject([{ sentAsText: false }]);
    expect(chatItems([userLine(1, "唱"), failed(2, "mio")])).toEqual([
      { kind: "user", seq: 1, text: "唱", voice: null, call: false },
    ]);
  });

  test("Retry sends a voice message again as its transcript, and one with none not at all", () => {
    const fails: ChatEvent = {
      type: "turn-failed",
      seq: 2,
      at: 2,
      persona: "mio",
      turn: "t",
      error: "x",
    };
    expect(retryLine(chatItems([voice(1, { kind: "user" }, "你好"), fails]))).toEqual({
      text: "你好",
    });
    expect(retryLine(chatItems([voice(1, { kind: "user" }, ""), fails]))).toBeNull();
  });
});

describe("a group's lines", () => {
  const user = (seq: number): ChatEvent => ({
    type: "message",
    seq,
    at: seq,
    id: `u${seq}`,
    speaker: { kind: "user" },
    text: "大家好",
  });
  const her = (seq: number, id: string): ChatEvent => ({
    type: "message",
    seq,
    at: seq,
    id: `m${seq}`,
    speaker: { kind: "persona", id },
    text: `${id}在`,
  });
  const GROUP: ChatEvent[] = [
    user(1),
    {
      type: "decision",
      seq: 2,
      at: 2,
      after: 1,
      replies: [{ persona: "ken", mode: "text" }],
      source: "mention",
      scores: { addressed_ken: 0.9, addressed_mio: 0.1 },
    },
    her(3, "ken"),
    {
      type: "decision",
      seq: 4,
      at: 4,
      after: 3,
      replies: [{ persona: "mio", mode: "text" }],
      source: "fallback",
    },
    her(5, "mio"),
    her(6, "mio"),
  ];

  test("each reply carries the decision that chose her, and whose line it answered", () => {
    const reasons = chatItems(GROUP).flatMap((item) =>
      item.kind === "persona" ? [[item.persona, item.reason]] : [],
    );
    expect(reasons).toEqual([
      [
        "ken",
        {
          source: "mention",
          scores: { addressed_ken: 0.9, addressed_mio: 0.1 },
          to: { kind: "user" },
        },
      ],
      ["mio", { source: "fallback", scores: {}, to: { kind: "persona", id: "ken" } }],
      ["mio", { source: "fallback", scores: {}, to: { kind: "persona", id: "ken" } }],
    ]);
  });

  test("a photo landing after her interrupted turn carries that turn's decision", () => {
    const decision = (seq: number, after: number, persona: string, source: "mention" | "model") =>
      ({
        type: "decision",
        seq,
        at: seq,
        after,
        replies: [{ persona, mode: "text" }],
        source,
      }) as const;
    const photo: ChatEvent = {
      type: "message",
      seq: 8,
      at: 8,
      id: "m8",
      speaker: { kind: "persona", id: "mio" },
      text: "",
      attachments: [IMAGE],
    };
    const events: ChatEvent[] = [
      user(1),
      decision(2, 1, "mio", "mention"),
      {
        type: "tool-call",
        seq: 3,
        at: 3,
        persona: "mio",
        turn: "t1",
        callId: "c1",
        name: "take_selfie",
        arguments: {},
      },
      { ...(her(4, "mio") as ChatEventOf<"message">), interrupted: true },
      user(5),
      decision(6, 5, "mio", "model"),
      { type: "tool-result", seq: 7, at: 7, persona: "mio", turn: "t1", callId: "c1", result: {} },
      photo,
      her(9, "mio"),
    ];
    const reasons = (log: ChatEvent[]) =>
      chatItems(log).flatMap((item) => (item.kind === "persona" ? [item.reason?.source] : []));
    expect(reasons(events)).toEqual(["mention", "mention", "model"]);
    // Timed out, it brings no result to tie the photo to her turn.
    expect(reasons(events.filter((event) => event.seq !== 7))).toEqual([
      "mention",
      undefined,
      "model",
    ]);
  });

  test("a reply after a late result that brought no photo keeps its own decision", () => {
    const events: ChatEvent[] = [
      user(1),
      {
        type: "decision",
        seq: 2,
        at: 2,
        after: 1,
        replies: [{ persona: "mio", mode: "text" }],
        source: "mention",
      },
      {
        type: "tool-call",
        seq: 3,
        at: 3,
        persona: "mio",
        turn: "t1",
        callId: "c1",
        name: "take_selfie",
        arguments: {},
      },
      { ...(her(4, "mio") as ChatEventOf<"message">), interrupted: true },
      user(5),
      {
        type: "decision",
        seq: 6,
        at: 6,
        after: 5,
        replies: [{ persona: "mio", mode: "text" }],
        source: "model",
      },
      {
        type: "tool-result",
        seq: 7,
        at: 7,
        persona: "mio",
        turn: "t1",
        callId: "c1",
        result: { ok: false },
      },
      her(8, "mio"),
    ];
    expect(
      chatItems(events).flatMap((item) => (item.kind === "persona" ? [item.reason?.source] : [])),
    ).toEqual(["mention", "model"]);
  });

  test("a run of one speaker's lines starts where the speaker changes", () => {
    const items = chatItems(GROUP);
    expect(items.map((_, index) => startsRun(items, index))).toEqual([true, true, true, false]);
  });

  test("hold more than one voice once two personas have spoken", () => {
    expect(manyVoices(chatItems(GROUP))).toBe(true);
    expect(manyVoices(chatItems(GROUP.slice(0, 3)))).toBe(false);
    expect(manyVoices(chatItems(EVENTS))).toBe(false);
  });
});

describe("retryLine", () => {
  test("is the viewer's last line when the chat ends in a failure", () => {
    expect(retryLine(chatItems(EVENTS))).toEqual({ text: "再来一张" });
  });

  test("is the viewer's last line when her reply to it was cut off", () => {
    const asked = { kind: "user", seq: 1, text: "讲个长故事", voice: null, call: false } as const;
    const reply = {
      kind: "persona",
      seq: 2,
      persona: "mio",
      text: "从前",
      images: [],
      voice: null,
      sentAsText: false,
      interrupted: false,
      reason: null,
      call: false,
    } as const;
    expect(retryLine([asked, { ...reply, cutOff: "length" }])).toEqual({ text: "讲个长故事" });
    expect(retryLine([asked, { ...reply, cutOff: null }])).toBeNull();
  });

  test("is null once something followed the failure, or with no line to send", () => {
    const items = chatItems(EVENTS);
    expect(retryLine(items.slice(0, -1))).toBeNull();
    expect(retryLine([{ kind: "failed", seq: 1, persona: "mio", error: "x" }])).toBeNull();
  });

  test("sends the files of the viewer's line again, with no words or with them", () => {
    const notes = { kind: "file", name: `${"b".repeat(64)}.txt`, mime: "text/plain" } as const;
    const sent = (seq: number, text: string): ChatEvent => ({
      type: "message",
      seq,
      at: seq,
      id: `m${seq}`,
      speaker: { kind: "user" },
      text,
      attachments: [IMAGE, { ...notes, filename: "notes.md" }],
    });
    const fails: ChatEvent = {
      type: "turn-failed",
      seq: 9,
      at: 9,
      persona: "mio",
      turn: "t",
      error: "x",
    };
    const files = [IMAGE, { ...notes, filename: "notes.md" }];
    expect(chatItems([sent(1, "")])).toEqual([
      { kind: "user", seq: 1, text: "", voice: null, call: false, files },
    ]);
    expect(retryLine(chatItems([sent(1, ""), fails]))).toEqual({ text: "", files });
    expect(retryLine(chatItems([sent(1, "看看"), fails]))).toEqual({ text: "看看", files });
  });
});

describe("calls", () => {
  const MIO = { kind: "persona", id: "mio" } as const;
  const said = (seq: number, speaker: Speaker, text: string, interrupted = false): ChatEvent => ({
    type: "message",
    seq,
    at: seq * 1000,
    id: `c${seq}`,
    speaker,
    text,
    modality: "call",
    ...(interrupted ? { interrupted } : {}),
  });
  const decided: ChatEvent = {
    type: "decision",
    seq: 2,
    at: 2000,
    after: 1,
    replies: [{ persona: "mio", mode: "text" }],
    source: "single",
  };
  const CALL: ChatEvent[] = [
    { type: "message", seq: 1, at: 1000, id: "u1", speaker: { kind: "user" }, text: "在吗" },
    decided,
    { type: "message", seq: 3, at: 3000, id: "m3", speaker: MIO, text: "在呢" },
    { type: "call-started", seq: 4, at: 4000, call: "k1", persona: "mio" },
    said(5, MIO, "喂？"),
    said(6, { kind: "user" }, "刚才说到哪了"),
    said(7, MIO, "说到你的猫", true),
    { type: "call-ended", seq: 8, at: 196_000, call: "k1", reason: "client" },
  ];

  test("its lines are messages marked as said on the call, with no decision behind hers", () => {
    expect(chatItems(CALL).slice(3, 6)).toEqual([
      {
        kind: "persona",
        seq: 5,
        persona: "mio",
        text: "喂？",
        images: [],
        voice: null,
        sentAsText: false,
        interrupted: false,
        cutOff: null,
        reason: null,
        call: true,
      },
      { kind: "user", seq: 6, text: "刚才说到哪了", voice: null, call: true },
      {
        kind: "persona",
        seq: 7,
        persona: "mio",
        text: "说到你的猫",
        images: [],
        voice: null,
        sentAsText: false,
        interrupted: true,
        cutOff: null,
        reason: null,
        call: true,
      },
    ]);
    expect(chatItems(CALL)[1]).toMatchObject({ kind: "persona", seq: 3, call: false });
  });

  test("its start and end are separators, each knowing whom it was with and how long it ran", () => {
    const items = chatItems(CALL);
    expect(items[2]).toEqual({
      kind: "call",
      seq: 4,
      edge: "started",
      persona: "mio",
      durationMs: 192_000,
    });
    expect(items[6]).toEqual({
      kind: "call",
      seq: 8,
      edge: "ended",
      persona: "mio",
      durationMs: 192_000,
    });
  });

  test("a call still on has no length yet, and an end without its start names no one", () => {
    expect(chatItems(CALL.slice(0, 6))[2]).toMatchObject({ edge: "started", durationMs: null });
    expect(chatItems(CALL.slice(7))).toEqual([
      { kind: "call", seq: 8, edge: "ended", persona: null, durationMs: null },
    ]);
  });

  test("her first line after a separator starts a run, and Retry never reaches back past one", () => {
    const items = chatItems(CALL);
    expect(items[1]).toMatchObject({ kind: "persona", persona: "mio" });
    expect(items[3]).toMatchObject({ kind: "persona", persona: "mio" });
    expect(startsRun(items, 3)).toBe(true);
    const failed: ChatEvent = {
      type: "turn-failed",
      seq: 9,
      at: 9,
      persona: "mio",
      turn: "t",
      error: "x",
    };
    expect(retryLine(chatItems([...CALL, failed]))).toBeNull();
    expect(manyVoices(items)).toBe(false);
  });

  test("on a group call, each line takes the decision that chose her, and a follow-up none", () => {
    const BEA = { kind: "persona", id: "bea" } as const;
    const chose = (seq: number, after: number, ...personas: string[]): ChatEvent => ({
      type: "decision",
      seq,
      at: seq * 1000,
      after,
      replies: personas.map((persona) => ({ persona, mode: "text" })),
      source: "mention",
    });
    const items = chatItems([
      { type: "message", seq: 1, at: 1000, id: "u1", speaker: { kind: "user" }, text: "在吗" },
      chose(2, 1, "mio"),
      { type: "message", seq: 3, at: 3000, id: "m3", speaker: MIO, text: "在呢" },
      { type: "call-started", seq: 4, at: 4000, call: "k2", persona: "mio", group: true },
      said(5, { kind: "user" }, "@小露 你呢"),
      chose(6, 5, "bea"),
      said(7, BEA, "我也在"),
      said(8, MIO, "我拍好照片了"),
      { type: "call-ended", seq: 9, at: 64_000, call: "k2", reason: "hangup" },
    ]);
    expect(items[2]).toEqual({
      kind: "call",
      seq: 4,
      edge: "started",
      persona: "mio",
      group: true,
      durationMs: 60_000,
    });
    expect(items[4]).toMatchObject({
      kind: "persona",
      persona: "bea",
      call: true,
      reason: { source: "mention", to: { kind: "user" } },
    });
    // Her own follow-up, which no decision chose, and not the text turn's from before the call.
    expect(items[5]).toMatchObject({ kind: "persona", persona: "mio", call: true, reason: null });
  });
});

describe("tasks", () => {
  const TASK = "0196a3c0-0000-7000-8000-000000000001";
  const MIO = { kind: "persona", id: "mio" } as const;
  const startTask = (seq: number, callId: string): ChatEvent => ({
    type: "tool-call",
    seq,
    at: seq,
    persona: "mio",
    turn: "t1",
    callId,
    name: "start_task",
    arguments: { goal: "Write a TodoMVC", folder: "/Users/me/todo" },
  });
  const result = (
    seq: number,
    callId: string,
    value: Record<string, unknown>,
    stage?: "started" | "final",
  ): ChatEvent => ({
    type: "tool-result",
    seq,
    at: seq,
    persona: "mio",
    turn: "t1",
    callId,
    result: value,
    ...(stage === undefined ? {} : { stage }),
  });
  const final: StartTaskFinal = { status: "succeeded", report: "Done.", files: [], spentUsd: 0.1 };
  const events: ChatEvent[] = [
    { type: "message", seq: 1, at: 1, id: "m1", speaker: { kind: "user" }, text: "Write one" },
    startTask(2, "c1"),
    result(3, "c1", { task: TASK, status: "running" }, "started"),
    { type: "message", seq: 4, at: 4, id: "m4", speaker: MIO, text: "On it!" },
    result(5, "c1", final, "final"),
    { type: "message", seq: 6, at: 6, id: "m6", speaker: MIO, text: "Done!" },
  ];

  test("a card sits at her start_task call, naming the task its started result gives", () => {
    const items = chatItems(events);
    expect(items.map((item) => [item.kind, item.seq])).toEqual([
      ["user", 1],
      ["task", 2],
      ["persona", 4],
      ["persona", 6],
    ]);
    expect(items[1]).toEqual({
      kind: "task",
      seq: 2,
      persona: "mio",
      task: TASK,
      call: {
        seq: 2,
        callId: "c1",
        persona: "mio",
        goal: "Write a TodoMVC",
        folder: "/Users/me/todo",
        task: TASK,
        final: { seq: 5, result: final },
      },
    });
  });

  test("a call that started no task has no card", () => {
    const items = chatItems([
      startTask(1, "c1"),
      result(2, "c1", { error: "No task may work in /." }),
      startTask(3, "c2"),
    ]);
    expect(items).toEqual([]);
  });

  test("a task she takes up again has one card, at the call that did it, which her start's leaves", () => {
    const again: ChatEvent = {
      type: "tool-call",
      seq: 8,
      at: 8,
      persona: "mio",
      turn: "t2",
      callId: "c2",
      name: "message_task",
      arguments: { task: 1, text: "Make the title red" },
    };
    const items = chatItems([
      ...events,
      { type: "message", seq: 7, at: 7, id: "m7", speaker: { kind: "user" }, text: "Now red" },
      again,
      result(9, "c2", { task: TASK, status: "running" }, "started"),
    ]);
    expect(items.map((item) => [item.kind, item.seq])).toEqual([
      ["user", 1],
      ["persona", 4],
      ["persona", 6],
      ["user", 7],
      ["task", 8],
    ]);
    // The goal and folder her start gave, and no final yet.
    expect(items.at(-1)).toMatchObject({
      task: TASK,
      call: { callId: "c2", goal: "Write a TodoMVC", folder: "/Users/me/todo", final: null },
    });
  });

  test("her line after a card starts a run, and Retry never reaches back past one", () => {
    const items = chatItems([
      ...events.slice(0, 3),
      { type: "turn-failed", seq: 4, at: 4, persona: "mio", turn: "t1", error: "Timed out" },
    ]);
    expect(retryLine(items)).toBeNull();
    const told = chatItems(events.slice(0, 4));
    expect(startsRun(told, 2)).toBe(true);
    expect(manyVoices(told)).toBe(false);
  });

  const NONE: ReadonlySet<string> = new Set();

  test("focus leaves out every card but those revealed; normal and verbose show them all", () => {
    const second = "0196a3c0-0000-7000-8000-000000000002";
    const items = chatItems([
      ...events,
      startTask(7, "c2"),
      result(8, "c2", { task: second, status: "running" }, "started"),
    ]);
    const kinds = (shown: readonly { readonly kind: string; readonly seq: number }[]) =>
      shown.map((item) => `${item.kind}-${item.seq}`);
    expect(kinds(displayedItems(items, "focus", NONE))).toEqual([
      "user-1",
      "persona-4",
      "persona-6",
    ]);
    expect(kinds(displayedItems(items, "focus", new Set([second])))).toEqual([
      "user-1",
      "persona-4",
      "persona-6",
      "task-7",
    ]);
    expect(displayedItems(items, "normal", NONE)).toEqual(items);
    expect(displayedItems(items, "verbose", NONE)).toEqual(items);
    expect(displayedItems(items, null, NONE)).toEqual(items);
  });

  test("focus hides the card Retry stops at, so Retry reads every item, not those shown", () => {
    const items = chatItems([
      ...events.slice(0, 3),
      { type: "turn-failed", seq: 4, at: 4, persona: "mio", turn: "t1", error: "Timed out" },
    ]);
    expect(retryLine(items)).toBeNull();
    expect(retryLine(displayedItems(items, "focus", NONE))).toEqual({ text: "Write one" });
  });
});

describe("her words before a tool call", () => {
  const TASK = "0196a3c0-0000-7000-8000-000000000001";
  const MIO = { kind: "persona", id: "mio" } as const;
  const call = (seq: number, name: string, said?: string): ChatEvent => ({
    type: "tool-call",
    seq,
    at: seq,
    persona: "mio",
    turn: "t1",
    callId: `c${seq}`,
    name,
    arguments: name === "start_task" ? { goal: "Write a TodoMVC" } : {},
    ...(said === undefined ? {} : { said }),
  });
  const started: ChatEvent = {
    type: "tool-result",
    seq: 4,
    at: 4,
    persona: "mio",
    turn: "t1",
    callId: "c3",
    result: { task: TASK, status: "running" },
    stage: "started",
  };
  const events: ChatEvent[] = [
    { type: "message", seq: 1, at: 1, id: "m1", speaker: { kind: "user" }, text: "Write one" },
    {
      type: "decision",
      seq: 2,
      at: 2,
      after: 1,
      replies: [{ persona: "mio", mode: "text" }],
      source: "model",
    },
    call(3, "start_task", "好嘞我来弄"),
    started,
    { type: "message", seq: 5, at: 5, id: "m5", speaker: MIO, text: "弄好了告诉你" },
  ];

  test("show as her line before the call's card, with no Why She Answered", () => {
    const items = chatItems(events);
    expect(items.map((item) => [item.kind, item.seq])).toEqual([
      ["user", 1],
      ["persona", 3],
      ["task", 3],
      ["persona", 5],
    ]);
    expect(items[1]).toEqual({
      kind: "persona",
      seq: 3,
      persona: "mio",
      text: "好嘞我来弄",
      images: [],
      voice: null,
      sentAsText: false,
      interrupted: false,
      cutOff: null,
      reason: null,
      call: false,
      said: true,
    });
    // Her message keeps the decision her turn answered.
    expect(items[3]).toMatchObject({ kind: "persona", reason: { source: "model" } });
  });

  test("show before any tool's call, and only where she wrote some", () => {
    const items = chatItems([call(1, "recall_streams", "我查一下"), call(2, "take_selfie", "")]);
    expect(items.map((item) => [item.kind, item.seq])).toEqual([["persona", 1]]);
  });

  test("a line and a card at one seq are told apart", () => {
    const keys = chatItems(events).map(itemKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(["user-1", "persona-3", "task-3", "persona-5"]);
  });

  test("focus drops the card and keeps her line; normal shows both, in order", () => {
    const items = chatItems(events);
    const kinds = (shown: readonly { readonly kind: string }[]) => shown.map((item) => item.kind);
    expect(kinds(displayedItems(items, "focus", new Set()))).toEqual([
      "user",
      "persona",
      "persona",
    ]);
    expect(kinds(displayedItems(items, "normal", new Set()))).toEqual([
      "user",
      "persona",
      "task",
      "persona",
    ]);
  });

  test("Retry after a reply cut off reaches past them, as past a call with none; never past a failure's, or a card", () => {
    const cutOff: ChatEvent = {
      type: "message",
      seq: 6,
      at: 6,
      id: "m6",
      speaker: MIO,
      text: "那次",
      cutOff: "length",
    };
    const cut = chatItems([
      ...events.slice(0, 2),
      call(3, "recall_streams", "我查一下"),
      call(4, "recall_streams", "再查查"),
      cutOff,
    ]);
    expect(cut.map((item) => item.kind)).toEqual(["user", "persona", "persona", "persona"]);
    expect(retryLine(cut)).toEqual({ text: "Write one" });
    expect(
      retryLine(chatItems([...events.slice(0, 2), call(3, "recall_streams"), cutOff])),
    ).toEqual({ text: "Write one" });
    // Her line stands between the owner's and a failure: the failure is her reply's.
    const failed = chatItems([
      ...events.slice(0, 2),
      call(3, "recall_streams", "我查一下"),
      { type: "turn-failed", seq: 4, at: 4, persona: "mio", turn: "t1", error: "Timed out" },
    ]);
    expect(failed.map((item) => item.kind)).toEqual(["user", "persona", "failed"]);
    expect(retryLine(failed)).toBeNull();
    // Sending the line again would start another task.
    expect(retryLine(chatItems([...events.slice(0, 4), cutOff]))).toBeNull();
    expect(
      retryLine(chatItems([...events.slice(0, 4), call(5, "recall_streams", "我查一下"), cutOff])),
    ).toBeNull();
    // Another persona's words before her calls are another's turn.
    const bea = { ...call(5, "recall_streams", "我也查查"), persona: "bea" } as ChatEvent;
    expect(retryLine(chatItems([...events.slice(0, 2), bea, cutOff]))).toBeNull();
  });

  test("continue her run of lines", () => {
    const items = chatItems([call(1, "recall_streams", "我查一下"), events[4]!]);
    expect(startsRun(items, 0)).toBe(true);
    expect(startsRun(items, 1)).toBe(false);
  });
});

describe("previewText", () => {
  test("leaves a preview without a fragment cut off at the end", () => {
    expect(previewText("嗯嗯。<emph")).toBe("嗯嗯。");
  });

  test("keeps the words and cue emoji, and drops directions and tags", () => {
    expect(previewText("[温柔地]<whisper>晚安</whisper> [sighing]\n明天见")).toBe(
      "晚安 😮‍💨 明天见",
    );
    expect(previewText("[break]")).toBe("");
  });
});

describe("her directions", () => {
  /** Her runs as one line, directions in {braces}; null for nothing. */
  const shown = (runs: readonly BotRun[] | null) =>
    runs
      ?.map((run) =>
        run.kind === "text" ? run.text : run.kind === "cue" ? run.emoji : `{${run.text}}`,
      )
      .join("") ?? null;

  test("show only when kept, and a direction alone, left out, is nothing to show", () => {
    const reply = "[懒洋洋的，带点笑意] 嗯，[chuckling] 你来啦";
    expect(shown(herRuns(reply, "keep"))).toBe("{懒洋洋的，带点笑意} 嗯，😄 你来啦");
    expect(shown(herRuns(reply, "drop"))).toBe("嗯，😄 你来啦");
    expect(shown(herRuns("[懒洋洋的，带点笑意] ", "keep"))).toBe("{懒洋洋的，带点笑意} ");
    expect(herRuns("[懒洋洋的，带点笑意] ", "drop")).toBeNull();
    // Still streaming in: an unclosed direction never shows.
    expect(herRuns("[懒洋洋的", "keep")).toBeNull();
    expect(herRuns("", "drop")).toBeNull();
  });

  test("left out, they leave out her lines that are nothing else", () => {
    const her = (seq: number, text: string, more: Partial<ChatEventOf<"message">> = {}) =>
      ({
        type: "message",
        seq,
        at: seq,
        id: `m${seq}`,
        speaker: { kind: "persona", id: "mio" },
        text,
        ...more,
      }) satisfies ChatEvent;
    const items = chatItems([
      { type: "message", seq: 1, at: 1, id: "m1", speaker: { kind: "user" }, text: "拍张照" },
      {
        type: "tool-call",
        seq: 2,
        at: 2,
        persona: "mio",
        turn: "t1",
        callId: "c2",
        name: "take_selfie",
        arguments: {},
        said: "[懒洋洋的，带点笑意]",
      },
      her(3, "[懒洋洋的，带点笑意]", { attachments: [IMAGE] }),
      her(4, "[开心地] ", { interrupted: true }),
      her(5, "[开心地] 好看吧"),
    ]);
    const NONE: ReadonlySet<string> = new Set();
    expect(
      displayedItems(items, "normal", NONE, "drop").map((item) => `${item.kind}-${item.seq}`),
    ).toEqual(["user-1", "persona-3", "persona-4", "persona-5"]);
    expect(displayedItems(items, "normal", NONE, "keep")).toBe(items);
  });
});
