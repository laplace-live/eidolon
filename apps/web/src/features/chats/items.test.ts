import type { ChatEvent, Speaker } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { BotRun } from "@/features/call/transcript";
import type { StartTaskFinal } from "@/lib/api";
import {
  callEnded,
  callStarted,
  decision,
  herLine,
  line,
  picture,
  recording,
  toolCall,
  toolResult,
  turnFailed,
  userLine,
} from "@/test/chats";
import {
  type ChatItem,
  chatItems,
  displayedItems,
  herRuns,
  itemKey,
  manyVoices,
  previewText,
  retryLine,
  startsRun,
} from "./items";

type Hers = Extract<ChatItem, { kind: "persona" }>;

/** Her line as the log shows it. */
const hers = (seq: number, text: string, extra: Partial<Hers> = {}): Hers => ({
  kind: "persona",
  seq,
  persona: "mio",
  text,
  images: [],
  voice: null,
  sentAsText: false,
  interrupted: false,
  cutOff: null,
  reason: null,
  call: false,
  ...extra,
});
const yours = (seq: number, text: string, extra: object = {}) => ({
  kind: "user",
  seq,
  text,
  voice: null,
  call: false,
  ...extra,
});
const because = (source: "single" | "mention" | "model" | "fallback", to: Speaker | null) =>
  ({ source, scores: {}, to }) as const;
const YOU: Speaker = { kind: "user" };

/** Which items show, each as its kind and seq. */
const shown = (items: readonly ChatItem[]) => items.map((item) => `${item.kind}-${item.seq}`);
/** What chose each of her lines. */
const reasons = (events: readonly ChatEvent[]) =>
  chatItems(events).flatMap((item) => (item.kind === "persona" ? [item.reason?.source] : []));

const NONE: ReadonlySet<string> = new Set();
const IMAGE = picture();
const VOICE = { modality: "voice", attachments: [recording()] } as const;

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
  herLine(3, "你好呀"),
  userLine(4, "拍张照"),
  decision(5, 4),
  toolCall(6, "take_selfie", { turn: "t2" }),
  toolResult(7, "c6", {}, { turn: "t2" }),
  herLine(8, "", { attachments: [IMAGE, recording()], interrupted: true }),
  { type: "title", seq: 9, at: 7, title: "照片" },
  userLine(10, "再来一张"),
  turnFailed(11, { turn: "t3" }),
];

describe("chatItems", () => {
  test("shows the lines said and the failures, and hides everything else", () => {
    expect(chatItems(EVENTS)).toEqual([
      hers(3, "你好呀"),
      yours(4, "拍张照"),
      hers(8, "", { images: [IMAGE], interrupted: true, reason: because("single", YOU) }),
      yours(10, "再来一张"),
      { kind: "failed", seq: 11, persona: "mio", error: "Timed out" },
    ]);
  });

  test("drops her empty message, unless her provider cut it off", () => {
    const events = [
      herLine(1, "", { interrupted: true }),
      herLine(2, "说到一", { cutOff: "length" }),
      herLine(3, "", { cutOff: "refusal" }),
    ];
    expect(chatItems(events)).toEqual([
      hers(2, "说到一", { cutOff: "length" }),
      hers(3, "", { cutOff: "refusal" }),
    ]);
  });
});

describe("voice messages", () => {
  test("carry their audio and transcript, even when nothing in the viewer's could be heard", () => {
    expect(chatItems([userLine(1, "", VOICE), herLine(2, "[笑]好呀", VOICE)])).toEqual([
      yours(1, "", { voice: recording() }),
      hers(2, "[笑]好呀", { voice: recording() }),
    ]);
  });

  test("audio on a message that isn't a voice message plays no part", () => {
    const text = { ...VOICE, modality: "text" } as const;
    expect(chatItems([userLine(1, "hi", text), userLine(2, "", text)])).toEqual([yours(1, "hi")]);
  });

  test("a voice that couldn't be made badges her message as sent as text, not a failure", () => {
    const failed = (seq: number, persona = "mio") =>
      turnFailed(seq, { persona, code: "voice-failed" });
    const items = chatItems([userLine(1, "唱首歌"), herLine(2, "好呀"), failed(3)]);
    expect(items).toEqual([yours(1, "唱首歌"), hers(2, "好呀", { sentAsText: true })]);
    expect(retryLine(items)).toBeNull();
    // Another persona's, or one with no message of hers right before it, badges nothing.
    expect(chatItems([herLine(2, "好呀"), failed(3, "ken")])).toEqual([hers(2, "好呀")]);
    expect(chatItems([userLine(1, "唱"), failed(2)])).toEqual([yours(1, "唱")]);
  });
});

