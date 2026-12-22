import "../../config/test/isolated-guard.ts";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dataHome } from "@eidolon/config";
import type { TaskEntryDraft } from "@eidolon/engine";
import { afterEach, describe, expect, test } from "vitest";
import {
  newTaskId,
  openTaskStore,
  readSnapshot,
  type TaskSnapshot,
  tasksDir,
  writeSnapshot,
} from "../src/transcript.ts";

afterEach(() => rmSync(dataHome(), { recursive: true, force: true }));

const brief = {
  goal: "写一个 React TodoMVC",
  deliverable: "index.html",
  folder: "/Users/me/todo",
  check: "adding, ticking and deleting work",
};

const drafts: TaskEntryDraft[] = [
  { type: "brief", brief },
  {
    type: "assistant",
    text: "Looking first.",
    calls: [{ id: "c1", name: "ls", arguments: { path: "." } }],
  },
  { type: "tool-start", callId: "c1", name: "ls" },
  { type: "tool-result", callId: "c1", name: "ls", content: "(empty)", isError: false },
];

function taskDir(): string {
  return join(tasksDir(), newTaskId());
}

const chat = {
  id: "0196f3a0-7c1e-7d2a-9b4c-1f2e3d4c5b6a",
  persona: "milky-green",
  call: "call_start_1",
};

function snapshot(id: string): TaskSnapshot {
  return {
    v: 1,
    id,
    createdAt: 1_763_251_200_000,
    status: "running",
    brief,
    model: { account: "openrouter", model: "z-ai/glm-5" },
    grants: ["/Users/me/Git"],
    spendPauseUsd: 1,
    spentUsd: 0.25,
    files: { read: [], written: ["/Users/me/todo/index.html"] },
  };
}

describe("tasks' folders", () => {
  test("tasks live in the data home, under time-ordered UUIDv7 ids", async () => {
    expect(tasksDir()).toBe(join(dataHome(), "tasks"));
    const first = newTaskId();
    await delay(2);
    const second = newTaskId();
    for (const id of [first, second]) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(first < second).toBe(true);
  });
});

