// runTask beyond pi's loop: a transcript it resumes from, steering that skips a sequential batch,
// gates and spend questions that wait inside the run, stalls, a tool's nested calls, retries, and
// an outcome the runtime decides.
import "../../config/test/isolated-guard.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dataHome, installSettings, resetSettings } from "@eidolon/config";
import { httpError, ProviderHttpError, type UsageRecord, usageRecord } from "@eidolon/providers";
import { describe, expect, test, vi } from "vitest";
import {
  completeText,
  runTask,
  type TaskEntry,
  type TaskEvent,
  type TaskToolResult,
} from "../src/task.ts";
import {
  anthropicMind,
  BRIEF,
  call,
  calls,
  DONE,
  deferred,
  drain,
  FakeMeter,
  MemoryStore,
  openaiMind,
  result,
  ScriptedMind,
  says,
  storedResults,
  taskRequest,
  tool,
  toolMessages,
  userLines,
} from "./task-fakes.ts";

const INTERRUPTED =
  "Interrupted before its result was recorded; check the files before trying again.";
const SKIPPED = "Skipped to process an incoming message.";
const REISSUE = (name: string) =>
  `Tool call "${name}" was not executed: the response hit the output token limit, so its ` +
  "arguments may be truncated. Re-issue the tool call with complete arguments.";

