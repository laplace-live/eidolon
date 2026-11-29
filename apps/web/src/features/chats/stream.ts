// What a chat shows beyond its stored log: the reply streaming in, the tool she is running, the
// viewer's line until it is stored, and whether a reply is still under way between its turns. The
// log itself lives in the query cache, which `mergeEvents` extends as `events` lines arrive.
//
// A send stops the reply running, once a persona already writing has finished her message, and that
// reply's last lines come on its own stream, which can arrive after the new reply started. Message
// events carry no turn, so a stored line is matched to what waits for it by seq: whatever answers a
// turn or a send is stored after it began.
import {
  type Attachment,
  type ChatEvent,
  type ChatStreamLine,
  type ParticipantId,
  sentFiles,
} from "@eidolon/chat";
import { trimTrailingPartialCue } from "@laplace.live/eidolon-sdk";
import type { Directions } from "@/features/call/transcript";
import type { ChatContents } from "@/lib/chats";
import { herRuns } from "./items";

export interface LiveTurn {
  readonly id: string;
  readonly persona: ParticipantId;
  /** The last seq stored when it started. */
  readonly after: number;
  /** Her deltas so far, never stored: her message replaces them. */
  readonly text: string;
  /** The tool running now. */
  readonly tool: string | null;
}

/** A voice message as recorded, before the server stores it. */
export interface VoiceClip {
  readonly audio: Blob;
  readonly durationMs: number;
}

export interface PendingLine {
  /** Which send it came from, so another stream's end leaves it be. */
  readonly key: number;
  /** The last seq stored when it was sent. */
  readonly after: number;
  /** Empty for a voice message, whose transcript the server writes. */
  readonly text: string;
  readonly voice?: VoiceClip;
  /** The files it carries, already kept in the chat. */
  readonly files?: readonly Attachment[];
  readonly failed: boolean;
}

export interface LiveError {
  readonly code: string;
  readonly message: string;
  /** The send refused was a voice message. */
  readonly voice?: true;
}

export interface LiveState {
  readonly turn: LiveTurn | null;
  /** The viewer's lines, sent and not yet stored, in the order sent. */
  readonly pending: readonly PendingLine[];
  readonly error: LiveError | null;
  /** The highest seq any stream has carried. */
  readonly seen: number;
  /**
   * Streams carrying a reply: a send's from its start, live's from its first line. A group's reply
   * goes on between its turns while the director decides who answers next.
   */
  readonly following: number;
}

export const IDLE: LiveState = { turn: null, pending: [], error: null, seen: 0, following: 0 };

type Stored = Extract<ChatStreamLine, { readonly type: "events" }>;

export type LiveAction =
  | Exclude<ChatStreamLine, Stored>
  | (Stored & {
      /** The send whose stream carried them; absent for live. */
      readonly key?: number;
    })
  | {
      readonly type: "sending";
      readonly key: number;
      readonly after: number;
      readonly text: string;
      readonly voice?: VoiceClip;
      readonly files?: readonly Attachment[];
    }
  | { readonly type: "send-failed"; readonly key: number; readonly error: LiveError }
  /** A stream is gone: send `key`'s line is stored or never will be, and nothing finishes `turn`. */
  | { readonly type: "settled"; readonly key: number | null; readonly turn: string | null }
  | { readonly type: "follow" }
  | { readonly type: "unfollow" };

/** Her message or failure for `turn` is among `events`, so its streamed text is done. */
function finishes(turn: LiveTurn, events: readonly ChatEvent[]): boolean {
  return events.some(
    (event) =>
      (event.type === "message" &&
        event.seq > turn.after &&
        event.speaker.kind === "persona" &&
        event.speaker.id === turn.persona) ||
      (event.type === "turn-failed" && event.turn === turn.id),
  );
}

/**
 * `turn`, its streamed text dropped once `events` store a call of it that carries her words before
 * it: the words streamed since her last such call, which the log now shows above the call.
 */
function afterSaid(turn: LiveTurn, events: readonly ChatEvent[]): LiveTurn {
  const said = events.some(
    (event) =>
      event.type === "tool-call" &&
      event.turn === turn.id &&
      event.said !== undefined &&
      event.said !== "",
  );
  return said ? { ...turn, text: "" } : turn;
}

/** The names of the files a line carries, in order. */
const namesOf = (files: readonly Attachment[] | undefined): string =>
  (files ?? []).map((file) => file.name).join("\n");

