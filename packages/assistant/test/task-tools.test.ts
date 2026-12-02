import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  type AssistantTool,
  BashJobs,
  buildTaskPrompt,
  createTaskTools,
  type PathGuard,
  type TaskToolsOptions,
  type WebSearcher,
} from "../src/index.ts";
import { COMMAND_GUIDELINES } from "../src/tools/bash.ts";
import { bashOffered } from "../src/tools/shell.ts";

test("a task's tools, in the order its prompt lists them, each with its prompt's snippet", () => {
  const guard: PathGuard = { folder: "/tmp/task", resolve: async (path) => path };
  const tools = createTaskTools(guard);
  expect(tools.map((tool) => tool.schema.name)).toEqual([
    "read",
    "write",
    "edit",
    "ls",
    "find",
    "grep",
    "todo",
  ]);
  for (const tool of tools)
    expect([tool.schema.name, tool.snippet]).not.toEqual([tool.schema.name, ""]);
  // A restart that caught an edit mid-way can't tell whether it landed; the others run again.
  expect(tools.filter((tool) => tool.replay === "never").map((tool) => tool.schema.name)).toEqual([
    "edit",
  ]);
});

describe("a task's web_search", () => {
  const guard: PathGuard = { folder: "/tmp/task", resolve: async (path) => path };
  const web = { allows: () => false };
  const search: WebSearcher = async () => ({ results: [], engine: "exa", searches: 1 });
  const names = (options: TaskToolsOptions) =>
    createTaskTools(guard, options).map((tool) => tool.schema.name);

  test("web_search comes after web_fetch, in the order the prompt lists them", () => {
    expect(names({ web, search })).toEqual([
      "read",
      "write",
      "edit",
      "ls",
      "find",
      "grep",
      "web_fetch",
      "web_search",
      "todo",
    ]);
  });

  test("no search, or no web, no web_search", () => {
    expect(names({ web })).not.toContain("web_search");
    // No Web leaves out both.
    expect(names({ search })).toEqual(["read", "write", "edit", "ls", "find", "grep", "todo"]);
  });
});

describe("a task's command tools", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const guard: PathGuard = { folder: "/tmp/task", resolve: async (path) => path };
  let jobs: BashJobs;
  let records: string;

  beforeAll(async () => {
    records = mkdtempSync(join(tmpdir(), "task-tools-bash-"));
    jobs = await BashJobs.open(records);
  });

  afterAll(() => {
    if (platform) Object.defineProperty(process, "platform", platform);
    rmSync(records, { recursive: true, force: true });
  });

  test("come after grep, as bash, bash_output and bash_kill, only when the task has commands", () => {
    const names = (tools: readonly { schema: { name: string } }[]) =>
      tools.map((t) => t.schema.name);
    expect(names(createTaskTools(guard, { bash: jobs }))).toEqual([
      "read",
      "write",
      "edit",
      "ls",
      "find",
      "grep",
      "bash",
      "bash_output",
      "bash_kill",
      "todo",
    ]);
    expect(names(createTaskTools(guard))).not.toContain("bash");
  });

  test.skipIf(bashOffered("win32"))(
    "on Windows without a bash, powershell takes bash's place",
    () => {
      Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
      try {
        const tools = createTaskTools(guard, { bash: jobs });
        expect(tools.map((tool) => tool.schema.name)).toEqual([
          "read",
          "write",
          "edit",
          "ls",
          "find",
          "grep",
          "powershell",
          "bash_output",
          "bash_kill",
          "todo",
        ]);
        const output = tools.find((tool) => tool.schema.name === "bash_output");
        expect(output?.schema.description).toContain("the number its powershell call gave it");
      } finally {
        if (platform) Object.defineProperty(process, "platform", platform);
      }
    },
  );

  test("with both shells, offer bash and powershell, whose shared rules the prompt gives once", () => {
    const tools = createTaskTools(guard, { bash: jobs, shells: ["bash", "powershell"] });
    const prompt = buildTaskPrompt({
      brief: {
        goal: "Run the tests",
        deliverable: "A report",
        folder: "/tmp/task",
        check: "Green",
      },
      tools,
      contextFiles: [],
      date: "2026-12-01",
    });
    expect(prompt).toContain(
      "- bash: Run commands with bash: tests, builds, git, package managers\n" +
        "- powershell: Run commands with PowerShell: tests, builds, git, package managers\n" +
        "- bash_output: Show a command's output\n",
    );
    const output = tools.find((tool) => tool.schema.name === "bash_output");
    expect(output?.schema.description).toContain("the number its bash or powershell call gave it");
    for (const rule of COMMAND_GUIDELINES) expect(prompt.split(`- ${rule}\n`)).toHaveLength(2);
    const powershell = tools.find((tool) => tool.schema.name === "powershell");
    expect(powershell?.guidelines.length).toBe(8);
    for (const rule of powershell?.guidelines ?? []) expect(prompt).toContain(`- ${rule}\n`);
  });

  test("put their snippets and bash's guidelines in the worker's prompt", () => {
    const tools = createTaskTools(guard, { bash: jobs });
    const prompt = buildTaskPrompt({
      brief: {
        goal: "Run the tests",
        deliverable: "A report",
        folder: "/tmp/task",
        check: "Green",
      },
      tools,
      contextFiles: [],
      date: "2026-11-17",
    });
    expect(prompt).toContain(
      "- bash: Run commands with bash: tests, builds, git, package managers",
    );
    expect(prompt).toContain("- bash_output: Show a command's output");
    expect(prompt).toContain("- bash_kill: Stop a command running in the background");
    const bash = tools.find((tool) => tool.schema.name === "bash");
    for (const rule of bash?.guidelines ?? []) expect(prompt).toContain(`- ${rule}`);
    expect(bash?.guidelines.length).toBe(7);
  });
});

