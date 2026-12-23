// What the task manager's tests share: managers on a scripted mind and temporary folders, with no
// network, and readers for what a task leaves on disk.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  newTaskId,
  openTaskStore,
  REVIEW_SYSTEM,
  readSnapshot,
  type TaskChat,
  type TaskPending,
  type TaskSnapshot,
  type TaskStatus,
  tasksDir,
  writeSnapshot,
} from "@eidolon/assistant";
import { type AssistantSettings, dataHome } from "@eidolon/config";
import type {
  createMind,
  MindChunk,
  MindRequest,
  TaskEntry,
  TaskEntryDraft,
} from "@eidolon/engine";
import { reportUsage, type UsageRecord } from "@eidolon/providers";
import { afterAll, afterEach, beforeAll, beforeEach, onTestFinished, vi } from "vitest";
import { call, calls, says, userLines } from "../../../../packages/engine/test/task-fakes.ts";
import {
  TaskManager,
  type TaskManagerOptions,
  TaskRefused,
} from "../../src/local/tasks/manager.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";

export { call, calls, says, userLines };

export type Turn =
  | readonly MindChunk[]
  | Error
  | ((request: MindRequest) => AsyncIterable<MindChunk>);

/** The bash call `id` running `command`. */
export function bash(id: string, command: string) {
  return call(id, "bash", { command });
}

/** A reply that waits for `open`, and fails as a request does once its signal aborts. */
export function held(open: Promise<void>, then: readonly MindChunk[] = says("Done.")): Turn {
  return async function* (request) {
    await new Promise<void>((resolve, reject) => {
      if (request.signal.aborted) return reject(request.signal.reason);
      request.signal.addEventListener("abort", () => reject(request.signal.reason), {
        once: true,
      });
      void open.then(resolve);
    });
    yield* then;
  };
}

export const ALLOW = '{"verdict":"allow"}';
export const asksOver = (risk: string) => `{"verdict":"ask","risk":"${risk}"}`;

/**
 * createMind for every task: each request answered from its task's script, found by the goal in
 * the worker's prompt, and billed `cost` as the assistant, through the mind's tap as a real one is.
 * Approve for Me's reviews are answered by `review` instead.
 */
export class Minds {
  /** Each request of a task's, but its reviews: whose, and the model that answered it. */
  readonly requests: {
    readonly goal: string;
    readonly model: string | undefined;
    readonly request: MindRequest;
  }[] = [];
  readonly records: UsageRecord[] = [];
  /** Each review's prompt. */
  readonly reviewed: string[] = [];
  /** A review's reply to its prompt, or the turn that answers it. Default: an allow. */
  review: (prompt: string) => string | Turn = () => ALLOW;
  /** Each request's cost: null for a model with no price. */
  cost: number | null = 0;
  readonly #scripts = new Map<string, readonly Turn[]>();
  readonly #served = new Map<string, number>();

  script(goal: string, turns: readonly Turn[]): void {
    this.#scripts.set(goal, turns);
  }

  for(goal: string): MindRequest[] {
    return this.requests.filter((each) => each.goal === goal).map((each) => each.request);
  }

  readonly createMind: typeof createMind = (_role, options = {}) => {
    const minds = this;
    const next = (request: MindRequest): Turn => {
      if (request.system === REVIEW_SYSTEM) {
        const prompt = userLines(request).join("\n");
        minds.reviewed.push(prompt);
        const answer = minds.review(prompt);
        return typeof answer === "string" ? says(answer) : answer;
      }
      const goal = /^Goal: (.*)$/m.exec(request.system)?.[1] ?? "";
      minds.requests.push({ goal, model: options.model, request });
      const at = minds.#served.get(goal) ?? 0;
      minds.#served.set(goal, at + 1);
      return minds.#scripts.get(goal)?.[at] ?? says("Done.");
    };
    return {
      async *stream(request: MindRequest): AsyncGenerator<MindChunk> {
        const turn = next(request);
        reportUsage(
          {
            role: "assistant",
            provider: "openrouter",
            model: options.model ?? "test/model",
            units: { inputTokens: 900, outputTokens: 10 },
            costUsd: minds.cost ?? undefined,
          },
          (record) => {
            minds.records.push(record);
            options.tap?.(record);
          },
        );
        if (turn instanceof Error) throw turn;
        if (typeof turn === "function") yield* turn(request);
        else yield* turn;
      },
    };
  };
}

export const ORIGIN: TaskChat = { id: "chat-1", persona: "milky-green", call: "call-1" };
export const ELSEWHERE: TaskChat = { id: "chat-2", persona: "milky-green", call: "call-9" };

/** What each test starts from, made anew before it. */
export interface TaskBench {
  /** A folder of the test's own, no temporary folder a task may write in unasked. */
  work: string;
  /** The manager's now. */
  clock: number;
  settings: AssistantSettings;
  /** Why no mind can be made. */
  problem: string | null;
  /** The ended tasks reported to their chats. */
  reports: TaskSnapshot[];
  /** What a report throws. */
  reportError: Error | null;
  minds: Minds;
  logs: CapturedLogs;
  manager(overrides?: Partial<TaskManagerOptions>): TaskManager;
  /** A manager, booted. */
  booted(overrides?: Partial<TaskManagerOptions>): Promise<TaskManager>;
  /** A task as a manager left it on disk, its transcript holding `entries` after its brief. */
  seed(changes: Partial<TaskSnapshot>, entries?: readonly TaskEntryDraft[]): Promise<TaskSnapshot>;
}

/**
 * The bench a test file works on, at `permissions` unless a test sets another. It restores the
 * environment a test stubbed too.
 */