/** A chat completion chunk carrying `delta`. */
const chunk = (delta: Record<string, unknown>) => ({ choices: [{ index: 0, delta }] });
const finish = (reason: string) => ({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
const fragment = (index: number, id: string, name: string, args: string) => ({
  index,
  id,
  type: "function",
  function: { name, arguments: args },
});

/** OpenRouter's chunk for an upstream that dropped mid-reply (openrouter.ai/docs/api-reference/errors). */
const DROPPED = {
  id: "gen-1",
  object: "chat.completion.chunk",
  created: 0,
  model: "anthropic/claude-sonnet-5.5",
  provider: "Anthropic",
  error: {
    code: 502,
    message: "Provider disconnected unexpectedly",
    metadata: { error_type: "provider_unavailable" },
  },
  choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
};

/** A tool recording each value it runs with. */
function recording(name: string, ran: unknown[], more: Parameters<typeof tool>[2] = {}) {
  return tool(
    name,
    async (args) => {
      ran.push(args.value);
      return result(`${name} ran ${String(args.value)}`);
    },
    more,
  );
}

/** A mind that calls `name` with a new value on every request; `after` runs as each ends. */
function forever(name: string, after?: () => void): ScriptedMind {
  const scripts = Array.from({ length: 20 }, (_, i) =>
    calls([call(`call-${i}`, name, { value: `file${i}` })]),
  );
  return new ScriptedMind(scripts, after === undefined ? {} : { after });
}

describe("runTask", () => {
  test("runs turns until a reply makes no calls, which is the report", async () => {
    const ran: unknown[] = [];
    const mind = new ScriptedMind([
      calls([call("c1", "read", { value: "a" })], "Looking first."),
      calls([call("c2", "read", { value: "b" }), call("c3", "read", { value: "c" })]),
      says("All done: index.html is in place."),
    ]);
    const request = taskRequest(mind, { tools: [recording("read", ran)] });
    const { outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "All done: index.html is in place." });
    expect(ran).toEqual(["a", "b", "c"]);
    expect(mind.requests).toHaveLength(3);
    expect(request.store.list.at(-1)).toMatchObject({ type: "end", outcome });
    expect(mind.requests[1]?.messages).toEqual([
      { role: "user", content: expect.stringContaining("Goal: Write a TodoMVC") },
      { role: "assistant", content: "Looking first." },
      {
        role: "assistant",
        tool_calls: [
          { id: "c1", type: "function", function: { name: "read", arguments: '{"value":"a"}' } },
        ],
      },
      { role: "tool", tool_call_id: "c1", content: "read ran a" },
    ]);
  });

  test("a reply saying its next step while its todo list is open gets one notice first", async () => {
    const todo = tool("todo", async (args) => result("Todo list", { details: args }), {
      properties: { items: { type: "array" } },
      openSteps: (details) =>
        (details as { items: { text: string; status: string }[] }).items.flatMap((item) =>
          item.status === "done" ? [] : [item.text],
        ),
    });
    const items = [
      { text: "Find the mods folder", status: "done" },
      { text: "Write main.js", status: "in_progress" },
      { text: "Install it", status: "pending" },
    ];
    const mind = new ScriptedMind([
      calls([call("t1", "todo", { items })]),
      says("Let me use `eidolon mod show` and look at the app's API."),
      says("Stopped: main.js needs an API this app doesn't have."),
    ]);
    const request = taskRequest(mind, { tools: [todo] });
    const { outcome } = await drain(request);
    expect(outcome).toEqual({
      status: "succeeded",
      report: "Stopped: main.js needs an API this app doesn't have.",
    });
    expect(userLines(mind.requests[2]).at(-1)).toMatch(
      /^Your todo list still has open steps: Write main\.js; Install it\. /,
    );

    // A restart that stored that reply and no more, as one while it waits on background work.
    const store = new MemoryStore(
      ...request.store.list.slice(
        0,
        request.store.list.findIndex((e) => e.type === "notice"),
      ),
    );
    const resumed = new ScriptedMind([says("Installed it; the mod runs.")]);
    const after = await drain(taskRequest(resumed, { store, tools: [todo] }));
    expect(after.outcome).toEqual({ status: "succeeded", report: "Installed it; the mod runs." });
    expect(store.types().slice(-4)).toEqual(["resume", "notice", "assistant", "end"]);
  });

  test("starts on a store holding only its brief, and resumes on anything more", async () => {
    const started = taskRequest(new ScriptedMind([says("done")]));
    await drain(started);
    expect(started.store.types()).toEqual(["brief", "assistant", "end"]);

    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      { type: "steer", text: "hurry" },
    );
    const resumed = taskRequest(new ScriptedMind([says("done")]), { store });
    await drain(resumed);
    expect(store.types()).toEqual(["brief", "steer", "resume", "assistant", "end"]);
    expect(userLines(resumed.mind.requests[0])).toContain("hurry");
  });

  test("throws when its store holds no brief", async () => {
    const request = taskRequest(new ScriptedMind([]), { store: new MemoryStore() });
    await expect(drain(request)).rejects.toThrow("Task task-1 has no brief");
  });

  test("stores every entry before showing it", async () => {
    const ran: unknown[] = [];
    const mind = new ScriptedMind([calls([call("c1", "read", { value: "a" })]), says("done")]);
    const request = taskRequest(mind, { tools: [recording("read", ran)] });
    const seen: boolean[] = [];
    await runTask(request, (event) => {
      if (event.type === "entry") seen.push(request.store.list.includes(event.entry));
    });
    expect(seen).toEqual([true, true, true, true, true]);
  });

  test("validates and coerces a call's arguments before it runs", async () => {
    const ran: unknown[] = [];
    const counted = tool(
      "count",
      async (args) => {
        ran.push(args.n);
        return result("counted");
      },
      { properties: { n: { type: "number" }, label: { type: "string" } }, required: ["n"] },
    );
    const mind = new ScriptedMind([
      calls([call("c1", "count", { n: "42" }), call("c2", "count", { label: "x" })]),
      says("done"),
    ]);
    const request = taskRequest(mind, { tools: [counted] });
    await drain(request);
    expect(ran).toEqual([42]);
    expect(storedResults(request.store).sort()).toEqual([
      ["c1", "counted"],
      [
        "c2",
        'Validation failed for tool "count":\n  - n: missing\n\nReceived arguments:\n{\n  "label": "x"\n}',
      ],
    ]);
    expect(request.store.of("tool-start").map((entry) => entry.callId)).toEqual(["c1"]);
  });

  test("answers a call to an unknown tool, and one whose tool throws, and goes on", async () => {
    const broken = tool("broken", async () => {
      throw new Error("disk on fire");
    });
    const mind = new ScriptedMind([
      calls([call("c1", "nope"), call("c2", "broken")]),
      says("Recovered."),
    ]);
    const request = taskRequest(mind, { tools: [broken] });
    const { outcome } = await drain(request);
    expect(request.store.of("tool-result")).toMatchObject([
      { callId: "c1", content: "Tool nope not found", isError: true },
      { callId: "c2", content: "disk on fire", isError: true },
    ]);
    expect(outcome).toEqual({ status: "succeeded", report: "Recovered." });
  });

  test("hides each key the server holds that a result prints, the environment's and the files', stored and sent", async () => {
    const token = "fake-deploy-token-0123456789";
    const fromEnv = "fake-env-openrouter-key-0123";
    const fromFile = "fake-file-openrouter-key-4567";
    const credentials = join(dataHome(), "credentials.json");
    mkdirSync(dataHome(), { recursive: true });
    writeFileSync(credentials, JSON.stringify({ OPENROUTER_API_KEY: fromFile }));
    vi.stubEnv("DEPLOY_TOKEN", token);
    vi.stubEnv("OPENROUTER_API_KEY", fromEnv);
    installSettings();
    try {
      // `ps eww <server pid>`, then `cat credentials.json`, whose key the environment's overrides.
      const printed = tool("bash", async () =>
        result(`DEPLOY_TOKEN=${token} OPENROUTER_API_KEY=${fromEnv}\n${fromFile}`),
      );
      const mind = new ScriptedMind([calls([call("c1", "bash")]), says("done")]);
      const request = taskRequest(mind, { tools: [printed] });
      await drain(request);
      const hidden =
        "DEPLOY_TOKEN=[REDACTED:DEPLOY_TOKEN] OPENROUTER_API_KEY=[REDACTED:OPENROUTER_API_KEY]\n" +
        "[REDACTED:OPENROUTER_API_KEY]";
      expect(storedResults(request.store)).toEqual([["c1", hidden]]);
      expect(toolMessages(mind.requests[1])).toEqual([["c1", hidden]]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(credentials, { force: true });
      resetSettings();
    }
  });

  test("rebuilds results in the order of the calls, however they were stored", async () => {
    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      { type: "assistant", text: "", calls: [call("c1", "read"), call("c2", "read")] },
      { type: "tool-start", callId: "c1", name: "read" },
      { type: "tool-start", callId: "c2", name: "read" },
      { type: "tool-result", callId: "c2", name: "read", content: "second", isError: false },
      { type: "tool-result", callId: "c1", name: "read", content: "first", isError: false },
    );
    const mind = new ScriptedMind([says("done")]);
    await drain(taskRequest(mind, { store, tools: [tool("read")] }));
    expect(toolMessages(mind.requests[0])).toEqual([
      ["c1", "first"],
      ["c2", "second"],
    ]);
  });

  test("bills its requests as source task, under its id", async () => {
    let record: UsageRecord | undefined;
    const mind = new ScriptedMind([
      () => {
        record = usageRecord({
          role: "assistant",
          provider: "openai",
          model: "gpt-x",
          units: { inputTokens: 1 },
          costUsd: 0,
        });
        return says("done");
      },
    ]);
    await drain(taskRequest(mind));
    expect(record).toMatchObject({ source: "task", session: "task-1" });
  });
});

