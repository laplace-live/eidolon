// A codemode script as its gate, its card and its tool all read it from the call: its code, the key
// a Deny holds, the head the card shows, and how long it may run.
import { createHash } from "node:crypto";
import { sliceHead } from "../tools/truncate.ts";

export const CODEMODE = "codemode";
export const SCRIPT_DEFAULT_TIMEOUT_S = 120;
export const SCRIPT_MAX_TIMEOUT_S = 600;

const HEAD_CHARS = 4000;
/**
 * The most a script's head may take as JSON: an answer sends its question back, to a route that
 * takes 16 KB.
 */
const HEAD_BYTES = 8 * 1024;

/** The code a codemode call with `args` runs, as given; null when it isn't a non-blank string. */
export function scriptCode(args: Readonly<Record<string, unknown>>): string | null {
  const { code } = args;
  return typeof code === "string" && code.trim() !== "" ? code : null;
}

/** What a Deny of `code` holds: its SHA-256, the first 32 hex digits. */
export function scriptKey(code: string): string {
  return createHash("sha256").update(code).digest("hex").slice(0, 32);
}

/**
 * The start of `code` its card shows, at most HEAD_CHARS and halved until its JSON fits
 * HEAD_BYTES, with the whole code's size.
 */
export function scriptHead(code: string): {
  readonly head: string;
  readonly chars: number;
  readonly lines: number;
} {
  let head = sliceHead(code, HEAD_CHARS);
  while (Buffer.byteLength(JSON.stringify(head)) > HEAD_BYTES) {
    head = sliceHead(head, Math.floor(head.length / 2));
  }
  const lines = code.split("\n").length - (code.endsWith("\n") ? 1 : 0);
  return { head, chars: code.length, lines };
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
