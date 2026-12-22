// What a task's state means for the pages: whether it waits on the owner and for what, which one
// the waiting bar asks about, the steps its card opens, the Tasks list's order, and how often a
// page asks again.
import type { ChatDisplay } from "@eidolon/chat";
import type { TaskPending, TaskSnapshot, TaskStatus } from "@/lib/api";

const ENDED: ReadonlySet<TaskStatus> = new Set(["succeeded", "failed", "cancelled"]);
const WAITING: ReadonlySet<TaskStatus> = new Set(["waiting", "interrupted"]);

/** It has ended, and runs again only when she writes to it. */
export function ended(status: TaskStatus): boolean {
  return ENDED.has(status);
}

/**
 * It goes on only once the owner answers it or presses Continue. An interrupted one resumes on
 * its own only when the server starts with Assistant Mode ready.
 */
export function waitsOnOwner(task: Pick<TaskSnapshot, "status">): boolean {
  return WAITING.has(task.status);
}

/** What it asks the owner; null while it asks nothing. */
export function questionOf(task: Pick<TaskSnapshot, "status" | "pending">): TaskPending | null {
  return task.status === "waiting" ? (task.pending ?? null) : null;
}

type Created = Pick<TaskSnapshot, "createdAt">;
const newestFirst = (a: Created, b: Created) => b.createdAt - a.createdAt;

/** The live tasks, then the ended ones, each newest first. */
export function listOrder(tasks: readonly TaskSnapshot[]): TaskSnapshot[] {
  const live = tasks.filter((task) => !ended(task.status)).sort(newestFirst);
  return [...live, ...tasks.filter((task) => ended(task.status)).sort(newestFirst)];
}

export function waitingCount(tasks: readonly Pick<TaskSnapshot, "status">[]): number {
  return tasks.filter(waitsOnOwner).length;
}

/** The task the waiting bar asks about, the oldest of those waiting, and how many more wait. */
export function barChoice(
  tasks: readonly TaskSnapshot[],
): { readonly task: TaskSnapshot; readonly others: number } | null {
  const waiting = tasks.filter(waitsOnOwner).sort((a, b) => a.createdAt - b.createdAt);
  const [first] = waiting;
  return first === undefined ? null : { task: first, others: waiting.length - 1 };
}

/** How often a page asks for its tasks again while one runs, and while one waits on the owner. */
export const RUNNING_POLL_MS = 2000;
export const WAITING_POLL_MS = 5000;

/** A tasks query's refetch interval; `idle` while none is live. */
export function tasksPoll(
  tasks: readonly Pick<TaskSnapshot, "status">[] | undefined,
  idle: number | false,
): number | false {
  if (tasks === undefined) return false;
  if (tasks.some((task) => task.status === "running")) return RUNNING_POLL_MS;
  return tasks.some((task) => !ended(task.status)) ? WAITING_POLL_MS : idle;
}

/**
 * Whether task `id`'s card follows its transcript, given the chat's tasks: while its steps are open,
 * and for the newest running task, whose latest step it shows. A follow holds one of the six
 * connections the browser keeps to the server for as long as its task runs.
 */
export function followsSteps(
  id: string,
  tasks: readonly Pick<TaskSnapshot, "id" | "status" | "createdAt">[],
  open: boolean,
): boolean {
  if (open) return true;
  const [newest] = tasks.filter((task) => task.status === "running").sort(newestFirst);
  return newest?.id === id;
}

/**
 * Whether a card shows its task's steps: as the owner last chose under this display, else in verbose
 * while its task is the newest running one, or while it keeps the steps it showed live.
 */
export function stepsShown({
  display,
  chosen,
  newest,
  shownLive,
}: {
  readonly display: ChatDisplay | null;
  /** The owner's own Show Steps or Hide Steps under this display; null for none. */
  readonly chosen: boolean | null;
  /** Its task is the newest running one, as followsSteps decides with its steps closed. */
  readonly newest: boolean;
  /** As keepsLiveSteps says. */
  readonly shownLive: boolean;
}): boolean {
  if (chosen !== null) return chosen;
  return display === "verbose" && (newest || shownLive);
}

/**
 * Whether a card in verbose keeps the steps it showed live, given whether it did until now: from
 * while its task is the newest running one, through its questions and its end, until another running
 * task is the newest or the display leaves verbose. A card read afresh shows none, so a page never
 * reads every ended task's transcript at once.
 */
export function keepsLiveSteps(
  before: boolean,
  {
    display,
    newest,
    running,
  }: { readonly display: ChatDisplay | null; readonly newest: boolean; readonly running: boolean },
): boolean {
  if (display !== "verbose") return false;
  return running ? newest : before;
}

/** The tasks a /stop offers to stop: those that haven't ended, newest first. */
export function stopChoice<T extends Pick<TaskSnapshot, "status" | "createdAt">>(
  tasks: readonly T[],
): T[] {
  return tasks.filter((task) => !ended(task.status)).sort(newestFirst);
}

/** The tasks of `tasks` that were live in `before`, the statuses last seen, and have ended. */
export function endedSince(
  before: ReadonlyMap<string, TaskStatus>,
  tasks: readonly Pick<TaskSnapshot, "id" | "status">[],
): string[] {
  return tasks
    .filter((task) => {
      const was = before.get(task.id);
      return was !== undefined && !ended(was) && ended(task.status);
    })
    .map((task) => task.id);
}

/**
 * The spend it asks at next, as the engine works it out: the next multiple of its step; null when
 * it never asks.
 */
export function nextPauseAt(spentUsd: number, spendPauseUsd: number): number | null {
  if (spendPauseUsd <= 0) return null;
  return (Math.floor(spentUsd / spendPauseUsd) + 1) * spendPauseUsd;
}

/** `path` from inside `folder`, else as it is. */
export function pathIn(folder: string, path: string): string {
  const base = folder.replace(/[/\\]+$/, "");
  const rest = path.slice(base.length);
  return path.startsWith(base) && /^[/\\]./.test(rest) ? rest.slice(1) : path;
}