describe("runTask's outcome", () => {
  test("fails a task whose last reply the output limit cut off", async () => {
    const mind = new ScriptedMind([
      [
        { type: "text", text: "<!doctype html><html" },
        { type: "done", finishReason: "max_tokens" },
      ],
    ]);
    const request = taskRequest(mind);
    const { outcome } = await drain(request);
    expect(outcome).toEqual({
      status: "failed",
      error: "The model's reply was cut off at its output limit",
    });
    expect(request.store.types()).toEqual(["brief", "assistant", "end"]);
  });

  test("fails a task whose last reply meant to call tools it couldn't make", async () => {
    const mind = new ScriptedMind([[{ type: "done", finishReason: "tool_calls" }]]);
    const { outcome } = await drain(taskRequest(mind));
    expect(outcome).toEqual({ status: "failed", error: "The model's tool calls couldn't be read" });
  });

  test("a write the output limit cut off gets pi's re-issue result, and the task goes on", async () => {
    const cut = '{"path":"index.html","content":"<!doctype html><html><body>';
    const whole = '{"path":"index.html","content":"<!doctype html>"}';
    const openai = openaiMind([
      [
        chunk({ content: "Writing index.html." }),
        chunk({ tool_calls: [fragment(0, "call_1", "write", cut)] }),
        finish("length"),
      ],
      [chunk({ tool_calls: [fragment(0, "call_2", "write", whole)] }), finish("tool_calls")],
      [chunk({ content: "Done." }), finish("stop")],
    ]);
    const block = (index: number, id: string, json: string) => [
      {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id, name: "write" },
      },
      {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: json },
      },
    ];
    const stop = (reason: string) => ({ type: "message_delta", delta: { stop_reason: reason } });
    const anthropic = anthropicMind([
      [
        { type: "message_start", message: { model: "claude-sonnet-4-5", usage: {} } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { text: "Writing index.html." } },
        ...block(1, "call_1", cut),
        stop("max_tokens"),
      ],
      [...block(0, "call_2", whole), stop("tool_use")],
      [{ type: "content_block_delta", index: 0, delta: { text: "Done." } }, stop("end_turn")],
    ]);
    for (const { mind, bodies } of [openai, anthropic]) {
      const wrote: unknown[] = [];
      const write = tool(
        "write",
        async (args) => {
          wrote.push(args.content);
          return result(`wrote ${String(args.path)}`);
        },
        {
          properties: { path: { type: "string" }, content: { type: "string" } },
          required: ["path", "content"],
        },
      );
      const request = taskRequest(mind, { tools: [write] });
      const { outcome } = await drain(request);
      expect(outcome).toEqual({ status: "succeeded", report: "Done." });
      expect(bodies).toHaveLength(3);
      expect(wrote).toEqual(["<!doctype html>"]);
      expect(storedResults(request.store)).toEqual([
        ["call_1", REISSUE("write")],
        ["call_2", "wrote index.html"],
      ]);
      expect(request.store.of("assistant")[0]?.calls).toEqual([
        { id: "call_1", name: "write", arguments: {}, unparsed: cut },
      ]);
    }
  });

  test("a call whose arguments aren't JSON gets an error, and the rest of its batch runs", async () => {
    const ran: unknown[] = [];
    const { mind } = openaiMind([
      [
        chunk({ tool_calls: [fragment(0, "call_0", "read", '{"value":"a"}')] }),
        chunk({ tool_calls: [fragment(1, "call_1", "read", "{oops")] }),
        finish("tool_calls"),
      ],
      [chunk({ content: "Done." }), finish("stop")],
    ]);
    const request = taskRequest(mind, { tools: [recording("read", ran)] });
    const { outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "Done." });
    expect(ran).toEqual(["a"]);
    expect(storedResults(request.store).sort()).toEqual([
      ["call_0", "read ran a"],
      [
        "call_1",
        "Tool call \"read\" wasn't run: its arguments aren't a JSON object.\n\nReceived arguments:\n{oops",
      ],
    ]);
  });

  test("goes on past a cut-off reply when a line is queued", async () => {
    const mind = new ScriptedMind([
      [
        { type: "text", text: "<!doctype html><html" },
        { type: "done", finishReason: "length" },
      ],
      says("Wrote it in parts instead."),
    ]);
    const request = taskRequest(mind);
    const { outcome } = await drain({
      ...request,
      mind: {
        async *stream(asked) {
          if (mind.requests.length === 0) {
            request.inbox.steering.push("Write it in smaller parts.");
          }
          yield* mind.stream(asked);
        },
      },
    });
    expect(outcome).toEqual({ status: "succeeded", report: "Wrote it in parts instead." });
  });
});

describe("runTask's steering", () => {
  test("skips the calls of a sequential batch that haven't started", async () => {
    const ran: unknown[] = [];
    const mind = new ScriptedMind([
      calls([
        call("c1", "write", { value: "a" }),
        call("c2", "write", { value: "b" }),
        call("c3", "write", { value: "c" }),
      ]),
      says("done"),
    ]);
    const request = taskRequest(mind);
    const writing = tool(
      "write",
      async (args) => {
        ran.push(args.value);
        request.inbox.steering.push("Stop, use b.html instead");
        return result("wrote");
      },
      { executionMode: "sequential" },
    );
    const { events } = await drain({ ...request, tools: [writing] });
    expect(ran).toEqual(["a"]);
    expect(request.store.of("tool-result")).toMatchObject([
      { callId: "c1", content: "wrote", isError: false },
      {
        callId: "c2",
        content: SKIPPED,
        isError: true,
        details: { status: "skipped", deniedReason: "steering" },
      },
      { callId: "c3", content: SKIPPED, isError: true },
    ]);
    const ends = events.flatMap((e) => (e.type === "tool" && e.state === "end" ? [e.callId] : []));
    expect(ends).toEqual(["c1", "c2", "c3"]);
    expect(request.store.types().slice(-4)).toEqual(["tool-result", "steer", "assistant", "end"]);
    expect(userLines(mind.requests[1]).at(-1)).toBe("Stop, use b.html instead");
  });

  test("runs a sequential batch's first call even with steering waiting", async () => {
    const ran: unknown[] = [];
    const mind = new ScriptedMind([
      () => {
        request.inbox.steering.push("change of plan");
        return calls([call("c1", "write", { value: "a" }), call("c2", "write", { value: "b" })]);
      },
      says("done"),
    ]);
    const request = taskRequest(mind, {
      tools: [recording("write", ran, { executionMode: "sequential" })],
    });
    await drain(request);
    expect(ran).toEqual(["a"]);
    expect(storedResults(request.store)).toEqual([
      ["c1", "write ran a"],
      ["c2", SKIPPED],
    ]);
  });

  test("a line that came as the last reply was written is read before the run may end", async () => {
    const mind = new ScriptedMind([
      () => {
        request.inbox.steering.push("use blue");
        return says("done");
      },
      says("blue it is"),
    ]);
    const request = taskRequest(mind);
    const { outcome } = await drain(request);
    expect(userLines(mind.requests[1]).slice(1)).toEqual(["use blue"]);
    expect(outcome).toEqual({ status: "succeeded", report: "blue it is" });
  });
});

