import type { ChatEvent, ChatStreamLine } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import {
  callEnded,
  callStarted,
  chatContents,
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
import { chatItems } from "./items";
import {
  awaitReport,
  callOn,
  IDLE,
  LATE_POLL_MS,
  type LiveAction,
  type LiveState,
  latePoll,
  liveRows,
  mayRunOn,
  mergeEvents,
  REPORT_WAIT_MS,
  type ReportWatch,
  reaches,
  reduceLive,
  Sends,
} from "./stream";

const run = (actions: readonly LiveAction[], from: LiveState = IDLE) =>
  actions.reduce(reduceLive, from);

const started = (turn: string, persona = "mio") => ({ type: "started", turn, persona }) as const;
const delta = (turn: string, text: string) => ({ type: "delta", turn, text }) as const;
const ended = (turn: string) => ({ type: "ended", turn }) as const;
const stored = (...events: ChatEvent[]) => ({ type: "events", events }) as const;
const sending = (key: number, after: number, text: string, extra: object = {}) =>
  ({ type: "sending", key, after, text, ...extra }) as const;
const settled = (key: number, turn: string | null = null) =>
  ({ type: "settled", key, turn }) as const;
const refused = (key: number, message: string) =>
  ({ type: "send-failed", key, error: { code: "missing-key", message } }) as const;

/** The sends still waiting. */
const waiting = (state: LiveState) => state.pending.map((sent) => sent.key);

describe("reduceLive", () => {
  test("a reply streams in, and her stored message takes its place", () => {
    const streaming = run([
      sending(1, 2, "你好"),
      stored(userLine(3, "你好")),
      stored(decision(4, 3)),
      started("t1"),
      delta("t1", "[开心]哈"),
      delta("t1", "喽"),
    ]);
    expect(streaming.pending).toEqual([]);
    expect(streaming.turn).toEqual({
      id: "t1",
      persona: "mio",
      after: 4,
      text: "[开心]哈喽",
      tool: null,
    });
    const done = run([stored(herLine(5, "[开心]哈喽"))], streaming);
    expect(done.turn).toBeNull();
    expect(run([ended("t1")], done)).toEqual(done);
  });

  test("her direction streaming in, left out, keeps the thinking dots until her words follow", () => {
    const opening = run([started("t1"), delta("t1", "[懒洋洋的，")]);
    expect(liveRows(opening, false, "keep")).toEqual([{ kind: "thinking" }]);
    expect(liveRows(opening, false, "drop")).toEqual([{ kind: "thinking" }]);
    const closed = run([delta("t1", "带点笑意] ")], opening);
    expect(liveRows(closed, false, "keep")).toEqual([
      { kind: "streamed", text: "[懒洋洋的，带点笑意] " },
    ]);
    expect(liveRows(closed, false, "drop")).toEqual([{ kind: "thinking" }]);
    expect(liveRows(run([delta("t1", "嗯")], closed), false, "drop")).toEqual([
      { kind: "streamed", text: "[懒洋洋的，带点笑意] 嗯" },
    ]);
  });

  test("a tool shows while it runs, and only for the turn running it", () => {
    const tool = (turn: string, state: "running" | "failed") =>
      ({ type: "tool", turn, name: "take_selfie", state }) as const;
    const running = run([started("t1"), tool("t1", "running")]);
    expect(running.turn?.tool).toBe("take_selfie");
    expect(run([started("t1"), tool("t0", "running")]).turn?.tool).toBeNull();
    expect(run([tool("t1", "failed")], running).turn?.tool).toBeNull();
  });

  test("the interrupted reply's tail, arriving after the next reply started, leaves it alone", () => {
    const state = run([
      started("a"),
      delta("a", "我在"),
      sending(1, 9, "等等"),
      stored(userLine(11, "等等"), decision(12, 11)),
      started("b"),
      delta("b", "好"),
      stored(herLine(10, "我在", { interrupted: true })),
      delta("a", "说"),
      ended("a"),
    ]);
    expect(state.turn).toEqual({ id: "b", persona: "mio", after: 12, text: "好", tool: null });
  });

  test("a stored call carrying her words clears the words streamed, and the next round streams on", () => {
    const streaming = run([started("t1"), delta("t1", "我查一下")]);
    const call = (extra: object) => stored(toolCall(3, "recall_streams", extra));
    // The log shows the stored words as her line, so they don't stream below it too.
    const said = run([call({ said: "我查一下" })], streaming);
    expect(liveRows(said, false)).toEqual([{ kind: "thinking" }]);
    const next = run([stored(toolResult(4, "c3")), delta("t1", "那次是")], said);
    expect(liveRows(next, false)).toEqual([{ kind: "streamed", text: "那次是" }]);
    for (const other of [{}, { said: "" }, { turn: "t0", said: "我查一下" }]) {
      expect(run([call(other)], streaming).turn?.text).toBe("我查一下");
    }
  });

  test("a turn-failed event ends its turn", () => {
    expect(run([started("t1"), stored(turnFailed(3))]).turn).toBeNull();
    expect(run([started("t2"), stored(turnFailed(3))]).turn).not.toBeNull();
  });

  test("a refused send keeps the line, marked failed, with the reason, until another is sent", () => {
    const failed = run([
      sending(1, 0, "one"),
      sending(2, 0, "two"),
      refused(1, "no key"),
      settled(1),
    ]);
    expect(failed.pending).toEqual([
      { key: 1, after: 0, text: "one", failed: true },
      { key: 2, after: 0, text: "two", failed: false },
    ]);
    expect(failed.error).toEqual({ code: "missing-key", message: "no key" });
    const again = run([sending(3, 0, "one")], failed);
    expect(waiting(again)).toEqual([2, 3]);
    expect(again.error).toBeNull();
  });

  test("a stored line clears the first line sent before it with its words, whichever stream brings it", () => {
    const sent = [sending(1, 5, "one"), sending(2, 5, "two"), sending(3, 5, "two")];
    expect(waiting(run([...sent, stored(userLine(7, "two"))]))).toEqual([1, 3]);
    // One stored before they were sent, replayed, is another.
    const replayed = run([...sent, stored(userLine(4, "two"))]);
    expect(waiting(replayed)).toEqual([1, 2, 3]);
    expect(replayed.seen).toBe(4);
  });

  test("an error line ends the turn and fails the line waiting", () => {
    const state = run([
      sending(1, 0, "hi"),
      started("t1"),
      { type: "error", code: "internal", message: "oops" },
    ]);
    expect(state.turn).toBeNull();
    expect(state.pending).toMatchObject([{ failed: true }]);
    expect(state.error).toEqual({ code: "internal", message: "oops" });
  });

  test("a stream's end settles only its own line and turn", () => {
    const state = run([sending(1, 0, "one"), sending(2, 0, "two"), started("t2")]);
    const first = run([settled(1, "t1")], state);
    expect(waiting(first)).toEqual([2]);
    expect(first.turn).toBe(state.turn);
    const both = run([settled(2, "t2")], first);
    expect(both.pending).toEqual([]);
    expect(both.turn).toBeNull();
  });

  test("a group's reply follows one persona's turn with another's, and is followed in between", () => {
    const between = run([
      { type: "follow" },
      sending(1, 0, "大家好"),
      stored(userLine(1, "大家好")),
      started("a", "ken"),
      delta("a", "我先说"),
      stored(line(4, "ken", "我先说")),
      ended("a"),
    ]);
    expect(between.turn).toBeNull();
    expect(between.following).toBe(1);
    // Only her own message ends her turn.
    const mio = run([started("b"), stored(line(5, "ken", "还有"))], between);
    expect(mio.turn?.persona).toBe("mio");
    expect(run([stored(herLine(6, "ken说得对"))], mio).turn).toBeNull();
    expect(run([{ type: "unfollow" }, { type: "unfollow" }], between).following).toBe(0);
  });
});

describe("a voice message", () => {
  const clip = (name: string) => ({
    voice: { audio: new Blob([name], { type: "audio/webm" }), durationMs: 1200 },
  });
  const first = clip("x");
  const voiceLine = userLine(3, "你好", { modality: "voice", attachments: [recording()] });
  const carried = (key: number) => ({ ...stored(voiceLine), key });

  test("and a typed line are each matched only by their own kind of message", () => {
    const both = run([sending(1, 2, "", first), sending(2, 2, "你好")]);
    expect(waiting(run([carried(1)], both))).toEqual([2]);
    expect(waiting(run([stored(userLine(3, "你好"))], both))).toEqual([1]);
  });

  test("is cleared only by its own send's message, so one refused keeps its recording", () => {
    const both = run([sending(1, 2, "", first), sending(2, 2, "", clip("y"))]);
    const state = run([refused(1, "unheard"), settled(1), carried(2), settled(2)], both);
    expect(state.pending).toEqual([{ key: 1, after: 2, text: "", ...first, failed: true }]);
    expect(state.error).toEqual({ code: "missing-key", message: "unheard", voice: true });
    // Live replays any send's message: it clears none, and each send's own stream clears its own.
    expect(waiting(run([stored(voiceLine)], both))).toEqual([1, 2]);
    expect(waiting(run([carried(2)], both))).toEqual([1]);
  });
});

test("a line with files waits for the stored line that carries them, its words or none alike", () => {
  const [photo, other] = [picture("a"), picture("b")];
  const state = run([
    sending(1, 2, "", { files: [photo] }),
    sending(2, 2, "", { files: [other] }),
    sending(3, 2, "看", { files: [photo] }),
  ]);
  expect(waiting(run([stored(userLine(3, "", { attachments: [other] }))], state))).toEqual([1, 3]);
  // The same words without the files aren't it.
  expect(waiting(run([stored(userLine(3, "看"))], state))).toEqual([1, 2, 3]);
});

describe("a line sent while a reply runs", () => {
  /** The page as useChat composes it, and what its log shows, top to bottom. */
  function page() {
    const sends = new Sends();
    let log = chatContents([]);
    let live = IDLE;
    const dispatch = (action: LiveAction) => {
      live = reduceLive(live, action);
    };
    return {
      /** Sends `text`, and gives its stream: the lines it carries, as they arrive, and its end. */
      send(text: string) {
        const key = sends.issue();
        dispatch(sending(key, log.events.at(-1)?.seq ?? 0, text));
        const opened = sends.mark(key);
        dispatch({ type: "follow" });
        return {
          arrive(...lines: ChatStreamLine[]) {
            for (const line of lines) {
              sends.accept(key);
              if (line.type === "events") log = mergeEvents(log, line.events).log;
              if (!reaches(line, sends.superseded(opened))) continue;
              dispatch(line.type === "events" ? { ...line, key } : line);
            }
          },
          close() {
            dispatch({ type: "unfollow" });
            dispatch(settled(key));
          },
        };
      },
      screen: (): string[] => [
        ...chatItems(log.events).map((item) =>
          item.kind === "user" || item.kind === "persona"
            ? `${item.kind === "user" ? "you" : item.persona}: ${item.text}`
            : item.kind,
        ),
        ...liveRows(live, false).map((row) =>
          row.kind === "streamed"
            ? `writing: ${row.text}`
            : row.kind === "tool"
              ? `tool: ${row.tool}`
              : row.kind === "pending"
                ? `sending: ${row.line.text}`
                : row.kind,
        ),
      ],
    };
  }

  test("waits below the words she finishes, and is stored after her message", () => {
    const chat = page();
    const first = chat.send("在吗");
    first.arrive(stored(userLine(1, "在吗"), decision(2, 1)), started("t1"), delta("t1", "在的，"));
    const second = chat.send("在干嘛");
    // The server stores the second line only once she has finished: until then her stream, not
    // yet superseded, carries her words on.
    first.arrive(delta("t1", "刚下播"));
    const writing = ["you: 在吗", "writing: 在的，刚下播"];
    expect(chat.screen()).toEqual([...writing, "sending: 在干嘛"]);
    first.arrive({ type: "tool", turn: "t1", name: "voice", state: "running" });
    expect(chat.screen()).toEqual([...writing, "tool: voice", "sending: 在干嘛"]);
    first.arrive(stored(herLine(3, "在的，刚下播")), ended("t1"));
    first.close();
    const said = ["you: 在吗", "mio: 在的，刚下播"];
    expect(chat.screen()).toEqual([...said, "sending: 在干嘛", "thinking"]);
    second.arrive(stored(userLine(4, "在干嘛")));
    expect(chat.screen()).toEqual([...said, "you: 在干嘛", "thinking"]);
    second.arrive(stored(decision(5, 4)), started("t2"), delta("t2", "吃饭"));
    expect(chat.screen()).toEqual([...said, "you: 在干嘛", "writing: 吃饭"]);
  });

  test("waits above her thinking dots when she hadn't started writing, and she stores nothing", () => {
    const chat = page();
    const first = chat.send("在吗");
    first.arrive(stored(userLine(1, "在吗"), decision(2, 1)), started("t1"));
    const second = chat.send("在干嘛");
    expect(chat.screen()).toEqual(["you: 在吗", "sending: 在干嘛", "thinking"]);
    first.arrive(ended("t1"));
    first.close();
    second.arrive(stored(userLine(3, "在干嘛")));
    expect(chat.screen()).toEqual(["you: 在吗", "you: 在干嘛", "thinking"]);
  });
});

test("a send supersedes the streams open before it once the server accepts it, never its own", () => {
  const sends = new Sends();
  const live = sends.mark(null);
  const own = sends.mark(sends.issue());
  expect(sends.superseded(live)).toBe(false);
  sends.accept(own);
  expect([sends.superseded(live), sends.superseded(own)]).toEqual([true, false]);
  // The next one, too, only when it isn't refused first.
  const next = sends.issue();
  expect(sends.superseded(own)).toBe(false);
  sends.accept(next);
  expect(sends.superseded(own)).toBe(true);
});

describe("a stream a send superseded", () => {
  /** Lines in the order they arrive, each marked with whether its stream was superseded. */
  const arrive = (from: LiveState, lines: readonly (readonly [boolean, ChatStreamLine])[]) =>
    run(
      lines.flatMap(([superseded, line]) => (reaches(line, superseded) ? [line] : [])),
      from,
    );

  test("leaves her reply to the send's stream when it carries the same one", () => {
    // The page's GET live, answered only after the send started her reply, replays it too.
    const state = arrive(run([sending(1, 2, "嗨")]), [
      [false, stored(userLine(3, "嗨"), decision(4, 3))],
      [false, started("t2")],
      [false, delta("t2", "哈")],
      [true, stored(userLine(3, "嗨"), decision(4, 3))],
      [true, started("t2")],
      [true, delta("t2", "哈")],
      [false, delta("t2", "喽")],
      [true, delta("t2", "喽")],
    ]);
    expect(state.turn).toMatchObject({ id: "t2", text: "哈喽" });
    expect(state.pending).toEqual([]);
  });

  test("never lets the reply the send interrupted replace the new one", () => {
    const state = arrive(run([sending(1, 2, "等等")]), [
      [false, stored(userLine(4, "等等"), decision(5, 4))],
      [false, started("t2")],
      [false, delta("t2", "好")],
      [true, started("t1")],
      [true, delta("t1", "我在")],
      [true, stored(herLine(3, "我在", { interrupted: true }))],
      [true, ended("t1")],
    ]);
    expect(state.turn).toMatchObject({ id: "t2", text: "好" });
    expect(state.seen).toBe(5);
  });
});

test("mergeEvents appends what continues the log, in order, and stops at a gap", () => {
  const log = chatContents([userLine(1, "a"), herLine(2, "b")]);
  const seqs = (events: readonly ChatEvent[]) => {
    const merged = mergeEvents(log, events);
    return [merged.log.events.map((event) => event.seq), merged.gap];
  };
  expect(seqs([herLine(2, "b"), herLine(4, "d"), userLine(3, "c")])).toEqual([[1, 2, 3, 4], false]);
  expect(seqs([herLine(4, "d"), userLine(3, "c"), herLine(6, "f")])).toEqual([[1, 2, 3, 4], true]);
  // Nothing new leaves the log as it was.
  expect(mergeEvents(log, [herLine(2, "b")]).log).toBe(log);
  expect(mergeEvents(log, [herLine(5, "e")])).toEqual({ log, gap: true });
});

test("latePoll reads the chat again only while a tool her interrupted turn left running is out", () => {
  expect(latePoll(undefined)).toBe(false);
  expect(latePoll(chatContents([]))).toBe(false);
  expect(latePoll(chatContents([], { lateTools: ["take_selfie"] }))).toBe(LATE_POLL_MS);
});

test("callOn is the call the server said is on, until a stream merges its end", () => {
  const call = { id: "c1", persona: "mio" };
  const log = chatContents([userLine(1, "a"), herLine(2, "b"), callStarted(3, "c1")], { call });
  expect(callOn(log)).toEqual(call);
  expect(callOn({ ...log, call: null })).toBeNull();
  expect(callOn(mergeEvents(log, [callEnded(4, "c1")]).log)).toBeNull();
  // An earlier call's end isn't its.
  expect(callOn(mergeEvents(log, [callEnded(4, "c0")]).log)).toEqual(call);
});

test("a reply may run on after its stream broke, or closed before its turn ended", () => {
  const broke = { turn: null, ended: false, broke: true, received: true };
  // The director was deciding: before any turn, then between two.
  expect(mayRunOn(broke)).toBe(true);
  expect(mayRunOn({ ...broke, turn: "t1", ended: true })).toBe(true);
  expect(mayRunOn({ ...broke, turn: "t1", broke: false })).toBe(true);
  // Refused before its first line, then closed at the reply's end.
  expect(mayRunOn({ ...broke, received: false })).toBe(false);
  expect(mayRunOn({ ...broke, broke: false })).toBe(false);
  expect(mayRunOn({ ...broke, turn: "t1", ended: true, broke: false })).toBe(false);
});

describe("the wait for her report", () => {
  const TICK = 2000;

  /** Waits on a page that saw a task end at 0 and asks every TICK, and gives when it asked. */
  async function asked(watch: (clock: { now: number }, asked: number[]) => Partial<ReportWatch>) {
    const clock = { now: 0 };
    const times: number[] = [];
    await awaitReport(
      {
        open: () => 0,
        carried: () => 0,
        follow: async () => {
          times.push(clock.now);
        },
        pause: async () => {
          clock.now += TICK;
        },
        now: () => clock.now,
        on: () => true,
        ...watch(clock, times),
      },
      0,
    );
    return times;
  }

  test("asks GET live at each tick while no reply runs, until REPORT_WAIT_MS after the end", async () => {
    const times = await asked(() => ({}));
    expect(times).toHaveLength(REPORT_WAIT_MS / TICK);
    expect([times[0], times.at(-1)]).toEqual([0, REPORT_WAIT_MS - TICK]);
  });

  test("a reply on the page that runs past it holds the wait, since hers starts after that one", async () => {
    // Her selfie reply ran from before the task ended until 90 s after; a second stream would show
    // its words twice.
    const times = await asked((clock) => ({
      open: () => (clock.now < 90_000 ? 1 : 0),
      carried: () => (clock.now < 90_000 ? 0 : 90_000),
    }));
    expect([times[0], times.at(-1)]).toEqual([90_000, 90_000 + REPORT_WAIT_MS - TICK]);
  });

  test("so does a reply GET live carried", async () => {
    let carried = 0;
    const times = await asked((clock, times) => ({
      carried: () => carried,
      follow: async () => {
        times.push(clock.now);
        // The first answer is another tab's reply, 80 s long.
        if (times.length === 1) {
          clock.now += 80_000;
          carried = clock.now;
        }
      },
    }));
    expect(times.at(-1)).toBe(80_000 + REPORT_WAIT_MS - TICK);
  });

  test("stops once the page no longer waits for it", async () => {
    const times = await asked((_, times) => ({ on: () => times.length === 0 }));
    expect(times).toEqual([0]);
  });
});
