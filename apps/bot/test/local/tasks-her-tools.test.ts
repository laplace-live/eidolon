// message_task, stop_task, check_task and answer_task over a fake manager: how she names a task,
// what each passes on, answers and refuses, and that check_task's detail stays under its cap.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptHead } from "@eidolon/assistant";
import { toolCallMessages } from "@eidolon/chat";
import type { BackgroundTool, PersonaParts } from "@eidolon/engine";
import { beforeEach, describe, expect, test } from "vitest";
import {
  STEER_PREFIX,
  type TaskAction,
  type TaskApproveRequest,
  type TaskPending,
  type TaskSnapshot,
} from "../../src/local/api.ts";
import {
  answerTaskTool,
  askedBefore,
  checkTaskTool,
  messageTaskTool,
  stopTaskTool,
  tasksIn,
} from "../../src/local/tasks/her-tools.ts";
import { TaskRefused } from "../../src/local/tasks/manager.ts";
import { herTasks } from "../../src/local/tasks/status.ts";

type LlmTool = PersonaParts["tools"][number];

const CHAT = "chat-1";
const PERSONA = "milky-green";

let made = 0;

/** Her task in CHAT, the `made`th, started by call `call_<made>` in /Users/me/site. */
function task(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  made++;
  return {
    v: 1,
    id: `0190f5c8-0000-7000-8000-${String(made).padStart(12, "0")}`,
    createdAt: 1000 + made,
    status: "running",
    chat: { id: CHAT, persona: PERSONA, call: `call_${made}` },
    brief: { goal: "写一个待办网页", folder: "/Users/me/site" },
    model: { account: "openrouter", model: "test/model" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
    ...overrides,
  };
}

/** A task waiting for the owner to allow `action`, asked at `at`. */
function waiting(action: TaskAction, at = 5000): TaskSnapshot {
  const pending: TaskPending = { kind: "approval", id: `ask-${at}`, at, call: "b1", action };
  return task({ status: "waiting", pending });
}

const COMMAND: TaskAction = { kind: "command", command: "npm test" };

let snapshots: TaskSnapshot[] = [];
/** What her tools did: passed on, stopped and answered. */
let sent: unknown[] = [];
/** Thrown by the next thing her tools ask of the manager. */
let refusal: TaskRefused | null = null;
/** How a stopped task comes back. */
let stoppedAs: Partial<TaskSnapshot> = {};

const manager = {
  list: async () => snapshots.toReversed(),
  async cancel(id: string): Promise<TaskSnapshot> {
    return change(id, ["cancel", id], stoppedAs);
  },
  async approve(id: string, body: TaskApproveRequest): Promise<TaskSnapshot> {
    const denied = body.answer === "deny";
    const spend = snapshots.find((each) => each.id === id)?.pending?.kind === "spend";
    return change(id, ["approve", id, body], { status: denied && spend ? "cancelled" : "running" });
  },
};

function change(id: string, did: unknown, changes: Partial<TaskSnapshot>): TaskSnapshot {
  if (refusal !== null) throw refusal;
  sent.push(did);
  return { ...(snapshots.find((each) => each.id === id) as TaskSnapshot), ...changes };
}

const mine = tasksIn(manager, CHAT, PERSONA);

const tools: Record<string, () => LlmTool> = {
  message_task: () =>
    messageTaskTool(mine, async (id, text, callId, args) => {
      const ended = !["running", "waiting", "interrupted"].includes(
        snapshots.find((each) => each.id === id)?.status ?? "",
      );
      const snapshot = change(id, ["message", id, text, callId, args], { status: "running" });
      return { snapshot, continued: ended };
    }),
  stop_task: () => stopTaskTool(mine, manager),
  check_task: () => checkTaskTool(mine),
  answer_task: () => answerTaskTool(askedBefore(herTasks(snapshots, CHAT, PERSONA), 9000), manager),
};

async function call(name: string, args: Record<string, unknown> = {}) {
  // The engine gives each of her tools its call's id.
  const tool = tools[name]?.() as BackgroundTool | undefined;
  if (tool === undefined) throw new Error(`no ${name}`);
  return tool.run(
    {
      arguments: args,
      callId: "call_x",
      context: {} as never,
      signal: new AbortController().signal,
    },
    {} as Parameters<LlmTool["run"]>[1],
  );
}

/** She has the tasks `each` makes, numbered 1, 2, … as given. */
function has(...each: (() => TaskSnapshot)[]): TaskSnapshot[] {
  made = 0;
  snapshots = each.map((make) => make());
  return snapshots;
}

beforeEach(() => {
  sent = [];
  refusal = null;
  stoppedAs = { status: "cancelled", outcome: { status: "cancelled" } };
});

test("each tool asks her for what it reads, and an interruption stops only a look", () => {
  has();
  const contract = Object.values(tools).map((make) => {
    const { schema, cancelOnInterruption, timeoutSecs } = make();
    const types = Object.entries(schema.properties).map(
      ([key, given]) => `${key}: ${(given as { type: string }).type}`,
    );
    return [schema.name, types.join(", "), schema.required, cancelOnInterruption, timeoutSecs];
  });
  expect(contract).toEqual([
    ["message_task", "task: integer, text: string", ["text"], false, null],
    ["stop_task", "task: integer", [], false, null],
    ["check_task", "task: integer", [], true, null],
    ["answer_task", "task: integer, allow: boolean", ["allow"], false, null],
  ]);
});

describe("naming a task", () => {
  test("by its number, a number as text, or its id; left out, her only live one", async () => {
    const [first, second] = has(
      () => task({ status: "succeeded", reported: true }),
      () => task(),
    );
    for (const given of [2, "2", " 2 ", second?.id, undefined, null, ""]) {
      expect(await call("check_task", { task: given })).toMatchObject({ task: 2 });
    }
    expect(await call("check_task", { task: first?.id })).toMatchObject({ task: 1 });
  });

  test("left out with none or two live is an error that says which", async () => {
    has(() => task({ status: "succeeded", reported: true }));
    expect(await call("stop_task")).toEqual({
      error: "No task of yours in this chat is still going.",
    });
    has(
      () => task(),
      () => task({ status: "succeeded" }),
      () => waiting(COMMAND),
    );
    const which = { error: "Name the task: 1 (running), 3 (waiting)." };
    expect(await call("stop_task")).toEqual(which);
    expect(await call("message_task", { text: "用蓝色" })).toEqual(which);
    expect(sent).toEqual([]);
  });

  test("only among her own tasks in this chat", async () => {
    const [, theirs, elsewhere] = has(
      () => task(),
      () => task({ chat: { id: CHAT, persona: "someone-else", call: "call_x" } }),
      () => task({ chat: { id: "chat-2", persona: PERSONA, call: "call_y" } }),
      () => task(),
    );
    for (const given of [3, 0, -1, 1.5, "abc", theirs?.id, elsewhere?.id]) {
      expect(await call("stop_task", { task: given })).toEqual({
        error: `You have no task ${given} in this chat: yours here are 1 to 2.`,
      });
    }
    expect(sent).toEqual([]);
  });
});

describe("message_task", () => {
  test("passes her line on to a live task, a call like any other", async () => {
    const [one] = has(() => task());
    const args = { text: "标题写成今天的事" };
    const result = await call("message_task", args);
    expect(result).toEqual({
      task: 1,
      status: "running",
      note: "Passed on: it reads this before its next step.",
    });
    expect(sent).toEqual([["message", one?.id, "标题写成今天的事", "call_x", args]]);
    const tool = tools.message_task?.() as ReturnType<typeof messageTaskTool>;
    expect(tool.settled?.(result as Record<string, unknown>)).toBe(true);
  });

  test("takes an ended task up again, the last to end when she names none, as a start does", async () => {
    const [, second] = has(
      () => task({ status: "succeeded", endedAt: 100, reported: true }),
      () => task({ status: "failed", endedAt: 300, reported: true }),
      () => task({ status: "cancelled", endedAt: 200, reported: true }),
    );
    const result = await call("message_task", { text: "再试一次" });
    expect(result).toEqual({ task: second?.id, status: "running" });
    expect(sent).toHaveLength(1);
    // Its `final` comes when the task ends.
    const tool = tools.message_task?.() as ReturnType<typeof messageTaskTool>;
    expect(tool.settled?.(result as Record<string, unknown>)).toBe(false);
  });

  test("with no text, no task, or the manager's refusal, is an error she can tell", async () => {
    has(() => task());
    for (const args of [{}, { text: "  " }, { text: 7 }]) {
      expect(await call("message_task", args)).toEqual({
        error: "message_task needs the text to pass on.",
      });
    }
    refusal = new TaskRefused(400, "bad-request", "The text to pass on is over 8,000 characters.");
    expect(await call("message_task", { text: "x" })).toEqual({
      error: "The text to pass on is over 8,000 characters.",
    });
    has();
    expect(await call("message_task", { text: "x" })).toEqual({
      error: "You have no task in this chat: start_task starts one.",
    });
    expect(sent).toEqual([]);
  });
});

describe("stop_task", () => {
  test("stops a live task, saying how many files it leaves, or how a run that ended first ended", async () => {
    const [one] = has(() => task({ files: { read: [], written: ["/Users/me/site/a", "/x/b"] } }));
    expect(await call("stop_task")).toEqual({ task: 1, status: "cancelled", written: 2 });
    expect(sent).toEqual([["cancel", one?.id]]);
    stoppedAs = { status: "succeeded", outcome: { status: "succeeded", report: "Done." } };
    expect(await call("stop_task")).toEqual({
      task: 1,
      status: "succeeded",
      note: "It had already ended (succeeded) before the stop reached it.",
    });
  });

  test("a task that had ended, or a refusal, is an error, and nothing is stopped", async () => {
    has(() => task({ status: "succeeded", reported: true }));
    expect(await call("stop_task", { task: 1 })).toEqual({
      error: "Task 1 had already ended (succeeded): nothing was stopped.",
    });
    has(() => task());
    refusal = new TaskRefused(409, "task-locked", "laplace-task holds the task");
    expect(await call("stop_task")).toEqual({ error: "laplace-task holds the task" });
    expect(sent).toEqual([]);
  });
});

describe("answer_task", () => {
  test("gives the owner's yes or no to the question it was asked, and says what the task does", async () => {
    const [one] = has(() => waiting(COMMAND));
    expect(await call("answer_task", { allow: true })).toEqual({
      task: 1,
      status: "running",
      note: "Allowed: it goes on.",
    });
    expect(await call("answer_task", { allow: false })).toEqual({
      task: 1,
      status: "running",
      note: "Refused: it goes on without it.",
    });
    expect(sent).toEqual([
      ["approve", one?.id, { answer: "allow", pending: "ask-5000" }],
      ["approve", one?.id, { answer: "deny", pending: "ask-5000" }],
    ]);
    has(() =>
      task({ status: "waiting", pending: { kind: "spend", id: "s", at: 5000, spentUsd: 10 } }),
    );
    expect(await call("answer_task", { allow: false })).toEqual({
      task: 1,
      status: "cancelled",
      note: "Refused: it stopped.",
    });
  });

  test("never answers a question that came after the owner's line, nor guesses between two", async () => {
    has(
      () => task(),
      () => waiting(COMMAND, 9000),
    );
    expect(await call("answer_task", { allow: true })).toEqual({
      error: "No task waits for the owner's answer.",
    });
    has(
      () => waiting(COMMAND, 5000),
      () => waiting(COMMAND, 6000),
    );
    expect(await call("answer_task", { allow: true })).toEqual({
      error: "Name the task: 1 (waiting), 2 (waiting).",
    });
    has(
      () => task(),
      () => waiting(COMMAND),
      () => waiting(COMMAND),
    );
    expect(await call("answer_task", { task: 1, allow: true })).toEqual({
      error: "The owner's line can only answer the question of task 2 or 3.",
    });
    for (const allow of [undefined, "yes", 1]) {
      expect(await call("answer_task", { task: 1, allow })).toEqual({
        error: "answer_task needs allow, true or false.",
      });
    }
    expect(sent).toEqual([]);
    refusal = new TaskRefused(409, "nothing-pending", "The task asks something else now");
    expect(await call("answer_task", { task: 2, allow: true })).toEqual({
      error: "The task asks something else now",
    });
  });
});

describe("check_task", () => {
  test("a running task: its plan, latest step, files written, spend and her unread lines", async () => {
    has(() =>
      task({
        todo: [
          { text: "Read the notes", status: "done" },
          { text: "Write index.html", status: "in_progress" },
        ],
        step: { tool: "write", head: "/Users/me/site/index.html" },
        files: {
          read: ["/Users/me/notes.txt"],
          written: [
            "/Users/me/site/index.html",
            "/Users/me/site/css/app.css",
            "/tmp/elsewhere.txt",
          ],
        },
        spentUsd: 0.123456,
        inbox: [`${STEER_PREFIX}用蓝色`],
      }),
    );
    expect(await call("check_task")).toEqual({
      task: 1,
      status: "running",
      plan: [
        { text: "Read the notes", status: "done" },
        { text: "Write index.html", status: "in_progress" },
      ],
      step: { tool: "write", head: "/Users/me/site/index.html" },
      written: ["index.html", join("css", "app.css"), "/tmp/elsewhere.txt"],
      spentUsd: 0.1235,
      unread: 1,
    });
  });

  test("what the card asks the owner", async () => {
    const asked = async (snapshot: () => TaskSnapshot) => {
      has(snapshot);
      return ((await call("check_task")) as { card?: unknown }).card;
    };
    const actions: [TaskAction, Record<string, unknown>][] = [
      [COMMAND, { asks: "run a command", command: "npm test" }],
      [
        { kind: "script", head: "return 1;", chars: 9, lines: 1 },
        { asks: "run a script", code: "return 1;" },
      ],
      [
        { kind: "write", path: "/Users/me/notes/a.txt", folder: "/Users/me/notes" },
        { asks: "write a file outside its folder", path: "/Users/me/notes/a.txt" },
      ],
      [
        { kind: "mcp", server: "github", tool: "create_issue", args: [], hint: "destructive" },
        { asks: "use an MCP tool", server: "github", tool: "create_issue" },
      ],
      [
        { kind: "fetch", url: "https://react.dev/?q=1" },
        { asks: "open a page at a URL it put together", url: "https://react.dev/?q=1" },
      ],
    ];
    for (const [action, card] of actions) expect(await asked(() => waiting(action))).toEqual(card);
    expect(
      await asked(() =>
        task({
          status: "waiting",
          pending: {
            kind: "approval",
            id: "a",
            at: 1,
            call: "b1",
            action: COMMAND,
            review: "send",
          },
        }),
      ),
    ).toEqual({ asks: "run a command", command: "npm test", risk: "send" });
    expect(
      await asked(() =>
        task({ status: "waiting", pending: { kind: "spend", id: "s", at: 1, spentUsd: 10.004 } }),
      ),
    ).toEqual({ asks: "go on spending", spentUsd: 10 });
    expect(await asked(() => task({ status: "interrupted" }))).toEqual({ asks: "continue" });
    expect(await asked(() => task())).toBeUndefined();
  });

  test("an ended task points to the result of the call that last ran it", async () => {
    has(
      () => task(),
      () => task({ status: "failed", outcome: { status: "failed", error: "x" } }),
    );
    expect(await call("check_task", { task: 2 })).toEqual({
      task: 2,
      status: "failed",
      note: "It has ended (failed): its result comes back as call call_2's result.",
    });
  });

  test("files written are named from the task's folder as it lies on disk too", async () => {
    const work = mkdtempSync(join(tmpdir(), "eidolon-check-"));
    try {
      const folder = join(work, "site");
      mkdirSync(folder);
      const written = [join(realpathSync(folder), "index.html")];
      has(() => task({ brief: { goal: "g", folder }, files: { read: [], written } }));
      expect(await call("check_task")).toMatchObject({ written: ["index.html"] });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  const sizeOf = (detail: Record<string, unknown>): number =>
    [...toolCallMessages({ callId: "c", name: "check_task", arguments: {} }, detail)[1].content]
      .length;

  test("stays under 2,000 characters: twelve plan items of 100 at most, ten files, then fewer", async () => {
    const todo = Array.from({ length: 15 }, (_, at) => ({
      text: `${at}`.padEnd(150, "步"),
      status: "pending" as const,
    }));
    const written = Array.from(
      { length: 14 },
      (_, at) => `/Users/me/site/${"d".repeat(60)}/${at}.html`,
    );
    has(() => task({ todo, files: { read: [], written } }));
    const detail = (await call("check_task")) as Record<string, unknown>;
    expect(sizeOf(detail)).toBeLessThanOrEqual(2000);
    const plan = detail.plan as { text: string }[];
    expect(plan.length).toBeLessThan(12);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan[0]?.text).toBe(`0${"步".repeat(99)}…`);
    expect(detail.morePlan).toBe(15 - plan.length);
    expect(detail.written).toHaveLength(10);
    expect(detail.moreWritten).toBe(4);

    // A short plan is kept whole, cut at twelve.
    has(() => task({ todo: todo.map((item, at) => ({ ...item, text: `${at}` })) }));
    const short = (await call("check_task")) as Record<string, unknown>;
    expect(short.plan).toHaveLength(12);
    expect(short.morePlan).toBe(3);
  });

  test("stays under 2,000 characters whatever the card asks", async () => {
    const code = 'console.log(await tools.read({ path: "notes.txt" }));\n'.repeat(100);
    const actions: TaskAction[] = [
      { kind: "command", command: `echo ${"好".repeat(4093)}` },
      { kind: "script", ...scriptHead(code) },
      // Escaped, a character takes six.
      { kind: "write", path: `/Users/me/${"\u0001".repeat(400)}` },
      { kind: "mcp", server: "s".repeat(500), tool: "工".repeat(3000), args: [] },
      { kind: "fetch", url: `https://${"a".repeat(2990)}.com/` },
    ];
    for (const action of actions) {
      has(() => waiting(action));
      const detail = (await call("check_task")) as Record<string, unknown>;
      expect(sizeOf(detail)).toBeLessThanOrEqual(2000);
      expect(detail).toMatchObject({
        task: 1,
        status: "waiting",
        card: { asks: expect.any(String) },
      });
    }
  });
});
