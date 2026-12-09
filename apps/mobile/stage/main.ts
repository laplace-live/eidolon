// Her avatar as a page of its own, which the app shows in a WebView: the SDK's stage and the web
// app's model setup, bundled into one HTML file (scripts/build-stage.ts). React Native can't run
// the stage itself: it draws through WebGL in a worker. The app sends the model and the call's
// events in; nothing here reaches the network.
import {
  AvatarStage,
  type DirectionEvent,
  type DirectionState,
  direct,
  directionOf,
  directionState,
  loadAvatarModel,
} from "../../../packages/sdk/src/avatar/index.ts";
import { MouthFollower, type MouthSource } from "../../../packages/sdk/src/avatar/mouth.ts";
import type { CharacterModel } from "../../bot/src/local/api.ts";
import { defaultCallBox, outfitOf, setupOf } from "../../web/src/lib/character-models.ts";

/** What the app sends. A call's event comes as the bot sent it, by its RTVI type. */
type FromApp =
  | { readonly t: "model"; readonly meta: CharacterModel }
  /** A piece of the model's file, base64, by where it starts. */
  | { readonly t: "chunk"; readonly at: number; readonly data: string }
  | { readonly t: "rtvi"; readonly type: string; readonly data: unknown }
  | { readonly t: "mouth"; readonly levels: readonly number[] }
  | { readonly t: "reset" };

type ToApp =
  | { readonly t: "ready" }
  /** A piece of the model is in: the app sends the next ones as these come back. */
  | { readonly t: "got" }
  | { readonly t: "shown"; readonly kind: string; readonly renderer: string }
  | { readonly t: "error"; readonly message: string };

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
  }
}

const tell = (message: ToApp) => window.ReactNativeWebView?.postMessage(JSON.stringify(message));

const FRAME_MS = 20;
/** Her loudness leads her sound by about the phone's jitter buffer. */
const LEAD_MS = 120;
const SILENCE_DB = -100;

/** Her mouth from the loudness the server sends beside her audio, a level each 20 ms. */
class LevelMouth implements MouthSource {
  readonly #due: { at: number; db: number }[] = [];
  readonly #follower = new MouthFollower();
  #db = SILENCE_DB;
  #last = 0;

  feed(levels: readonly number[]): void {
    let at = Math.max(performance.now() + LEAD_MS, this.#last + FRAME_MS);
    for (const db of levels) {
      this.#due.push({ at, db });
      at += FRAME_MS;
    }
    this.#last = at - FRAME_MS;
  }

  clear(): void {
    this.#due.length = 0;
    this.#db = SILENCE_DB;
  }

  read(dt: number): number {
    const now = performance.now();
    while (this.#due.length > 0 && (this.#due[0]?.at ?? 0) <= now) {
      this.#db = this.#due.shift()?.db ?? SILENCE_DB;
    }
    // A run cut off by the call's end sends no closing silence.
    if (this.#due.length === 0 && now - this.#last > 4 * FRAME_MS) this.#db = SILENCE_DB;
    return this.#follower.step(this.#db, dt);
  }
}

/** A call's bot-output as the direction reads it; null for the kinds it skips. */
function outputEvent(data: Record<string, unknown>, at: number): DirectionEvent | null {
  const kind = data.output_type ?? data.text_type ?? data.aggregated_by;
  if (kind === "word" || kind === "token" || kind === "backchannel" || kind === "expression") {
    return null;
  }
  const status = data.spoken_status;
  if (data.will_be_spoken === false || typeof data.segment_id !== "number" || !data.text)
    return null;
  if (status !== "new" && status !== "in-progress" && status !== "completed") return null;
  const event = {
    type: "bot-output",
    at,
    segment: data.segment_id,
    text: String(data.text),
    status,
  } as const;
  const progress =
    status === "in-progress"
      ? (data.spoken_progress as { accumulated_text?: string } | undefined)
      : undefined;
  return typeof progress?.accumulated_text === "string"
    ? { ...event, spoken: progress.accumulated_text.length }
    : event;
}

const SIMPLE = new Set([
  "user-started-speaking",
  "user-stopped-speaking",
  "bot-llm-started",
  "bot-started-speaking",
  "bot-stopped-speaking",
  "bot-interrupted",
]);

function directionEvent(type: string, data: unknown, at: number): DirectionEvent | null {
  if (SIMPLE.has(type)) return { type, at } as DirectionEvent;
  const record = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  if (type === "bot-output") return outputEvent(record, at);
  if (type === "user-input" || type === "user-transcription") {
    return typeof record.text === "string" && record.text.trim() !== ""
      ? { type: "user-words", at }
      : null;
  }
  if (type === "llm-function-call-started") return { type: "function-call", at };
  if (
    type === "server-message" &&
    record.type === "speaker" &&
    typeof record.persona === "string"
  ) {
    return { type: "speaker", at, persona: record.persona };
  }
  return null;
}

const canvas = document.querySelector("canvas") as HTMLCanvasElement;
const mouth = new LevelMouth();
const stage = new AvatarStage(canvas, {
  fps: 60,
  onError: (error) => tell({ t: "error", message: `${error.code}: ${error.message}` }),
});
stage.mouth(mouth);

let state: DirectionState = directionState();
let pending: { meta: CharacterModel; bytes: Uint8Array; got: number } | null = null;

function steer(event: DirectionEvent | null): void {
  if (event === null) return;
  state = direct(state, event);
  // One persona's call: its direction is whoever speaks, which the state keys by no name.
  stage.direct(directionOf(state));
}

async function show(meta: CharacterModel, bytes: Uint8Array): Promise<void> {
  const model = await loadAvatarModel(canvas, bytes);
  // Bounds are read at the pose of the last update, which is none until the first.
  model.update(0);
  stage.show(model, setupOf(meta));
  stage.frame(meta.framing.call ?? defaultCallBox(model));
  stage.wear(outfitOf(meta));
  tell({ t: "shown", kind: model.kind, renderer: model.inventory.runtime });
}

function receive(raw: unknown): void {
  let message: FromApp;
  try {
    message = JSON.parse(String(raw)) as FromApp;
  } catch {
    return;
  }
  switch (message.t) {
    case "model":
      pending = { meta: message.meta, bytes: new Uint8Array(message.meta.size), got: 0 };
      return;
    case "chunk": {
      if (pending === null) return;
      const piece = atob(message.data);
      for (let index = 0; index < piece.length; index += 1) {
        pending.bytes[message.at + index] = piece.charCodeAt(index);
      }
      pending.got += piece.length;
      tell({ t: "got" });
      if (pending.got < pending.bytes.length) return;
      const { meta, bytes } = pending;
      pending = null;
      show(meta, bytes).catch((error: unknown) =>
        tell({ t: "error", message: error instanceof Error ? error.message : String(error) }),
      );
      return;
    }
    case "rtvi":
      steer(directionEvent(message.type, message.data, performance.now()));
      return;
    case "mouth":
      mouth.feed(message.levels);
      return;
    case "reset":
      mouth.clear();
      steer({ type: "reset", at: performance.now() });
      return;
  }
}

// iOS delivers the app's messages on window, Android on document.
window.addEventListener("message", (event) => receive(event.data));
document.addEventListener("message", (event) => receive((event as MessageEvent).data));
setInterval(() => steer({ type: "tick", at: performance.now() }), 100);
tell({ t: "ready" });