/**
 * `pending` without the lines `events` store: each the first sent before it with its text and
 * files, or for a voice message, whose transcript can't be told before, the one sent by `key`,
 * whose stream carried it. Live replays any send's, so it clears none.
 */
function unstored(
  pending: readonly PendingLine[],
  events: readonly ChatEvent[],
  key: number | undefined,
): readonly PendingLine[] {
  let left = pending;
  for (const event of events) {
    if (event.type !== "message" || event.speaker.kind !== "user") continue;
    const voice = event.modality === "voice";
    const files = namesOf(sentFiles(event));
    const stored = left.findIndex(
      (line) =>
        event.seq > line.after &&
        (line.voice === undefined
          ? !voice && line.text === event.text && namesOf(line.files) === files
          : voice && line.key === key),
    );
    if (stored >= 0) left = left.filter((_, i) => i !== stored);
  }
  return left;
}

export function reduceLive(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case "started":
      return {
        ...state,
        turn: { id: action.turn, persona: action.persona, after: state.seen, text: "", tool: null },
        error: null,
      };
    case "delta":
      return state.turn?.id === action.turn
        ? { ...state, turn: { ...state.turn, text: state.turn.text + action.text } }
        : state;
    case "tool":
      return state.turn?.id === action.turn
        ? {
            ...state,
            turn: { ...state.turn, tool: action.state === "running" ? action.name : null },
          }
        : state;
    case "events":
      return {
        ...state,
        pending: unstored(state.pending, action.events, action.key),
        turn:
          state.turn === null || finishes(state.turn, action.events)
            ? null
            : afterSaid(state.turn, action.events),
        seen: Math.max(state.seen, ...action.events.map((event) => event.seq)),
      };
    case "ended":
      return state.turn?.id === action.turn ? { ...state, turn: null } : state;
    case "error":
      return {
        ...state,
        turn: null,
        pending: state.pending.map((line) => ({ ...line, failed: true })),
        error: { code: action.code, message: action.message },
      };
    case "sending":
      return {
        ...state,
        pending: [
          ...state.pending.filter((line) => !line.failed),
          {
            key: action.key,
            after: action.after,
            text: action.text,
            ...(action.voice === undefined ? {} : { voice: action.voice }),
            ...(action.files?.length ? { files: action.files } : {}),
            failed: false,
          },
        ],
        error: null,
      };
    case "send-failed": {
      const voice = state.pending.some((line) => line.key === action.key && line.voice);
      return {
        ...state,
        pending: state.pending.map((line) =>
          line.key === action.key ? { ...line, failed: true } : line,
        ),
        error: voice ? { ...action.error, voice } : action.error,
      };
    }
    case "settled":
      return {
        ...state,
        pending: state.pending.filter((line) => line.key !== action.key || line.failed),
        turn: action.turn !== null && state.turn?.id === action.turn ? null : state.turn,
      };
    case "follow":
      return { ...state, following: state.following + 1 };
    case "unfollow":
      return { ...state, following: Math.max(0, state.following - 1) };
  }
}

export type LiveRow =
  | { readonly kind: "streamed"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: string }
  | { readonly kind: "pending"; readonly line: PendingLine }
  | { readonly kind: "thinking" };

/**
 * What the log shows below its stored lines, top to bottom. A line sent while she writes waits
 * below her words: the server stores it after the message she is finishing. `inCall`: a call's
 * lines arrive as they are said, with no reply to wait for. Words that are so far only her
 * direction, left out, are no words yet.
 */
export function liveRows(
  live: LiveState,
  inCall: boolean,
  directions: Directions = "keep",
): LiveRow[] {
  const { turn, pending } = live;
  const rows: LiveRow[] = [];
  const streamed = turn === null ? "" : trimTrailingPartialCue(turn.text);
  const words = herRuns(streamed, directions) !== null;
  if (words) rows.push({ kind: "streamed", text: streamed });
  if (turn !== null && turn.tool !== null) rows.push({ kind: "tool", tool: turn.tool });
  for (const line of pending) rows.push({ kind: "pending", line });
  // A group's reply goes on between turns, while the director decides who answers next.
  const waiting = pending.some((line) => !line.failed) || live.following > 0;
  if (!inCall && (turn === null ? waiting : !words && turn.tool === null)) {
    rows.push({ kind: "thinking" });
  }
  return rows;
}

/** How often a chat is read again while a tool her interrupted turn left running is out. */
export const LATE_POLL_MS = 2000;

