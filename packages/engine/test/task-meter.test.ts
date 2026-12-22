// A task's meter, which its runner and the loop share: the spend its mind's usage records add up
// to, and what the loop makes of it as a context is compacted.
import { consoleSink, type LogRecord, logger } from "@eidolon/config";
import { ProviderHttpError, type UsageRecord } from "@eidolon/providers";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { estimateTokens } from "../src/task/context.ts";
import { type TaskEntryDraft, UsageMeter } from "../src/task.ts";
import type { MindChunk } from "../src/types.ts";
import {
  BRIEF,
  call,
  calls,
  drain,
  FakeMeter,
  MemoryStore,
  result,
  type Script,
  ScriptedMind,
  says,
  taskRequest,
  tool,
  userLines,
} from "./task-fakes.ts";

const UNPRICED = "No price is known for test/model at openrouter";
const UNREPORTED = "No usage was reported for test/model at openrouter";

/** A request's usage as createMind's tap hands it on; a null cost is one no price was known for. */
function record(
  costUsd: number | null,
  units: UsageRecord["units"] = { inputTokens: 100 },
): UsageRecord {
  return {
    role: "assistant",
    provider: "openrouter",
    model: "test/model",
    units,
    category: "llm",
    at: 0,
    source: "task",
    session: "task-1",
    costUsd,
    costSource: costUsd === null ? "unpriced" : "reported",
  };
}

function meter(spentUsd = 0): UsageMeter {
  return new UsageMeter({ account: "openrouter", model: "test/model", spentUsd });
}

/** A task several reads in, as a restart left it. */
function history(turns: readonly string[] = ["a", "b", "c"], chars = 40_000): MemoryStore {
  const drafts: TaskEntryDraft[] = [{ type: "brief", brief: BRIEF }];
  for (const value of turns) {
    drafts.push(
      { type: "assistant", text: "", calls: [call(`c-${value}`, "read", { value })] },
      { type: "tool-start", callId: `c-${value}`, name: "read" },
      {
        type: "tool-result",
        callId: `c-${value}`,
        name: "read",
        content: "x".repeat(chars),
        isError: false,
      },
    );
  }
  return new MemoryStore(...drafts);
}

const overflow = () =>
  new ProviderHttpError("anthropic", 400, "prompt is too long: 213462 tokens > 200000 maximum");

let logs: LogRecord[] = [];

beforeEach(() => {
  logs = [];
  logger.setSink((entry) => logs.push(entry));
});

afterEach(() => {
  logger.setSink(consoleSink);
});

const warnings = (): string[] =>
  logs.filter((entry) => entry.level === "WARNING").map((entry) => entry.message);

