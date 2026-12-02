import { createBashKillTool, createBashOutputTool, createBashTool } from "./tools/bash.ts";
import { createCodemodeTool } from "./tools/codemode.ts";
import { createEditTool } from "./tools/edit.ts";
import { createFindTool } from "./tools/find.ts";
import { createGrepTool } from "./tools/grep.ts";
import type { BashJobs } from "./tools/jobs.ts";
import { createLsTool } from "./tools/ls.ts";
import { createPowerShellTool } from "./tools/powershell.ts";
import { createReadTool } from "./tools/read.ts";
import { type CommandShell, commandShells } from "./tools/shell.ts";
import { createTodoTool } from "./tools/todo.ts";
import { createWebFetchTool, type WebAccess } from "./tools/web-fetch.ts";
import { createWebSearchTool, type WebSearcher } from "./tools/web-search.ts";
import { createWriteTool } from "./tools/write.ts";
import type { AssistantTool, PathGuard } from "./types.ts";

export interface TaskToolsOptions {
  /** The sites web_fetch may reach; without it, the task has no web_fetch and no web_search. */
  readonly web?: WebAccess;
  /** How web_search searches; without it, the task has no web_search. */
  readonly search?: WebSearcher;
  /** The task's commands; without them, or with no shell, the task has no command tools. */
  readonly bash?: BashJobs;
  /** The shells whose tools it gets: commandShells(), unless a test offers others. */
  readonly shells?: readonly CommandShell[];
  /** Its MCP servers' tools, after the built-ins, which keep their place in the prompt cache. */
  readonly mcp?: readonly AssistantTool[];
  /** Whether it gets codemode: last, as its description lists the tools before it. */
  readonly codemode?: boolean;
  /**
   * Aborts when the server's stop leaves the run: a script running then is killed at once. Its
   * call's own signal would wait on the run's next event, which a silent script never sends.
   */
  readonly left?: AbortSignal;
}

/** A task's tools, in the order its prompt lists them: each file tool inside what `guard` allows. */
export function createTaskTools(guard: PathGuard, options: TaskToolsOptions = {}): AssistantTool[] {
  const { web, search, bash, shells = commandShells(), mcp = [], codemode = false, left } = options;
  const tools = [
    createReadTool(guard),
    createWriteTool(guard),
    createEditTool(guard),
    createLsTool(guard),
    createFindTool(guard),
    createGrepTool(guard),
    ...(bash === undefined || shells.length === 0
      ? []
      : [
          ...(shells.includes("bash") ? [createBashTool(guard, bash)] : []),
          ...(shells.includes("powershell") ? [createPowerShellTool(guard, bash)] : []),
          createBashOutputTool(bash, shells),
          createBashKillTool(bash),
        ]),
    ...(web === undefined ? [] : [createWebFetchTool({ web })]),
    ...(web === undefined || search === undefined ? [] : [createWebSearchTool({ search })]),
    createTodoTool(),
    ...mcp,
  ];
  return codemode ? [...tools, createCodemodeTool(guard, tools, left)] : tools;
}
