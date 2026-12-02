// codemode on real processes: a script's code, its output and its end, its tools.* calls through a
// stand-in for the loop's context.call, the environment it and its programs get, the kills, and
// its channel's rules.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  NESTED_NEEDS_OWNER,
  type TaskNestedResult,
  type TaskToolContext,
  type TaskToolResult,
} from "@eidolon/engine";
import { afterAll, describe, expect, test } from "vitest";
import {
  type AssistantTool,
  type CodemodeDetails,
  createTaskTools,
  runScript,
  shellEnv,
  type WebSearcher,
} from "../src/index.ts";
import { folderGuard, removeTempFolders, tempFolder } from "./tool-folder.ts";

type Call = NonNullable<TaskToolContext["call"]>;

const MCP: AssistantTool = {
  schema: {
    name: "mcp__notes__search",
    description: "Search the owner's notes",
    properties: {},
    required: [],
  },
  snippet: "",
  guidelines: [],
  replay: "never",
  execute: async () => ({ content: "" }),
};
const search: WebSearcher = async () => ({ results: [], engine: "exa", searches: 1 });
const spawned: number[] = [];

afterAll(async () => {
  // A failed kill test would leave its sleep 300 running: these are this file's own.
  for (const pid of spawned) if (alive(pid)) process.kill(pid, "SIGKILL");
  await removeTempFolders();
});

/** Stands in for a call where a script makes none. */
async function unexpected(name: string): Promise<never> {
  throw new Error(`unexpected call to ${name}`);
}

/** A nested call that ran and came to `content`. */
function ran(content: string, more: Partial<TaskToolResult> = {}): TaskNestedResult {
  return { ran: true, result: { content, ...more } };
}

/** codemode with `code` in `folder`, its tools.* answered by `call`. */
async function codemode(
  folder: string,
  code: string,
  call: Call = unexpected,
  args: Record<string, unknown> = {},
): Promise<TaskToolResult & { readonly details: CodemodeDetails }> {
  const tools = createTaskTools(folderGuard(folder), {
    web: { allows: () => false },
    search,
    mcp: [MCP],
    codemode: true,
  });
  const result = await tools
    .at(-1)!
    .execute({ code, ...args }, { signal: new AbortController().signal, onUpdate() {}, call });
  return result as TaskToolResult & { readonly details: CodemodeDetails };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function deadWithin(pid: number, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await delay(20)) {
    if (!alive(pid)) return true;
  }
  return !alive(pid);
}

describe("a script", () => {
  test("runs as an async function's body in the task's folder, with require, import, __dirname and no input", async () => {
    const folder = await tempFolder();
    writeFileSync(join(folder, "helper.cjs"), 'module.exports = "required";\n');
    writeFileSync(join(folder, "helper.mjs"), 'export default "imported";\n');
    const result = await codemode(
      folder,
      [
        'console.log("before");',
        "await new Promise((resolve) => setTimeout(resolve, 10));",
        "return {",
        '  required: require("./helper.cjs"),',
        '  imported: (await import("./helper.mjs")).default,',
        "  dirname: __dirname,",
        "  filename: __filename,",
        "  cwd: process.cwd(),",
        '  input: require("node:fs").readFileSync(0, "utf8"),',
        "};",
      ].join("\n"),
    );
    const returned = {
      required: "required",
      imported: "imported",
      dirname: folder,
      filename: join(folder, "<script>"),
      cwd: folder,
      input: "",
    };
    expect(result).toEqual({
      content: `before\nReturned: ${JSON.stringify(returned, null, 2)}\n`,
      details: { calls: [], end: "returned", seconds: expect.any(Number) },
    });
    expect(result.files).toBeUndefined();
  });

  test("shows its output's last 2000 lines, saying to print less, (no output) for none, and a timeout it cut", async () => {
    const folder = await tempFolder();
    const cut = await codemode(folder, "for (let i = 1; i <= 3000; i++) console.log(i);");
    expect(cut.content).toStartWith("1001\n1002\n");
    expect(cut.content).toEndWith(
      "3000\n\n[Showing lines 1001-3000 of 3000. Print less: what the script doesn't print stays out of your context.]",
    );
    expect(cut.details.truncation).toMatchObject({
      truncatedBy: "lines",
      totalLines: 3000,
      outputLines: 2000,
    });
    const quiet = await codemode(folder, "const quiet = true;", unexpected, { timeout: 900 });
    expect(quiet.content).toBe(
      "(no output)\n\n[timeout cut to 600 s, the longest a script may run.]",
    );
  });

  test("shows a throw or a syntax error at the script's own line, and says it threw", async () => {
    const folder = await tempFolder();
    const thrown = await codemode(folder, 'const ok = 1;\nthrow new RangeError("too far");');
    expect(thrown).toMatchObject({
      isError: true,
      content: `RangeError: too far\n    at ${join(folder, "<script>")}:2:7\n\n\nThe script threw: its error is above.`,
      details: { end: "threw" },
    });
    const unparsed = await codemode(folder, "let a = ;");
    expect(unparsed.content).toBe(
      `${join(folder, "<script>")}:1\nlet a = ;\n        ^\n\nSyntaxError: Unexpected token ';'\n\n\n` +
        "The script threw: its error is above.",
    );
  });
});

