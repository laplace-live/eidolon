// What the task pages call the codes the API defines: statuses, kinds, plan steps, why a review
// asks and a command's shell; and a command as its question shows it.
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { ReviewReason, TaskAction, TaskProfile, TaskStatus, TaskTodoStatus } from "@/lib/api";
import type { ToolState } from "./transcript";

export const STATUS_LABELS: Readonly<Record<TaskStatus, MessageDescriptor>> = {
  running: msg`Running`,
  waiting: msg`Waiting for You`,
  interrupted: msg`Interrupted`,
  succeeded: msg({ message: "Done", context: "task status" }),
  failed: msg`Failed`,
  cancelled: msg({ message: "Stopped", context: "task status" }),
};

/** The kind she gave a task when she started it, which picks its account and model. */
export const PROFILE_LABELS: Readonly<Record<TaskProfile, MessageDescriptor>> = {
  quick: msg({ message: "Quick", context: "task kind" }),
  coding: msg({ message: "Coding", context: "task kind" }),
  research: msg({ message: "Research", context: "task kind" }),
};

/** A plan step's state, said for screen readers beside its mark. */
export const TODO_STATUS_LABELS: Readonly<Record<TaskTodoStatus, MessageDescriptor>> = {
  pending: msg`To Do`,
  in_progress: msg`In Progress`,
  done: msg`Done`,
};

/** Where a tool call stands, said for screen readers beside its mark. */
export const TOOL_STATE_TEXT: Readonly<Record<ToolState, MessageDescriptor>> = {
  waiting: msg`Waiting`,
  running: msg({ message: "Running", context: "tool call" }),
  stopped: msg`No result`,
  done: msg({ message: "Done", context: "tool call" }),
  error: msg`Failed`,
};

type McpHint = NonNullable<Extract<TaskAction, { readonly kind: "mcp" }>["hint"]>;

/** What an MCP server says of its tool: shown as its claim, and never deciding anything. */
export const MCP_HINT_TEXT: Readonly<Record<McpHint, MessageDescriptor>> = {
  "read-only": msg`The server says this tool only reads.`,
  destructive: msg`The server says this tool can change or delete things.`,
};

/** What Approve for Me's review says an action could do, where it asks the owner about it. */
export const REVIEW_TEXT: Readonly<Record<ReviewReason, MessageDescriptor>> = {
  delete: msg`It could delete or overwrite something of yours for good.`,
  secrets: msg`It could read keys, passwords or private files it has no need for.`,
  send: msg`It could send a message, or your files, to someone else.`,
  publish: msg`It could change what other people see or use, such as a push, a deploy or a post.`,
  system: msg`It could change system or account settings, or act as the administrator.`,
  download: msg`It could run code from a source you haven't named.`,
  spend: msg`It could spend money, or sign you up for something.`,
  unclear: msg`It isn't clear what this really does.`,
  failed: msg`The review didn't answer, so this one is yours to decide.`,
};

/** The shell a command runs in, by name: bash where the API leaves it out. */
export function shellName(shell?: "powershell"): string {
  return shell === undefined ? "bash" : "PowerShell";
}

/** A run of a command as its question shows it: as written, or one hidden character spelled out. */
export interface CommandPart {
  /** Its offset in the command, in UTF-16 units. */
  readonly at: number;
  readonly text: string;
  /** A control, bidi or invisible character, shown as `\u{…}`. */
  readonly escaped: boolean;
}

/**
 * Code points that change how a command reads without showing, or don't show at all: controls but
 * tab and newline, bidi controls, zero-width and invisible marks, line and paragraph separators,
 * and Unicode tags.
 */
const HIDDEN: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
];

const hidden = (code: number) => HIDDEN.some(([from, to]) => code >= from && code <= to);

/**
 * A command as its question shows it, so what runs is what the owner reads: each hidden character is
 * spelled out as `\u{202E}`, since a worker or a page it read can write a command that displays
 * otherwise than it runs.
 */
export function visibleCommand(command: string): CommandPart[] {
  const parts: CommandPart[] = [];
  let start = 0;
  let at = 0;
  for (const char of command) {
    const code = char.codePointAt(0) ?? 0;
    if (hidden(code)) {
      if (at > start) parts.push({ at: start, text: command.slice(start, at), escaped: false });
      const hex = code.toString(16).toUpperCase().padStart(4, "0");
      parts.push({ at, text: `\\u{${hex}}`, escaped: true });
      start = at + char.length;
    }
    at += char.length;
  }
  if (at > start) parts.push({ at: start, text: command.slice(start), escaped: false });
  return parts;
}
