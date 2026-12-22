// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/agent/src/agent-loop.ts@ac78a60 and packages/agent/src/agent.ts@ac78a60
//
// A task's run: pi-agent-core's turns on a Mind, with every step stored before it is shown, so a run
// stopped anywhere, or ended and given a new line, goes on from its transcript.
import { abortableSleep, errorText, raceAbort } from "@eidolon/config";
import { withUsageScope } from "@eidolon/providers";
import { canonical } from "../canonical.ts";
import type {
  TaskEntry,
  TaskEntryDraft,
  TaskEvent,
  TaskOutcome,
  TaskRequest,
  TaskTool,
  TaskToolContext,
  TaskToolResult,
} from "../task.ts";
import type { Mind, MindRequest, MindToolCall } from "../types.ts";
import {
  argumentsHead,
  type Block,
  type ContextMessage,
  contextMessages,
  cutOff,
  endedReply,
  estimateTokens,
  filesBefore,
  firstKept,
  messageTokens,
  summaryPrompt,
  summarySlicePrompt,
  taskContext,
  unfinished,
} from "./context.ts";
import { isContextOverflow, isTransient, overflowTokens } from "./errors.ts";
import { hideSecrets } from "./secrets.ts";
import { echoed, validateToolArguments } from "./validate.ts";

/** The waits before each retry of a request that failed for a transient reason. */
const RETRY_DELAYS_MS: readonly number[] = [1_000, 4_000, 15_000];

/** pi's reserveTokens: room left in the context for the reply, a quarter of a smaller window. */
const RESERVE_TOKENS = 16_384;
/** pi's keepRecentTokens. */
const KEEP_TOKENS = 20_000;
const MASK_AFTER_TOKENS = 40_000;
/** Turns making the same calls before each notice that says so, and before the task fails. */
const STALL_TURNS = 3;
const STALL_END = 12;
/** How often a run waiting on its background work looks at it and at its inbox. */
const WAIT_MS = 1000;

const INTERRUPTED =
  "Interrupted before its result was recorded; check the files before trying again.";
/** OpenClaw's result for a sequential call steering skipped. */
const SKIPPED = "Skipped to process an incoming message.";
/** A nested call once the spend question is due: a script could otherwise run far beyond it. */
const SPEND_DUE =
  "The task reached its spend limit: the owner has to let it go on before this call can run.";
const WINDOW_EXCEEDED = "The model's context window was exceeded";
const NESTED_STOPPED = "Stopped before it finished.";
/** How the open steps' notice starts: a stored one, a resumed run's included, is found by it. */
const OPEN_STEPS_LEAD = "Your todo list still has open steps";
/** Entries the worker never reads as a turn: between the notice and its answer, they leave it told. */
const BOOKKEEPING: ReadonlySet<TaskEntry["type"]> = new Set(["compaction", "pause", "resume"]);

type EntryOf<T extends TaskEntry["type"]> = Extract<TaskEntry, { readonly type: T }>;

interface Reply {
  readonly text: string;
  readonly calls: readonly MindToolCall[];
  readonly finishReason: string | null;
}

/** A call a batch answers: on resume, one a restart caught running reruns or is reported. */
interface Pending {
  readonly call: MindToolCall;
  readonly as: "new" | "rerun" | "interrupted";
}

interface Settled {
  readonly call: MindToolCall;
  readonly result: TaskToolResult;
}

interface Turn {
  readonly assistant: EntryOf<"assistant">;
  /** Its calls' results, in the order it made them; null when it made none. */
  readonly batch: readonly Settled[] | null;
}

type Prepared =
  | {
      readonly kind: "run";
      readonly call: MindToolCall;
      readonly tool: TaskTool;
      readonly args: Record<string, unknown>;
    }
  | { readonly kind: "result"; readonly result: TaskToolResult };

/** What one summary request came to: the summary, or the limit it ran past, null when unnamed. */
type Summarized =
  | { readonly text: string }
  | { readonly overflow: Error; readonly limit: number | null };

/** pi's terminate: a batch whose every result asks for it ends the run as a reply with no calls. */
const terminates = (batch: readonly Settled[]): boolean =>
  batch.length > 0 && batch.every(({ result }) => result.terminate === true);

/** A call's arguments as a stall compares and names them; for one that couldn't be read, its text. */
function argumentsOf(call: MindToolCall): string {
  return call.unparsed ?? canonical(call.arguments);
}

/** A turn's calls, in a form two turns making the same calls share. */
function signatureOf(calls: readonly MindToolCall[]): string {
  return calls
    .map((call) => `${call.name} ${argumentsOf(call)}`)
    .sort()
    .join("\n");
}

/** The context's size past which it is compacted. */
function compactAbove(contextTokens: number): number {
  return contextTokens - Math.min(RESERVE_TOKENS, Math.floor(contextTokens / 4));
}