export function taskBench(permissions: AssistantSettings["permissions"]): TaskBench {
  const managers: TaskManager[] = [];
  const realFetch = globalThis.fetch;
  const fresh = () => ({
    work: "",
    clock: 1_700_000_000_000,
    settings: {
      enabled: true,
      folders: [],
      bash: true,
      spendPauseUsd: 1,
      contextTokens: 128_000,
      permissions,
    } as AssistantSettings,
    problem: null as string | null,
    reports: [] as TaskSnapshot[],
    reportError: null as Error | null,
    minds: new Minds(),
  });

  const bench: TaskBench = {
    ...fresh(),
    logs: null as unknown as CapturedLogs,
    manager(overrides = {}) {
      const made = new TaskManager({
        dataHome: dataHome(),
        builtinSkills: join(dataHome(), "builtin-skills"),
        settings: () => bench.settings,
        problem: () => bench.problem,
        createMind: bench.minds.createMind,
        now: () => bench.clock,
        report: async (snapshot) => {
          bench.reports.push(snapshot);
          if (bench.reportError !== null) throw bench.reportError;
        },
        // The test's folders lie in the temporary folder.
        temp: [],
        ...overrides,
      });
      managers.push(made);
      return made;
    },
    async booted(overrides) {
      const tasks = bench.manager(overrides);
      await tasks.boot();
      return tasks;
    },
    async seed(changes, entries = []) {
      const id = newTaskId();
      const dir = join(tasksDir(), id);
      const brief = changes.brief ?? { goal: "Seeded", folder: join(bench.work, "seeded") };
      const store = openTaskStore(dir);
      await store.append({ type: "brief", brief });
      for (const entry of entries) await store.append(entry);
      const snapshot = {
        v: 1,
        id,
        createdAt: bench.clock,
        status: "interrupted",
        chat: ORIGIN,
        brief,
        model: { account: "openrouter", model: "test/model" },
        grants: [],
        spendPauseUsd: 1,
        spentUsd: 0,
        files: { read: [], written: [] },
        ...changes,
      } as TaskSnapshot;
      await writeSnapshot(dir, snapshot);
      return snapshot;
    },
  };

  beforeAll(() => {
    // web_fetch looks fetch up at each call: a call that gets this far fails without leaving here.
    globalThis.fetch = (async (input: unknown) => {
      throw new Error(`unexpected network call in a test: ${String(input)}`);
    }) as unknown as typeof globalThis.fetch;
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  beforeEach(() => {
    Object.assign(bench, fresh(), {
      work: realpathSync(mkdtempSync(join(tmpdir(), "eidolon-tasks-"))),
      logs: captureLogs(),
    });
    // What the assistant role names; the tasks' minds are scripted.
    vi.stubEnv("ASSISTANT_PROVIDER", "openrouter");
    vi.stubEnv("ASSISTANT_MODEL", "test/model");
  });

  afterEach(async () => {
    for (const tasks of managers.splice(0)) await tasks.stop();
    bench.logs.restore();
    vi.unstubAllEnvs();
    rmSync(bench.work, { recursive: true, force: true });
    rmSync(tasksDir(), { recursive: true, force: true });
    rmSync(join(dataHome(), "locks"), { recursive: true, force: true });
  });

  return bench;
}

/**
 * Runs `cut` on every setTimeout's delay, for a wait of the source's no option sets: until the test
 * ends and its managers have stopped, or the spy it returns is restored.
 */
export function cutWaits(cut: (ms: number) => number) {
  const real = globalThis.setTimeout;
  const cutting = (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
    real(run, cut(ms), ...args);
  const spy = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(cutting as unknown as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
  return spy;
}

/** Polls `check` until it holds, failing after `ms`. */
export async function until(check: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await delay(5);
  }
}

/** The task's snapshot once its status is one of `statuses`. */
export async function reach(
  tasks: TaskManager,
  id: string,
  ...statuses: TaskStatus[]
): Promise<TaskSnapshot> {
  let snapshot = await tasks.get(id);
  await until(async () => {
    snapshot = await tasks.get(id);
    return statuses.includes(snapshot.status);
  });
  return snapshot;
}

/** What the task asks the owner, once it is another question than `last`. */
export async function asked(
  tasks: TaskManager,
  id: string,
  last?: TaskPending,
): Promise<TaskPending> {
  let pending: TaskPending | undefined;
  await until(async () => {
    pending = (await tasks.get(id)).pending;
    return pending !== undefined && pending.id !== last?.id;
  });
  return pending as TaskPending;
}

export function onDisk(id: string): Promise<TaskSnapshot | null> {
  return readSnapshot(join(tasksDir(), id));
}

export function transcript(id: string): TaskEntry[] {
  const path = join(tasksDir(), id, "transcript.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as TaskEntry);
}

export function types(id: string): string[] {
  return transcript(id).map((entry) => entry.type);
}

/** Each tool result the task stored, as [call id, content]. */
export function results(id: string): [string, string][] {
  return transcript(id).flatMap((entry) =>
    entry.type === "tool-result" ? [[entry.callId, entry.content] as [string, string]] : [],
  );
}

/** The calls the task started, by id. */
export function ran(id: string): string[] {
  return transcript(id).flatMap((entry) => (entry.type === "tool-start" ? [entry.callId] : []));
}

export function toolNames(request: MindRequest | undefined): string[] {
  return (request?.tools ?? []).map((tool) => tool.name);
}

export async function refused(work: Promise<unknown>): Promise<TaskRefused> {
  try {
    await work;
  } catch (error) {
    if (error instanceof TaskRefused) return error;
    throw error;
  }
  throw new Error("expected the manager to refuse");
}

export function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}
