// The call this phone is on, one at a time: its phase and transcript as the web app's reducers
// keep them, fed from the call client's messages.
import { msg } from "@lingui/core/macro";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import {
  type CallPhase,
  connectEnd,
  endOf,
  IDLE,
  type PhaseEvent,
  reducePhase,
} from "@/features/call/phase";
import {
  EMPTY_TRANSCRIPT,
  reduceTranscript,
  type Transcript,
  type TranscriptEvent,
} from "@/features/call/transcript";
import { pausePlayback } from "@/features/chats/voice";
import { i18n } from "~/lib/i18n";
import { createStore, memoryStorage } from "~/lib/store";
import { hostsStore, linkStore } from "~/lib/subspace/hosts";
import { beginCall, endCallAudio, setSpeaker } from "../../../modules/eidolon-call-audio";
import { CallClient } from "./client";
import { tellStages } from "./stage-bus";

export interface CallTarget {
  readonly chat: string;
  /** Whom the call is with; on a group call, who hosts it. */
  readonly persona: string;
  /** Everyone in the chat is on it. */
  readonly group: boolean;
  readonly title: string;
}

export interface CallState {
  readonly target: CallTarget | null;
  readonly phase: CallPhase;
  readonly transcript: Transcript;
  readonly muted: boolean;
  readonly speaker: boolean;
  readonly botSpeaking: boolean;
  readonly userSpeaking: boolean;
  /** The bot's last error, in its English. */
  readonly error: string | null;
}

const NO_CALL: CallState = {
  target: null,
  phase: IDLE,
  transcript: EMPTY_TRANSCRIPT,
  muted: false,
  speaker: true,
  botSpeaking: false,
  userSpeaking: false,
  error: null,
};

export const callStore = createStore<CallState>("call", NO_CALL, memoryStorage);

/** Her mouth, 0 shut to 1 open, and whose it is on a group call: read at its own pace, apart from the call's state. */
export const mouthStore = createStore<{ open: number; persona: string | null }>(
  "mouth",
  { open: 0, persona: null },
  memoryStorage,
);

let client: CallClient | null = null;
let heardAt = 0;
let transcribed = false;

const phase = (event: PhaseEvent) =>
  callStore.set((state) => ({ ...state, phase: reducePhase(state.phase, event) }));
const transcript = (event: TranscriptEvent) =>
  callStore.set((state) => ({ ...state, transcript: reduceTranscript(state.transcript, event) }));

// Her loudness arrives ahead of her sound by the phone's jitter buffer, three 20 ms frames a message.
const FRAME_MS = 20;
const LEAD_MS = 120;
const levels: number[] = [];
let mouthTimer: ReturnType<typeof setInterval> | null = null;

/** A level in dBFS as how open her mouth is: shut under -45, wide from -15. */
function openness(db: number): number {
  return Math.min(1, Math.max(0, (db + 45) / 30));
}

