// The lines a codemode script's process and its task send each other over the script's fd 3: one
// UTF-8 JSON object per line, ended by "\n". The bootstrap imports this file as Node runs it, so it
// imports nothing.

/** The script's end of the channel. */
export const CHANNEL_FD = 3;
/** The longest line the script may send, in bytes: a longer one breaks the channel's rules. */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
/** The script's calls that may wait for their results at once: the bootstrap queues the rest. */
export const MAX_PENDING_CALLS = 8;

/** The task's lines: the script, first and once, then each call's result. */
export type HostFrame =
  | { readonly t: "run"; readonly code: string; readonly tools: readonly string[] }
  /** `ok: false` makes the call throw an Error with `text`. */
  | { readonly t: "result"; readonly id: number; readonly ok: boolean; readonly text: string };

/** The script's lines: its calls, numbered from 1, then once that it ended. */
export type ScriptFrame =
  | {
      readonly t: "call";
      readonly id: number;
      readonly tool: string;
      readonly args: Readonly<Record<string, unknown>>;
    }
  /** `ok: false`: its code threw or didn't compile. */
  | { readonly t: "done"; readonly ok: boolean };