/**
 * The chat query's refetch interval. What a tool her interrupted turn left running brings, a selfie
 * still rendering, is stored after every stream of that turn has closed, so the chat is read again
 * until the server lists no such tool.
 */
export function latePoll(log: ChatContents | undefined): number | false {
  return log !== undefined && log.lateTools.length > 0 ? LATE_POLL_MS : false;
}

/**
 * The call on in the chat, as the server last said; null once the log it has grown since holds the
 * call's end, which a stream merges before the next read.
 */
export function callOn(log: ChatContents): ChatContents["call"] {
  const { call } = log;
  if (call === null) return null;
  const ended = log.events.some((event) => event.type === "call-ended" && event.call === call.id);
  return ended ? null : call;
}

/**
 * `log` with the events that continue it. A gap (an event missed, or two streams' lines arriving
 * out of order) keeps what came before it and asks for a refetch.
 */
export function mergeEvents(
  log: ChatContents,
  events: readonly ChatEvent[],
): { readonly log: ChatContents; readonly gap: boolean } {
  let next = (log.events.at(-1)?.seq ?? 0) + 1;
  const added: ChatEvent[] = [];
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (event.seq < next) continue;
    if (event.seq > next) return { log: extended(log, added), gap: true };
    added.push(event);
    next++;
  }
  return { log: extended(log, added), gap: false };
}

function extended(log: ChatContents, added: readonly ChatEvent[]): ChatContents {
  return added.length === 0 ? log : { ...log, events: [...log.events, ...added] };
}

/**
 * Which streams a send supersedes. A send counts from its stream's first line, its stored line:
 * until then the reply on screen carries on, a persona the server lets finish included, and a send
 * refused before it starts (a 400, say) never counts.
 */
export class Sends {
  #issued = 0;
  #accepted = 0;

  /** A new send's key. */
  issue(): number {
    this.#issued += 1;
    return this.#issued;
  }

  /** What a stream opening now is superseded after: its own key, or for live every send so far. */
  mark(key: number | null): number {
    return key ?? this.#issued;
  }

  accept(key: number): void {
    this.#accepted = Math.max(this.#accepted, key);
  }

  superseded(mark: number): boolean {
    return this.#accepted > mark;
  }
}

/** How a stream stopped: the turn it started last, whether that ended, and whether it broke. */
export interface StreamEnd {
  readonly turn: string | null;
  readonly ended: boolean;
  readonly broke: boolean;
  /** It carried a line before it stopped. */
  readonly received: boolean;
}

/**
 * Whether the reply a stream carried may still be running: a turn it started never ended, or it
 * broke once it carried anything, since a group's reply goes on between turns and before the
 * first, while the director decides.
 */
export function mayRunOn({ turn, ended, broke, received }: StreamEnd): boolean {
  return (turn !== null && !ended) || (broke && received);
}

/**
 * Whether a stream's line reaches the reducer. A send supersedes every stream open before it, and
 * its own carries her reply from its start: a superseded one only stores what it brings, whether
 * it replays that same reply or still carries the one the send stopped.
 */
export function reaches(line: ChatStreamLine, superseded: boolean): boolean {
  return !superseded || (line.type !== "started" && line.type !== "delta" && line.type !== "tool");
}

/**
 * How long the page asks GET live for her report on a task it saw end, with no reply on the page:
 * hers starts only once no reply runs in the chat.
 */
export const REPORT_WAIT_MS = 60_000;

/** What the wait for her report reads and does. */
export interface ReportWatch {
  /** The page's streams open now. */
  readonly open: () => number;
  /** When a stream of the page's that carried a line last ended; 0 for none. */
  readonly carried: () => number;
  /** Asks GET live once, following what it carries to its end. */
  readonly follow: () => Promise<void>;
  /** Waits before asking again. */
  readonly pause: () => Promise<unknown>;
  readonly now: () => number;
  /** The page still waits for it. */
  readonly on: () => boolean;
}

/**
 * Asks GET live for her report on a task the page saw end at `since`, until REPORT_WAIT_MS pass from
 * then, or from the end of the last reply the page carried, with none open. A stream already open
 * carries any reply, and a second would show its words twice.
 */
export async function awaitReport(watch: ReportWatch, since: number): Promise<void> {
  let quiet = since;
  while (watch.on()) {
    if (watch.open() > 0) quiet = watch.now();
    else {
      quiet = Math.max(quiet, watch.carried());
      if (watch.now() - quiet >= REPORT_WAIT_MS) return;
      await watch.follow();
      if (!watch.on()) return;
    }
    await watch.pause();
  }
}