describe("a group's lines", () => {
  const ken: Speaker = { kind: "persona", id: "ken" };
  const GROUP: ChatEvent[] = [
    userLine(1, "大家好"),
    decision(2, 1, ["ken"], { source: "mention", scores: { addressed_ken: 0.9 } }),
    line(3, "ken", "我在"),
    decision(4, 3, ["mio"], { source: "fallback" }),
    herLine(5, "我也在"),
    herLine(6, "嗯"),
  ];

  test("each reply carries the decision that chose her, and whose line it answered", () => {
    const answer = because("fallback", ken);
    expect(chatItems(GROUP).slice(1)).toEqual([
      hers(3, "我在", {
        persona: "ken",
        reason: { source: "mention", scores: { addressed_ken: 0.9 }, to: YOU },
      }),
      hers(5, "我也在", { reason: answer }),
      hers(6, "嗯", { reason: answer }),
    ]);
  });

  test("a photo landing after her interrupted turn carries that turn's decision", () => {
    const before = [
      userLine(1, "拍一张"),
      decision(2, 1, ["mio"], { source: "mention" }),
      toolCall(3, "take_selfie"),
      herLine(4, "好", { interrupted: true }),
      userLine(5, "还在吗"),
      decision(6, 5, ["mio"], { source: "model" }),
    ];
    const landed = toolResult(7, "c3");
    const photo = herLine(8, "", { attachments: [IMAGE] });
    const reply = herLine(9, "在");
    expect(reasons([...before, landed, photo, reply])).toEqual(["mention", "mention", "model"]);
    // Timed out, it brings no result to tie the photo to her turn.
    expect(reasons([...before, photo, reply])).toEqual(["mention", undefined, "model"]);
    // The result brought no photo: what follows it is her reply to the newer line.
    expect(reasons([...before, landed, reply])).toEqual(["mention", "model"]);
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
  const retried = (...events: ChatEvent[]) => retryLine(chatItems(events));

  test("is the viewer's last line when the chat ends in a failure", () => {
    expect(retried(...EVENTS)).toEqual({ text: "再来一张" });
    expect(retried(...EVENTS.slice(0, -1))).toBeNull();
    expect(retried(turnFailed(1))).toBeNull();
  });

  test("sends a voice message again as its transcript, and one with none not at all", () => {
    expect(retried(userLine(1, "你好", VOICE), turnFailed(2))).toEqual({ text: "你好" });
    expect(retried(userLine(1, "", VOICE), turnFailed(2))).toBeNull();
  });

  test("sends the files of the viewer's line again, with no words or with them", () => {
    const notes = {
      kind: "file",
      name: `${"b".repeat(64)}.txt`,
      mime: "text/plain",
      filename: "notes.md",
    } as const;
    const files = [IMAGE, notes];
    const sent = (text: string) => userLine(1, text, { attachments: files });
    expect(chatItems([sent("")])).toEqual([yours(1, "", { files })]);
    expect(retried(sent(""), turnFailed(2))).toEqual({ text: "", files });
    expect(retried(sent("看看"), turnFailed(2))).toEqual({ text: "看看", files });
  });
});

describe("calls", () => {
  const onCall = { modality: "call" } as const;
  const edge = (seq: number, name: "started" | "ended", durationMs: number | null) => ({
    kind: "call",
    seq,
    edge: name,
    persona: "mio",
    durationMs,
  });
  const CALL: ChatEvent[] = [
    userLine(1, "在吗"),
    decision(2, 1),
    herLine(3, "在呢"),
    callStarted(4, "k1", { at: 4_000 }),
    herLine(5, "喂？", onCall),
    userLine(6, "刚才说到哪了", onCall),
    herLine(7, "说到你的猫", { ...onCall, interrupted: true }),
    callEnded(8, "k1", { at: 196_000 }),
  ];

  test("its lines stand between separators that know whom it was with and how long it ran", () => {
    expect(chatItems(CALL)).toEqual([
      yours(1, "在吗"),
      hers(3, "在呢", { reason: because("single", YOU) }),
      edge(4, "started", 192_000),
      hers(5, "喂？", { call: true }),
      yours(6, "刚才说到哪了", { call: true }),
      hers(7, "说到你的猫", { call: true, interrupted: true }),
      edge(8, "ended", 192_000),
    ]);
  });

  test("a call still on has no length yet, and an end without its start names no one", () => {
    expect(chatItems(CALL.slice(3, 6))[0]).toEqual(edge(4, "started", null));
    expect(chatItems(CALL.slice(7))).toEqual([{ ...edge(8, "ended", null), persona: null }]);
  });

  test("her first line after a separator starts a run, and Retry never reaches back past one", () => {
    const items = chatItems(CALL);
    expect(startsRun(items, 3)).toBe(true);
    expect(manyVoices(items)).toBe(false);
    expect(retryLine(chatItems([...CALL, turnFailed(9)]))).toBeNull();
  });

  test("on a group call, each line takes the decision that chose her, and a follow-up none", () => {
    const items = chatItems([
      ...CALL.slice(0, 3),
      callStarted(4, "k2", { at: 4_000, group: true }),
      userLine(5, "@小露 你呢", onCall),
      decision(6, 5, ["bea"], { source: "mention" }),
      line(7, "bea", "我也在", onCall),
      // Not the decision of her text turn from before the call.
      herLine(8, "我拍好照片了", onCall),
      callEnded(9, "k2", { at: 64_000 }),
    ]);
    expect(items.slice(2)).toEqual([
      { ...edge(4, "started", 60_000), group: true },
      yours(5, "@小露 你呢", { call: true }),
      hers(7, "我也在", { persona: "bea", call: true, reason: because("mention", YOU) }),
      hers(8, "我拍好照片了", { call: true }),
      { ...edge(9, "ended", 60_000), group: true },
    ]);
  });
});

const TASK = "0196a3c0-0000-7000-8000-000000000001";
const BRIEF = { goal: "Write a TodoMVC", folder: "/Users/me/todo" };
const startTask = (seq: number, said?: string) =>
  toolCall(seq, "start_task", { arguments: BRIEF, ...(said === undefined ? {} : { said }) });
const running = (seq: number, callId: string, task = TASK) =>
  toolResult(seq, callId, { task, status: "running" }, { stage: "started" });

describe("tasks", () => {
  const final: StartTaskFinal = { status: "succeeded", report: "Done.", files: [], spentUsd: 0.1 };
  const events: ChatEvent[] = [
    userLine(1, "Write one"),
    startTask(2),
    running(3, "c2"),
    herLine(4, "On it!"),
    toolResult(5, "c2", { ...final }, { stage: "final" }),
    herLine(6, "Done!"),
  ];

  test("a card sits at her start_task call, naming the task its started result gives", () => {
    const call = { seq: 2, callId: "c2", persona: "mio", ...BRIEF, task: TASK };
    expect(chatItems(events)).toEqual([
      yours(1, "Write one"),
      {
        kind: "task",
        seq: 2,
        persona: "mio",
        task: TASK,
        call: { ...call, final: { seq: 5, result: final } },
      },
      hers(4, "On it!"),
      hers(6, "Done!"),
    ]);
  });

  test("a call that started no task has no card", () => {
    const refused = toolResult(2, "c1", { error: "No task may work in /." });
    expect(chatItems([startTask(1), refused, startTask(3)])).toEqual([]);
  });

  test("a task she takes up again has one card, at the call that did it, which her start's leaves", () => {
    const again = { arguments: { task: 1, text: "Make the title red" }, turn: "t2" };
    const items = chatItems([
      ...events,
      userLine(7, "Now red"),
      toolCall(8, "message_task", again),
      running(9, "c8"),
    ]);
    expect(shown(items)).toEqual(["user-1", "persona-4", "persona-6", "user-7", "task-8"]);
    // The goal and folder her start gave, and no final yet.
    expect(items.at(-1)).toMatchObject({
      task: TASK,
      call: { callId: "c8", ...BRIEF, final: null },
    });
  });

  test("her line after a card starts a run, and Retry never reaches back past one", () => {
    const told = chatItems(events.slice(0, 4));
    expect(startsRun(told, 2)).toBe(true);
    expect(manyVoices(told)).toBe(false);
    expect(retryLine(chatItems([...events.slice(0, 3), turnFailed(4)]))).toBeNull();
  });

  test("focus leaves out every card but those revealed; normal and verbose show them all", () => {
    const second = "0196a3c0-0000-7000-8000-000000000002";
    const items = chatItems([...events, startTask(7), running(8, "c7", second)]);
    const lines = ["user-1", "persona-4", "persona-6"];
    expect(shown(displayedItems(items, "focus", NONE))).toEqual(lines);
    expect(shown(displayedItems(items, "focus", new Set([second])))).toEqual([...lines, "task-7"]);
    for (const display of ["normal", "verbose", null] as const) {
      expect(displayedItems(items, display, NONE)).toEqual(items);
    }
  });
});

describe("her words before a tool call", () => {
  const asked = [userLine(1, "Write one"), decision(2, 1, ["mio"], { source: "model" })];
  const started = [...asked, startTask(3, "好嘞我来弄"), running(4, "c3")];

  test("show as her line before the call's card, with no Why She Answered", () => {
    const items = chatItems([...started, herLine(5, "弄好了告诉你")]);
    expect(shown(items)).toEqual(["user-1", "persona-3", "task-3", "persona-5"]);
    expect(items[1]).toEqual(hers(3, "好嘞我来弄", { said: true }));
    // Her message keeps the decision her turn answered.
    expect(items[3]).toEqual(hers(5, "弄好了告诉你", { reason: because("model", YOU) }));
    // The line and the card share a seq, but not a key.
    expect(new Set(items.map(itemKey)).size).toBe(items.length);
  });

  test("show before any tool's call where she wrote some, and continue her run of lines", () => {
    const items = chatItems([
      toolCall(1, "recall_streams", { said: "我查一下" }),
      toolCall(2, "take_selfie", { said: "" }),
      herLine(3, "找到了"),
    ]);
    expect(shown(items)).toEqual(["persona-1", "persona-3"]);
    expect([startsRun(items, 0), startsRun(items, 1)]).toEqual([true, false]);
  });

  test("Retry after a reply cut off reaches past them, as past a call with none; never past a failure's, or a card", () => {
    const cutOff = herLine(6, "那次", { cutOff: "length" });
    const lookUp = (seq: number, said?: string, persona = "mio") =>
      toolCall(seq, "recall_streams", { persona, ...(said === undefined ? {} : { said }) });
    const retried = (...events: ChatEvent[]) => retryLine(chatItems([...asked, ...events]));
    expect(retried(lookUp(3, "我查一下"), lookUp(4, "再查查"), cutOff)).toEqual({
      text: "Write one",
    });
    expect(retried(lookUp(3), cutOff)).toEqual({ text: "Write one" });
    expect(retried(herLine(3, "写好了"))).toBeNull();
    // Her line stands between the owner's and a failure: the failure is her reply's.
    expect(retried(lookUp(3, "我查一下"), turnFailed(4))).toBeNull();
    // Sending the line again would start another task.
    expect(retryLine(chatItems([...started, cutOff]))).toBeNull();
    expect(retryLine(chatItems([...started, lookUp(5, "我查一下"), cutOff]))).toBeNull();
    // Another persona's words before her calls are another's turn.
    expect(retried(lookUp(5, "我也查查", "bea"), cutOff)).toBeNull();
  });
});

test("a preview keeps the words and cue emoji, and drops directions, tags and a fragment cut off", () => {
  expect(previewText("[温柔地]<whisper>晚安</whisper> [sighing]\n明天见")).toBe("晚安 😮‍💨 明天见");
  expect(previewText("[break]")).toBe("");
  expect(previewText("嗯嗯。<emph")).toBe("嗯嗯。");
});

describe("her directions", () => {
  /** Her runs as one line, directions in {braces}; null for nothing. */
  const drawn = (runs: readonly BotRun[] | null) =>
    runs
      ?.map((run) =>
        run.kind === "text" ? run.text : run.kind === "cue" ? run.emoji : `{${run.text}}`,
      )
      .join("") ?? null;

  test("show only when kept, and a direction alone, left out, is nothing to show", () => {
    const reply = "[懒洋洋的，带点笑意] 嗯，[chuckling] 你来啦";
    expect(drawn(herRuns(reply, "keep"))).toBe("{懒洋洋的，带点笑意} 嗯，😄 你来啦");
    expect(drawn(herRuns(reply, "drop"))).toBe("嗯，😄 你来啦");
    expect(drawn(herRuns("[懒洋洋的，带点笑意] ", "keep"))).toBe("{懒洋洋的，带点笑意} ");
    expect(herRuns("[懒洋洋的，带点笑意] ", "drop")).toBeNull();
    // Still streaming in: an unclosed direction never shows.
    expect(herRuns("[懒洋洋的", "keep")).toBeNull();
    expect(herRuns("", "drop")).toBeNull();
  });

  test("left out, they leave out her lines that are nothing else", () => {
    const items = chatItems([
      userLine(1, "拍张照"),
      toolCall(2, "take_selfie", { said: "[懒洋洋的，带点笑意]" }),
      herLine(3, "[懒洋洋的，带点笑意]", { attachments: [IMAGE] }),
      herLine(4, "[开心地] ", { interrupted: true }),
      herLine(5, "[开心地] 好看吧"),
    ]);
    const lines = ["user-1", "persona-3", "persona-4", "persona-5"];
    expect(shown(displayedItems(items, "normal", NONE, "drop"))).toEqual(lines);
    expect(displayedItems(items, "normal", NONE, "keep")).toBe(items);
  });
});