describe("UsageMeter", () => {
  test("sums the records' costs from where the task stood, and warns once of one it can't price", () => {
    const counted = meter(0.5);
    counted.tap(record(0.25));
    counted.tap(record(null));
    counted.tap(record(null));
    counted.tap({ ...record(0.1), costSource: "estimated" });
    expect(counted.spentUsd()).toBeCloseTo(0.85, 10);
    expect(counted.unpriced()).toBe(UNPRICED);
    expect(warnings()).toEqual([`${UNPRICED}, so the task's spend pauses can't count it`]);
  });

  test("counts the last request's whole input, what its provider cached included, plus output tokens", () => {
    const counted = meter();
    expect([counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([null, null]);
    counted.tap(record(0, { inputTokens: 300, cachedTokens: 9000, cacheWriteTokens: 700 }));
    expect([counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([10_000, null]);
    counted.tap(record(0, { inputTokens: 40, outputTokens: 5 }));
    expect([counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([40, 5]);
    counted.tap(record(0, { outputTokens: 5 }));
    expect([counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([null, 5]);
  });

  test("requestStarted clears per-attempt input, output, and record count without losing spend", () => {
    const counted = meter(0.5);
    counted.tap(record(0.25, { inputTokens: 1_000, outputTokens: 500 }));
    counted.requestStarted();
    expect([counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([null, null]);
    counted.requestEnded();
    expect(counted.unpriced()).toBe(UNREPORTED);
    expect(counted.spentUsd()).toBeCloseTo(0.75, 10);
  });

  test("a request that ended with no usage record is one it can't count, its input unknown", () => {
    const counted = meter(0.5);
    counted.tap(record(0.25, { inputTokens: 40, outputTokens: 12 }));
    counted.requestEnded();
    expect([counted.unpriced(), counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([
      null,
      40,
      12,
    ]);
    // A server that ignores stream_options.include_usage.
    counted.requestEnded();
    expect([counted.unpriced(), counted.lastInputTokens(), counted.lastOutputTokens()]).toEqual([
      UNREPORTED,
      null,
      null,
    ]);
    // The first it couldn't count says why.
    counted.tap(record(null));
    counted.requestEnded();
    counted.requestEnded();
    expect(counted.unpriced()).toBe(UNREPORTED);
    expect(counted.spentUsd()).toBeCloseTo(0.75, 10);
    expect(warnings()).toEqual([`${UNREPORTED}, so the task's spend pauses can't count it`]);
  });

  test("counts every request a priced model reports", () => {
    const counted = meter();
    for (const cost of [0.01, 0, 0.02]) {
      counted.tap(record(cost));
      counted.requestEnded();
    }
    expect(counted.unpriced()).toBeNull();
    expect(counted.spentUsd()).toBeCloseTo(0.03, 10);
    expect(warnings()).toEqual([]);
  });

  /** A web search's record, as its searcher hands it to the meter's charge. */
  const search = (costUsd: number | null): UsageRecord => ({
    ...record(costUsd, { inputTokens: 1668, outputTokens: 186, searches: 1 }),
    role: "search",
    category: "search",
    model: "exa",
  });

  test("a charge adds to the spend and leaves the context's size alone", () => {
    const counted = meter(0.5);
    counted.tap(record(0.25, { inputTokens: 40_000 }));
    counted.charge(search(0.0073));
    expect(counted.spentUsd()).toBeCloseTo(0.7573, 10);
    expect(counted.lastInputTokens()).toBe(40_000);
    expect(counted.unpriced()).toBeNull();
  });

  test("a charge with no cost makes the task's spend uncountable, naming what it couldn't price", () => {
    const counted = meter();
    counted.charge(search(null));
    expect(counted.unpriced()).toBe("No price is known for exa at openrouter");
    expect(counted.spentUsd()).toBe(0);
  });

  test("a request outside its mind's that came back with no usage, a review's, can't be counted", () => {
    const counted = meter();
    counted.charge(record(0.01, { inputTokens: 900 }));
    expect(counted.unpriced()).toBeNull();
    counted.unreported();
    expect(counted.unpriced()).toBe(UNREPORTED);
    expect(counted.spentUsd()).toBeCloseTo(0.01, 10);
  });

  test("a charge between requests doesn't stand for a request that reported no usage", () => {
    const counted = meter();
    counted.tap(record(0.01, { inputTokens: 900 }));
    counted.requestEnded();
    // A search runs among the reply's calls, then the next request reports nothing.
    counted.charge(search(0.0073));
    counted.requestEnded();
    expect(counted.unpriced()).toBe(UNREPORTED);
    expect(counted.lastInputTokens()).toBeNull();
    expect(counted.spentUsd()).toBeCloseTo(0.0173, 10);
  });
});

describe("runTask's meter", () => {
  const CUT: readonly MindChunk[] = [
    { type: "text", text: "partial" },
    { type: "done", finishReason: "model_context_window_exceeded" },
  ];

  test("a summary's cost counts: the spend question comes before the request after it, which reads a line sent while it waits", async () => {
    const spending = new FakeMeter();
    const sent: string[] = [];
    const mind = new ScriptedMind([says("done")], {
      summaries: [says("SUMMARY")],
      after: ({ system }) => {
        sent.push(system);
        spending.spent += 1;
      },
    });
    const request = taskRequest(mind, {
      store: history(),
      tools: [tool("read")],
      meter: spending,
      limits: { contextTokens: 30_000, spendPauseUsd: 1, maskAfterTokens: 1e9 },
      onSpend: async (spentUsd) => {
        sent.push(`asked at ${spentUsd}`);
        request.inbox.steering.push("use blue");
      },
    });
    expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "done" });
    expect(sent).toEqual(["You summarize.", "asked at 1", "You do the work."]);
    expect(userLines(mind.requests[0]).at(-1)).toBe("use blue");
  });

  test("hears of each request whose reply came back whole, a summary's included, never a failed attempt's", async () => {
    const counted = new FakeMeter();
    const seen: number[] = [];
    const noting =
      (reply: readonly MindChunk[] | Error): Script =>
      () => {
        seen.push(counted.ended);
        if (reply instanceof Error) throw reply;
        return reply;
      };
    const mind = new ScriptedMind(
      [
        noting(overflow()),
        noting(new TypeError("fetch failed")),
        noting([{ type: "text", text: "Rea" }]),
        noting(calls([call("c1", "read")])),
        noting(says("done")),
      ],
      { summaries: [noting(says("SUMMARY"))] },
    );
    const request = taskRequest(mind, {
      store: history(),
      tools: [tool("read")],
      meter: counted,
      sleep: async () => {},
    });
    expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "done" });
    // The overflow, the summary, a network error, a reply with no finish reason, the calls, the report.
    expect(seen).toEqual([0, 0, 1, 1, 1, 2]);
    expect(counted.ended).toBe(3);
  });

  test("does not leak outputTokens from a failed attempt into a retry's model_context_window_exceeded ceiling", async () => {
    const counted = meter();
    const reader = tool("read", async () => result("x".repeat(40_000)));
    const mind = new ScriptedMind(
      [
        calls([call("c-a", "read", { value: "a" })]),
        calls([call("c-b", "read", { value: "b" })]),
        () => {
          counted.tap(record(0.01, { inputTokens: 20_000, outputTokens: 20_000 }));
          throw new TypeError("fetch failed");
        },
        CUT,
        calls([call("c-c", "read", { value: "c" })]),
        says("done"),
      ],
      {
        summaries: [says("SUMMARY-1"), says("SUMMARY-2")],
        after: (req) => {
          if (req.system === "You summarize.") counted.tap(record(0.01, { inputTokens: 500 }));
        },
      },
    );
    const { outcome } = await drain(
      taskRequest(mind, {
        tools: [reader],
        meter: counted,
        sleep: async () => {},
        limits: { contextTokens: 0, spendPauseUsd: 0, maskAfterTokens: 1e9 },
      }),
    );
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    // Retry emitted no usage, so #ceiling came from view.sized (~20k) without Attempt 1's 20k
    // output tokens -> compactAbove (~15k) triggers proactive SUMMARY-2 before c-c's follow-up.
    expect(mind.summaryRequests).toHaveLength(2);
  });

  test("a turn too large for one summary is summarized in slices, kept whole until the last is in", async () => {
    const calls25 = Array.from({ length: 25 }, (_, i) =>
      call(`r-${i}`, "read", { value: `t${i}` }),
    );
    const store = new MemoryStore({ type: "brief", brief: BRIEF });
    const sizedReader = tool("read", async (args) => {
      const value = String(args.value);
      const size = value === "keep" ? 20_000 : 2_000;
      return result(`${value}:${"x".repeat(size)}`, {
        files: { read: [`/tmp/todo/${value}.txt`] },
      });
    });
    const mind = new ScriptedMind(
      [
        calls(calls25),
        calls([call("c-keep", "read", { value: "keep" })]),
        new ProviderHttpError("anthropic", 400, "prompt is too long: 16000 tokens > 8192 maximum"),
        says("done"),
      ],
      { summaries: Array.from({ length: 10 }, (_, i) => says(`SUMMARY-${i + 1}`)) },
    );
    const { outcome } = await drain(
      taskRequest(mind, {
        store,
        tools: [sizedReader],
        meter: meter(),
        limits: { contextTokens: 0, spendPauseUsd: 0, maskAfterTokens: 1e9 },
      }),
    );
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    const [bigTurn, kept] = store.of("assistant");
    // The brief alone, then the whole of the turn once its last slice is summarized.
    expect(store.of("compaction")).toMatchObject([
      { summary: "SUMMARY-1", firstKeptSeq: bigTurn?.seq },
      { summary: `SUMMARY-${mind.summaryRequests.length}`, firstKeptSeq: kept?.seq },
    ]);
    expect(mind.summaryRequests.length).toBeGreaterThan(3);
    const prompts = mind.summaryRequests.map((entry) =>
      String((entry.messages[0] as { content?: string } | undefined)?.content),
    );
    expect(prompts.filter((p) => p.includes("[Tool result]: t0:"))).toHaveLength(1);
    expect(prompts.some((p) => p.includes("[Tool result]: t24:"))).toBe(true);
  });

  test("a summary its own request can't fit is asked for again in smaller ones", async () => {
    const store = history(
      Array.from({ length: 10 }, (_, i) => `t${i}`),
      8_000,
    );
    const counted = meter();
    let requests = 0;
    const mind = new ScriptedMind([says("done")], {
      summaries: [CUT, ...Array.from({ length: 12 }, (_, i) => says(`SUMMARY-${i + 1}`))],
      after: () => {
        counted.tap(record(0, ++requests === 1 ? { inputTokens: 5_000, outputTokens: 3_192 } : {}));
      },
    });
    const { outcome } = await drain(
      taskRequest(mind, {
        store,
        meter: counted,
        limits: { contextTokens: 8_192, spendPauseUsd: 0, maskAfterTokens: 1e9 },
      }),
    );
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    const [first = 0, ...rest] = mind.summaryRequests.map((entry) =>
      estimateTokens(String((entry.messages[0] as { content?: string } | undefined)?.content)),
    );
    expect(rest.length).toBeGreaterThan(1);
    for (const tokens of rest) expect(tokens).toBeLessThan(first * 0.7);
  });

  test("a context limit learned from an overflow holds for the task's later runs on that model alone", async () => {
    const small = new UsageMeter({ account: "openrouter", model: "small-8k" });
    const store = new MemoryStore({ type: "brief", brief: BRIEF });
    const reader = tool("read", async () => result("x".repeat(20_000)));
    const limits = { contextTokens: 0, spendPauseUsd: 0, maskAfterTokens: 1e9 };
    const learning = new ScriptedMind(
      [
        calls([call("c-a", "read", { value: "a" })]),
        calls([call("c-b", "read", { value: "b" })]),
        new ProviderHttpError("anthropic", 400, "prompt is too long: 9000 tokens > 8192 maximum"),
        says("done"),
      ],
      { summaries: [says("SUMMARY-8K")] },
    );
    await drain(taskRequest(learning, { store, tools: [reader], meter: small, limits }));
    expect(store.of("compaction").at(-1)?.learned).toEqual({
      tokens: 8_192,
      model: "openrouter/small-8k",
    });

    const continued = async (model: string): Promise<number> => {
      const mind = new ScriptedMind(
        [
          calls([call("c-c", "read", { value: "c" })]),
          calls([call("c-d", "read", { value: "d" })]),
          says("done"),
        ],
        { summaries: [says("SUMMARY-1"), says("SUMMARY-2"), says("SUMMARY-3")] },
      );
      const request = taskRequest(mind, {
        store: new MemoryStore(...store.list),
        tools: [reader],
        meter: new UsageMeter({ account: "openrouter", model }),
        limits,
      });
      request.inbox.steering.push("Read two more");
      expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "done" });
      return mind.summaryRequests.length;
    };
    expect(await continued("small-8k")).toBeGreaterThan(0);
    expect(await continued("large-200k")).toBe(0);

    // One of the settings' own isn't learned: a later run without it isn't held to it.
    const capped = history();
    const cappedMind = new ScriptedMind([says("done")], { summaries: [says("SUMMARY-CFG")] });
    await drain(
      taskRequest(cappedMind, {
        store: capped,
        meter: meter(),
        limits: { ...limits, contextTokens: 30_000 },
      }),
    );
    expect(capped.of("compaction")).toHaveLength(1);
    expect(capped.of("compaction")[0]?.learned).toBeUndefined();
  });
});