// CI's Windows job runs this one by its name: the channel is an overlapped pipe there.
test("on Windows too, a script calls a tool over its channel and gets the answer", async () => {
  const call: Call = async (name, args) => ran(`${name} ${JSON.stringify(args)}`);
  const result = await codemode(
    await tempFolder(),
    'return await tools.read({ path: "a.txt" })',
    call,
  );
  expect(result.content.trim()).toBe('Returned: "read {\\"path\\":\\"a.txt\\"}"');
});

describe("a script's tools.* calls", () => {
  test("return what each call gives, and throw a failed one's text, the owner's at the script's line", async () => {
    const folder = await tempFolder();
    const call: Call = async (name, args) => {
      if (name === "read" && args.path === "notes.md") return ran("# Notes");
      if (name === "read") return ran(`${String(args.path)}: no such file`, { isError: true });
      return { ran: false, result: { content: NESTED_NEEDS_OWNER, isError: true } };
    };
    const result = await codemode(
      folder,
      [
        'console.log(await tools.read({ path: "notes.md" }));',
        'await tools.read({ path: "gone.md" }).catch((error) => console.log(error.message));',
        'await tools.web_fetch({ url: "https://example.com" });',
      ].join("\n"),
      call,
    );
    expect(result).toMatchObject({
      isError: true,
      content:
        `# Notes\ngone.md: no such file\nError: ${NESTED_NEEDS_OWNER}\n` +
        `    at ${join(folder, "<script>")}:3:13\n\n\nThe script threw: its error is above.`,
    });
    expect(result.details.calls.map(({ tool, ok }) => [tool, ok])).toEqual([
      ["read", true],
      ["read", false],
      ["web_fetch", false],
    ]);
  });

  test("run at most 8 at once, and are listed in the order made: the first 200, the rest counted", async () => {
    const folder = await tempFolder();
    let running = 0;
    let most = 0;
    let open!: () => void;
    // The first eight wait for each other, so a ninth would be sent while they wait.
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const call: Call = async (name) => {
      running++;
      most = Math.max(most, running);
      if (running === 8) open();
      if (name === "ls") await opened;
      running--;
      return ran("listed");
    };
    const result = await codemode(
      folder,
      [
        "await Promise.all(Array.from({ length: 20 }, (_, i) => tools.ls({ path: String(i) })));",
        'for (let i = 0; i < 182; i++) await tools.find({ pattern: "*.md" });',
        'await tools.grep({ pattern: "TODO" });',
      ].join("\n"),
      call,
    );
    expect(result.isError).toBeUndefined();
    expect(most).toBe(8);
    const { calls, more } = result.details;
    expect(calls).toHaveLength(200);
    expect(more).toBe(3);
    expect(calls.slice(0, 21).map(({ tool }) => tool)).toEqual([
      ...Array.from({ length: 20 }, () => "ls"),
      "find",
    ]);
    expect(calls[0]).toEqual({ tool: "ls", ok: true, ms: expect.any(Number) });
  });

  test("record the files the calls read and wrote", async () => {
    const folder = await tempFolder();
    const call: Call = async (name, args) => {
      const path = join(folder, String(args.path));
      return name === "write"
        ? ran(`Successfully wrote to ${String(args.path)}`, { files: { written: [path] } })
        : ran("text", { files: { read: [path] } });
    };
    const result = await codemode(
      folder,
      [
        'for (const path of ["a.md", "b.md", "a.md"]) await tools.read({ path });',
        'await tools.write({ path: "summary.md", content: "done" });',
      ].join("\n"),
      call,
    );
    expect(result.files).toEqual({
      read: [join(folder, "a.md"), join(folder, "b.md")],
      written: [join(folder, "summary.md")],
    });
  });

  test("make it external once one that ran read outside content: web_fetch, web_search, or an MCP tool", async () => {
    const folder = await tempFolder();
    const external = async (code: string, answer: TaskNestedResult) =>
      (await codemode(folder, code, async () => answer)).details.external;
    const fetched = ran("Example Domain", { details: { url: "https://example.com", status: 200 } });
    expect(await external('await tools.web_fetch({ url: "https://example.com" });', fetched)).toBe(
      true,
    );
    expect(await external('await tools.web_search({ query: "zod" });', ran("1. Zod"))).toBe(true);
    const failed = ran("notes's search failed: timed out", { isError: true });
    expect(await external("await tools.mcp__notes__search({}).catch(() => {});", failed)).toBe(
      true,
    );
    const unran: TaskNestedResult = {
      ran: false,
      result: { content: NESTED_NEEDS_OWNER, isError: true },
    };
    expect(
      await external("await tools.mcp__notes__search({}).catch(() => {});", unran),
    ).toBeUndefined();
    expect(await external('await tools.read({ path: "a.md" });', ran("text"))).toBeUndefined();
  });

  test("still running when it ends are stopped, and it says to await them", async () => {
    const folder = await tempFolder();
    const stopped: string[] = [];
    const call: Call = (_name, args, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => {
          stopped.push(String(args.path));
          resolve({ ran: true, result: { content: "Stopped before it finished.", isError: true } });
        });
      });
    const result = await codemode(
      folder,
      'tools.ls({ path: "a" });\ntools.ls({ path: "b" });\nreturn "left";',
      call,
    );
    // stdout's line, then stderr's, which may come first.
    expect(result.content.split("\n").sort()).toEqual([
      "",
      'Returned: "left"',
      "[2 tools.* calls were still running when the script ended, and were stopped: await them.]",
    ]);
    expect(stopped.sort()).toEqual(["a", "b"]);
    expect(result.details.calls.map(({ ok }) => ok)).toEqual([false, false]);
  });
});