describe("runTask's spend question", () => {
  const limits = { contextTokens: 128_000, spendPauseUsd: 1 };

  test("comes before the request after each multiple, and the run waits for its answer", async () => {
    const meter = new FakeMeter();
    const answers = [deferred(), deferred()];
    const asked: number[] = [];
    const mind = forever("read", () => {
      meter.spent += 0.6;
    });
    const controller = new AbortController();
    const request = taskRequest(mind, {
      meter,
      limits,
      tools: [tool("read")],
      signal: controller.signal,
      onSpend: (spentUsd) => {
        asked.push(spentUsd);
        return (answers[asked.length - 1]?.promise ?? Promise.resolve()).then(() => true);
      },
    });
    const running = drain(request);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await delay(5);
    expect(mind.requests).toHaveLength(2);
    // A line that comes while it waits is read by the request it was waiting to make.
    request.inbox.steering.push("one more thing");
    answers[0]?.resolve();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(userLines(mind.requests[2]).at(-1)).toBe("one more thing");
    expect(asked.map((usd) => usd.toFixed(2))).toEqual(["1.20", "2.40"]);
    expect(mind.requests).toHaveLength(4);
    // A cancel ends the wait.
    controller.abort();
    expect((await running).outcome).toEqual({ status: "cancelled" });
    expect(mind.requests).toHaveLength(4);
  });

  test("counts from what the owner has let it spend, a resumed run's included", async () => {
    const asked: number[] = [];
    const run = async (spent: number, spendOkUsd?: number) => {
      const request = taskRequest(new ScriptedMind([says("done")]), {
        limits: { ...limits, ...(spendOkUsd === undefined ? {} : { spendOkUsd }) },
        onSpend: async (spentUsd) => void asked.push(spentUsd),
      });
      request.meter.spent = spent;
      await drain(request);
    };
    await run(1.2);
    await run(1.2, 1.2);
    await run(2.3, 1.2);
    expect(asked).toEqual([1.2, 2.3]);
  });

  test("never comes with a step of 0", async () => {
    const asked: number[] = [];
    const request = taskRequest(new ScriptedMind([says("done")]), {
      onSpend: async (spentUsd) => void asked.push(spentUsd),
    });
    request.meter.spent = 50;
    expect((await drain(request)).outcome).toMatchObject({ status: "succeeded" });
    expect(asked).toEqual([]);
  });
});

describe("runTask's stalls", () => {
  /** A mind making the calls `same` gives for each turn, forever. */
  const repeating = (same: (turn: number) => Parameters<typeof calls>[0]) =>
    new ScriptedMind(Array.from({ length: 20 }, (_, turn) => calls(same(turn))));

  test("the same calls three turns running get a notice, and it goes on", async () => {
    const same = (id: string, args: Record<string, unknown>) => calls([call(id, "grep", args)]);
    const mind = new ScriptedMind([
      same("c1", { value: "todo", path: "src" }),
      same("c2", { path: "src", value: "todo" }),
      same("c3", { value: "todo", path: "src" }),
      says("There is no todo in src."),
    ]);
    const grep = tool("grep", async () => result("nothing"), {
      properties: { value: { type: "string" }, path: { type: "string" } },
    });
    const { outcome } = await drain(taskRequest(mind, { tools: [grep] }));
    expect(outcome).toEqual({ status: "succeeded", report: "There is no todo in src." });
    expect(userLines(mind.requests[2])).toHaveLength(1);
    expect(userLines(mind.requests[3]).at(-1)).toStartWith(
      'You have made the same calls 3 turns running:\ngrep {"path":"src","value":"todo"}\n',
    );
  });

  test("twelve turns running fail the task, each call named with the head of its arguments", async () => {
    const content = "<!doctype html>".padEnd(5_000, "x");
    const mind = repeating((turn) => [call(`c${turn}`, "write", { path: "index.html", content })]);
    const writer = tool("write", async () => result("wrote"), {
      properties: { path: { type: "string" }, content: { type: "string" } },
    });
    const request = taskRequest(mind, { tools: [writer] });
    const { outcome } = await drain(request);
    const args = JSON.stringify({ content, path: "index.html" });
    expect(outcome).toEqual({
      status: "failed",
      error: `It made the same calls 12 turns running:\nwrite ${args.slice(0, 200)}…`,
    });
    expect(mind.requests).toHaveLength(12);
    expect(request.store.of("notice")).toHaveLength(3);
  });

  test("calls it couldn't read are the same only when their text is", async () => {
    const cut = (path: string) => `{"path":"${path}","content":"<!doctype html><html><body>`;
    const reply = (n: number, args: string) => [
      chunk({ tool_calls: [fragment(0, `call_${n}`, "write", args)] }),
      finish("length"),
    ];
    const done = [chunk({ content: "Done." }), finish("stop")];
    const notices = async (paths: readonly string[]) => {
      const { mind } = openaiMind([...paths.map((path, n) => reply(n, cut(path))), done]);
      const request = taskRequest(mind, { tools: [tool("write")] });
      expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "Done." });
      return request.store.of("notice").map(({ text }) => text);
    };
    expect(await notices(["a.html", "b.html", "c.html"])).toEqual([]);
    expect(await notices(["a.html", "a.html", "a.html"])).toEqual([
      expect.stringContaining(`write ${cut("a.html")}`),
    ]);
  });
});

