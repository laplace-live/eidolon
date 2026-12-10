// What the app and her avatar's page (main.ts) tell each other through the WebView.
import type { CharacterModel } from "../../bot/src/local/api.ts";

/** What the app sends. A call's event comes as the bot sent it, by its RTVI type. */
export type FromApp =
  | { readonly t: "model"; readonly meta: CharacterModel }
  /**
   * The motions her stage plays from now. Their files' pieces follow the model's, in this order,
   * and none is empty: the page fills them in turn, and would wait on an empty one for good.
   */
  | {
      readonly t: "motions";
      readonly motions: readonly { readonly id: string; readonly size: number }[];
    }
  /** A piece of the file on its way, the model's or a motion's, base64, by where it starts. */
  | { readonly t: "chunk"; readonly at: number; readonly data: string }
  | { readonly t: "rtvi"; readonly type: string; readonly data: unknown }
  | { readonly t: "mouth"; readonly levels: readonly number[] }
  | { readonly t: "reset" };

export type ToApp =
  | { readonly t: "ready" }
  /** A piece is in: the app sends the next ones as these come back. */
  | { readonly t: "got" }
  | { readonly t: "shown" }
  | { readonly t: "error"; readonly message: string };

/** The call's events that steer her by their type alone. */
export const SIMPLE_EVENTS: readonly string[] = [
  "user-started-speaking",
  "user-stopped-speaking",
  "bot-llm-started",
  "bot-started-speaking",
  "bot-stopped-speaking",
  "bot-interrupted",
];

/** The call's events the page reads: the app sends it no others. */
export const STAGE_EVENTS: ReadonlySet<string> = new Set([
  ...SIMPLE_EVENTS,
  "bot-output",
  "user-input",
  "user-transcription",
  "llm-function-call-started",
  "server-message",
]);
