import type { ChatDisplay } from "@eidolon/chat";
import { describe, expect, test } from "vitest";
import type { TaskPending, TaskSnapshot, TaskStatus } from "@/lib/api";
import { TASK_STATUSES, task } from "@/test/tasks";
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

const pending: TaskPending = {
  kind: "approval",
  id: "q1",
  at: 1000,
  call: "c1",
  action: { kind: "command", command: "npm test" },
};

const created = (tasks: readonly TaskSnapshot[]) => tasks.map((entry) => entry.createdAt);

test("succeeded, failed and cancelled tasks have ended; one with a question, or interrupted, waits on the owner", () => {
  expect(TASK_STATUSES.filter(ended)).toEqual(["succeeded", "failed", "cancelled"]);
  expect(TASK_STATUSES.filter((status) => waitsOnOwner({ status }))).toEqual([
    "waiting",
    "interrupted",
  ]);
  expect(waitingCount(TASK_STATUSES.map((status) => ({ status })))).toBe(2);
});

test("only a waiting task asks its question", () => {
  expect(TASK_STATUSES.filter((status) => questionOf({ status, pending }) !== null)).toEqual([
    "waiting",
  ]);
  expect(questionOf({ status: "waiting", pending })).toBe(pending);
  expect(questionOf({ status: "waiting" })).toBeNull();
});

test("the Tasks list has the live tasks first, then the ended ones, each newest first", () => {
  const tasks = [
    task(7, "succeeded"),
    task(6, "running"),
    task(5, "failed"),
    task(4, "waiting"),
    task(3, "cancelled"),
    task(2, "interrupted"),
    task(1, "running"),
    task(8, "waiting"),
  ];
  expect(created(listOrder(tasks))).toEqual([8, 6, 4, 2, 1, 7, 5, 3]);
});

test("the waiting bar asks about the oldest task waiting, and says how many more wait", () => {
  const tasks = [
    task(4, "waiting", { pending }),
    task(3, "running"),
    task(2, "waiting", { pending }),
    task(1, "succeeded"),
  ];
  expect(barChoice(tasks)).toEqual({ task: tasks[2], others: 1 });
  expect(barChoice([task(1, "running"), task(2, "failed")])).toBeNull();
});

test("a page asks often while a task runs, less while one waits, and at its idle rate otherwise", () => {
  expect(tasksPoll([task(1, "succeeded"), task(2, "running")], false)).toBe(RUNNING_POLL_MS);
  expect(tasksPoll([task(1, "waiting")], false)).toBe(WAITING_POLL_MS);
  expect(tasksPoll([task(1, "interrupted")], 30_000)).toBe(WAITING_POLL_MS);
  expect(tasksPoll([task(1, "cancelled")], false)).toBe(false);
  expect(tasksPoll([], 30_000)).toBe(30_000);
  expect(tasksPoll(undefined, 30_000)).toBe(false);
});

test("a task that was live and has ended is noticed once", () => {
  const [ends, waits, over, unseen] = [
    task(1, "succeeded"),
    task(2, "waiting"),
    task(3, "succeeded"),
    // New to the page, and already over: no end was seen.
    task(4, "failed"),
  ] as const;
  const before = new Map<string, TaskStatus>([
    [ends.id, "running"],
    [waits.id, "waiting"],
    [over.id, "succeeded"],
  ]);
  expect(endedSince(before, [ends, waits, over, unseen])).toEqual([ends.id]);
});

test("the next spend question is at the next multiple of the step above what it spent, or never", () => {
  expect(nextPauseAt(0, 1)).toBe(1);
  expect(nextPauseAt(0.42, 1)).toBe(1);
  // Asked at its first step, it asks again at the second.
  expect(nextPauseAt(1.02, 1)).toBe(2);
  expect(nextPauseAt(1, 1)).toBe(2);
  expect(nextPauseAt(0.3, 0.25)).toBe(0.5);
  expect(nextPauseAt(5, 0)).toBeNull();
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
    created(tasks.filter((entry) => followsSteps(entry.id, tasks, open)));

  test("of six running tasks with their steps closed, only the newest's card holds a stream", () => {
    // A follow holds one of the browser's six connections to the server while its task runs: six
    // would leave none for the chat's own requests, Stop's included.
    const tasks = [1, 2, 3, 4, 5, 6].map((n) => task(n, "running"));
    expect(following(tasks, false)).toEqual([6]);
  });

  test("a card whose steps are open follows, running or not, and none closed while no task runs", () => {
    const tasks = [task(1, "interrupted"), task(2, "waiting"), task(3, "succeeded")];
    expect(following(tasks, true)).toEqual([1, 2, 3]);
    expect(following(tasks, false)).toEqual([]);
  });
});

describe("the steps a card opens", () => {
  const shown = (
    display: ChatDisplay,
    more: Partial<Parameters<typeof stepsShown>[0]> = {},
  ): boolean => stepsShown({ display, chosen: null, newest: false, shownLive: false, ...more });

  test("the owner's own choice wins, and is all that opens them in normal and focus", () => {
    expect(shown("verbose", { newest: true })).toBe(true);
    expect(shown("verbose", { newest: true, chosen: false })).toBe(false);
    expect(shown("verbose", { chosen: true })).toBe(true);
    for (const display of ["normal", "focus"] as const) {
      expect(shown(display, { newest: true, shownLive: true })).toBe(false);
      expect(shown(display, { chosen: true })).toBe(true);
    }
  });

  test("steps shown live stay once the task asks or ends, until another running task is newest", () => {
    const step = (before: boolean, newest: boolean, running: boolean) =>
      keepsLiveSteps(before, { display: "verbose", newest, running });
    const watched = step(false, true, true);
    expect(watched).toBe(true);
    const asking = step(watched, false, false);
    expect(asking).toBe(true);
    expect(shown("verbose", { shownLive: asking })).toBe(true);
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

test("/stop offers every task that hasn't ended, newest first", () => {
  const tasks = TASK_STATUSES.map((status, i) => task(i + 1, status));
  expect(created(stopChoice(tasks))).toEqual([3, 2, 1]);
  expect(stopChoice([task(1, "succeeded"), task(2, "failed")])).toEqual([]);
});