describe("runTask's gate", () => {
  test("holds its call while the owner decides, and the run with it", async () => {
    const ran: unknown[] = [];
    const answer = deferred();
    const mind = new ScriptedMind([
      calls([call("c1", "write", { value: "~/notes.md" })]),
      says("Wrote it."),
    ]);
    const request = taskRequest(mind, {
      tools: [recording("write", ran)],
      gate: async () => {
        await answer.promise;
        return null;
      },
    });
    const running = drain(request);
    await vi.waitFor(() => expect(request.store.types()).toEqual(["brief", "assistant"]));
    await delay(5);
    expect(ran).toEqual([]);
    answer.resolve();
    expect((await running).outcome).toEqual({ status: "succeeded", report: "Wrote it." });
    expect(ran).toEqual(["~/notes.md"]);
  });

  test("a parallel call let through runs while a later one's gate still waits", async () => {
    const ran: unknown[] = [];
    const answer = deferred();
    const mind = new ScriptedMind([
      calls([call("c1", "read", { value: "a" }), call("c2", "read", { value: "b" })]),
      says("Read them."),
    ]);
    const request = taskRequest(mind, {
      tools: [recording("read", ran)],
      gate: async (made) => {
        if (made.id === "c2") await answer.promise;
        return null;
      },
    });
    const running = drain(request);
    await vi.waitFor(() => expect(storedResults(request.store)).toEqual([["c1", "read ran a"]]));
    answer.resolve();
    expect((await running).outcome).toEqual({ status: "succeeded", report: "Read them." });
    expect(toolMessages(mind.requests[1])).toEqual([
      ["c1", "read ran a"],
      ["c2", "read ran b"],
    ]);
  });

  test("a run left while it waits stores nothing, and the next one gates the call again", async () => {
    const ran: unknown[] = [];
    const gated: string[] = [];
    const leave = new AbortController();
    const mind = new ScriptedMind([
      calls([call("c1", "write", { value: "a" })]),
      says("Wrote it."),
    ]);
    const request = taskRequest(mind, {
      tools: [recording("write", ran)],
      leave: leave.signal,
      gate: (made) => {
        gated.push(made.id);
        leave.abort();
        return new Promise(() => {});
      },
    });
    expect((await drain(request)).outcome).toBeNull();
    expect(request.store.types()).toEqual(["brief", "assistant"]);

    const { leave: _, ...resumed } = request;
    const { outcome } = await drain({
      ...resumed,
      gate: async (made) => {
        gated.push(made.id);
        return null;
      },
    });
    expect(outcome).toEqual({ status: "succeeded", report: "Wrote it." });
    expect([gated, ran]).toEqual([["c1", "c1"], ["a"]]);
  });

  test("a call it blocks for a waiting line has the rest of its sequential batch skipped", async () => {
    const ran: unknown[] = [];
    const mind = new ScriptedMind([
      calls([call("c1", "write", { value: "a" }), call("c2", "write", { value: "b" })]),
      says("Left them."),
    ]);
    const request = taskRequest(mind, {
      tools: [recording("write", ran, { executionMode: "sequential" })],
    });
    await drain({
      ...request,
      gate: async () => {
        request.inbox.steering.push("Leave those files");
        return { block: "Read the owner's message first." };
      },
    });
    expect(ran).toEqual([]);
    expect(storedResults(request.store)).toEqual([
      ["c1", "Read the owner's message first."],
      ["c2", SKIPPED],
    ]);
    expect(userLines(mind.requests[1]).at(-1)).toBe("Leave those files");
  });
});

