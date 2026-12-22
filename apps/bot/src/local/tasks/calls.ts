// What a call bound to a chat takes of her tasks there. Its seed holds no tool events, so her calls
// that started a task, or took one up again, reach its log as drafts; the status block and her
// nudges the chat stored are stale by the call, and stay out of its views.
import type { ChatEvent, ChatEventDraft, ParticipantId, ViewMessage } from "@eidolon/chat";
import { isFollowUpContext } from "../chats/follow-up-tools.ts";
import { isModContext } from "../mods/turns.ts";
import { TASKS_BLOCK_PREFIX } from "./status.ts";
import { MESSAGE_TASK, START_TASK, TASK_NUDGE_LEAD, taskEndedNudge } from "./tool.ts";

/**
 * Whether a developer block is the status block or one of her task nudges; or her follow-ups' block
 * or nudges, as stale on a call, which offers no follow-up tool the block may name; or a mod's
 * block, which a group call or a realtime model's never asks for again, and a call of one asks for
 * at each reply.
 */
const isTaskContext = (content: string): boolean =>
  content.startsWith(TASKS_BLOCK_PREFIX) ||
  content.startsWith(TASK_NUDGE_LEAD) ||
  isFollowUpContext(content) ||
  isModContext(content);

/**
 * `seed` without the status block and her task nudges, her follow-ups' block and nudges, or the
 * mods' blocks: developer messages that start as they do.
 */
export function withoutTaskContext(seed: readonly ViewMessage[]): ViewMessage[] {
  return seed.filter(
    (message) => !(message.role === "developer" && isTaskContext(message.content)),
  );
}

/**
 * What takes each persona's stored status block and task nudges, her follow-ups' block and nudges,
 * and the mods' blocks, out of her view of `events`: a `context-removed` under `turn` for each
 * persona with any.
 * A group call opens on the chat's own events, and refreshes no block.
 */
export function staleTaskContext(events: readonly ChatEvent[], turn: string): ChatEventDraft[] {
  const stored = new Map<ParticipantId, Set<number>>();
  for (const event of events) {
    if (event.type === "context" && event.role === "developer" && isTaskContext(event.content)) {
      stored.set(event.persona, (stored.get(event.persona) ?? new Set()).add(event.seq));
    } else if (event.type === "context-removed") {
      for (const seq of event.seqs) stored.get(event.persona)?.delete(seq);
    }
  }
  return [...stored].flatMap(([persona, seqs]) =>
    seqs.size === 0 ? [] : [{ type: "context-removed", persona, turn, seqs: [...seqs] }],
  );
}

function draftOf(event: ChatEvent): ChatEventDraft {
  // Her words before a call are a line of hers in the call's seed already.
  const { seq: _, at: __, sig: ___, said: ____, ...draft } = event as ChatEvent & { said?: string };
  return draft as ChatEventDraft;
}

/** Takes `event` into `starts`: her calls to tasks by id, each with its started result once stored. */
function note(starts: Map<string, ChatEvent[]>, event: ChatEvent, persona: ParticipantId): void {
  if (event.type === "tool-call" && event.persona === persona) {
    // A provider may use a call id again: a result goes to the newest call with it.
    if (event.name === START_TASK || event.name === MESSAGE_TASK) starts.set(event.callId, [event]);
    else starts.delete(event.callId);
  } else if (
    event.type === "tool-result" &&
    event.persona === persona &&
    event.stage === "started"
  ) {
    starts.get(event.callId)?.push(event);
  }
}

/**
 * Her call `callId`, which started a task or took one up again, and its started result, once
 * stored, as drafts for a call's log that lacks them; none when the chat holds no such call of hers.
 */
export function herStart(
  events: readonly ChatEvent[],
  persona: ParticipantId,
  callId: string,
): ChatEventDraft[] {
  const starts = new Map<string, ChatEvent[]>();
  for (const event of events) note(starts, event, persona);
  return (starts.get(callId) ?? []).map(draftOf);
}

/** A task's end she hasn't told, as a call takes it. */
export interface UntoldEnd {
  /** The id of her call that started the task, or took it up again last, which her nudge names. */
  readonly callId: string;
  /** Her tool-call, its started result once stored, then the final: for a call's log. */
  readonly drafts: readonly ChatEventDraft[];
}

/**
 * The ends of persona `persona`'s tasks she hasn't told, oldest first: each final of a call of hers
 * to a task that isn't cancelled, until a call's call-ended names it among those she told there,
 * or a line of hers with words comes after it, not on a call. Her words before a tool call are such
 * a line, which her next line joins when no other line, call or nudge comes first: the two tell
 * once. A line that answers her report turn's nudge on one of them, the latest task nudge of hers
 * since her last line, tells only that one: her turn records its providers' blocks after the nudge.
 */
export function untoldEnds(events: readonly ChatEvent[], persona: ParticipantId): UntoldEnd[] {
  const starts = new Map<string, ChatEvent[]>();
  let untold: UntoldEnd[] = [];
  let nudge: string | null = null;
  /** Her words before a call have told: her next line joins them, and tells nothing more. */
  let saying = false;
  const tell = (): void => {
    const answered = untold.find(({ callId }) => taskEndedNudge(callId) === nudge);
    untold = answered === undefined ? [] : untold.filter((end) => end !== answered);
    nudge = null;
  };
  for (const event of events) {
    note(starts, event, persona);
    if (event.type === "call-ended") {
      const told = event.told ?? [];
      untold = untold.filter(({ callId }) => !told.includes(callId));
    } else if (event.type === "call-started") {
      saying = false;
    } else if (
      event.type === "context" &&
      event.persona === persona &&
      event.content.startsWith(TASK_NUDGE_LEAD)
    ) {
      saying = false;
      nudge = event.content;
    } else if (event.type === "tool-call") {
      if (event.persona === persona && (event.said ?? "").trim() !== "") {
        if (!saying) tell();
        saying = true;
      }
    } else if (event.type === "message") {
      const hers = event.speaker.kind === "persona" && event.speaker.id === persona;
      if (!hers) {
        saying = false;
      } else if (event.text.trim() !== "") {
        if (event.modality === "call" || saying) nudge = null;
        else tell();
        saying = false;
      }
    } else if (
      event.type === "tool-result" &&
      event.persona === persona &&
      event.stage === "final" &&
      event.result.status !== "cancelled"
    ) {
      const start = starts.get(event.callId);
      if (start !== undefined) {
        untold.push({ callId: event.callId, drafts: [...start, event].map(draftOf) });
      }
    }
  }
  return untold;
}
