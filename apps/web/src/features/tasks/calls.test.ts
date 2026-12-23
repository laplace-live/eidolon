import type { ChatEvent } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { StartTaskFinal } from "@/lib/api";
import {
  callEnded,
  herLine,
  picture,
  toolCall,
  toolResult,
  turnFailed,
  userLine,
} from "@/test/chats";
import { taskEndedNudge } from "../../../../bot/src/local/tasks/tool.ts";
import { latestCall, reportStored, taskCalls } from "./calls";

const TASK = "0196a3c0-0000-7000-8000-000000000001";
const OTHER = "0196a3c0-0000-7000-8000-000000000002";
const BRIEF = { goal: "Write a TodoMVC", folder: "/Users/me/todo" };

const startTask = (seq: number, callId: string, args: object = {}) =>
  toolCall(seq, "start_task", { callId, arguments: { ...BRIEF, ...args } });
const messageTask = (seq: number, callId: string) =>
  toolCall(seq, "message_task", { callId, arguments: { task: 1, text: "Make the title red" } });
const running = (seq: number, callId: string, task = TASK) =>
  toolResult(seq, callId, { task, status: "running" }, { stage: "started" });
const final: StartTaskFinal = {
  status: "succeeded",
  report: "Done.",
  files: ["/Users/me/todo/index.html"],
  spentUsd: 0.12,
};
const finished = (seq: number, callId: string, result: object = final) =>
  toolResult(seq, callId, { ...result }, { stage: "final" });

/** Her report turn's nudge on call `callId`, as the runner stores it before her line. */
const nudged = (seq: number, callId: string, persona = "mio"): ChatEvent => ({
  type: "context",
  seq,
  at: seq,
  persona,
  turn: "t9",
  position: 4,
  role: "developer",
  content: taskEndedNudge(callId),
});

describe("taskCalls", () => {
  test("each start_task call names the task its started result gives, and keeps its final", () => {
    const calls = taskCalls([
      userLine(1, "Write me a TodoMVC"),
      startTask(2, "c1"),
      running(3, "c1"),
      herLine(4, "On it!"),
      finished(5, "c1"),
    ]);
    expect(calls).toEqual([
      {
        seq: 2,
        callId: "c1",
        persona: "mio",
        ...BRIEF,
        task: TASK,
        final: { seq: 5, result: final },
      },
    ]);
  });

  test("a call whose start was refused, or not yet stored, starts no task", () => {
    const refused = toolResult(2, "c1", { error: "A task can't be granted the whole disk." });
    const calls = taskCalls([startTask(1, "c1", { folder: "/" }), refused, startTask(3, "c2")]);
    expect(calls.map((entry) => entry.task)).toEqual([null, null]);
  });

  test("other tools, and results for calls it never saw, are left out", () => {
    const selfie = toolCall(1, "take_selfie", { callId: "c1" });
    expect(taskCalls([selfie, running(2, "c1"), running(3, "zz")])).toEqual([]);
  });

  test("a message_task that took a task up again is a call of it too, with its start's goal", () => {
    const calls = taskCalls([
      startTask(1, "c1"),
      running(2, "c1"),
      // To a task still going, its plain result: the call set nothing going.
      messageTask(3, "c2"),
      toolResult(4, "c2", { ok: true }),
      finished(5, "c1"),
      messageTask(6, "c3"),
      running(7, "c3"),
    ]);
    expect(calls.slice(1)).toMatchObject([
      { callId: "c2", goal: null, folder: null, task: null },
      { callId: "c3", ...BRIEF, task: TASK, final: null },
    ]);
    expect(latestCall(calls, TASK)).toBe(calls[2]);
    expect(latestCall(calls, "other")).toBeUndefined();
  });

  test("a call id used again belongs to the newest call with it", () => {
    const calls = taskCalls([
      startTask(1, "c1"),
      running(2, "c1"),
      startTask(3, "c1", { goal: "Sort my photos" }),
      running(4, "c1", OTHER),
      finished(5, "c1"),
    ]);
    expect(calls).toMatchObject([
      { goal: BRIEF.goal, task: TASK, final: null },
      { goal: "Sort my photos", task: OTHER, final: { seq: 5 } },
    ]);
  });

  test("a final it can't read is no final; text arguments only", () => {
    const [entry] = taskCalls([
      startTask(1, "c1", { goal: 42, folder: ["/x"] }),
      running(2, "c1"),
      finished(3, "c1", { status: "exploded" }),
    ]);
    expect(entry).toMatchObject({ goal: null, folder: null, task: TASK, final: null });
    const [loose] = taskCalls([
      startTask(1, "c1"),
      running(2, "c1"),
      finished(3, "c1", { status: "failed" }),
    ]);
    expect(loose?.final?.result).toEqual({ status: "failed", report: "", files: [], spentUsd: 0 });
  });
});

