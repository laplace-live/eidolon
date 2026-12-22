// A task's files, in `<data home>/tasks/<id>/`: task.json, the snapshot its lists read, and
// transcript.jsonl, every step of its run, which it resumes from. Folders 0700, files 0600.
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { dataHome, isPlainObject, newId, type TaskKind } from "@eidolon/config";
import type { TaskBrief, TaskEntry, TaskEntryDraft, TaskOutcome, TaskStore } from "@eidolon/engine";
import type { McpFailure } from "./mcp/session.ts";
import type { McpArgument, McpLeftOut } from "./mcp/tools.ts";
import { REVIEW_REASONS, type ReviewReason } from "./review.ts";
import type { BackgroundCommand } from "./tools/jobs.ts";
import { TODO_STATUSES, type TodoItem } from "./tools/todo.ts";

const TRANSCRIPT = "transcript.jsonl";
const SNAPSHOT = "task.json";
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function tasksDir(home: string = dataHome()): string {
  return join(home, "tasks");
}

/** Time-ordered, so a listing sorted by id is sorted by creation. */
export function newTaskId(): string {
  return newId();
}

/** An id newTaskId makes, so naming a task never names a folder outside the tasks folder. */
export function isTaskId(text: string): boolean {
  return TASK_ID.test(text);
}

/** The lock a task's run holds, in the app and in laplace-task alike. */
export function taskLockKey(id: string): string {
  return `task:${id}`;
}

export function transcriptPath(dir: string): string {
  return join(dir, TRANSCRIPT);
}

