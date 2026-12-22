import type { ChatDisplay } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { TaskAction, TaskPending, TaskSnapshot, TaskStatus } from "@/lib/api";
import {
  barChoice,
  ended,
  endedSince,
  followsSteps,
  keepsLiveSteps,
  listOrder,
  nextPauseAt,
  pathIn,
  questionOf,
  RUNNING_POLL_MS,
  stepsShown,
  stopChoice,
  tasksPoll,
  WAITING_POLL_MS,
  waitingCount,
  waitsOnOwner,
} from "./state";

const STATUSES: readonly TaskStatus[] = [
  "running",
  "waiting",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
];

const approval = (action: TaskAction): TaskPending => ({
  kind: "approval",
  id: "q1",
  at: 1000,
  call: "c1",
  action,
});
const command = approval({ kind: "command", command: "npm test" });

/** A snapshot with what a test names, the rest as a fresh task's. */
function task(id: string, status: TaskStatus, more: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    v: 1,
    id,
    createdAt: Number(id.replace(/\D/g, "")) || 1,
    status,
    chat: { id: "chat", persona: "mio", call: `call-${id}` },
    brief: { goal: id, folder: "/Users/me/todo" },
    model: { account: "openrouter", model: "x-ai/grok-5" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
    ...more,
  };
}

test("only succeeded, failed and cancelled tasks have ended", () => {
  expect(STATUSES.filter(ended)).toEqual(["succeeded", "failed", "cancelled"]);
});

describe("waiting on the owner", () => {
  test("a task with a question, or one interrupted, waits on the owner", () => {
    expect(STATUSES.filter((status) => waitsOnOwner({ status }))).toEqual([
      "waiting",
      "interrupted",
    ]);
  });

  test("only a waiting task asks its question", () => {
    expect(questionOf({ status: "waiting", pending: command })).toBe(command);
    expect(questionOf({ status: "waiting" })).toBeNull();
    for (const status of STATUSES.filter((s) => s !== "waiting")) {
      expect(questionOf({ status, pending: command })).toBeNull();
    }
  });
});

describe("the Tasks list", () => {
  test("the live tasks come first, then the ended ones, each newest first", () => {
    const tasks = [
      task("7", "succeeded"),
      task("6", "running"),
      task("5", "failed"),
      task("4", "waiting"),
      task("3", "cancelled"),
      task("2", "interrupted"),
      task("1", "running"),
      task("8", "waiting"),
    ];
    expect(listOrder(tasks).map((entry) => entry.id)).toEqual([
      "8",
      "6",
      "4",
      "2",
      "1",
      "7",
      "5",
      "3",
    ]);
  });

  test("counts the tasks waiting on the owner", () => {
    const tasks = STATUSES.map((status, i) => task(String(i + 1), status));
    expect(waitingCount(tasks)).toBe(2);
    expect(waitingCount([])).toBe(0);
  });
});

describe("the waiting bar", () => {
  test("asks about the oldest task waiting, and says how many more wait", () => {
    const tasks = [
      task("4", "waiting", { pending: command }),
      task("3", "running"),
      task("2", "waiting", { pending: command }),
      task("1", "succeeded"),
    ];
    expect(barChoice(tasks)).toEqual({ task: tasks[2], others: 1 });
  });

  test("shows nothing while no task waits", () => {
    expect(barChoice([task("1", "running"), task("2", "failed")])).toBeNull();
    expect(barChoice([])).toBeNull();
  });
});

describe("polling", () => {
  test("often while a task runs, less while one waits, and the idle rate otherwise", () => {
    expect(tasksPoll([task("1", "succeeded"), task("2", "running")], false)).toBe(RUNNING_POLL_MS);
    expect(tasksPoll([task("1", "waiting")], false)).toBe(WAITING_POLL_MS);
    expect(tasksPoll([task("1", "interrupted")], 30_000)).toBe(WAITING_POLL_MS);
    expect(tasksPoll([task("1", "cancelled")], false)).toBe(false);
    expect(tasksPoll([], 30_000)).toBe(30_000);
    expect(tasksPoll(undefined, false)).toBe(false);
  });

  test("a task that was live and has ended is noticed once", () => {
    const before = new Map<string, TaskStatus>([
      ["1", "running"],
      ["2", "waiting"],
      ["3", "succeeded"],
    ]);
    const after = [
      task("1", "succeeded"),
      task("2", "waiting"),
      task("3", "succeeded"),
      // New to the page, and already over: no end was seen.
      task("4", "failed"),
    ];
    expect(endedSince(before, after)).toEqual(["1"]);
  });
});

describe("the next spend question", () => {
  test("is the next multiple of the step above what it spent", () => {
    expect(nextPauseAt(0, 1)).toBe(1);
    expect(nextPauseAt(0.42, 1)).toBe(1);
    // Asked at its first step, it asks again at the second.
    expect(nextPauseAt(1.02, 1)).toBe(2);
    expect(nextPauseAt(1, 1)).toBe(2);
    expect(nextPauseAt(0.3, 0.25)).toBe(0.5);
  });

  test("is none while it never asks", () => {
    expect(nextPauseAt(5, 0)).toBeNull();
  });
});