describe("reportStored", () => {
  const started = [
    userLine(1, "Write me a TodoMVC"),
    startTask(2, "c1"),
    running(3, "c1"),
    herLine(4, "On it!"),
  ];
  const ended = [...started, finished(5, "c1")];
  const asked = [...ended, nudged(6, "c1")];
  const onCall = { modality: "call" } as const;
  /** Whether the log holds her report on the call at `index`, the first unless told. */
  const reported = (events: readonly ChatEvent[], index = 0) => {
    const call = taskCalls(events)[index];
    if (call === undefined) throw new Error("no call");
    return reportStored(events, call);
  };

  test("waits for the final, then for her line after her report turn's nudge", () => {
    expect([started, ended, asked].map((events) => reported(events))).toEqual([
      false,
      false,
      false,
    ]);
    expect(reported([...asked, herLine(7, "Done! Open index.html.")])).toBe(true);
  });

  test("a report turn that failed counts as her answer; her answer to the owner failing doesn't", () => {
    expect(reported([...asked, turnFailed(7)])).toBe(true);
    expect(reported([...ended, userLine(6, "Hi"), turnFailed(7)])).toBe(false);
    // Told one at a time after a call, the first's failed report turn leaves the second's to come.
    const two = [
      ...started,
      startTask(5, "c2"),
      running(6, "c2", OTHER),
      finished(7, "c1"),
      finished(8, "c2"),
      callEnded(9, "k1"),
      nudged(10, "c1"),
      turnFailed(11),
    ];
    expect([reported(two, 0), reported(two, 1)]).toEqual([true, false]);
  });

  test("her words before a tool call after the nudge are her report, though no line of hers follows", () => {
    const before = (seq: number, said: string, persona = "mio") =>
      toolCall(seq, "recall_streams", { said, persona });
    expect(reported([...asked, before(7, "Done! Let me find what you asked for.")])).toBe(true);
    // Not before the nudge, nor only whitespace, nor another persona's.
    expect(reported([...ended, before(6, "Hmm, let me look.")])).toBe(false);
    expect(reported([...asked, before(7, "  ")])).toBe(false);
    expect(reported([...asked, before(7, "Done!", "bea")])).toBe(false);
  });

  test("a message of hers with no words after the nudge isn't her report", () => {
    // A selfie her interrupted turn left rendering, stored through the chat's queue as it lands.
    const photos = herLine(7, "", { attachments: [picture()] });
    expect(reported([...asked, photos])).toBe(false);
    expect(reported([...asked, herLine(7, " \n")])).toBe(false);
    expect(reported([...asked, photos, herLine(8, "Done! Open index.html.")])).toBe(true);
  });

  test("a task the owner stopped gets its final and no turn", () => {
    expect(reported([...started, finished(5, "c1", { ...final, status: "cancelled" })])).toBe(true);
  });

  test("her line answering the owner's isn't her report, unless her report turn's nudge came first", () => {
    const exchange = [userLine(7, "How is it going?"), herLine(8, "Almost there.")];
    expect(reported([...ended, ...exchange])).toBe(false);
    // The owner's line cut her report turn short: nothing more is coming.
    expect(reported([...asked, ...exchange])).toBe(true);
  });

  test("her lines on a call don't report it; the call's end naming it as told does, else her report turn after", () => {
    // Her answer to another line, under way as the task ended, then the hang-up.
    const during = [...ended, userLine(6, "Sunny?", onCall), herLine(7, "Sunny!", onCall)];
    const untold = [...during, callEnded(8, "k1")];
    expect(reported(during)).toBe(false);
    expect(reported(untold)).toBe(false);
    expect(reported([...during, callEnded(8, "k1", { told: ["c9"] })])).toBe(false);
    expect(reported([...during, callEnded(8, "k1", { told: ["c1"] })])).toBe(true);
    // After a call that left it untold, the owner's line and her answer come before her report.
    const answered = [...untold, userLine(9, "Hi again"), herLine(10, "Hi!")];
    expect(reported(answered)).toBe(false);
    expect(reported([...answered, nudged(11, "c1"), herLine(12, "The page is done.")])).toBe(true);
    // Her report turn cut by a call before she wrote: the call is handed the end.
    const redialed = [...untold, nudged(9, "c1"), herLine(10, "Hi again!", onCall)];
    expect(reported(redialed)).toBe(false);
    // Nor does her answer in text after that call: its seed held no nudge.
    const after = [callEnded(11, "k2"), userLine(12, "Hi"), herLine(13, "Hello!")];
    expect(reported([...redialed, ...after])).toBe(false);
  });

  test("another task's report, or another persona's nudge, doesn't end the wait", () => {
    const events = [
      ...started,
      startTask(5, "c2"),
      running(6, "c2", OTHER),
      finished(7, "c1"),
      finished(8, "c2"),
      nudged(9, "c1"),
      herLine(10, "The first is done."),
    ];
    expect(reported(events, 1)).toBe(false);
    expect(reported([...events, nudged(11, "c2", "bea"), herLine(12, "…")], 1)).toBe(false);
    expect(reported([...events, nudged(11, "c2"), herLine(12, "So is the second.")], 1)).toBe(true);
  });
});
