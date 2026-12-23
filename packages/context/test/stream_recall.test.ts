import type { LogRecord } from "@eidolon/config";
import type { LlmTool, ToolEffects, ToolResult } from "@eidolon/core";
import type { Broadcast } from "@eidolon/retrieval";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { PersonaFacts, RECALL_TOOL_NAME, StreamArchive, StreamRecall } from "../src/index.ts";
import {
  broadcast,
  captureLogs,
  deferred,
  FakeContext,
  FakeRetriever,
  MemoryCatalog,
  scope,
  TODAY,
  turnOf,
} from "./helpers.ts";

const NO_EFFECTS: ToolEffects = {
  switchVoice: async () => {
    throw new Error("recall_streams switches no voice");
  },
  sendServerMessage: async () => {
    throw new Error("recall_streams sends no message");
  },
};

let logs: { records: LogRecord[]; restore: () => void };
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

function recallOf(broadcasts: Broadcast[]): { recall: StreamRecall; retriever: FakeRetriever } {
  const retriever = new FakeRetriever();
  const recall = new StreamRecall({
    retriever,
    catalog: new MemoryCatalog(broadcasts),
    timeZone: "UTC",
    today: () => TODAY,
  });
  return { recall, retriever };
}

function archiveOf(broadcasts: Broadcast[]): { archive: StreamArchive; retriever: FakeRetriever } {
  const retriever = new FakeRetriever();
  const archive = new StreamArchive({
    retriever,
    catalog: new MemoryCatalog(broadcasts),
    timeZone: "UTC",
    today: () => TODAY,
  });
  return { archive, retriever };
}

async function installTool(archive: StreamArchive): Promise<LlmTool> {
  const tool = await archive.recallTool();
  expect(tool).not.toBeNull();
  return tool as LlmTool;
}