/** `waiting` is for the owner's answer, inside a run that goes on with it. */
export const TASK_STATUSES = [
  "running",
  "waiting",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** It ended: nothing runs it again but a message to it. */
export function isEnded(status: TaskStatus): status is "succeeded" | "failed" | "cancelled" {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

/** It runs, or waits to. */
export function isLive(status: TaskStatus): boolean {
  return !isEnded(status);
}

/** The kinds of task with an account and model of their own; she may also call one `other`. */
export const TASK_PROFILES = ["quick", "coding", "research"] as const satisfies readonly TaskKind[];

export type TaskProfile = (typeof TASK_PROFILES)[number];

/** What a task wants the owner's OK for, as they are shown it. */
export type TaskAction =
  | {
      readonly kind: "command";
      /** As it would run: trimmed, and otherwise as the worker wrote it. */
      readonly command: string;
      /** The shell it would run in: absent for bash. */
      readonly shell?: "powershell";
    }
  | {
      readonly kind: "script";
      /** scriptHead's: the whole code is the call's, in the transcript. */
      readonly head: string;
      readonly chars: number;
      readonly lines: number;
    }
  | {
      readonly kind: "write";
      /** Where it would write, as it lies on disk. */
      readonly path: string;
      /** The folder an Allow opens for the rest of the task; the path alone when absent. */
      readonly folder?: string;
    }
  | {
      readonly kind: "mcp";
      /** The server, as mcp.json names it. */
      readonly server: string;
      /** The tool, as the server lists it. */
      readonly tool: string;
      /** Every argument the call sends, the shortest first, each with its size. */
      readonly args: readonly McpArgument[];
      /** What the server claims of the tool, which never decides anything. */
      readonly hint?: "read-only" | "destructive";
    }
  /** A page at a URL the worker put together itself. */
  | { readonly kind: "fetch"; readonly url: string };

/**
 * What a task waits on the owner for, asked at `at` and known by `id`: an answer names the one it
 * saw.
 */
export type TaskPending =
  | {
      readonly kind: "approval";
      readonly id: string;
      readonly at: number;
      /** The worker's call that would take the action. */
      readonly call: string;
      readonly action: TaskAction;
      /** Approve for Me asked rather than let it through: the risk it named, or `failed`. */
      readonly review?: ReviewReason;
    }
  /** Whether to go on, now that it has spent this much. */
  | {
      readonly kind: "spend";
      readonly id: string;
      readonly at: number;
      readonly spentUsd: number;
    };

/** Something the owner refused a task: the same again is refused without asking. */
export interface TaskRefusal {
  /** actionKey's. */
  readonly key: string;
  /** What it was, in a line. */
  readonly line: string;
}

/** What a task's MCP servers couldn't give it, as its card tells of them. */
export interface TaskMcp {
  /** The servers it works without, or mcp.json itself, and why. */
  readonly failed?: readonly McpFailure[];
  /** How many of a server's tools the limits left out of it. */
  readonly left?: readonly McpLeftOut[];
}

/** The latest tool call a task's run started: its tool, and the head of its arguments. */
export interface TaskStep {
  readonly tool: string;
  readonly head: string;
}

/** Whose task it is: the chat, the persona in it, and her call that started it or took it up again last. */
export interface TaskChat {
  readonly id: string;
  readonly persona: string;
  readonly call: string;
}

export interface TaskSnapshot {
  readonly v: 1;
  readonly id: string;
  readonly createdAt: number;
  readonly status: TaskStatus;
  /** The app's tasks have one; one without it is laplace-task's, which the app never touches. */
  readonly chat?: TaskChat;
  readonly brief: TaskBrief;
  readonly model: { readonly account: string; readonly model: string };
  /** The places outside its folder it may write. */
  readonly grants: readonly string[];
  readonly spendPauseUsd: number;
  readonly spentUsd: number;
  readonly files: { readonly read: readonly string[]; readonly written: readonly string[] };
  readonly endedAt?: number;
  readonly outcome?: TaskOutcome;
  /** While `waiting`. */
  readonly pending?: TaskPending;
  /** The latest list its todo tool wrote. */
  readonly todo?: readonly TodoItem[];
  readonly step?: TaskStep;
  /** Lines for its run, kept here until the run takes them. */
  readonly inbox?: readonly string[];
  /** The kind of task she said it is, whose account and model it runs on; absent for any other. */
  readonly profile?: TaskProfile;
  /** The owner's skills she named for it, whose SKILL.md each run's prompt carries whole. */
  readonly skills?: readonly string[];
  /**
   * What was said in the chat before it started, then before each message to it: a line for each
   * message, `Owner: ` or `Assistant: ` first. The worker reads the first, and Approve for Me goes
   * by the owner's lines in them all.
   */
  readonly asked?: readonly string[];
  /** The owner let it do anything for the rest of it. */
  readonly full?: true;
  readonly refused?: readonly TaskRefusal[];
  /** Sites the owner let it put URLs together for. */
  readonly sites?: readonly string[];
  /** What it had spent when the owner last let it go on past a spend question. */
  readonly spendOkUsd?: number;
  /** Some of what it spent couldn't be counted: why. */
  readonly unpriced?: string;
  /** Its commands running in the background. */
  readonly background?: readonly BackgroundCommand[];
  /**
   * It may have read outside content, which may have misled it: a page, a web search's results, an MCP
   * server's answer, or what a command or a script printed.
   */
  readonly external?: true;
  /** Absent while it has nothing to say. */
  readonly mcp?: TaskMcp;
  /** An earlier version left it waiting on the owner: it goes on only when they continue it. */
  readonly held?: true;
  /** Its `final` is stored in its chat; until then the app's next start reports it again. */
  readonly reported?: true;
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => Number.isFinite(value);
const isStrings = (value: unknown): boolean => Array.isArray(value) && value.every(isString);
const isTrue = (value: unknown): boolean => value === true;
const isOptional = (check: (value: unknown) => boolean, value: unknown): boolean =>
  value === undefined || check(value);
const isOneOf = (list: readonly string[], value: unknown): boolean =>
  isString(value) && list.includes(value);
const isListOf =
  (check: (item: Record<string, unknown>) => boolean) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.every((item) => isPlainObject(item) && check(item));

const isArguments = isListOf(
  (arg) => [arg.name, arg.head].every(isString) && [arg.chars, arg.lines].every(isNumber),
);

function isAction(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  switch (value.kind) {
    case "command":
      return isString(value.command);
    case "script":
      return isString(value.head) && [value.chars, value.lines].every(isNumber);
    case "write":
      return isString(value.path) && isOptional(isString, value.folder);
    case "mcp":
      return [value.server, value.tool].every(isString) && isArguments(value.args);
    case "fetch":
      return isString(value.url);
    default:
      return false;
  }
}

function isPending(value: unknown): boolean {
  if (!isPlainObject(value) || !isString(value.id) || !isNumber(value.at)) return false;
  if (value.kind === "spend") return isNumber(value.spentUsd);
  return (
    value.kind === "approval" &&
    isString(value.call) &&
    isAction(value.action) &&
    isOptional((review) => isOneOf(REVIEW_REASONS, review), value.review)
  );
}

function isOutcome(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (value.status === "succeeded") return isString(value.report);
  return value.status === "failed" ? isString(value.error) : value.status === "cancelled";
}

/** Whether each field of a snapshot is one: a file's others are dropped as it is read. */
const FIELDS: {
  readonly [Field in keyof Required<TaskSnapshot>]: (value: unknown) => boolean;
} = {
  v: (value) => value === 1,
  id: isString,
  createdAt: isNumber,
  status: (value) => isOneOf(TASK_STATUSES, value),
  chat: (value) => isPlainObject(value) && [value.id, value.persona, value.call].every(isString),
  brief: (value) =>
    isPlainObject(value) &&
    [value.goal, value.folder].every(isString) &&
    [value.deliverable, value.check].every((line) => isOptional(isString, line)),
  model: (value) => isPlainObject(value) && [value.account, value.model].every(isString),
  grants: isStrings,
  spendPauseUsd: isNumber,
  spentUsd: isNumber,
  files: (value) => isPlainObject(value) && [value.read, value.written].every(isStrings),
  endedAt: isNumber,
  outcome: isOutcome,
  pending: isPending,
  todo: isListOf((item) => isString(item.text) && isOneOf(TODO_STATUSES, item.status)),
  step: (value) => isPlainObject(value) && [value.tool, value.head].every(isString),
  inbox: isStrings,
  profile: (value) => isOneOf(TASK_PROFILES, value),
  skills: isStrings,
  asked: isStrings,
  full: isTrue,
  refused: isListOf(({ key, line }) => [key, line].every(isString)),
  sites: isStrings,
  spendOkUsd: isNumber,
  unpriced: isString,
  background: isListOf(
    ({ id, command, startedAt, endsAt }) =>
      isString(command) && [id, startedAt, endsAt].every(isNumber),
  ),
  external: isTrue,
  mcp: (value) =>
    isPlainObject(value) &&
    isOptional(
      isListOf(({ server, error }) => isString(error) && isOptional(isString, server)),
      value.failed,
    ) &&
    isOptional(
      isListOf(({ server, count }) => isString(server) && isNumber(count)),
      value.left,
    ),
  held: isTrue,
  reported: isTrue,
};

/** The fields every task.json has had. */
const NEEDED = [
  "v",
  "id",
  "createdAt",
  "status",
  "brief",
  "model",
  "grants",
  "spendPauseUsd",
  "spentUsd",
  "files",
] as const satisfies readonly (keyof TaskSnapshot)[];

/**
 * `value`, a task.json, with what earlier versions wrote put as this one does: a task stopped at a
 * question was `paused`, or `awaiting-approval` before it began; a grant said its access, as reads
 * needed one too; and the inbox had two lists.
 */
function modern(value: Record<string, unknown>): Record<string, unknown> {
  const { status, grants, inbox } = value;
  const held = status === "awaiting-approval" || status === "paused";
  return {
    ...value,
    ...(held ? { status: "interrupted", held: true } : {}),
    ...(Array.isArray(grants)
      ? {
          grants: grants.flatMap((grant) =>
            isPlainObject(grant) ? (grant.access === "read-write" ? [grant.path] : []) : [grant],
          ),
        }
      : {}),
    ...(isPlainObject(inbox)
      ? { inbox: [inbox.steer, inbox.followUp].filter(Array.isArray).flat() }
      : {}),
  };
}

/** `value` as a snapshot, without the fields it doesn't know; null when it isn't one. */
function snapshotOf(value: unknown): TaskSnapshot | null {
  if (!isPlainObject(value)) return null;
  const read = modern(value);
  if (!NEEDED.every((field) => FIELDS[field](read[field]))) return null;
  const kept = Object.entries(FIELDS)
    .filter(([field, check]) => read[field] !== undefined && check(read[field]))
    .map(([field]) => [field, read[field]]);
  return Object.fromEntries(kept) as TaskSnapshot;
}

/** The task's task.json; null when it has none. Throws when the file isn't a version 1 snapshot. */
export async function readSnapshot(dir: string): Promise<TaskSnapshot | null> {
  const path = join(dir, SNAPSHOT);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not JSON`);
  }
  const snapshot = snapshotOf(value);
  if (snapshot === null) throw new Error(`${path} is not a version 1 task snapshot`);
  return snapshot;
}

/** Replaces the file at `path` whole with `text`, as `mode`: a reader sees the old or the new. */
export async function replaceFile(path: string, text: string, mode = 0o600): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const handle = await open(temp, "wx", mode);
    try {
      await handle.writeFile(text);
      await handle.datasync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Replaces the file at `path` whole with `value` as JSON, 0600: a reader sees the old or the new. */
export async function replaceJsonFile(path: string, value: unknown): Promise<void> {
  await replaceFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Replaces the task's task.json whole: a reader sees the old snapshot or the new one. */
export async function writeSnapshot(dir: string, snapshot: TaskSnapshot): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await replaceJsonFile(join(dir, SNAPSHOT), snapshot);
}

/** The transcript as last read or written: its length, that of its whole lines, its last seq. */
interface Known {
  readonly fileSize: number;
  readonly size: number;
  readonly lastSeq: number;
}

/**
 * The entries in `bytes`, without a torn last line: one with no newline after it, or whose JSON
 * doesn't parse, as a crash mid-append leaves. A broken line before it is an error.
 */
function parseTranscript(bytes: Buffer, path: string): { entries: TaskEntry[]; size: number } {
  let size = bytes.lastIndexOf(0x0a) + 1;
  const lines = bytes.subarray(0, size).toString("utf8").split("\n");
  lines.pop();
  const entries: TaskEntry[] = [];
  for (const [i, line] of lines.entries()) {
    try {
      entries.push(JSON.parse(line) as TaskEntry);
    } catch {
      if (i < lines.length - 1) throw new Error(`${path}: line ${i + 1} is not JSON`);
      size -= Buffer.byteLength(line) + 1;
    }
  }
  return { entries, size };
}

/**
 * The transcript in `dir`, created with its first entry. One store writes a task: its calls run
 * one at a time, so entries stored together get their seqs in the order they were appended.
 */
export function openTaskStore(dir: string): TaskStore {
  const path = transcriptPath(dir);
  let known: Known | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function serial<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  }

  async function read(): Promise<{ entries: TaskEntry[]; known: Known }> {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (!isMissing(error)) throw error;
      bytes = Buffer.alloc(0);
    }
    const { entries, size } = parseTranscript(bytes, path);
    known = { fileSize: bytes.length, size, lastSeq: entries.at(-1)?.seq ?? 0 };
    return { entries, known };
  }

  return {
    entries: () => serial(async () => (await read()).entries),
    append: (draft: TaskEntryDraft) =>
      serial(async () => {
        const before = known ?? (await read()).known;
        const entry: TaskEntry = { seq: before.lastSeq + 1, at: Date.now(), ...draft };
        const line = `${JSON.stringify(entry)}\n`;
        // Unknown until read again: a failed write may have left part of the line.
        known = null;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const handle = await open(path, "a", 0o600);
        try {
          if (before.fileSize > before.size) await handle.truncate(before.size);
          await handle.appendFile(line);
          await handle.datasync();
        } finally {
          await handle.close();
        }
        const size = before.size + Buffer.byteLength(line);
        known = { size, fileSize: size, lastSeq: entry.seq };
        return entry;
      }),
  };
}
