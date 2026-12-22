// Her calls in a chat's log that set a task going: start_task, and a message_task that took an
// ended one up again. The call's `started` result names the task, and its `final` is the outcome
// she reports. A task's card sits at the latest of its calls.
import type { ChatEvent, ParticipantId } from "@eidolon/chat";
import type { MessageTaskToolName, StartTaskFinal, StartTaskToolName } from "@/lib/api";

const START_TASK: StartTaskToolName = "start_task";
const MESSAGE_TASK: MessageTaskToolName = "message_task";
/** How her nudges about a task start, before her call's id: the bot's TASK_NUDGE_LEAD. */
const TASK_NUDGE_LEAD = `你用 ${START_TASK} 在电脑上做的事（调用 `;

export interface TaskCall {
  /** Her tool-call's seq: where the card sits. */
  readonly seq: number;
  readonly callId: string;
  readonly persona: ParticipantId;
  /** As her start_task put them; null where they aren't text. */
  readonly goal: string | null;
  readonly folder: string | null;
  /** Null until its `started` result is stored, and for a call that set nothing going. */
  readonly task: string | null;
  readonly final: { readonly seq: number; readonly result: StartTaskFinal } | null;
}

const ENDINGS: ReadonlySet<string> = new Set(["succeeded", "failed", "cancelled"]);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function finalOf(result: Readonly<Record<string, unknown>>): StartTaskFinal | null {
  const { status, report, files, moreFiles, spentUsd } = result;
  if (typeof status !== "string" || !ENDINGS.has(status)) return null;
  return {
    status: status as StartTaskFinal["status"],
    report: typeof report === "string" ? report : "",
    files: Array.isArray(files) ? files.filter((file) => typeof file === "string") : [],
    ...(typeof moreFiles === "number" && moreFiles > 0 ? { moreFiles } : {}),
    spentUsd: typeof spentUsd === "number" && Number.isFinite(spentUsd) ? spentUsd : 0,
  };
}

/** Each start_task and message_task call in the log, in its order. */
export function taskCalls(events: readonly ChatEvent[]): TaskCall[] {
  const calls: TaskCall[] = [];
  // A provider may use a call id again in a later turn: a result goes to the newest call with it.
  const latest = new Map<string, number>();
  for (const event of events) {
    if (event.type === "tool-call" && (event.name === START_TASK || event.name === MESSAGE_TASK)) {
      latest.set(`${event.persona}\n${event.callId}`, calls.length);
      calls.push({
        seq: event.seq,
        callId: event.callId,
        persona: event.persona,
        goal: text(event.arguments.goal),
        folder: text(event.arguments.folder),
        task: null,
        final: null,
      });
    } else if (event.type === "tool-result") {
      const at = latest.get(`${event.persona}\n${event.callId}`);
      const entry = at === undefined ? undefined : calls[at];
      if (at === undefined || entry === undefined) continue;
      if (event.stage === "started") {
        const task = text(event.result.task);
        // A message_task's arguments don't say what the task is: its start_task's do.
        const before = task === null ? undefined : latestCall(calls, task);
        const brief = before === undefined ? {} : { goal: before.goal, folder: before.folder };
        calls[at] = { ...entry, ...brief, task };
      } else if (event.stage === "final") {
        const result = finalOf(event.result);
        if (result !== null) calls[at] = { ...entry, final: { seq: event.seq, result } };
      }
    }
  }
  return calls;
}

/** The latest of `calls` that set task `task` going. */
export function latestCall(calls: readonly TaskCall[], task: string): TaskCall | undefined {
  return calls.findLast((call) => call.task === task);
}

/**
 * Her report on `call` is in the log, or none is coming: its final, then for a task that ended on
 * its own, a call's end naming it as told there, or her report turn's nudge and after it her line
 * with words, not on a call, her words before a tool call included, or her failed turn. A line of
 * hers that answers another isn't her report; one after the nudge is, even when the owner's line
 * cut her report turn short. Her report turn records the nudge before it can fail, so a failure
 * with none before it was another turn's.
 */
export function reportStored(events: readonly ChatEvent[], call: TaskCall): boolean {
  const { final } = call;
  if (final === null) return false;
  if (final.result.status === "cancelled") return true;
  const nudge = `${TASK_NUDGE_LEAD}${call.callId}）`;
  let asked = false;
  for (const event of events) {
    if (event.seq <= final.seq) continue;
    if (event.type === "call-ended") {
      if (event.told?.includes(call.callId)) return true;
    } else if (event.type === "context") {
      if (event.persona === call.persona && event.content.startsWith(nudge)) asked = true;
    } else if (event.type === "message") {
      const hers = event.speaker.kind === "persona" && event.speaker.id === call.persona;
      // A call opened on a seed without the nudge: her lines there, and after it, answer others.
      if (hers && event.modality === "call") asked = false;
      else if (asked && hers && event.text.trim() !== "") return true;
    } else if (event.type === "tool-call") {
      const hers = event.persona === call.persona && (event.said ?? "").trim() !== "";
      if (asked && hers) return true;
    } else if (event.type === "turn-failed" && event.persona === call.persona && asked) {
      return true;
    }
  }
  return false;
}
