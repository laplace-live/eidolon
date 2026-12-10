// Her avatar as a page of its own, which the app shows in a WebView: the SDK's stage and the web
// app's model setup, bundled into one HTML file (scripts/build-stage.mts). React Native can't run
// the stage itself: it draws through WebGL in a worker. The app sends the model, her motions and
// the call's events in; nothing here reaches the network.
import {
  type AvatarMotion,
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
import { type FromApp, SIMPLE_EVENTS, type ToApp } from "./protocol.ts";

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

/** A call's bot-output as the direction reads it; `direct` skips the kinds that repeat a reply. */
function outputEvent(data: Record<string, unknown>, at: number): DirectionEvent | null {
  const kind = data.output_type ?? data.text_type ?? data.aggregated_by;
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
    ...(typeof kind === "string" ? { output: kind } : {}),
  } as const;
  const progress =
    status === "in-progress"
      ? (data.spoken_progress as { accumulated_text?: string } | undefined)
      : undefined;
  return typeof progress?.accumulated_text === "string"
    ? { ...event, spoken: progress.accumulated_text.length }
    : event;
}

const SIMPLE = new Set(SIMPLE_EVENTS);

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
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  onError: (error) => tell({ t: "error", message: `${error.code}: ${error.message}` }),
});
stage.mouth(mouth);

/** A file whose pieces are on their way: her model's, or one of her motions'. */
interface Incoming {
  readonly bytes: Uint8Array;
  got: number;
  readonly done: () => void;
}

let state: DirectionState = directionState();
/** The files the app's pieces fill, in the order it sends them. */
let incoming: Incoming[] = [];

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
  tell({ t: "shown" });
}

function receive(raw: unknown): void {
  let message: FromApp;
  try {
    message = JSON.parse(String(raw)) as FromApp;
  } catch {
    return;
  }
  switch (message.t) {
    case "model": {
      const { meta } = message;
      const bytes = new Uint8Array(meta.size);
      // A model starts over: what was still filling belonged to the one before, and so did its
      // motions, which the stage would otherwise hand the new model until its own list arrives.
      stage.motions([]);
      incoming = [
        {
          bytes,
          got: 0,
          done: () => {
            show(meta, bytes).catch((error: unknown) =>
              tell({ t: "error", message: error instanceof Error ? error.message : String(error) }),
            );
          },
        },
      ];
      return;
    }
    case "motions": {
      const { motions } = message;
      const list: AvatarMotion[] = [];
      if (motions.length === 0) stage.motions(list);
      for (const { id, size } of motions) {
        const bytes = new Uint8Array(size);
        incoming.push({
          bytes,
          got: 0,
          done: () => {
            list.push({ id, bytes });
            if (list.length === motions.length) stage.motions(list);
          },
        });
      }
      return;
    }
    case "chunk": {
      const file = incoming[0];
      if (file === undefined) return;
      const piece = atob(message.data);
      for (let index = 0; index < piece.length; index += 1) {
        file.bytes[message.at + index] = piece.charCodeAt(index);
      }
      file.got += piece.length;
      tell({ t: "got" });
      if (file.got < file.bytes.length) return;
      incoming.shift();
      file.done();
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