describe("a task's codemode", () => {
  const guard: PathGuard = { folder: "/tmp/task", resolve: async (path) => path };
  const web = { allows: () => false };
  const search: WebSearcher = async () => ({ results: [], engine: "exa", searches: 1 });
  const said = `Search the owner's notes by ${"keyword, ".repeat(20)}`;
  const mcp: AssistantTool = {
    schema: {
      name: "mcp__notes__search",
      description: `${said}\nAt most 20 hits.`,
      properties: {},
      required: [],
    },
    snippet: "",
    guidelines: [],
    replay: "never",
    execute: async () => ({ content: "" }),
  };
  let jobs: BashJobs;
  let records: string;

  beforeAll(async () => {
    records = mkdtempSync(join(tmpdir(), "task-tools-codemode-"));
    jobs = await BashJobs.open(records);
  });

  afterAll(() => {
    rmSync(records, { recursive: true, force: true });
  });

  test("comes only with codemode: true, last, after the MCP tools", () => {
    const names = (options: TaskToolsOptions) =>
      createTaskTools(guard, options).map((tool) => tool.schema.name);
    expect(names({ mcp: [mcp] })).not.toContain("codemode");
    expect(names({ mcp: [mcp], codemode: true })).toEqual([
      "read",
      "write",
      "edit",
      "ls",
      "find",
      "grep",
      "todo",
      "mcp__notes__search",
      "codemode",
    ]);
  });

  test("lists every tool but the commands, todo and itself, in their order, the same for the same tools", () => {
    const options: TaskToolsOptions = {
      bash: jobs,
      shells: ["bash", "powershell"],
      web,
      search,
      mcp: [mcp],
      codemode: true,
    };
    const codemode = createTaskTools(guard, options).at(-1) as AssistantTool;
    expect(codemode.schema.description.split("The tools it can call:\n")[1]).toBe(
      [
        "tools.read: Read file contents",
        "tools.write: Create or overwrite files",
        "tools.edit: Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
        "tools.ls: List directory contents",
        "tools.find: Find files by glob pattern (respects .gitignore)",
        "tools.grep: Search file contents for patterns (respects .gitignore)",
        "tools.web_fetch: Fetch a web page as readable text",
        "tools.web_search: Search the web: titles, links and excerpts",
        // An MCP tool's description's first line, cut at 120 characters.
        `tools.mcp__notes__search: ${said.slice(0, 120)}`,
      ].join("\n"),
    );
    expect(createTaskTools(guard, options).at(-1)?.schema).toEqual(codemode.schema);
  });
});