// CI's Windows jobs run this one by its name too: there the program it starts is cmd.exe.
test("runs on this runtime as Node, and neither it nor a program it starts sees ELECTRON_RUN_AS_NODE, on Windows too", async () => {
  const folder = await tempFolder();
  const program =
    process.platform === "win32"
      ? 'execFileSync("cmd.exe", ["/d", "/s", "/c", "\\"if defined ELECTRON_RUN_AS_NODE (echo leaked) else (echo unset)\\""], { encoding: "utf8", windowsVerbatimArguments: true })'
      : `execFileSync("/bin/sh", ["-c", "echo \${ELECTRON_RUN_AS_NODE-unset}"], { encoding: "utf8" })`;
  const run = await runScript({
    folder,
    // What jsRuntime() adds inside Electron, whatever runtime runs this test.
    env: { ...(await shellEnv(folderGuard(folder))), ELECTRON_RUN_AS_NODE: "1" },
    code:
      'const { execFileSync } = require("node:child_process");\n' +
      `return [process.execPath, process.versions.node, process.env.ELECTRON_RUN_AS_NODE ?? null, ${program}.trim()];`,
    tools: [],
    call: unexpected,
    timeoutMs: 20_000,
    signal: new AbortController().signal,
  });
  expect(run.end).toBe("returned");
  expect(JSON.parse(run.output.replace(/^Returned: /, ""))).toEqual([
    process.execPath,
    process.versions.node,
    null,
    "unset",
  ]);
});

describe.skipIf(process.platform === "win32")("what stops a script", () => {
  const STARTS_ONE =
    'const sleep = require("node:child_process").spawn("sleep", ["300"], { stdio: "ignore" });\n' +
    "console.log(process.pid);\nconsole.log(sleep.pid);\n";

  /** The pids a script printed first, its own and its sleep's. */
  function pidsIn(output: string): number[] {
    const pids = output.split("\n").slice(0, 2).map(Number);
    spawned.push(...pids);
    return pids;
  }

  test("its timeout, with everything it started", async () => {
    const folder = await tempFolder();
    const result = await codemode(folder, `${STARTS_ONE}await new Promise(() => {});`, unexpected, {
      timeout: 1,
    });
    expect(result).toMatchObject({ isError: true, details: { end: "timeout" } });
    expect(result.content).toEndWith(
      "\n\nThe script timed out after 1 seconds, and was stopped with everything it started.",
    );
    for (const pid of pidsIn(result.content)) expect(await deadWithin(pid, 1000)).toBe(true);
  });

  test("output past its cap, with everything it started", async () => {
    const folder = await tempFolder();
    const run = await runScript({
      folder,
      env: await shellEnv(folderGuard(folder)),
      code: `${STARTS_ONE}for (;;) await new Promise((resolve) => process.stdout.write("y".repeat(1023) + "\\n", resolve));`,
      tools: [],
      call: unexpected,
      timeoutMs: 20_000,
      signal: new AbortController().signal,
      outputCapBytes: 64 * 1024,
    });
    expect(run.end).toBe("output-limit");
    expect(Buffer.byteLength(run.output)).toBe(64 * 1024);
    for (const pid of pidsIn(run.output)) expect(await deadWithin(pid, 1000)).toBe(true);
  });
});

test("a line of its own on the channel that breaks the rules stops it as broke", async () => {
  const folder = await tempFolder();
  const result = await codemode(
    folder,
    'require("node:fs").writeSync(3, "not json\\n");\nawait new Promise(() => {});',
  );
  expect(result).toMatchObject({
    isError: true,
    content:
      "The script was stopped: its process broke the rules of its channel to Eidolon (a line that isn't a JSON object).",
    details: { end: "broke" },
  });
});