describe("runTask's nested calls", () => {
  /** A tool making `made`'s calls through its context one by one, keeping what each came to. */
  function scripting(
    made: readonly (readonly [string, Record<string, unknown>])[],
    got: TaskToolResult[],
  ) {
    return tool("script", async (_args, context) => {
      for (const [name, args] of made) got.push(await context.call!(name, args));
      return result("script ran");
    });
  }

  test("a tool's call runs another tool as the worker's own would: validated, gated as nested `c1:1`, heard by afterToolCall, never stored", async () => {
    const counted: unknown[] = [];
    const count = tool(
      "count",
      async (args) => {
        counted.push(args.n);
        return result(`counted ${String(args.n)}`, { files: { read: ["/tmp/todo/n.txt"] } });
      },
      { properties: { n: { type: "number" } }, required: ["n"] },
    );
    const got: TaskToolResult[] = [];
    const gated: [string, boolean][] = [];
    const heard: string[] = [];
    const mind = new ScriptedMind([calls([call("c1", "script")]), says("done")]);
    const request = taskRequest(mind, {
      tools: [
        count,
        scripting(
          [
            ["count", { n: "42" }],
            ["count", {}],
            ["nope", {}],
          ],
          got,
        ),
      ],
      gate: async (made, { nested }) => {
        gated.push([made.id, nested]);
        return null;
      },
      afterToolCall: async (made, done) => {
        heard.push(made.id);
        return { content: `${done.content}, heard` };
      },
    });
    const { events, outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    expect(counted).toEqual([42]);
    expect(gated).toEqual([
      ["c1", false],
      ["c1:1", true],
    ]);
    expect(heard).toEqual(["c1:1", "c1"]);
    expect(got).toEqual([
      { content: "counted 42, heard", files: { read: ["/tmp/todo/n.txt"] } },
      {
        content: 'Validation failed for tool "count":\n  - n: missing\n\nReceived arguments:\n{}',
        isError: true,
      },
      { content: "Tool nope not found", isError: true },
    ]);
    expect(storedResults(request.store)).toEqual([["c1", "script ran, heard"]]);
    expect(request.store.of("tool-start").map((entry) => entry.callId)).toEqual(["c1"]);
    const shown = events.flatMap((event) => (event.type === "tool" ? [event.callId] : []));
    expect(new Set(shown)).toEqual(new Set(["c1"]));
  });

  test("a nested call the gate blocks fails with its reason", async () => {
    const got: TaskToolResult[] = [];
    const mind = new ScriptedMind([calls([call("c1", "script")]), says("done")]);
    const request = taskRequest(mind, {
      tools: [tool("fetch"), scripting([["fetch", { value: "https://example.com" }]], got)],
      gate: async (_made, { nested }) => (nested ? { block: "Make it directly." } : null),
    });
    expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "done" });
    expect(got).toEqual([{ content: "Make it directly.", isError: true }]);
  });

  test("a nested call fails once the spend question is due, and never again when the answer is not to ask", async () => {
    const meter = new FakeMeter();
    const search = tool("search", async () => {
      meter.spent += 0.6;
      return result("results");
    });
    const got: TaskToolResult[] = [];
    const asked: number[] = [];
    const mind = new ScriptedMind([
      calls([call("c1", "script")]),
      calls([call("c2", "script")]),
      says("done"),
    ]);
    const request = taskRequest(mind, {
      meter,
      onSpend: async () => {
        asked.push(got.length);
        return false;
      },
      tools: [
        search,
        scripting(
          [
            ["search", {}],
            ["search", {}],
            ["search", {}],
          ],
          got,
        ),
      ],
      limits: { contextTokens: 128_000, spendPauseUsd: 1 },
    });
    expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "done" });
    expect(got.map(({ content }) => content)).toEqual([
      "results",
      "results",
      "The task reached its spend limit: the owner has to let it go on before this call can run.",
      // Past $2 and $3.
      "results",
      "results",
      "results",
    ]);
    expect(asked).toEqual([3]);
  });
});

describe("completeText", () => {
  test("is the reply's whole text to one user message, offered no tools", async () => {
    const mind = new ScriptedMind([
      [{ type: "text", text: '{"verdict":' }, { type: "text", text: '"allow"}' }, DONE],
    ]);
    const signal = new AbortController().signal;
    expect(await completeText(mind, { system: "Review.", prompt: "The action.", signal })).toBe(
      '{"verdict":"allow"}',
    );
    expect(mind.requests[0]).toMatchObject({
      system: "Review.",
      messages: [{ role: "user", content: "The action." }],
      tools: [],
    });
  });

  test("a reply that never ends, or a failed request, throws", async () => {
    const signal = new AbortController().signal;
    const broken = new ScriptedMind([[{ type: "text", text: "{" }]]);
    await expect(completeText(broken, { system: "s", prompt: "p", signal })).rejects.toThrow(
      "The model's reply ended with no finish reason",
    );
    const failing = new ScriptedMind([new ProviderHttpError("openai", 429, "Rate limited")]);
    await expect(completeText(failing, { system: "s", prompt: "p", signal })).rejects.toThrow(
      "Rate limited",
    );
  });
});