test("a file in the task's folder shows from there, any other in full", () => {
  expect(pathIn("/Users/me/todo", "/Users/me/todo/index.html")).toBe("index.html");
  expect(pathIn("/Users/me/todo/", "/Users/me/todo/src/a.ts")).toBe("src/a.ts");
  expect(pathIn("/Users/me/todo", "/Users/me/todo-2/a.ts")).toBe("/Users/me/todo-2/a.ts");
  expect(pathIn("/Users/me/todo", "/Users/me/todo")).toBe("/Users/me/todo");
  expect(pathIn("C:\\work", "C:\\work\\a.txt")).toBe("a.txt");
});

describe("the cards that follow their steps", () => {
  const following = (tasks: readonly TaskSnapshot[], open: boolean) =>
    tasks.filter((entry) => followsSteps(entry.id, tasks, open)).map((entry) => entry.id);

  test("of six running tasks with their steps closed, only the newest's card holds a stream", () => {
    // A follow holds one of the browser's six connections to the server while its task runs: six
    // would leave none for the chat's own requests, Stop's included.
    const tasks = ["1", "2", "3", "4", "5", "6"].map((id) => task(id, "running"));
    expect(following(tasks, false)).toEqual(["6"]);
  });

  test("a card whose steps are open follows, running or not", () => {
    const tasks = [task("1", "running"), task("2", "running"), task("3", "succeeded")];
    expect(following(tasks, true)).toEqual(["1", "2", "3"]);
  });

  test("none follows while no task runs and no steps are open", () => {
    const tasks = [task("1", "interrupted"), task("2", "waiting"), task("3", "succeeded")];
    expect(following(tasks, false)).toEqual([]);
  });
});

describe("the steps a card opens", () => {
  const shown = (
    display: ChatDisplay,
    more: Partial<Parameters<typeof stepsShown>[0]> = {},
  ): boolean => stepsShown({ display, chosen: null, newest: false, shownLive: false, ...more });

  test("in verbose, the newest running task's card opens its steps, and no other", () => {
    const tasks = [task("1", "running"), task("2", "running"), task("3", "waiting")];
    const opened = tasks.filter((entry) =>
      shown("verbose", { newest: followsSteps(entry.id, tasks, false) }),
    );
    expect(opened.map((entry) => entry.id)).toEqual(["2"]);
  });

  test("in normal and focus, only the owner's own choice opens them", () => {
    for (const display of ["normal", "focus"] as const) {
      expect(shown(display, { newest: true, shownLive: true })).toBe(false);
      expect(shown(display, { chosen: true })).toBe(true);
    }
  });

  test("the owner's choice wins over verbose's, either way", () => {
    expect(shown("verbose", { newest: true, chosen: false })).toBe(false);
    expect(shown("verbose", { chosen: true })).toBe(true);
  });

  test("steps shown live stay once the task asks or ends, until another running task is newest", () => {
    const step = (before: boolean, newest: boolean, running: boolean) =>
      keepsLiveSteps(before, { display: "verbose", newest, running });
    const watched = step(false, true, true);
    expect(watched).toBe(true);
    const asking = step(watched, false, false);
    expect(shown("verbose", { shownLive: asking })).toBe(true);
    const ended = step(asking, false, false);
    expect(shown("verbose", { shownLive: ended })).toBe(true);
    // Another task runs as the newest while this one still runs: this card lets go of its stream.
    expect(step(watched, false, true)).toBe(false);
  });

  test("a card read afresh, its task waiting, running behind a newer one, or ended, keeps Show Steps", () => {
    for (const running of [false, true]) {
      expect(keepsLiveSteps(false, { display: "verbose", newest: false, running })).toBe(false);
    }
    expect(shown("verbose")).toBe(false);
  });

  test("leaving verbose drops the steps shown live", () => {
    expect(keepsLiveSteps(true, { display: "normal", newest: true, running: true })).toBe(false);
    expect(keepsLiveSteps(true, { display: "focus", newest: false, running: false })).toBe(false);
    expect(keepsLiveSteps(true, { display: null, newest: false, running: false })).toBe(false);
  });
});

describe("/stop's choice", () => {
  test("is every task that hasn't ended, newest first", () => {
    const tasks = [
      task("1", "running"),
      task("2", "succeeded"),
      task("3", "waiting"),
      task("4", "cancelled"),
      task("5", "interrupted"),
      task("6", "failed"),
    ];
    expect(stopChoice(tasks).map((entry) => entry.id)).toEqual(["5", "3", "1"]);
  });

  test("is the one task the chat has live, or none", () => {
    expect(stopChoice([task("1", "running")]).map((entry) => entry.id)).toEqual(["1"]);
    expect(stopChoice([task("1", "succeeded"), task("2", "failed")])).toEqual([]);
    expect(stopChoice([])).toEqual([]);
  });
});
