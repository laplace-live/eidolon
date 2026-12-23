// A task's run around its commands, on the real loop and real processes: a worker that ends its
// reply while a command runs is woken by how it ended, and a server stopping during that wait
// leaves the end for the run that resumes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { abortableSleep } from "@eidolon/config";
import {
  type Mind,
  type MindChunk,
  type MindRequest,
  type MindToolCall,
  runTask,
  type TaskRequest,
} from "@eidolon/engine";
import { afterAll, describe, expect, test, vi } from "vitest";
import { createBashKillTool, createBashOutputTool, createBashTool } from "../src/tools/bash.ts";
import { BashJobs } from "../src/tools/jobs.ts";
import { bashOffered } from "../src/tools/shell.ts";
import { openTaskStore } from "../src/transcript.ts";
import { folderGuard, removeTempFolders, tempFolder } from "./tool-folder.ts";

afterAll(removeTempFolders);

/** Answers its nth request with `replies[n]`, and with a bare reply after them. */
class ScriptedMind implements Mind {
  readonly requests: MindRequest[] = [];
  readonly #replies: readonly MindChunk[][];

  constructor(replies: readonly MindChunk[][]) {
    this.#replies = replies;
  }

  async *stream(request: MindRequest): AsyncGenerator<MindChunk> {
    this.requests.push(request);
    yield* this.#replies[this.requests.length - 1] ?? [{ type: "done", finishReason: "stop" }];
  }
}

function calls(...made: MindToolCall[]): MindChunk[] {
  return [
    { type: "tool-calls", calls: made },
    { type: "done", finishReason: "tool_calls" },
  ];
}

function says(text: string): MindChunk[] {
  return [
    { type: "text", text },
    { type: "done", finishReason: "stop" },
  ];
}

function userLines(request: MindRequest | undefined): string[] {
  return (request?.messages ?? []).flatMap((message) => {
    const { role, content } = message as Record<string, unknown>;
    return role === "user" ? [String(content)] : [];
  });
}

function toolMessages(request: MindRequest | undefined): string[] {
  return (request?.messages ?? []).flatMap((message) => {
    const { role, content } = message as Record<string, unknown>;
    return role === "tool" ? [String(content)] : [];
  });
}

interface Task {
  readonly dir: string;
  readonly folder: string;
}

async function newTask(): Promise<Task> {
  const dir = await tempFolder();
  const folder = await tempFolder();
  await openTaskStore(dir).append({
    type: "brief",
    brief: { goal: "Build it", deliverable: "dist/", folder, check: "It builds" },
  });
  return { dir, folder };
}

function request(
  task: Task,
  mind: Mind,
  jobs: BashJobs,
  { leave, onWait }: { leave?: AbortSignal; onWait?: () => void } = {},
): TaskRequest {
  return {
    id: "task-1",
    mind,
    system: "You do the work.",
    tools: [
      createBashTool(folderGuard(task.folder), jobs),
      createBashOutputTool(jobs),
      createBashKillTool(jobs),
    ],
    store: openTaskStore(task.dir),
    inbox: { hasSteering: () => false, takeSteering: () => [] },
    meter: {
      spentUsd: () => 0,
      lastInputTokens: () => null,
      requestEnded() {},
    },
    limits: { contextTokens: 128_000, spendPauseUsd: 0 },
    compaction: { system: "You summarize.", instructions: "Summarize." },
    background: leave === undefined ? jobs : jobs.forRun(leave),
    signal: new AbortController().signal,
    leave,
    sleep: (_ms, signal) => {
      onWait?.();
      return abortableSleep(5, signal);
    },
  };
}

describe.skipIf(!bashOffered())("a task's run around its commands", () => {
  test("waits for a command in the background, then goes on with how it ended", async () => {
    const task = await newTask();
    const jobs = await BashJobs.open(task.dir, { yieldMs: 50 });
    const command =
      "echo started; until [ -e go ] || ((SECONDS > 20)); do sleep 0.01; done; echo finished";
    const mind = new ScriptedMind([
      calls({ id: "c1", name: "bash", arguments: { command } }),
      says("Waiting for the build."),
      calls({ id: "c2", name: "bash_output", arguments: { id: 1 } }),
      says("It built."),
    ]);
    const onWait = () => writeFileSync(join(task.folder, "go"), "");
    expect(await runTask(request(task, mind, jobs, { onWait }))).toEqual({
      status: "succeeded",
      report: "It built.",
    });
    expect(toolMessages(mind.requests[1])[0]).toStartWith(
      "Command 1 is still running after 0.1 s, so it moved to the background.",
    );
    const notice = userLines(mind.requests[2]).at(-1);
    expect(notice).toMatch(
      /^\[Command 1 ended with code 0 after [\d.]+ s\. bash_output with id 1 shows its output\.\]$/,
    );
    expect(toolMessages(mind.requests[3]).at(-1)).toMatch(/\n\nstarted\nfinished\n$/);
    const stored = await openTaskStore(task.dir).entries();
    expect(stored.map((entry) => entry.type)).toEqual([
      "brief",
      "assistant",
      "tool-start",
      "tool-result",
      "assistant",
      "notice",
      "assistant",
      "tool-start",
      "tool-result",
      "assistant",
      "end",
    ]);
  });

  test("a stop during the wait stores nothing, and the resumed run hears the command was stopped", async () => {
    const task = await newTask();
    const jobs = await BashJobs.open(task.dir, { yieldMs: 50 });
    const leave = new AbortController();
    const mind = new ScriptedMind([
      calls({ id: "c1", name: "bash", arguments: { command: "sleep 30" } }),
      says("Waiting for the server."),
    ]);
    const left = runTask(request(task, mind, jobs, { leave: leave.signal }));
    const stored = async () => (await openTaskStore(task.dir).entries()).map((entry) => entry.type);
    const waiting = ["brief", "assistant", "tool-start", "tool-result", "assistant"];
    await vi.waitFor(async () => expect(await stored()).toEqual(waiting), {
      interval: 5,
      timeout: 5000,
    });
    leave.abort();
    await jobs.killAll("shutdown");
    expect(await left).toBeNull();
    expect(await stored()).toEqual(waiting);

    const resumed = new ScriptedMind([says("The server stopped with Eidolon; I'll leave it.")]);
    const next = await BashJobs.open(task.dir);
    expect(await runTask(request(task, resumed, next))).toEqual({
      status: "succeeded",
      report: "The server stopped with Eidolon; I'll leave it.",
    });
    expect(userLines(resumed.requests[0]).at(-1)).toBe(
      "[Command 1 was stopped when Eidolon stopped; run it again if it's still needed.]",
    );
  });
});