/** The compaction's kept part shrinks with a small context, or it would compact on every turn. */
function keepTokens(contextTokens: number): number {
  return Math.min(KEEP_TOKENS, Math.floor(compactAbove(contextTokens) / 2));
}

/**
 * `mind`'s whole reply to `request`, each piece of its text handed to `onText` as it streams;
 * throws once `signal` aborts, or when the reply never ends.
 */
export async function readReply(
  mind: Mind,
  request: MindRequest,
  signal: AbortSignal,
  onText?: (text: string) => void,
): Promise<Reply> {
  let text = "";
  const calls: MindToolCall[] = [];
  let finishReason: string | null = null;
  for await (const chunk of mind.stream(request)) {
    signal.throwIfAborted();
    if (chunk.type === "text") {
      text += chunk.text;
      if (chunk.text !== "") onText?.(chunk.text);
    } else if (chunk.type === "tool-calls") {
      calls.push(...chunk.calls);
    } else {
      finishReason = chunk.finishReason;
    }
  }
  signal.throwIfAborted();
  // pi's "Stream ended without finish_reason": a failed attempt, which a retry may get past.
  if (!endedReply(finishReason)) {
    throw new Error(
      finishReason === null
        ? "The model's reply ended with no finish reason"
        : `The model's reply ended with finish reason ${JSON.stringify(finishReason)}`,
    );
  }
  return { text, calls, finishReason };
}

class TaskRun {
  readonly #request: TaskRequest;
  readonly #emit: (event: TaskEvent) => void;
  /** Aborts on a cancel and on a leave. */
  readonly #signal: AbortSignal;
  readonly #entries: TaskEntry[] = [];
  /** What every request sends besides its messages: the system prompt and the tools' schemas. */
  readonly #fixedTokens: number;
  #writes: Promise<unknown> = Promise.resolve();
  /** The run has stored its last entry. */
  #closed = false;
  /** Assistant entries so far: the number of the turn that made the latest. */
  #turns = 0;
  /** The last turn's calls, and how many turns running have made them. */
  #repeated: { readonly signature: string; readonly turns: number } = { signature: "", turns: 0 };
  /** The spend the next question is due at. */
  #spendLimit: number;
  #ceiling: number;
  /** Ceiling learned from an overflow on this run/model (never from static config). */
  #learned: number | null = null;
  /** The last request's input as its provider counted it, and as estimated. */
  #counted: { readonly reported: number; readonly estimated: number } | null = null;

  constructor(request: TaskRequest, emit: (event: TaskEvent) => void) {
    this.#request = request;
    this.#emit = emit;
    const { signal, leave } = request;
    this.#signal = leave === undefined ? signal : AbortSignal.any([signal, leave]);
    this.#ceiling =
      request.limits.contextTokens > 0 ? request.limits.contextTokens : Number.POSITIVE_INFINITY;
    this.#spendLimit = this.#spendLimitAfter(request.limits.spendOkUsd ?? 0);
    this.#fixedTokens =
      estimateTokens(request.system) +
      estimateTokens(JSON.stringify(request.tools.map((tool) => tool.schema)));
  }

  async run(): Promise<TaskOutcome | null> {
    this.#emit({ type: "run", state: "start" });
    try {
      const outcome = await this.#run().catch((error: unknown): TaskOutcome => {
        if (!this.#signal.aborted) throw error;
        return { status: "cancelled" };
      });
      await this.#append({ type: "end", outcome }, true);
      this.#emit({ type: "run", state: "end" });
      return outcome;
    } catch (error) {
      if (!this.#left()) throw error;
      await this.#writes;
      return null;
    }
  }

