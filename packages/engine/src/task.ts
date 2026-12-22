// A task: a worker that runs tools in rounds toward a brief, apart from any chat, its every step in
// a transcript it resumes from, after a restart or once it ended and a new line gives it more to do.
// The tools are injected, so the engine imports none of them.
import type { ToolSchema } from "@eidolon/core";
import type { Mind, MindToolCall } from "./types.ts";

/** What a task was asked to do. */
export interface TaskBrief {
  readonly goal: string;
  /** Absolute. */
  readonly folder: string;
  readonly deliverable?: string;
  readonly check?: string;
}

export interface TaskToolContext {
  readonly signal: AbortSignal;
  /** Progress while it runs, for the UI; never stored. */
  onUpdate(text: string): void;
  /** Whether a steering line waits for the run: a call that would wait long can return early. */
  steered?(): boolean;
  /**
   * Runs the task's tool `name` inside this call, validated, gated (nested) and heard by
   * afterToolCall, nothing stored; named to the gate `${callId}:${n}`. A due spend question fails
   * it. `signal` stops it early. Its result is never one with `terminate`.
   */
  call?(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<TaskToolResult>;
}

export interface TaskFiles {
  readonly read?: readonly string[];
  readonly written?: readonly string[];
}

export interface TaskToolResult {
  /** What the model sees. */
  readonly content: string;
  readonly isError?: boolean;
  /** For the UI and the transcript; the model never sees it. */
  readonly details?: unknown;
  readonly files?: TaskFiles;
  /** The run may end after this batch, once every result in it says so (pi's terminate). */
  readonly terminate?: boolean;
}

export interface TaskTool {
  readonly schema: ToolSchema;
  /** After a restart left its outcome unknown: run it again, or report it interrupted. */
  readonly replay: "safe" | "never";
  /** "sequential": a batch holding this tool runs one call at a time (pi's executionMode). */
  readonly executionMode?: "parallel" | "sequential";
  /** pi's prepareArguments: a call's arguments reshaped before they are validated. */
  prepareArguments?(args: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>;
  /**
   * What stands in for an old result of this tool, `characters` long, once the context masks it,
   * from its `details`; undefined for the stub that says to call it again.
   */
  elided?(details: unknown, characters: number): string | undefined;
  /**
   * The steps its result's `details` leave open, as a plan's: while the latest such result has
   * some, a reply with no calls is told of them once before it may end the run.
   */
  openSteps?(details: unknown): readonly string[];
  execute(
    args: Readonly<Record<string, unknown>>,
    context: TaskToolContext,
  ): Promise<TaskToolResult>;
}

export type TaskOutcome =
  | { readonly status: "succeeded"; readonly report: string }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "cancelled" };

/** A transcript line before the store numbers and stamps it. */
export type TaskEntryDraft =
  | { readonly type: "brief"; readonly brief: TaskBrief }
  | {
      readonly type: "assistant";
      readonly text: string;
      readonly calls: readonly MindToolCall[];
      /** Why the reply ended, as its provider put it: one cut off or stopped is no report. */
      readonly finishReason?: string | null;
    }
  | { readonly type: "tool-start"; readonly callId: string; readonly name: string }
  | {
      readonly type: "tool-result";
      readonly callId: string;
      readonly name: string;
      readonly content: string;
      readonly isError: boolean;
      readonly details?: unknown;
      readonly files?: TaskFiles;
    }
  /** A line given to the task while it ran, or one that took it up again after it ended. */
  | { readonly type: "steer"; readonly text: string }
  /**
   * A runtime fact: from the task's background work, such as a command ending (never its output),
   * a plan's steps left open when a reply would end the run, or the same calls made turn after turn.
   */
  | { readonly type: "notice"; readonly text: string }
  | {
      readonly type: "compaction";
      readonly summary: string;
      /** The first entry the rebuilt context keeps after the summary. */
      readonly firstKeptSeq: number;
      readonly files: { readonly read: readonly string[]; readonly written: readonly string[] };
      readonly tokensBefore: number;
      /** Context ceiling learned from an overflow on `model`, so same-model resumes keep it. */
      readonly learned?: { readonly tokens: number; readonly model: string };
    }
  /** How a run that had to ask the owner once ended; none is stored now. */
  | { readonly type: "pause"; readonly reason: string; readonly detail: string }
  | { readonly type: "resume" }
  | { readonly type: "end"; readonly outcome: TaskOutcome };

/** A stored transcript line. */
export type TaskEntry = TaskEntryDraft & { readonly seq: number; readonly at: number };

export interface TaskStore {
  /** Every entry, oldest first. */
  entries(): Promise<readonly TaskEntry[]>;
  /** Stores `entry` durably, numbered after the last, and resolves with it. */
  append(entry: TaskEntryDraft): Promise<TaskEntry>;
}

export interface TaskInbox {
  /** Whether a line is waiting; doesn't take it. */
  hasSteering(): boolean;
  /** Takes every line waiting, oldest first. */
  takeSteering(): readonly string[];
}

export interface TaskMeter {
  /** The task's spend so far, from every usage record its mind reported. */
  spentUsd(): number;
  /** The last request's input tokens, when its provider reported them. */
  lastInputTokens(): number | null;
  /** The last request's output tokens (reasoning included), when its provider reported them. */
  lastOutputTokens?(): number | null;
  /** A request attempt is starting: clears per-attempt usage so a failed attempt cannot leak. */
  requestStarted?(): void;
  /** Active `<account>/<model>` identifier so learned context ceilings stay scoped to one model. */
  modelId?(): string | undefined;
  /** A request's reply came back whole, a summary's included: one that reported no usage can't count. */
  requestEnded(): void;
}

/** null lets a call run; `block` is the result a call that may not run gets. */
export type TaskGateDecision = null | { readonly block: string; readonly terminate?: boolean };

export interface TaskGateContext {
  /** A tool made the call through TaskToolContext.call, so it can't wait for the owner. */
  readonly nested: boolean;
  /** Aborts once the call's answer no longer matters. */
  readonly signal: AbortSignal;
}

/** Work a task's tools left running past their calls, such as commands moved to the background. */
export interface TaskBackground {
  /** Whether any of it still runs: a run that would end waits for it instead. */
  running(): boolean;
  /** Runtime lines about work that ended unseen since the last take, each given once. */
  takeEnded(): readonly string[];
}

export interface TaskRequest {
  readonly id: string;
  readonly mind: Mind;
  readonly system: string;
  readonly tools: readonly TaskTool[];
  readonly store: TaskStore;
  readonly inbox: TaskInbox;
  readonly meter: TaskMeter;
  /**
   * pi's beforeToolCall: runs before each call whose arguments validated, and may take as long as
   * the owner's answer does. A run stopped meanwhile stored no start, so its resume gates it again.
   */
  readonly gate?: (call: MindToolCall, context: TaskGateContext) => Promise<TaskGateDecision>;
  /** pi's afterToolCall: runs before a result is stored. */
  readonly afterToolCall?: (
    call: MindToolCall,
    result: TaskToolResult,
  ) => Promise<Partial<TaskToolResult> | undefined>;
  /**
   * Awaited before the next request once the spend reached another multiple of
   * `limits.spendPauseUsd`: it resolves to go on, with false never to be asked again.
   */
  readonly onSpend?: (spentUsd: number) => Promise<boolean | undefined>;
  readonly limits: {
    /** Token ceiling per request; 0 leaves the context window to the model's own. */
    readonly contextTokens: number;
    /** 0 never asks. */
    readonly spendPauseUsd: number;
    /** The spend a run before this one was let go past. Default 0. */
    readonly spendOkUsd?: number;
    /**
     * Tool results older than this many tokens of newer context become stubs in the request, half
     * of it at a time. Default 40,000.
     */
    readonly maskAfterTokens?: number;
  };
  /** The summary request compaction sends through `mind`. */
  readonly compaction: { readonly system: string; readonly instructions: string };
  /** Its tools' work past their calls: a run doesn't end while it runs, and hears when it ends. */
  readonly background?: TaskBackground;
  /** Cancels the task: its manager's, never a chat turn's. */
  readonly signal: AbortSignal;
  /** Stops the run where it stands, storing nothing more, for a later run to go on from. */
  readonly leave?: AbortSignal;
  /** Tests stand in for the retry backoff's waits, and the background wait's. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export type TaskEvent =
  | { readonly type: "entry"; readonly entry: TaskEntry }
  | { readonly type: "run"; readonly state: "start" | "end" }
  | { readonly type: "turn"; readonly state: "start" | "end"; readonly turn: number }
  | {
      readonly type: "request";
      readonly state: "start" | "end";
      readonly error?: string;
      readonly retryInMs?: number;
    }
  | { readonly type: "delta"; readonly text: string }
  | {
      readonly type: "tool";
      readonly state: "start" | "update" | "end";
      readonly callId: string;
      readonly name: string;
      readonly text?: string;
      readonly isError?: boolean;
    };

export { runTask } from "./task/loop.ts";
export { UsageMeter, type UsageMeterOptions } from "./task/meter.ts";
export { completeText } from "./task/once.ts";
