import { describe, expect, test } from "vitest";
import type { TaskEntry, TaskToolCall } from "@/lib/api";
import { STEER_PREFIX } from "../../../../bot/src/local/api.ts";
import {
  argumentHead,
  callOf,
  EMPTY_TRANSCRIPT,
  latestStep,
  reduceTranscript,
  scriptCodeOf,
  type ToolRow,
  type TranscriptRow,
  toolLabel,
  toolState,
} from "./transcript";

/** A transcript as transcript.jsonl holds it, numbered from 1. */
function entries(...bodies: readonly Record<string, unknown>[]): TaskEntry[] {
  return bodies.map((body, index) => ({ seq: index + 1, at: 1000 + index, ...body }) as TaskEntry);
}
const call = (id: string, name: string, args: Record<string, unknown>, unparsed?: string) =>
  ({ id, name, arguments: args, unparsed }) as TaskToolCall;
const reply = (text: string, calls: readonly TaskToolCall[] = [], finishReason?: string) => ({
  type: "assistant",
  text,
  calls,
  finishReason,
});
const start = (callId: string, name: string) => ({ type: "tool-start", callId, name });
const result = (callId: string, name: string, content: string, extra: object = {}) => ({
  type: "tool-result",
  callId,
  name,
  content,
  isError: false,
  ...extra,
});

const view = (...bodies: readonly Record<string, unknown>[]) =>
  reduceTranscript(EMPTY_TRANSCRIPT, entries(...bodies));
const kinds = (rows: readonly TranscriptRow[]) => rows.map((row) => row.kind);
const tools = (rows: readonly TranscriptRow[]) =>
  rows.filter((row): row is ToolRow => row.kind === "tool");

const RUN = entries(
  { type: "brief", brief: { goal: "Write a TodoMVC", folder: "/tmp/todo" } },
  reply("I'll look first.", [
    call("c1", "ls", { path: "." }),
    call("c2", "write", { path: "index.html", content: "<!doctype html>" }),
  ]),
  start("c1", "ls"),
  start("c2", "write"),
  result("c2", "write", "Wrote 15 bytes"),
  result("c1", "ls", "EACCES", { isError: true }),
  { type: "steer", text: "Use plain CSS" },
  { type: "notice", text: "[Command 3 ended with code 0 after 47 s.]" },
  {
    type: "compaction",
    summary: "## Goal\nTodoMVC",
    firstKeptSeq: 2,
    files: { read: [], written: [] },
    tokensBefore: 120_000,
  },
  { type: "pause", reason: "spend", detail: "Spent $1.02" },
  { type: "resume" },
  reply("Done: open index.html.", [], "stop"),
  { type: "end", outcome: { status: "succeeded", report: "Done: open index.html." } },
);