describe("openTaskStore", () => {
  test("entries are numbered after the last one, stamped, and read back in order", async () => {
    const dir = taskDir();
    const store = openTaskStore(dir);
    expect(await store.entries()).toEqual([]);
    const before = Date.now();
    const stored = [];
    for (const draft of drafts) stored.push(await store.append(draft));
    expect(stored.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
    for (const [i, entry] of stored.entries()) {
      expect(entry).toMatchObject(drafts[i] as object);
      expect(entry.at).toBeGreaterThanOrEqual(before);
      expect(entry.at).toBeLessThanOrEqual(Date.now());
    }
    expect(await store.entries()).toEqual(stored);
    const lines = readFileSync(join(dir, "transcript.jsonl"), "utf8").split("\n");
    expect(lines.pop()).toBe("");
    expect(lines.map((line) => Object.keys(JSON.parse(line)).slice(0, 3))).toEqual(
      Array(4).fill(["seq", "at", "type"]),
    );
  });

  test("a store opened on a transcript numbers after its last entry", async () => {
    const dir = taskDir();
    const first = openTaskStore(dir);
    await first.append({ type: "brief", brief });
    await first.append({ type: "pause", reason: "spend", detail: "$1.00 spent" });
    const reopened = openTaskStore(dir);
    expect(await reopened.append({ type: "resume" })).toMatchObject({ seq: 3, type: "resume" });
    expect((await openTaskStore(dir).entries()).map((entry) => entry.type)).toEqual([
      "brief",
      "pause",
      "resume",
    ]);
  });

  test("appends made together are stored one at a time, numbered in the order made", async () => {
    const dir = taskDir();
    const store = openTaskStore(dir);
    const appended = await Promise.all(
      Array.from({ length: 12 }, (_, i) => store.append({ type: "steer", text: `line ${i}` })),
    );
    expect(appended.map((entry) => entry.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const entries = await openTaskStore(dir).entries();
    expect(entries.map((entry) => (entry.type === "steer" ? entry.text : ""))).toEqual(
      Array.from({ length: 12 }, (_, i) => `line ${i}`),
    );
  });

  test("a torn last line is ignored, and the next entry takes its place", async () => {
    for (const torn of ['{"seq":3,"at":1,"type":"assis', '{"seq":3,"at":1,"type":"resume"}']) {
      const dir = taskDir();
      const store = openTaskStore(dir);
      await store.append({ type: "brief", brief });
      await store.append({ type: "steer", text: "use Vue instead" });
      appendFileSync(join(dir, "transcript.jsonl"), torn);
      const reopened = openTaskStore(dir);
      expect((await reopened.entries()).map((entry) => entry.seq)).toEqual([1, 2]);
      expect(await reopened.append({ type: "resume" })).toMatchObject({ seq: 3 });
      const lines = readFileSync(join(dir, "transcript.jsonl"), "utf8").trimEnd().split("\n");
      expect(lines.map((line) => JSON.parse(line).type)).toEqual(["brief", "steer", "resume"]);
    }
  });

  test("a broken line before the last is an error, not a skipped entry", async () => {
    const dir = taskDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "transcript.jsonl"), 'not json\n{"seq":2,"at":1,"type":"resume"}\n');
    const store = openTaskStore(dir);
    await expect(store.entries()).rejects.toThrow(
      `${join(dir, "transcript.jsonl")}: line 1 is not JSON`,
    );
    await expect(store.append({ type: "resume" })).rejects.toThrow("line 1 is not JSON");
  });

  test("the task's folders are 0700 and its files 0600, whatever the umask", async () => {
    const umask = process.umask(0o022);
    try {
      const dir = taskDir();
      await openTaskStore(dir).append({ type: "brief", brief });
      await writeSnapshot(dir, snapshot("t1"));
      for (const folder of [tasksDir(), dir]) expect(statSync(folder).mode & 0o777).toBe(0o700);
      for (const name of ["transcript.jsonl", "task.json"]) {
        expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
      }
    } finally {
      process.umask(umask);
    }
  });
});

describe("task.json", () => {
  test("a snapshot written whole reads back, with no temp file left", async () => {
    const dir = taskDir();
    expect(await readSnapshot(dir)).toBeNull();
    await writeSnapshot(dir, snapshot("t1"));
    const ended: TaskSnapshot = {
      ...snapshot("t1"),
      status: "succeeded",
      endedAt: 1_763_251_260_000,
      outcome: { status: "succeeded", report: "index.html is ready" },
    };
    await writeSnapshot(dir, ended);
    expect(await readSnapshot(dir)).toEqual(ended);
    expect(readdirSync(dir)).toEqual(["task.json"]);
  });

  test("what it waits on, each kind of action, reads back", async () => {
    const dir = taskDir();
    const approval = { kind: "approval", id: "q1", at: 1_000, call: "call_9" } as const;
    const snapshots: TaskSnapshot[] = [
      {
        ...approval,
        action: { kind: "command", command: "git push" },
        review: "publish",
      },
      {
        ...approval,
        action: { kind: "command", command: "Get-Item x", shell: "powershell" },
        review: "failed",
      },
      {
        ...approval,
        action: {
          kind: "script",
          head: 'console.log(await tools.read({ path: "a.md" }));',
          chars: 48,
          lines: 1,
        },
      },
      {
        ...approval,
        action: { kind: "write", path: "/Users/me/notes/a.md", folder: "/Users/me/notes" },
      },
      { ...approval, action: { kind: "write", path: "/Users/me/a.md" } },
      {
        ...approval,
        action: {
          kind: "mcp",
          server: "fs",
          tool: "write_file",
          args: [{ name: "path", head: "~/.zshrc", chars: 8, lines: 1 }],
          hint: "destructive",
        },
      },
      { ...approval, action: { kind: "fetch", url: "https://example.com/?q=1" } },
      { kind: "spend", id: "q2", at: 1_000, spentUsd: 10.02 } as const,
    ].map((pending) => ({ ...snapshot("t1"), status: "waiting", pending }) as TaskSnapshot);
    for (const value of snapshots) {
      await writeSnapshot(dir, value);
      expect(await readSnapshot(dir)).toEqual(value);
    }
  });

  test("everything else it may hold reads back", async () => {
    const dir = taskDir();
    const value: TaskSnapshot = {
      ...snapshot("t1"),
      todo: [
        { text: "Read the notes", status: "in_progress" },
        { text: "Write index.html", status: "pending" },
      ],
      step: { tool: "read", head: "/Users/me/Documents/a.txt" },
      inbox: ["use Vue instead"],
      profile: "coding",
      skills: ["house-style", "deploy"],
      asked: ["Owner: 做个待办页面", "Assistant: 用什么写？\nOwner: 用 Vue"],
      full: true,
      refused: [{ key: "0123456789abcdef0123456789abcdef", line: "the command git push" }],
      sites: ["example.com"],
      spendOkUsd: 10.02,
      unpriced: "No price is known for qwen3 at openai-compatible.",
      background: [{ id: 2, command: "npm run dev", startedAt: 1_000, endsAt: 121_000 }],
      external: true,
      mcp: {
        failed: [{ server: "github", error: "github needs GITHUB_TOKEN" }, { error: "bad file" }],
        left: [{ server: "big", count: 12 }],
      },
    };
    await writeSnapshot(dir, value);
    expect(await readSnapshot(dir)).toEqual(value);
  });

  test("a task an earlier version left at a question is held, with its folders and lines kept", async () => {
    const dir = taskDir();
    const path = join(dir, "task.json");
    const base = { ...snapshot("t1"), chat };
    await writeSnapshot(dir, base);
    const grants = [
      { path: "/Users/me/Documents", access: "read" },
      { path: "/Users/me/Git", access: "read-write" },
    ];
    for (const old of [
      {
        status: "paused",
        pending: { kind: "command", call: "call_9", command: "npm test", timeout: 120 },
        pause: { reason: "approval", detail: "run a command" },
        outcome: { status: "paused", reason: "approval", detail: "run a command" },
        inbox: { steer: ["use Vue instead", "and a dark theme"], followUp: [] },
        web: { mode: "ask", hosts: ["react.dev"], denied: [] },
        bash: { denied: ["rm -rf build"] },
        mcp: { denied: ["fedcba9876543210fedcba9876543210"], left: [{ server: "big", count: 12 }] },
      },
      { status: "awaiting-approval", pending: { kind: "start" }, denied: true, trusted: true },
    ]) {
      writeFileSync(path, JSON.stringify({ ...base, ...old, grants }));
      const { mcp, inbox, ...read } = (await readSnapshot(dir)) as TaskSnapshot;
      expect(read).toEqual({ ...base, status: "interrupted", held: true });
      expect(inbox).toEqual(old.inbox && ["use Vue instead", "and a dark theme"]);
      expect(mcp?.left).toEqual(old.mcp?.left);
    }
  });

  test("the chat she started it from, and its report stored there, read back", async () => {
    const dir = taskDir();
    const snapshots: TaskSnapshot[] = [
      { ...snapshot("t1"), chat },
      {
        ...snapshot("t1"),
        status: "succeeded",
        chat,
        reported: true,
        endedAt: 1_763_251_260_000,
        outcome: { status: "succeeded", report: "index.html is ready" },
      },
    ];
    for (const value of snapshots) {
      await writeSnapshot(dir, value);
      expect(await readSnapshot(dir)).toEqual(value);
    }
  });

  test("a field that isn't one, or that this version doesn't know, is left out as the file is read", async () => {
    const dir = taskDir();
    const path = join(dir, "task.json");
    const base = snapshot("t1");
    await writeSnapshot(dir, base);
    const approval = { kind: "approval", id: "q1", at: 1_000, call: "c" };
    for (const wrong of [
      { pending: { kind: "folder" } },
      { pending: { ...approval, id: undefined, action: { kind: "write", path: "/x" } } },
      { pending: { ...approval, action: { kind: "command" } } },
      { pending: { ...approval, action: { kind: "write", path: "/x" }, review: "risky" } },
      { pending: { kind: "spend", id: "q2", at: 1_000 } },
      { pending: { kind: "spend", id: "q2", spentUsd: 10.02 } },
      { todo: [{ text: "x", status: "doing" }] },
      { step: { tool: 7, head: "index.html" } },
      { inbox: [1] },
      { chat: { ...chat, persona: 7 } },
      { profile: "other" },
      { full: false, held: "yes", external: 1 },
      { background: [{ id: 1, command: "ls", startedAt: 1 }] },
      { later: "a field a newer version adds" },
    ]) {
      writeFileSync(path, JSON.stringify({ ...base, ...wrong }));
      expect(await readSnapshot(dir)).toEqual(base);
    }
  });

  test("a file that isn't a version 1 snapshot is an error", async () => {
    const dir = taskDir();
    const path = join(dir, "task.json");
    await writeSnapshot(dir, snapshot("t1"));
    for (const wrong of [
      { v: 2 },
      { status: "done" },
      { grants: "/x" },
      { files: { read: [] } },
      { brief: { goal: "x" } },
      { model: undefined },
    ]) {
      writeFileSync(path, JSON.stringify({ ...snapshot("t1"), ...wrong }));
      await expect(readSnapshot(dir)).rejects.toThrow(`${path} is not a version 1 task snapshot`);
    }
    writeFileSync(path, "{");
    await expect(readSnapshot(dir)).rejects.toThrow(`${path} is not JSON`);
  });
});