function feedMouth(batch: readonly number[], persona: string | null): void {
  setTimeout(() => {
    levels.push(...batch);
    if (mouthTimer !== null) return;
    mouthTimer = setInterval(() => {
      const next = levels.shift();
      if (next === undefined) {
        if (mouthTimer !== null) clearInterval(mouthTimer);
        mouthTimer = null;
        mouthStore.set({ open: 0, persona });
        return;
      }
      const before = mouthStore.get().open;
      // Opens at once, shuts over a few frames, as a jaw does.
      const target = openness(next);
      mouthStore.set({ open: target > before ? target : before * 0.6 + target * 0.4, persona });
    }, FRAME_MS);
  }, LEAD_MS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function onMessage(type: string, data: unknown): void {
  // Her avatar's page reads the call's events for itself; her loudness goes to it below.
  if (!(type === "server-message" && isRecord(data) && data.type === "mouth")) {
    tellStages({ t: "rtvi", type, data });
  }
  const heard = () => {
    heardAt = Date.now();
  };
  switch (type) {
    case "bot-ready": {
      phase({ type: "ready" });
      // No one greets a group call: it is answered as it comes up.
      if (callStore.get().target?.group) phase({ type: "answered", at: Date.now() });
      setSpeaker(callStore.get().speaker);
      return;
    }
    case "bot-started-speaking":
      heard();
      callStore.set((state) => ({ ...state, botSpeaking: true }));
      phase({ type: "answered", at: Date.now() });
      return;
    case "bot-stopped-speaking":
      heard();
      callStore.set((state) => ({ ...state, botSpeaking: false }));
      return;
    case "user-started-speaking":
      heard();
      callStore.set((state) => ({ ...state, userSpeaking: true }));
      return;
    case "user-stopped-speaking":
      heard();
      callStore.set((state) => ({ ...state, userSpeaking: false }));
      return;
    case "user-transcription":
      // Transcriptions come as user-input too; once one has, these copies are skipped.
      if (!transcribed && isRecord(data)) {
        heard();
        transcript({ type: "user-transcript", data: data as never });
      }
      return;
    case "user-input":
      if (!isRecord(data)) return;
      heard();
      if (data.input_type === "transcription") transcribed = true;
      transcript({ type: "user-input", data: data as never });
      return;
    case "bot-output":
      if (isRecord(data)) transcript({ type: "bot-output", data: data as never });
      return;
    case "bot-interrupted":
      transcript({ type: "interrupted" });
      return;
    case "error":
      if (isRecord(data) && typeof data.error === "string") {
        callStore.set((state) => ({ ...state, error: data.error as string }));
      }
      return;
    case "server-message": {
      if (!isRecord(data)) return;
      if (data.type === "mouth" && Array.isArray(data.levels)) {
        const heard = data.levels.filter((level): level is number => typeof level === "number");
        tellStages({ t: "mouth", levels: heard });
        feedMouth(heard, typeof data.persona === "string" ? data.persona : null);
      } else if (data.type === "speaker" && typeof data.persona === "string") {
        transcript({
          type: "speaker",
          speaker: { persona: data.persona, name: typeof data.name === "string" ? data.name : "" },
        });
      } else if (data.type === "selfie" && Array.isArray(data.urls) && data.urls.length > 0) {
        transcript({
          type: "selfie",
          paths: data.urls.filter((url): url is string => typeof url === "string"),
          persona: typeof data.persona === "string" ? data.persona : null,
        });
      }
      return;
    }
  }
}

function over(): void {
  client = null;
  levels.length = 0;
  mouthStore.set({ open: 0, persona: null });
  tellStages({ t: "reset" });
  endCallAudio();
  deactivateKeepAwake("call");
  callStore.set((state) => ({ ...state, botSpeaking: false, userSpeaking: false }));
}

/** Calls her in a chat. Resolves once the offer is answered, or the call has failed. */
export async function startCall(target: CallTarget): Promise<void> {
  const current = callStore.get().phase.name;
  if (current !== "idle" && current !== "ended") return;
  // Her voice messages would be heard by the call's microphone.
  pausePlayback();
  transcribed = false;
  heardAt = Date.now();
  callStore.set({ ...NO_CALL, target, speaker: callStore.get().speaker });
  phase({ type: "start", at: Date.now() });
  void activateKeepAwakeAsync("call");
  const call = new CallClient({
    onMessage,
    onClosed: ({ byBot }) => {
      if (client !== call) return;
      over();
      const at = Date.now();
      phase({ type: "disconnected", at, end: endOf(byBot, at - heardAt) });
    },
  });
  client = call;
  try {
    await call.openMic();
  } catch {
    if (client !== call) return;
    over();
    phase({ type: "failed", at: Date.now(), end: { kind: "mic", problem: "denied" } });
    return;
  }
  if (client !== call) return;
  // Once the microphone is allowed: Android refuses a microphone service without it.
  beginCall(target.title, i18n._(msg`Call in progress`), i18n._(msg`Calls`));
  phase({ type: "dial" });
  const link = linkStore.get();
  const host = hostsStore.get().hosts.find((entry) => entry.id === link.hostId);
  try {
    await call.connect(
      {
        chatId: target.chat,
        persona: target.persona,
        ...(target.group ? { group: true } : {}),
        audioQuality: "medium",
        mouthLevels: true,
      },
      {
        mode: link.transport === "relay" ? "relay" : "direct",
        directHost: host?.server.endpoint?.host,
      },
    );
  } catch (error) {
    if (client !== call) return;
    call.close();
    over();
    phase({ type: "failed", at: Date.now(), end: connectEnd(error) });
  }
}

export function hangUp(): void {
  const call = client;
  phase({ type: "hang-up" });
  if (call === null) return;
  call.close();
  over();
  phase({ type: "disconnected", at: Date.now(), end: { kind: "hung-up" } });
}

export function setMuted(muted: boolean): void {
  client?.setMuted(muted);
  callStore.set((state) => ({ ...state, muted }));
}

export function setSpeakerOn(on: boolean): void {
  setSpeaker(on);
  callStore.set((state) => ({ ...state, speaker: on }));
}

let typed = 0;

/** A typed line on the call, which she answers aloud. */
export function sayOnCall(text: string): void {
  const words = text.trim();
  if (words === "" || client === null) return;
  typed += 1;
  transcript({ type: "typed", key: `typed-${typed}`, text: words });
  client.sendText(words);
}

/** Forgets a call that has ended, once its screen has gone. */
export function clearCall(): void {
  if (callStore.get().phase.name === "ended")
    callStore.set({ ...NO_CALL, speaker: callStore.get().speaker });
}