  #left(): boolean {
    return this.#request.leave?.aborted === true;
  }

  async #run(): Promise<TaskOutcome> {
    const stored = await this.#request.store.entries();
    if (stored.length === 0) throw new Error(`Task ${this.#request.id} has no brief`);
    this.#entries.push(...stored);
    const model = this.#modelId();
    for (const entry of stored) {
      if (entry.type !== "compaction" || model === undefined) continue;
      if (entry.learned?.model === model) this.#recordCeiling(entry.learned.tokens);
    }
    this.#turns = stored.filter((entry) => entry.type === "assistant").length;
    if (stored.length === 1) return await this.#loop(null);
    await this.#append({ type: "resume" });
    const last = this.#entries.findLast(
      (entry): entry is EntryOf<"assistant"> => entry.type === "assistant",
    );
    const pending = last === undefined ? [] : this.#pending(last);
    if (last !== undefined && pending.length > 0) {
      return await this.#loop({ assistant: last, pending });
    }
    // pi's continue() from an assistant tail: a request now would answer her own reply, so only a
    // queued line and the background's ends carry the run on, unless that reply can't be the report.
    const tail = taskContext(this.#entries).blocks.at(-1);
    if (
      tail?.kind === "assistant" &&
      tail.entry.calls.length === 0 &&
      unfinished(tail.entry.finishReason) === null &&
      !this.#request.inbox.hasSteering() &&
      !(await this.#waitBackground()) &&
      !(await this.#remindOpenSteps(tail.entry))
    ) {
      return { status: "succeeded", report: tail.entry.text };
    }
    return await this.#loop(null);
  }

  /** `assistant`'s calls with no result yet, and how each is answered. */
  #pending(assistant: EntryOf<"assistant">): Pending[] {
    const after = this.#entries.filter((entry) => entry.seq > assistant.seq);
    const answered = new Set(after.flatMap((e) => (e.type === "tool-result" ? [e.callId] : [])));
    const started = new Set(after.flatMap((e) => (e.type === "tool-start" ? [e.callId] : [])));
    return assistant.calls
      .filter((call) => !answered.has(call.id))
      .map((call): Pending => {
        if (!started.has(call.id)) return { call, as: "new" };
        return { call, as: this.#tool(call.name)?.replay === "safe" ? "rerun" : "interrupted" };
      });
  }

  async #loop(
    resumed: {
      readonly assistant: EntryOf<"assistant">;
      readonly pending: readonly Pending[];
    } | null,
  ): Promise<TaskOutcome> {
    for (let first = true; ; first = false) {
      const turn = first && resumed !== null ? await this.#rerun(resumed) : await this.#turn();
      if ("status" in turn) return turn;
      const stalled = await this.#stalled(turn);
      if (stalled !== null) return stalled;
      if (turn.batch !== null && !terminates(turn.batch)) continue;
      if (this.#request.inbox.hasSteering()) continue;
      const why = turn.batch === null ? unfinished(turn.assistant.finishReason) : null;
      if (why !== null) return { status: "failed", error: why.error };
      if (await this.#waitBackground()) continue;
      if (turn.batch === null && (await this.#remindOpenSteps(turn.assistant))) continue;
      return { status: "succeeded", report: turn.assistant.text };
    }
  }

  /**
   * Stores a notice naming the open steps of the worker's latest plan (TaskTool.openSteps) when
   * `assistant`, a reply with no calls, would end the run, unless that notice is the entry just
   * before it but for bookkeeping: true when it stored one. deepseek-flash ends tasks on "Let me …"
   * with its plan open.
   */
  async #remindOpenSteps(assistant: EntryOf<"assistant">): Promise<boolean> {
    const before = this.#entries.filter((entry) => entry.seq < assistant.seq);
    const last = before.findLast((entry) => !BOOKKEEPING.has(entry.type));
    if (last?.type === "notice" && last.text.startsWith(OPEN_STEPS_LEAD)) return false;
    const plan = before.findLast(
      (entry): entry is EntryOf<"tool-result"> =>
        entry.type === "tool-result" &&
        !entry.isError &&
        this.#tool(entry.name)?.openSteps !== undefined,
    );
    const open = plan === undefined ? [] : (this.#tool(plan.name)?.openSteps?.(plan.details) ?? []);
    if (open.length === 0) return false;
    await this.#append({
      type: "notice",
      text:
        `${OPEN_STEPS_LEAD}: ${open.join("; ")}. A reply with no tool call ends the task, and ` +
        "is its report. Make the next step's call now; if you can't go on, reply with the " +
        "report: what you did, what is left, and why.",
    });
    return true;
  }

  /**
   * While the tools' background work runs, a run that would end waits for it, sending no request:
   * true once one of its ends or a line gives the worker more to do, false once nothing runs.
   */
  async #waitBackground(): Promise<boolean> {
    const background = this.#request.background;
    if (background === undefined) return false;
    for (;;) {
      // Asked first: work that ends after this is either taken now or waited for.
      const running = background.running();
      if ((await this.#takeNotices()) > 0) return true;
      if (!running) return false;
      await (this.#request.sleep ?? abortableSleep)(WAIT_MS, this.#signal);
      this.#signal.throwIfAborted();
      if (this.#request.inbox.hasSteering()) return true;
    }
  }

  /** Stores each line the background gives about work that ended since, as a notice. */
  async #takeNotices(): Promise<number> {
    const background = this.#request.background;
    if (background === undefined) return 0;
    this.#signal.throwIfAborted();
    const lines = background.takeEnded();
    for (const text of lines) await this.#append({ type: "notice", text });
    return lines.length;
  }

  async #turn(): Promise<Turn | TaskOutcome> {
    this.#signal.throwIfAborted();
    await this.#takeLines();
    await this.#takeNotices();
    const turn = ++this.#turns;
    this.#emit({ type: "turn", state: "start", turn });
    try {
      let reply: Reply;
      try {
        reply = await this.#ask();
      } catch (error) {
        if (this.#signal.aborted) throw error;
        return { status: "failed", error: errorText(error) };
      }
      const assistant = await this.#append({
        type: "assistant",
        text: reply.text,
        calls: reply.calls,
        finishReason: reply.finishReason,
      });
      const pending = reply.calls.map((call): Pending => ({ call, as: "new" }));
      return { assistant, batch: await this.#answer(assistant, pending) };
    } finally {
      this.#emit({ type: "turn", state: "end", turn });
    }
  }

  /**
   * Stores the lines that wait for the worker, once the owner is asked about its spend where that is
   * due: one sent while the question waits is read by the next request too.
   */
  async #takeLines(): Promise<void> {
    await this.#checkSpend();
    for (const text of this.#request.inbox.takeSteering()) {
      await this.#append({ type: "steer", text });
    }
  }

  /** Runs `pending`, or tells the model to make them again when the output limit cut them off. */
  async #answer(
    assistant: EntryOf<"assistant">,
    pending: readonly Pending[],
  ): Promise<readonly Settled[] | null> {
    if (pending.length === 0) return null;
    if (cutOff(assistant.finishReason)) return await this.#failTruncated(pending);
    return await this.#runBatch(assistant, pending);
  }

  /** The turn a stop cut short: its calls with no result, and no request. */
  async #rerun({
    assistant,
    pending,
  }: {
    readonly assistant: EntryOf<"assistant">;
    readonly pending: readonly Pending[];
  }): Promise<Turn> {
    const turn = this.#turns;
    this.#emit({ type: "turn", state: "start", turn });
    try {
      // The line the run goes on for may change what those calls should be, so it is read first.
      const batch = this.#request.inbox.hasSteering()
        ? await this.#skip(pending, false)
        : await this.#answer(assistant, pending);
      return { assistant, batch };
    } finally {
      this.#emit({ type: "turn", state: "end", turn });
    }
  }

  #spendLimitAfter(spentUsd: number): number {
    const { onSpend, limits } = this.#request;
    const step = limits.spendPauseUsd;
    if (onSpend === undefined || step <= 0) return Number.POSITIVE_INFINITY;
    return (Math.floor(spentUsd / step) + 1) * step;
  }

  #spendDue(): boolean {
    return this.#request.meter.spentUsd() >= this.#spendLimit;
  }

  /** Waits for the owner before another request, once the spend reached the next multiple. */
  async #checkSpend(): Promise<void> {
    const { onSpend, meter } = this.#request;
    if (onSpend === undefined || !this.#spendDue()) return;
    const spent = meter.spentUsd();
    const again = await raceAbort(onSpend(spent), this.#signal);
    this.#spendLimit = again === false ? Number.POSITIVE_INFINITY : this.#spendLimitAfter(spent);
  }

  /**
   * Tells the worker each time it has made the same calls STALL_TURNS turns running, and fails the
   * task at STALL_END. Identical calls may be a poll, so nothing stops them at first.
   */
  async #stalled({ assistant, batch }: Turn): Promise<TaskOutcome | null> {
    if (batch !== null && terminates(batch)) return null;
    const signature = batch === null ? "" : signatureOf(assistant.calls);
    const turns = signature === this.#repeated.signature ? this.#repeated.turns + 1 : 1;
    this.#repeated = { signature, turns };
    if (signature === "" || turns % STALL_TURNS !== 0) return null;
    const named = assistant.calls
      .map((call) => `${call.name} ${argumentsHead(argumentsOf(call))}`)
      .sort()
      .join("\n");
    if (turns >= STALL_END) {
      return {
        status: "failed",
        error: `It made the same calls ${turns} turns running:\n${named}`,
      };
    }
    await this.#append({
      type: "notice",
      text:
        `You have made the same calls ${turns} turns running:\n${named}\nTry another way. If you ` +
        "can't go on, reply with the report: what you did, what is left, and why.",
    });
    return null;
  }

  /** The context's size: the provider's count for the last request, and an estimate since. */
  #view(): {
    readonly messages: ContextMessage[];
    readonly tokens: number;
    readonly sized: number;
  } {
    const maskAfter = this.#request.limits.maskAfterTokens ?? MASK_AFTER_TOKENS;
    const messages = contextMessages(taskContext(this.#entries), maskAfter, this.#request.tools);
    const tokens =
      this.#fixedTokens + messages.reduce((sum, message) => sum + messageTokens(message), 0);
    const counted = this.#counted;
    const sized = counted === null ? tokens : counted.reported + tokens - counted.estimated;
    return { messages, tokens, sized };
  }

  /** The turn's request, compacted first when the context calls for it. */
  async #ask(): Promise<Reply> {
    let view = this.#view();
    if (view.sized > compactAbove(this.#ceiling) && (await this.#compact(view.sized))) {
      view = this.#view();
    }
    for (let compacted = false; ; compacted = true) {
      let overflow: Error;
      let size = view.sized;
      try {
        const reply = await this.#send(
          this.#request.system,
          view.messages,
          this.#request.tools.map((tool) => tool.schema),
          true,
        );
        const reported = this.#request.meter.lastInputTokens();
        this.#counted = reported === null ? null : { reported, estimated: view.tokens };
        if (reply.finishReason !== "model_context_window_exceeded") return reply;
        if (reported !== null && reported > 0) size = reported;
        this.#recordCeiling(size + Math.max(0, this.#request.meter.lastOutputTokens?.() ?? 0));
        overflow = new Error(WINDOW_EXCEEDED);
      } catch (error) {
        if (this.#signal.aborted || !isContextOverflow(error)) throw error;
        this.#recordCeiling(overflowTokens(error) ?? size);
        overflow = error as Error;
      }
      if (compacted || !(await this.#compact(size))) throw overflow;
      view = this.#view();
    }
  }

  /** One request, sent again after each transient failure. `live`: the task's own, with events. */
  async #send(
    system: string,
    messages: readonly ContextMessage[],
    tools: MindRequest["tools"],
    live: boolean,
  ): Promise<Reply> {
    const report = (event: TaskEvent): void => {
      if (live) this.#emit(event);
    };
    for (let retries = 0; ; retries++) {
      await this.#checkSpend();
      report({ type: "request", state: "start" });
      this.#request.meter.requestStarted?.();
      try {
        const reply = await this.#stream({ system, messages, tools, signal: this.#signal }, live);
        report({ type: "request", state: "end" });
        return reply;
      } catch (error) {
        if (this.#signal.aborted) {
          report({ type: "request", state: "end" });
          throw this.#signal.reason;
        }
        const retryInMs =
          isContextOverflow(error) || !isTransient(error) ? undefined : RETRY_DELAYS_MS[retries];
        const text = errorText(error);
        report(
          retryInMs === undefined
            ? { type: "request", state: "end", error: text }
            : { type: "request", state: "end", error: text, retryInMs },
        );
        if (retryInMs === undefined) throw error;
        await (this.#request.sleep ?? abortableSleep)(retryInMs, this.#signal);
        this.#signal.throwIfAborted();
      }
    }
  }

  async #stream(request: MindRequest, live: boolean): Promise<Reply> {
    const onText = live ? (text: string) => this.#emit({ type: "delta", text }) : undefined;
    const reply = await readReply(this.#request.mind, request, this.#signal, onText);
    // Only a whole reply: a cut stream seldom carries its usage, and its retry may.
    this.#request.meter.requestEnded();
    return reply;
  }

  #modelId(): string | undefined {
    const raw = this.#request.meter.modelId?.();
    return raw !== undefined && raw !== "" ? raw : undefined;
  }

  #recordCeiling(tokens: number): void {
    if (!(tokens > 0) || !Number.isFinite(tokens)) return;
    this.#ceiling = Math.min(this.#ceiling, tokens);
    this.#learned = this.#learned === null ? tokens : Math.min(this.#learned, tokens);
  }

  /**
   * Summarizes what came before the newest blocks, through the task's mind with no tools, and
   * stores it. False when the newest blocks are all there is.
   */
  async #compact(tokensBefore: number): Promise<boolean> {
    const context = taskContext(this.#entries);
    const window = Number.isFinite(this.#ceiling) ? this.#ceiling : tokensBefore;
    const first = firstKept(context.blocks, keepTokens(window));
    const kept = context.blocks[first];
    if (first === 0 || kept === undefined) return false;
    const { system, instructions } = this.#request.compaction;
    const systemTokens = estimateTokens(system);
    const older = context.blocks.slice(0, first);
    const model = this.#modelId();
    let budget = Math.max(256, compactAbove(window) - systemTokens);
    let summary = context.compaction?.summary ?? null;
    let start = 0;
    let offset = 0;
    let overflows = 0;
    while (start < older.length) {
      const chunk = this.#nextSummaryChunk(
        older,
        start,
        offset,
        kept.seq,
        summary,
        instructions,
        budget,
      );
      if (chunk === null) throw new Error(`Compaction failed. ${WINDOW_EXCEEDED}`);
      const made = await this.#summarize(system, chunk.prompt);
      if ("overflow" in made) {
        if (made.limit !== null) this.#recordCeiling(made.limit);
        const shrunk = this.#shrinkCompactionBudget(
          overflows,
          made.limit,
          estimateTokens(chunk.prompt),
          budget,
          systemTokens,
          chunk.singleBlock,
        );
        if (shrunk === null) throw made.overflow;
        overflows++;
        budget = shrunk;
        continue;
      }
      summary = made.text;
      overflows = 0;
      start = chunk.end;
      offset = chunk.nextOffset;
      // A block summarized in slices leaves the context only once its last one is in the summary.
      if (offset > 0) continue;
      await this.#append({
        type: "compaction",
        summary,
        firstKeptSeq: chunk.nextSeq,
        files: chunk.files,
        tokensBefore,
        ...(this.#learned !== null && model !== undefined
          ? { learned: { tokens: this.#learned, model } }
          : {}),
      });
      this.#counted = null;
    }
    // Its own spend may have brought the question, before the request it made room for.
    await this.#takeLines();
    return true;
  }

  async #summarize(system: string, prompt: string): Promise<Summarized> {
    let reply: Reply;
    try {
      reply = await this.#send(system, [{ role: "user", content: prompt }], [], false);
    } catch (error) {
      if (this.#signal.aborted || !isContextOverflow(error)) throw error;
      return { overflow: error as Error, limit: overflowTokens(error) };
    }
    if (reply.finishReason === "model_context_window_exceeded") {
      const input = this.#request.meter.lastInputTokens() ?? 0;
      const output = Math.max(0, this.#request.meter.lastOutputTokens?.() ?? 0);
      return {
        overflow: new Error(`Compaction failed. ${WINDOW_EXCEEDED}`),
        limit: input > 0 ? input + output : null,
      };
    }
    const why = unfinished(reply.finishReason);
    if (why !== null) throw new Error(`Compaction failed. ${why.error}`);
    const text = reply.text.trim();
    if (text === "") throw new Error("Compaction returned no summary");
    return { text };
  }

  #shrinkCompactionBudget(
    overflows: number,
    learned: number | null,
    promptTokens: number,
    budget: number,
    systemTokens: number,
    singleBlock: boolean,
  ): number | null {
    if (overflows >= 2) return null;
    const learnedBudget =
      learned !== null && learned > 0 ? compactAbove(learned) - systemTokens : budget;
    const shrunk = Math.max(256, Math.floor(Math.min(budget, learnedBudget, promptTokens) * 0.6));
    if (shrunk >= budget && singleBlock) return null;
    return shrunk;
  }

  #nextSummaryChunk(
    older: readonly Block[],
    start: number,
    offset: number,
    keptSeq: number,
    summary: string | null,
    instructions: string,
    budget: number,
  ): {
    readonly end: number;
    readonly nextOffset: number;
    readonly nextSeq: number;
    readonly files: { readonly read: readonly string[]; readonly written: readonly string[] };
    readonly prompt: string;
    readonly singleBlock: boolean;
  } | null {
    const seqAfter = (end: number): number =>
      end < older.length ? (older[end] as Block).seq : keptSeq;
    const chunkFiles = (nextSeq: number) => filesBefore(this.#entries, nextSeq);

    if (offset === 0) {
      const fullFiles = chunkFiles(keptSeq);
      const fullPrompt = summaryPrompt(older.slice(start), summary, fullFiles, instructions);
      if (estimateTokens(fullPrompt) <= budget) {
        return {
          end: older.length,
          nextOffset: 0,
          nextSeq: keptSeq,
          files: fullFiles,
          prompt: fullPrompt,
          singleBlock: older.length - start === 1,
        };
      }
      const singleSeq = seqAfter(start + 1);
      const singleFiles = chunkFiles(singleSeq);
      const singlePrompt = summaryPrompt(
        older.slice(start, start + 1),
        summary,
        singleFiles,
        instructions,
      );
      if (estimateTokens(singlePrompt) <= budget) {
        let lo = start + 1;
        let hi = older.length - 1;
        let bestPrompt = singlePrompt;
        let bestFiles = singleFiles;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          const nextSeq = seqAfter(mid);
          const files = chunkFiles(nextSeq);
          const prompt = summaryPrompt(older.slice(start, mid), summary, files, instructions);
          if (estimateTokens(prompt) <= budget) {
            lo = mid;
            bestPrompt = prompt;
            bestFiles = files;
          } else {
            hi = mid - 1;
          }
        }
        return {
          end: lo,
          nextOffset: 0,
          nextSeq: seqAfter(lo),
          files: bestFiles,
          prompt: bestPrompt,
          singleBlock: lo === start + 1,
        };
      }
    }

    // One block alone exceeds budget (or continues an earlier slice): summarize it in sequential
    // slices.
    const nextSeq = seqAfter(start + 1);
    const files = chunkFiles(nextSeq);
    const slice = summarySlicePrompt(
      older[start] as Block,
      offset,
      summary,
      files,
      instructions,
      budget,
    );
    if (slice === null) return null;
    const finished = slice.nextOffset >= slice.total;
    return {
      end: finished ? start + 1 : start,
      nextOffset: finished ? 0 : slice.nextOffset,
      nextSeq,
      files,
      prompt: slice.prompt,
      singleBlock: true,
    };
  }

  #tool(name: string): TaskTool | undefined {
    return this.#request.tools.find((tool) => tool.schema.name === name);
  }

  /** pi: the calls of a reply the output limit cut off may hold cut arguments, so none runs. */
  async #failTruncated(pending: readonly Pending[]): Promise<readonly Settled[]> {
    const settled: Settled[] = [];
    for (const { call } of pending) {
      this.#toolStart(call);
      const content =
        `Tool call "${call.name}" was not executed: the response hit the output token limit, ` +
        "so its arguments may be truncated. Re-issue the tool call with complete arguments.";
      settled.push(await this.#settle(call, { content, isError: true }));
    }
    return settled;
  }

  /** In parallel, unless a call's tool runs alone (pi's executionMode). */
  #runBatch(
    assistant: EntryOf<"assistant">,
    pending: readonly Pending[],
  ): Promise<readonly Settled[]> {
    const sequential = pending.some(
      ({ call }) => this.#tool(call.name)?.executionMode === "sequential",
    );
    return sequential ? this.#runSequential(assistant, pending) : this.#runParallel(pending);
  }

  /**
   * One call at a time. Once one of the reply's calls has started or been answered, a waiting line
   * skips the rest (OpenClaw's queue steering).
   */
  async #runSequential(
    assistant: EntryOf<"assistant">,
    pending: readonly Pending[],
  ): Promise<readonly Settled[]> {
    const settled: Settled[] = [];
    const resumed = this.#entries.some(
      (entry) => entry.type === "tool-start" && entry.seq > assistant.seq,
    );
    const steered = (): boolean =>
      (resumed || settled.length > 0) && this.#request.inbox.hasSteering();
    for (const [at, item] of pending.entries()) {
      if (steered()) {
        settled.push(...(await this.#skip(pending.slice(at), false)));
        break;
      }
      const prepared = await this.#prepare(item);
      if (prepared.kind === "result") {
        settled.push(await this.#settle(item.call, prepared.result));
        continue;
      }
      if (steered()) {
        settled.push(...(await this.#skip(pending.slice(at), true)));
        break;
      }
      settled.push(await this.#execute(prepared));
    }
    return settled;
  }

  /**
   * pi's parallel batch: each call through the gate in order. One let through runs at once, not
   * after the rest, whose gates may be waiting for the owner.
   */
  async #runParallel(pending: readonly Pending[]): Promise<readonly Settled[]> {
    const running: Promise<Settled>[] = [];
    try {
      for (const item of pending) {
        const prepared = await this.#prepare(item);
        const settling =
          prepared.kind === "result"
            ? this.#settle(item.call, prepared.result)
            : this.#execute(prepared);
        // Read below: one that fails while a later gate still waits mustn't go unhandled.
        settling.catch(() => {});
        running.push(settling);
      }
    } finally {
      await Promise.allSettled(running);
    }
    return await Promise.all(running);
  }

  /** Answers each of `items` without running it; `announced`: the first's start is shown. */
  async #skip(items: readonly Pending[], announced: boolean): Promise<Settled[]> {
    const settled: Settled[] = [];
    for (const [at, { call, as }] of items.entries()) {
      if (at > 0 || !announced) this.#toolStart(call);
      const result: TaskToolResult =
        as === "new"
          ? {
              content: SKIPPED,
              isError: true,
              details: { status: "skipped", deniedReason: "steering" },
            }
          : { content: INTERRUPTED, isError: true };
      settled.push(await this.#settle(call, result));
    }
    return settled;
  }

  /** pi's prepareToolCall: the call's tool, its arguments validated, and the gate's word on it. */
  async #prepare({ call, as }: Pending): Promise<Prepared> {
    this.#signal.throwIfAborted();
    this.#toolStart(call);
    if (as === "interrupted")
      return { kind: "result", result: { content: INTERRUPTED, isError: true } };
    if (call.unparsed !== undefined) {
      const content =
        `Tool call "${call.name}" wasn't run: its arguments aren't a JSON object.\n\n` +
        `Received arguments:\n${echoed(call.unparsed)}`;
      return { kind: "result", result: { content, isError: true } };
    }
    const tool = this.#tool(call.name);
    if (tool === undefined) {
      return { kind: "result", result: { content: `Tool ${call.name} not found`, isError: true } };
    }
    try {
      const args = validateToolArguments(
        tool.schema,
        tool.prepareArguments?.(call.arguments) ?? call.arguments,
      );
      // A rerun was let through before the restart.
      const gate = as === "new" ? this.#request.gate : undefined;
      const decision =
        gate === undefined
          ? null
          : await raceAbort(
              gate({ ...call, arguments: args }, { nested: false, signal: this.#signal }),
              this.#signal,
            );
      if (decision !== null) {
        const content = decision.block || "Tool execution was blocked";
        const result: TaskToolResult = decision.terminate
          ? { content, isError: true, terminate: true }
          : { content, isError: true };
        return { kind: "result", result };
      }
      return { kind: "run", call, tool, args };
    } catch (error) {
      if (this.#signal.aborted) throw this.#signal.reason;
      return { kind: "result", result: { content: errorText(error), isError: true } };
    }
  }

  /** Stores the intent to run `call`, runs it, and stores its result. */
  async #execute({ call, tool, args }: Extract<Prepared, { kind: "run" }>): Promise<Settled> {
    await this.#append({ type: "tool-start", callId: call.id, name: call.name });
    this.#signal.throwIfAborted();
    let open = true;
    let nested = 0;
    const context: TaskToolContext = {
      signal: this.#signal,
      onUpdate: (text) => {
        if (open)
          this.#emit({ type: "tool", state: "update", callId: call.id, name: call.name, text });
      },
      steered: () => this.#request.inbox.hasSteering(),
      call: (name, nestedArgs, signal) => this.#nested(call, ++nested, name, nestedArgs, signal),
    };
    let result: TaskToolResult;
    try {
      result = await raceAbort(tool.execute(args, context), this.#signal);
    } catch (error) {
      if (this.#signal.aborted) throw this.#signal.reason;
      result = { content: errorText(error), isError: true };
    } finally {
      open = false;
    }
    return await this.#settle(call, await this.#after({ ...call, arguments: args }, result));
  }

  /** pi's afterToolCall: it may replace the content, details or isError, or set terminate. */
  async #after(call: MindToolCall, result: TaskToolResult): Promise<TaskToolResult> {
    const hook = this.#request.afterToolCall;
    if (hook === undefined) return result;
    try {
      const override = await raceAbort(hook(call, result), this.#signal);
      if (override === undefined) return result;
      return {
        ...result,
        content: override.content ?? result.content,
        details: override.details ?? result.details,
        isError: override.isError ?? result.isError,
        terminate: override.terminate ?? result.terminate,
      };
    } catch (error) {
      if (this.#signal.aborted) throw this.#signal.reason;
      return { content: errorText(error), isError: true };
    }
  }

  /**
   * The `n`th call `outer`'s tool made through its context: #prepare's and #execute's steps, with
   * nothing stored or shown. A due spend question fails it; `signal` stops it early, and the run's
   * abort throws.
   */
  async #nested(
    outer: MindToolCall,
    n: number,
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<TaskToolResult> {
    this.#signal.throwIfAborted();
    const stop = signal === undefined ? this.#signal : AbortSignal.any([this.#signal, signal]);
    const failed = (content: string): TaskToolResult => ({ content, isError: true });
    if (this.#spendDue()) return failed(SPEND_DUE);
    const tool = this.#tool(name);
    if (tool === undefined) return failed(`Tool ${name} not found`);
    try {
      const checked = validateToolArguments(tool.schema, tool.prepareArguments?.(args) ?? args);
      const call: MindToolCall = { id: `${outer.id}:${n}`, name, arguments: checked };
      const { gate } = this.#request;
      const decision =
        gate === undefined
          ? null
          : await raceAbort(gate(call, { nested: true, signal: stop }), stop);
      if (decision !== null) return failed(decision.block || "Tool execution was blocked");
      let result: TaskToolResult;
      try {
        result = await raceAbort(tool.execute(checked, { signal: stop, onUpdate: () => {} }), stop);
      } catch (error) {
        if (stop.aborted) throw error;
        result = { content: errorText(error), isError: true };
      }
      const { terminate: _, ...heard } = await this.#after(call, result);
      return heard;
    } catch (error) {
      if (this.#signal.aborted) throw this.#signal.reason;
      return failed(signal?.aborted ? NESTED_STOPPED : errorText(error));
    }
  }

  async #settle(call: MindToolCall, result: TaskToolResult): Promise<Settled> {
    const isError = result.isError === true;
    await this.#append({
      type: "tool-result",
      callId: call.id,
      name: call.name,
      content: hideSecrets(result.content),
      isError,
      ...(result.details === undefined ? {} : { details: result.details }),
      ...(result.files === undefined ? {} : { files: result.files }),
    });
    this.#emit({ type: "tool", state: "end", callId: call.id, name: call.name, isError });
    return { call, result };
  }

  #toolStart(call: MindToolCall): void {
    this.#emit({ type: "tool", state: "start", callId: call.id, name: call.name });
  }

  /**
   * Stores `draft`, one write at a time in call order, then shows it. `last`: nothing is stored
   * after it, so a tool still running when the run ends never adds its result.
   */
  async #append<D extends TaskEntryDraft>(draft: D, last = false): Promise<D & TaskEntry> {
    if (this.#closed) throw new Error("The task's run has ended");
    if (last) this.#closed = true;
    const write = this.#writes.then(() => {
      if (this.#left()) throw this.#signal.reason;
      return this.#request.store.append(draft);
    });
    this.#writes = write.catch(() => {});
    const entry = (await write) as D & TaskEntry;
    this.#entries.push(entry);
    this.#emit({ type: "entry", entry });
    return entry;
  }
}

/**
 * Runs task `request.id` from its store: a store holding only its brief starts, any other goes on.
 * Resolves with the outcome, stored first: `cancelled` once `request.signal` aborts, and null, with
 * nothing stored, once `request.leave` does. Each entry is stored before `onEvent` is told of it.
 * Its requests are billed as source "task", session `request.id`.
 */
export function runTask(
  request: TaskRequest,
  onEvent: (event: TaskEvent) => void = () => {},
): Promise<TaskOutcome | null> {
  const run = new TaskRun(request, onEvent);
  return withUsageScope({ source: "task", session: request.id }, () => run.run());
}