describe("reduceTranscript", () => {
  test("lays a transcript out row by row, each call under the reply that made it", () => {
    const { rows } = reduceTranscript(EMPTY_TRANSCRIPT, RUN);
    expect(kinds(rows).join(" ")).toBe(
      "brief text tool tool steer notice compaction pause resume text end",
    );
    expect(tools(rows)).toMatchObject([
      { name: "ls", head: ".", result: { isError: true } },
      { name: "write", head: "index.html", result: { content: "Wrote 15 bytes" } },
    ]);
    // A notice is the runtime's, apart from what she wrote to it.
    expect(rows.slice(4, 6)).toMatchObject([
      { kind: "steer", text: "Use plain CSS" },
      { kind: "notice", text: "[Command 3 ended with code 0 after 47 s.]" },
    ]);
    expect(rows.at(-1)).toMatchObject({ kind: "end", outcome: { status: "succeeded" } });
  });

  test("gives the same view in batches as at once, and leaves each view it was given as it was", () => {
    let batched = EMPTY_TRANSCRIPT;
    for (const [from, to] of [
      [0, 2],
      [2, 3],
      [3, 5],
      [5, 9],
      [9, RUN.length],
    ]) {
      const before = structuredClone(batched);
      const next = reduceTranscript(batched, RUN.slice(from, to));
      expect(batched).toEqual(before);
      batched = next;
    }
    expect(batched.rows).toEqual(reduceTranscript(EMPTY_TRANSCRIPT, RUN).rows);
  });

  test("a call is waiting until it starts, then running until its result, or stopped", () => {
    const states = (upTo: number, running: boolean) =>
      tools(reduceTranscript(EMPTY_TRANSCRIPT, RUN.slice(0, upTo)).rows).map((row) =>
        toolState(row, running),
      );
    expect(states(2, true)).toEqual(["waiting", "waiting"]);
    expect(states(3, true)).toEqual(["running", "waiting"]);
    // The task stopped running with a call under way: it never got a result.
    expect(states(3, false)).toEqual(["stopped", "stopped"]);
    expect(states(6, true)).toEqual(["error", "done"]);
  });

  test("a call whose arguments couldn't be read never ran, and shows what was sent", () => {
    const sent = '{"path": "a.ht';
    const { rows } = view(
      reply("", [call("c1", "write", {}, sent)], "length"),
      result("c1", "write", "Re-issue the tool call with complete arguments", { isError: true }),
    );
    // A reply with no text adds no text row.
    expect(rows).toMatchObject([{ kind: "tool", unparsed: sent, head: sent, started: false }]);
    expect(tools(rows).map((row) => toolState(row, false))).toEqual(["error"]);
  });

  test("a reply cut off or stopped by its provider is marked", () => {
    const { rows } = view(
      reply("Half a", [], "max_tokens"),
      reply("No.", [], "content_filter"),
      reply("Yes.", [], "end_turn"),
      reply("Old."),
    );
    expect(rows).toMatchObject([
      { finish: "cut-off" },
      { finish: "stopped" },
      { finish: null },
      { finish: null },
    ]);
  });

  test("a result goes to the latest call with its id, as a provider may reuse one", () => {
    const { rows } = view(
      reply("", [call("x", "ls", { path: "a" })]),
      result("x", "ls", "first"),
      reply("", [call("x", "ls", { path: "b" })]),
      start("x", "ls"),
      result("x", "ls", "second"),
    );
    expect(tools(rows).map((row) => [row.head, row.result?.content])).toEqual([
      ["a", "first"],
      ["b", "second"],
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  test("a result no call named still shows, as a row of its own", () => {
    expect(view(result("z", "grep", "1 match")).rows).toMatchObject([
      { name: "grep", head: "", result: { content: "1 match" } },
    ]);
  });

  test("an edit's result carries its diff", () => {
    const diff = "-1 old\n+1 new";
    const { rows } = view(
      reply("", [call("e", "edit", { path: "a.ts", edits: [] })]),
      result("e", "edit", "Replaced 1 block", { details: { diff, patch: "@@" } }),
    );
    expect(rows).toMatchObject([{ result: { diff } }]);
  });

  test("a task taken up again goes on under its end, from the line that did it", () => {
    const { rows } = view(
      { type: "end", outcome: { status: "succeeded", report: "Done." } },
      { type: "resume" },
      { type: "steer", text: `${STEER_PREFIX}Make the title red` },
      reply("Red it is."),
    );
    expect(kinds(rows)).toEqual(["end", "resume", "steer", "text"]);
    // As she wrote it, the runtime's lead left off.
    expect(rows[2]).toMatchObject({ kind: "steer", text: "Make the title red" });
  });

  test("a bash or powershell call's row gains its command's id once its result gives one, which bash_output and bash_kill name", () => {
    const { rows } = view(
      reply("", [call("b", "bash", { command: "npm run dev", wait: false })]),
      result("b", "bash", "Command 3 is still running.", { details: { id: 3, background: true } }),
      reply("", [call("p", "powershell", { command: "npm test", wait: true })]),
      result("p", "powershell", "ok", { details: { id: 4, end: "exit", exitCode: 0 } }),
      reply("", [
        call("o", "bash_output", { id: 3, offset: 10, limit: 50 }),
        call("k", "bash_kill", { id: 3 }),
      ]),
    );
    expect(tools(rows).map((row) => [row.label, row.head])).toEqual([
      ["bash", "#3 · npm run dev"],
      ["powershell", "#4 · npm test"],
      ["bash_output", "#3"],
      ["bash_kill", "#3"],
    ]);
  });

  test("an MCP tool reads as its server and tool, by its name, then by its result's own names", () => {
    const { rows } = view(
      reply("", [
        call("m", "mcp__github__create_issue", { title: "Bug" }),
        call("n", "mcp__my_fs__read_text_file", { path: "/a" }),
      ]),
      result("n", "mcp__my_fs__read_text_file", "text", {
        details: { server: "my-fs", tool: "read.text.file", isError: false },
      }),
    );
    expect(tools(rows).map((row) => [row.name, row.label, row.head])).toEqual([
      ["mcp__github__create_issue", "github · create_issue", "Bug"],
      ["mcp__my_fs__read_text_file", "my-fs · read.text.file", "/a"],
    ]);
    // Only an MCP tool's name is read so, whatever another tool's details hold.
    expect(toolLabel("read", { server: "x", tool: "y" })).toBe("read");
  });

  test("a script's row starts with its code, and its result lists the calls it kept, and how many more it made", () => {
    const code = "// List, then read\nconst listed = await tools.ls({});\nreturn listed;";
    const calls = [
      { tool: "mcp__github__create_issue", ok: false, ms: 1250 },
      { tool: "ls", ok: true, ms: 3 },
    ];
    const { rows } = view(
      reply("", [call("s", "codemode", { timeout: 60, code })]),
      result("s", "codemode", "Returned: 1", { details: { calls, more: 4, end: "returned" } }),
      reply("", [call("r", "read", { path: "ran.txt" })]),
      result("r", "read", "once"),
    );
    expect(tools(rows)).toMatchObject([
      {
        label: "codemode",
        head: "// List, then read const listed = await tools.ls({}); return listed;",
        result: {
          calls: [
            { ...calls[0], label: "github · create_issue" },
            { ...calls[1], label: "ls" },
          ],
          more: 4,
        },
      },
      { label: "read", result: { calls: null } },
    ]);
    expect(tools(rows).map(scriptCodeOf)).toEqual([code, null]);
  });
});

test("a call's arguments are kept whole, and found by its id, the latest call's when ids repeat", () => {
  const args = { content: "x".repeat(3000), path: "~/.zshrc" };
  const twice = view(
    reply("", [call("c", "ls", { path: "a" })]),
    reply("", [call("c", "mcp__fs__write", args)]),
  );
  expect(callOf(twice, "c")?.arguments).toEqual(args);
  expect(callOf(twice, "nope")).toBeNull();
});

test("the latest step is the newest tool call, running or not, whatever text came after it", () => {
  const latest = (upTo: number) =>
    latestStep(reduceTranscript(EMPTY_TRANSCRIPT, RUN.slice(0, upTo)));
  expect(latest(1)).toBeNull();
  expect(latest(2)).toMatchObject({ name: "write", head: "index.html", result: null });
  expect(latest(RUN.length)).toMatchObject({
    name: "write",
    result: { content: "Wrote 15 bytes" },
  });
});

describe("argumentHead", () => {
  const head = (name: string, args: Record<string, unknown>) => argumentHead(call("c", name, args));

  test("names a call's target, else its first text, else its arguments as JSON", () => {
    expect(head("read", { path: "src/a.ts", offset: 10 })).toBe("src/a.ts");
    expect(head("web_fetch", { url: "https://example.com/" })).toBe("https://example.com/");
    expect(head("grep", { pattern: "TODO", path: "src", glob: "*.ts" })).toBe("TODO · src · *.ts");
    expect(head("read_mcp_resource", { server: "docs", uri: "file:///a.md" })).toBe(
      "docs · file:///a.md",
    );
    expect(head("todo", { items: [{ text: "Plan", status: "done" }, { text: "Build" }] })).toBe(
      "Plan · Build",
    );
    expect(head("mystery", { note: "  two\n lines " })).toBe("two lines");
    expect(head("mystery", { n: 3 })).toBe('{"n":3}');
    expect(head("mystery", {})).toBe("");
  });

  test("keeps to one line of a readable length", () => {
    const long = head("write", { path: `${"a".repeat(300)}.txt` });
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("…")).toBe(true);
    expect(head("write", { path: "a\nb" })).toBe("a b");
  });
});