describe("runTask's retries", () => {
  test("retries a 429, a 5xx and a network error after 1, 4 and 15 seconds, then fails", async () => {
    const waits: number[] = [];
    const mind = new ScriptedMind([
      new ProviderHttpError("openai", 429, "Rate limited"),
      new ProviderHttpError("openai", 503, "Service unavailable"),
      new TypeError("fetch failed"),
      new ProviderHttpError("anthropic", 200, "Overloaded"),
    ]);
    const request = taskRequest(mind, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const { events, outcome } = await drain(request);
    expect(waits).toEqual([1000, 4000, 15000]);
    const ends = events.filter((event) => event.type === "request" && event.state === "end");
    expect(ends).toEqual([
      {
        type: "request",
        state: "end",
        error: "openai answered 429: Rate limited",
        retryInMs: 1000,
      },
      {
        type: "request",
        state: "end",
        error: "openai answered 503: Service unavailable",
        retryInMs: 4000,
      },
      { type: "request", state: "end", error: "fetch failed", retryInMs: 15000 },
      { type: "request", state: "end", error: "anthropic answered 200: Overloaded" },
    ]);
    expect(outcome).toEqual({ status: "failed", error: "anthropic answered 200: Overloaded" });
    expect(request.store.list.at(-1)).toMatchObject({ type: "end", outcome });
  });

  test("goes on when a retry succeeds", async () => {
    const waits: number[] = [];
    const mind = new ScriptedMind([new TypeError("fetch failed"), says("done")]);
    const { outcome } = await drain(
      taskRequest(mind, {
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    );
    expect(waits).toEqual([1000]);
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
  });

  test("retries a reply a provider's error ended mid-stream, never taking it for the report", async () => {
    const waits: number[] = [];
    const ran: unknown[] = [];
    const { mind, bodies } = openaiMind([
      [
        chunk({ content: "I'll create index.html." }),
        chunk({
          tool_calls: [fragment(0, "call_1", "write", '{"path":"index.html","content":"<!doc')],
        }),
        DROPPED,
      ],
      [chunk({ content: "Done." }), finish("stop")],
    ]);
    const request = taskRequest(mind, {
      tools: [recording("write", ran)],
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const { events, outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "Done." });
    expect(bodies).toHaveLength(2);
    expect(ran).toEqual([]);
    expect(waits).toEqual([1000]);
    expect(events.filter((event) => event.type === "request" && event.error)).toEqual([
      {
        type: "request",
        state: "end",
        error: "OpenRouter answered 502: Provider disconnected unexpectedly",
        retryInMs: 1000,
      },
    ]);
  });

  test("retries a reply that ended with no finish reason, or one it doesn't know", async () => {
    const waits: number[] = [];
    const mind = new ScriptedMind([
      [
        { type: "text", text: "Let me write" },
        { type: "done", finishReason: "insufficient_system_resource" },
      ],
      [
        { type: "text", text: "Writing" },
        { type: "done", finishReason: null },
      ],
      says("done"),
    ]);
    const request = taskRequest(mind, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const { events, outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    expect(waits).toEqual([1000, 4000]);
    const errors = events.flatMap((event) =>
      event.type === "request" && event.error !== undefined ? [event.error] : [],
    );
    expect(errors).toEqual([
      'The model\'s reply ended with finish reason "insufficient_system_resource"',
      "The model's reply ended with no finish reason",
    ]);
    expect(request.store.types()).toEqual(["brief", "assistant", "end"]);
  });

  test("doesn't retry a quota that ran out", async () => {
    const mind = new ScriptedMind([
      new ProviderHttpError("openai", 429, "You exceeded your current quota: insufficient_quota"),
    ]);
    const { outcome } = await drain(taskRequest(mind, { sleep: async () => {} }));
    expect(mind.requests).toHaveLength(1);
    expect(outcome).toMatchObject({ status: "failed" });
  });

  test("retries a rate limit whose words name tokens, as any 429", async () => {
    // Cerebras's answer past its tokens per minute.
    const limited = await httpError(
      "OpenAI-compatible endpoint",
      Response.json(
        {
          message: "Tokens per minute limit exceeded - too many tokens processed.",
          type: "too_many_tokens_error",
          param: "quota",
          code: "token_quota_exceeded",
        },
        { status: 429 },
      ),
    );
    const waits: number[] = [];
    const mind = new ScriptedMind([limited, says("done")]);
    const { outcome } = await drain(
      taskRequest(mind, {
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    );
    expect(waits).toEqual([1000]);
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
  });

  test("a cancel during the wait ends the task cancelled", async () => {
    const controller = new AbortController();
    const mind = new ScriptedMind([new TypeError("fetch failed")]);
    const request = taskRequest(mind, {
      signal: controller.signal,
      sleep: async () => {
        controller.abort();
      },
    });
    expect((await drain(request)).outcome).toEqual({ status: "cancelled" });
  });
});

describe("runTask's cancel", () => {
  test("mid-stream, it stores the end and nothing of the reply", async () => {
    const controller = new AbortController();
    const mind = new ScriptedMind([
      async function* (request) {
        yield { type: "text", text: "Starting" };
        await new Promise((_, reject) => {
          request.signal.addEventListener("abort", () => reject(request.signal.reason));
        });
      },
    ]);
    const request = taskRequest(mind, { signal: controller.signal });
    const events: TaskEvent[] = [];
    await runTask(request, (event) => {
      events.push(event);
      if (event.type === "delta") setImmediate(() => controller.abort());
    });
    expect(request.store.types()).toEqual(["brief", "end"]);
    expect(request.store.list.at(-1)).toMatchObject({ outcome: { status: "cancelled" } });
    expect(events.filter((event) => event.type === "request").at(-1)).toEqual({
      type: "request",
      state: "end",
    });
  });

  test("mid-tool, it stores the end at once, and nothing after it once the tool ends", async () => {
    const controller = new AbortController();
    const running = deferred();
    const finish = deferred<string>();
    const stuck = tool("stuck", async () => {
      running.resolve();
      return result(await finish.promise);
    });
    const mind = new ScriptedMind([calls([call("c1", "stuck")])]);
    const request = taskRequest(mind, { tools: [stuck], signal: controller.signal });
    const done = drain(request);
    await running.promise;
    controller.abort();
    expect((await done).outcome).toEqual({ status: "cancelled" });
    finish.resolve("too late");
    await delay(1);
    expect(request.store.types()).toEqual(["brief", "assistant", "tool-start", "end"]);
  });

  test("a cancel while a call's start is stored keeps the call from running", async () => {
    const controller = new AbortController();
    const ran: unknown[] = [];
    const store = new MemoryStore({ type: "brief", brief: BRIEF });
    const append = store.append.bind(store);
    store.append = async (draft) => {
      if (draft.type === "tool-start") controller.abort();
      return append(draft);
    };
    const mind = new ScriptedMind([calls([call("c1", "write", { value: "a" })])]);
    const request = taskRequest(mind, {
      store,
      tools: [recording("write", ran)],
      signal: controller.signal,
    });
    expect((await drain(request)).outcome).toEqual({ status: "cancelled" });
    expect(ran).toEqual([]);
    expect(store.types()).toEqual(["brief", "assistant", "tool-start", "end"]);
  });

  test("a leave stops the run mid-tool, storing nothing more", async () => {
    const leave = new AbortController();
    const aborted = deferred();
    const hanging = tool("hang", async (_args, context) => {
      setImmediate(() => leave.abort());
      await new Promise((resolve) => context.signal.addEventListener("abort", resolve));
      aborted.resolve();
      return result("late");
    });
    const mind = new ScriptedMind([calls([call("c1", "hang")])]);
    const request = taskRequest(mind, { tools: [hanging], leave: leave.signal });
    expect(await runTask(request)).toBeNull();
    await aborted.promise;
    await delay(1);
    expect(request.store.types()).toEqual(["brief", "assistant", "tool-start"]);
  });
});

describe("runTask's resume", () => {
  test("after a crash, a safe call reruns, a never call is interrupted, an unstarted one runs", async () => {
    const ran: unknown[] = [];
    const asked: string[] = [];
    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      {
        type: "assistant",
        text: "Three things.",
        calls: [
          call("s", "fetch", { value: "safe" }),
          call("n", "write", { value: "never" }),
          call("u", "fetch", { value: "unstarted" }),
        ],
      },
      { type: "tool-start", callId: "s", name: "fetch" },
      { type: "tool-start", callId: "n", name: "write" },
    );
    const mind = new ScriptedMind([says("Recovered.")]);
    const request = taskRequest(mind, {
      store,
      tools: [recording("fetch", ran), recording("write", ran, { replay: "never" })],
      gate: async (gated) => {
        asked.push(gated.id);
        return null;
      },
    });
    const { events, outcome } = await drain(request);
    expect(outcome).toEqual({ status: "succeeded", report: "Recovered." });
    expect(ran).toEqual(["safe", "unstarted"]);
    expect(asked).toEqual(["u"]);
    expect(storedResults(store).sort()).toEqual([
      ["n", INTERRUPTED],
      ["s", "fetch ran safe"],
      ["u", "fetch ran unstarted"],
    ]);
    expect(store.of("tool-start").map((entry) => entry.callId)).toEqual(["s", "n", "s", "u"]);
    expect(store.types().slice(4, 5)).toEqual(["resume"]);
    expect(toolMessages(mind.requests[0])).toEqual([
      ["s", "fetch ran safe"],
      ["n", INTERRUPTED],
      ["u", "fetch ran unstarted"],
    ]);
    const turns = events.flatMap((e) => (e.type === "turn" ? [`${e.state} ${e.turn}`] : []));
    expect(turns).toEqual(["start 1", "end 1", "start 2", "end 2"]);
  });

  test("a line it goes on for is read before the calls a stop left undone, which never run", async () => {
    const ran: unknown[] = [];
    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      {
        type: "assistant",
        text: "",
        calls: [call("c1", "write", { value: "a" }), call("c2", "write", { value: "b" })],
      },
      { type: "tool-start", callId: "c1", name: "write" },
      { type: "end", outcome: { status: "cancelled" } },
    );
    const mind = new ScriptedMind([says("Left them.")]);
    const request = taskRequest(mind, { store, tools: [recording("write", ran)] });
    request.inbox.steering.push("Don't write those");
    expect((await drain(request)).outcome).toEqual({ status: "succeeded", report: "Left them." });
    expect(ran).toEqual([]);
    expect(toolMessages(mind.requests[0])).toEqual([
      ["c1", INTERRUPTED],
      ["c2", SKIPPED],
    ]);
    expect(userLines(mind.requests[0]).at(-1)).toBe("Don't write those");
  });

  test("a request a crash cut short is made again", async () => {
    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      { type: "assistant", text: "", calls: [call("c1", "read")] },
      { type: "tool-start", callId: "c1", name: "read" },
      { type: "tool-result", callId: "c1", name: "read", content: "ok", isError: false },
    );
    const mind = new ScriptedMind([says("done")]);
    const { outcome } = await drain(taskRequest(mind, { store, tools: [tool("read")] }));
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    expect(toolMessages(mind.requests[0])).toEqual([["c1", "ok"]]);
    expect(store.types().slice(4)).toEqual(["resume", "assistant", "end"]);
  });

  test("a resumed reply the output limit cut off has its calls answered, never run", async () => {
    const ran: unknown[] = [];
    const store = new MemoryStore(
      { type: "brief", brief: BRIEF },
      {
        type: "assistant",
        text: "",
        calls: [call("c1", "write", { value: "<!doctype" })],
        finishReason: "length",
      },
    );
    const mind = new ScriptedMind([says("done")]);
    const { outcome } = await drain(taskRequest(mind, { store, tools: [recording("write", ran)] }));
    expect(outcome).toEqual({ status: "succeeded", report: "done" });
    expect(ran).toEqual([]);
    expect(storedResults(store)).toEqual([["c1", REISSUE("write")]]);
  });

  test("a task its last reply failed asks again on resume, telling the model why", async () => {
    const notes: Record<string, string> = {
      max_tokens:
        "[Your reply was cut off at the output limit. Go on from where it stopped, in smaller steps.]",
      length:
        "[Your reply was cut off at the output limit. Go on from where it stopped, in smaller steps.]",
      content_filter: "[The model's provider stopped your reply before it ended.]",
      refusal: "[The model's provider stopped your reply before it ended.]",
    };
    for (const [reason, note] of Object.entries(notes)) {
      const first = taskRequest(
        new ScriptedMind([
          [
            { type: "text", text: "I'll write index.html now." },
            { type: "done", finishReason: reason },
          ],
        ]),
      );
      expect((await drain(first)).outcome).toMatchObject({ status: "failed" });
      const mind = new ScriptedMind([says("Wrote index.html in parts.")]);
      const { outcome } = await drain(taskRequest(mind, { store: first.store }));
      expect([reason, outcome]).toEqual([
        reason,
        { status: "succeeded", report: "Wrote index.html in parts." },
      ]);
      expect(mind.requests).toHaveLength(1);
      expect(mind.requests[0]?.messages.slice(-2)).toEqual([
        { role: "assistant", content: "I'll write index.html now." },
        { role: "user", content: note },
      ]);
      expect(first.store.types()).toEqual([
        "brief",
        "assistant",
        "end",
        "resume",
        "assistant",
        "end",
      ]);
    }
  });

  test("entries carry their store's numbering", async () => {
    const mind = new ScriptedMind([says("done")]);
    const request = taskRequest(mind);
    const entries: TaskEntry[] = [];
    await runTask(request, (event) => {
      if (event.type === "entry") entries.push(event.entry);
    });
    expect(entries.map((entry) => entry.seq)).toEqual([2, 3]);
  });
});