function toolCall(
  tool: LlmTool,
  context: FakeContext,
  args: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<ToolResult> {
  return tool.run({ arguments: args, context, signal }, NO_EFFECTS);
}

function ids(broadcasts: readonly Broadcast[]): Set<string> {
  return new Set(broadcasts.map((b) => b.id));
}

describe("StreamRecall (tests/test_stream_recall.py)", () => {
  test("test_missing_catalog_uses_exact_dates_for_details_but_never_guesses_latest", async () => {
    const { recall, retriever } = recallOf([]);
    let query = "What did you say about ASMR on September 8?";
    await recall.lookup(query, { scope: recall.resolve(query) });
    expect(retriever.calls.at(-1)?.where).toBe(
      "stream_date >= '2026-09-08' AND stream_date < '2026-09-09'",
    );
    retriever.calls.length = 0;
    query = "What did you say about ASMR in your last stream?";
    let result = await recall.lookup(query, { scope: recall.resolve(query) });
    expect(retriever.calls).toEqual([]);
    expect(result.note).not.toBe("");
    query = "What did you stream last week?";
    result = await recall.lookup(query, { scope: recall.resolve(query) });
    expect(result.note).not.toBe("");
    expect(result.broadcasts).toEqual([]);
    expect(retriever.calls).toEqual([]);
  });
});

describe("StreamArchive (tests/test_stream_recall.py)", () => {
  const unscoped: [Record<string, unknown>, string][] = [
    [{ period: "selected" }, "还没有已选定的场次，请给出日期范围或使用 latest"],
    [{ period: "date_range" }, "date_range 需要 start_date"],
    [
      { period: "date_range", start_date: "2026-09-09", end_date: "2026-09-08" },
      "end_date 必须晚于 start_date，且不包含该日",
    ],
  ];
  for (const [fields, reason] of unscoped) {
    test(`test_tool_scope_requires_available_selection_or_valid_dates[${JSON.stringify(fields)}]`, async () => {
      const { archive, retriever } = archiveOf([]);
      const tool = await installTool(archive);
      const context = new FakeContext([{ role: "user", content: "Recall a stream" }]);
      const result = await toolCall(tool, context, { query: "recap", mode: "overview", ...fields });
      expect(result).toEqual({ error: "直播查询未完成", reason });
      expect(retriever.calls).toEqual([]);
    });
  }

  test("test_recap_pipeline_skips_facts_on_first_pass_and_tool_continuation", async () => {
    const { archive, retriever: archiveRetriever } = archiveOf([broadcast("2026-09-08")]);
    const factsRetriever = new FakeRetriever([{ text: "喜欢奶茶", date: "2026-09-01" }]);
    const facts = new PersonaFacts({ retriever: factsRetriever });
    let pushed = 0;
    const frame = async (context: FakeContext): Promise<void> => {
      const metadata = {};
      await archive.onContext(turnOf(context, metadata));
      await facts.onContext(turnOf(context, metadata));
      pushed++;
    };
    const context = new FakeContext([
      { role: "user", content: "What was your last stream's content?" },
    ]);
    await frame(context);
    expect(archiveRetriever.calls).toEqual([]);
    expect(factsRetriever.calls).toEqual([]);
    context.add({
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "recall-1",
          type: "function",
          function: {
            name: RECALL_TOOL_NAME,
            arguments: '{"query":"ASMR","mode":"details","period":"selected"}',
          },
        },
      ],
    });
    context.add({ role: "tool", tool_call_id: "recall-1", content: "聊了喜欢的 ASMR。" });
    await frame(context);
    expect(archiveRetriever.calls).toEqual([]);
    expect(factsRetriever.calls).toEqual([]);
    context.add({ role: "user", content: "What is your favorite food?" });
    await frame(context);
    expect(pushed).toBe(3);
    expect(factsRetriever.calls).toHaveLength(1);
    expect(factsRetriever.calls[0]?.query).toBe("What is your favorite food?");
  });

  test("test_elaboration_after_unrelated_birthday_does_not_reopen_archive_scope", async () => {
    const { archive, retriever } = archiveOf([broadcast("2026-09-08")]);
    await installTool(archive);
    const first = "What was your last stream's content?";
    const context = new FakeContext([{ role: "user", content: first }]);
    await archive.enhance(context, first);
    context.add({ role: "assistant", content: "聊了 ASMR。" });
    const unrelated = "My birthday is on September 8.";
    context.add({ role: "user", content: unrelated });
    retriever.calls.length = 0;
    await archive.enhance(context, unrelated);
    const reopened = () =>
      retriever.calls.some((call) => call.where != null) ||
      context.contents().some((content) => content.includes("查询范围"));
    expect(reopened()).toBe(false);
    context.add({ role: "assistant", content: "那时候一起庆祝生日吧。" });
    const query = "Tell me more";
    context.add({ role: "user", content: query });
    await archive.enhance(context, query);
    expect(reopened()).toBe(false);
  });

  test("test_cancelled_recall_tool_does_not_replace_selected_scope", async () => {
    const { archive, retriever } = archiveOf([broadcast("2026-09-08"), broadcast("2026-09-01")]);
    const previous = scope({ streamIds: ["2026-09-01-BV1abc"], label: "previous selection" });
    archive.recall.selectedScope = previous;
    const tool = await installTool(archive);
    const context = new FakeContext([{ role: "user", content: "ASMR in the latest stream" }]);
    const started = deferred<void>();
    retriever.search = () => {
      started.resolve();
      return new Promise(() => {});
    };
    const controller = new AbortController();
    const pending = toolCall(
      tool,
      context,
      { query: "ASMR", mode: "details", period: "latest" },
      controller.signal,
    );
    await started.promise;
    const reason = new Error("cancelled");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(archive.recall.selectedScope).toEqual(previous);
  });

  test("test_ambiguous_broadcast_followup_requests_tool_selection_without_global_search", async () => {
    const { archive, retriever } = archiveOf([broadcast("2026-09-01"), broadcast("2026-09-06")]);
    await installTool(archive);
    const first = "你上周直播播了什么？";
    const context = new FakeContext([{ role: "user", content: first }]);
    await archive.enhance(context, first);
    expect(archive.recall.selectedScope?.streamIds).toHaveLength(2);
    context.add({ role: "assistant", content: "有两场，聊了 ASMR 和游戏。" });
    const query = "那场再多说一点";
    context.add({ role: "user", content: query });
    await archive.enhance(context, query);
    expect(retriever.calls).toEqual([]);
    const blocks = context.contents().filter((c) => c.startsWith("本次直播回忆查询："));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain(RECALL_TOOL_NAME);
  });
});

describe("StreamRecall.select", () => {
  test("latest picks every broadcast of the newest date up to today", async () => {
    const { recall } = recallOf([
      broadcast("2026-09-10"),
      broadcast("2026-09-08", "BV1abc"),
      broadcast("2026-09-08", "BV2def"),
      broadcast("2026-09-06"),
    ]);
    expect(ids(await recall.select(scope({ latest: 1 })))).toEqual(
      new Set(["2026-09-08-BV1abc", "2026-09-08-BV2def"]),
    );
    // "previous" is the second entry, so a shared newest date comes back again.
    expect(ids(await recall.select(scope({ latest: 2 })))).toEqual(
      new Set(["2026-09-08-BV1abc", "2026-09-08-BV2def"]),
    );
  });

  test("latest past the end of the catalog selects nothing", async () => {
    const { recall } = recallOf([broadcast("2026-09-08")]);
    expect(await recall.select(scope({ latest: 2 }))).toEqual([]);
  });

  test("remembering a result without broadcasts keeps its scope as is", () => {
    const { recall } = recallOf([]);
    const chosen = scope({ latest: 1, label: "最近一次直播" });
    recall.remember({ scope: chosen, overview: true, broadcasts: [], chunks: [], note: "" });
    expect(recall.selectedScope).toBe(chosen);
    recall.remember({ scope: null, overview: true, broadcasts: [], chunks: [], note: "" });
    expect(recall.selectedScope).toBe(chosen);
  });
});
