// Voice messages in a chat: what the recorder records, how long a clip may run, which replies play
// on their own, and the one bubble playing at a time.
import type { ChatEvent, ChatEventOf } from "@eidolon/chat";

/** Shorter than this is a slip of the finger, not a message. */
export const MIN_RECORDING_MS = 500;
/** A press held this long is hold-to-talk, and letting go sends; a shorter one is a click. */
export const HOLD_MS = 350;

// Safari may record MP4 alone.
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/mp4"] as const;

/** The type the recorder asks for: the first the browser records, or null when it records none. */
export function recordingType(isTypeSupported: (type: string) => boolean): string | null {
  return RECORDING_TYPES.find((type) => isTypeSupported(type)) ?? null;
}

/**
 * Whether a key press throws the take away: an Escape that no menu or sheet took to close itself,
 * which Radix marks with preventDefault before it reaches the window.
 */
export function cancelsTake(event: Pick<KeyboardEvent, "key" | "defaultPrevented">): boolean {
  return event.key === "Escape" && !event.defaultPrevented;
}

/**
 * Whether the message box shows the microphone rather than Send, never on a call: while a take
 * runs, whatever was added since, so a file dropped on the chat can't send in its place; else for
 * an empty box.
 */
export function showsMic(box: {
  readonly recording: boolean;
  readonly empty: boolean;
  readonly inCall: boolean;
}): boolean {
  return !box.inCall && (box.recording || box.empty);
}

/** An audio element's `duration` in ms, or null while it isn't known (NaN, or Infinity). */
export function knownDuration(seconds: number): number | null {
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

function isVoiceReply(event: ChatEvent): event is ChatEventOf<"message"> {
  return (
    event.type === "message" &&
    event.speaker.kind === "persona" &&
    event.modality === "voice" &&
    event.attachments?.some((file) => file.kind === "audio") === true
  );
}

/** The seqs of her voice messages among `events`, which play on their own when they're new. */
export function voiceReplies(events: readonly ChatEvent[]): number[] {
  return events.filter(isVoiceReply).map((event) => event.seq);
}

/** Her voice messages among `events` that asked to play as they arrive (`autoPlay`). */
export function askedToPlay(events: readonly ChatEvent[]): ChatEventOf<"message">[] {
  return events.filter(isVoiceReply).filter((event) => event.autoPlay === true);
}

/** Each voice message that asked to play, by chat and seq, once one player took it. */
const taken = new Set<string>();

/**
 * Whether this player plays chat `chat`'s voice message `seq`, which asked to: true for the first to
 * ask, the open chat's or the app's own, and never again.
 */
export function takeAskedPlay(chat: string, seq: number): boolean {
  const key = `${chat}:${seq}`;
  if (taken.has(key)) return false;
  taken.add(key);
  return true;
}

/**
 * The replies waiting to play on their own once her new `replies` arrive: they join the queue while
 * the tab has the focus, and none waits while `quiet`: a call up in this tab, whose microphone would
 * hear them, or the chat's own in another.
 */
export function queueReplies(
  waiting: readonly number[],
  replies: readonly number[],
  { focused, quiet }: { readonly focused: boolean; readonly quiet: boolean },
): readonly number[] {
  if (quiet) return [];
  return focused ? [...waiting, ...replies] : waiting;
}

/**
 * The replies left to play on their own once the first stops: none unless `next`; else the rest
 * while the tab still has the focus, which it may have lost since they were queued, and without it
 * those that asked to play (`asked`), which no other player will take, while the page may still
 * start one (`shown`): the desktop app's, its window hidden too, or a browser tab that shows.
 */
export function afterAutoPlay(
  waiting: readonly number[],
  next: boolean,
  { focused, shown }: { readonly focused: boolean; readonly shown: boolean },
  asked: ReadonlySet<number> = new Set(),
): readonly number[] {
  if (!next) return [];
  const rest = waiting.slice(1);
  if (focused) return rest;
  return shown ? rest.filter((seq) => asked.has(seq)) : [];
}

/**
 * Whether the next reply waiting plays after media event `type` on the one playing on its own;
 * null while it plays on. Playing through pauses too, just before it ends. A clip that breaks off,
 * its file lost or undecodable, is passed over like one played through.
 */
export function playsNextAfter(type: string, ended: boolean): boolean | null {
  if (type === "ended" || type === "error") return true;
  if (type === "pause") return ended ? null : false;
  return null;
}

type Playable = Pick<HTMLMediaElement, "pause">;

let playing: Playable | null = null;

/** `audio` starts playing: the bubble playing before it pauses. */
export function claimPlayback(audio: Playable): void {
  if (playing !== null && playing !== audio) playing.pause();
  playing = audio;
}

/** `audio` stopped playing. */
export function releasePlayback(audio: Playable): void {
  if (playing === audio) playing = null;
}

/** A call starts: the bubble playing pauses, so the microphone doesn't hear it. */
export function pausePlayback(): void {
  playing?.pause();
}

/**
 * A recorder's requests for the microphone, one under way at a time. A cancel lets go of it, so
 * its late answer, a grant or a refusal, never touches a start made since.
 */
export class MicRequests {
  #issued = 0;
  #pending: number | null = null;

  /** A new request's id, or null while one is under way. */
  begin(): number | null {
    if (this.#pending !== null) return null;
    this.#issued += 1;
    this.#pending = this.#issued;
    return this.#pending;
  }

  cancel(): void {
    this.#pending = null;
  }

  /** Request `id` was answered: whether it is still wanted. Either way it is no longer under way. */
  settle(id: number): boolean {
    if (this.#pending !== id) return false;
    this.#pending = null;
    return true;
  }
}
