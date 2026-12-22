// A codemode script as its gate, the owner's question and its tool all read it from the call: its
// code, the head the question shows, and how long it may run.
import { sliceHead } from "../tools/truncate.ts";

export const CODEMODE = "codemode";
export const SCRIPT_DEFAULT_TIMEOUT_S = 120;
export const SCRIPT_MAX_TIMEOUT_S = 600;

const HEAD_CHARS = 4000;

/** The code a codemode call with `args` runs, as given; null when it isn't a non-blank string. */
export function scriptCode(args: Readonly<Record<string, unknown>>): string | null {
  const { code } = args;
  return typeof code === "string" && code.trim() !== "" ? code : null;
}

/** The start of `code` the owner is shown, with the whole code's size. */
export function scriptHead(code: string): {
  readonly head: string;
  readonly chars: number;
  readonly lines: number;
} {
  const lines = code.split("\n").length - (code.endsWith("\n") ? 1 : 0);
  return { head: sliceHead(code, HEAD_CHARS), chars: code.length, lines };
}

/**
 * The seconds a codemode call with `args`, validated, may run before it is stopped, its calls'
 * time included: its timeout, at most SCRIPT_MAX_TIMEOUT_S, or SCRIPT_DEFAULT_TIMEOUT_S.
 */
export function scriptTimeoutSeconds(args: Readonly<Record<string, unknown>>): number {
  const { timeout } = args;
  const asked = Number.isInteger(timeout) && (timeout as number) >= 1 ? (timeout as number) : null;
  return Math.min(asked ?? SCRIPT_DEFAULT_TIMEOUT_S, SCRIPT_MAX_TIMEOUT_S);
}
