// codemode: a JavaScript program that calls the task's other tools in loops and chains, run with
// Node in a process of its own as a command is, after DeepSeek Harness's programmatic tool calls
// (github.com/deepseek-ai/deepseek-harness).
import type { TaskFiles } from "@eidolon/engine";
import { MAX_PENDING_CALLS } from "../codemode/protocol.ts";
import { runScript, type ScriptEnd, type ScriptRun } from "../codemode/run.ts";
import {
  CODEMODE,
  SCRIPT_DEFAULT_TIMEOUT_S,
  SCRIPT_MAX_TIMEOUT_S,
  scriptCode,
  scriptTimeoutSeconds,
} from "../codemode/script.ts";
import { MCP_TOOL_PREFIX } from "../mcp/naming.ts";
import { readsOutside } from "../outside.ts";
import type { AssistantTool, PathGuard } from "../types.ts";
import { BASH, BASH_KILL, BASH_OUTPUT, OUTPUT_CAP_BYTES } from "./bash.ts";
import { sanitize } from "./output.ts";
import { POWERSHELL } from "./powershell.ts";
import { ABORTED, integerArgument, invalidArguments, stringArgument } from "./results.ts";
import { shellEnv } from "./shell.ts";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  sliceHead,
  type TruncationResult,
  truncateTail,
} from "./truncate.ts";

/** What a script can't call: commands, which it can run itself, the plan, and scripts. */
const UNCALLABLE: ReadonlySet<string> = new Set([
  BASH,
  POWERSHELL,
  BASH_OUTPUT,
  BASH_KILL,
  "todo",
  CODEMODE,
]);
/** The calls a result's details list, in the order made; the rest are only counted. */
const LISTED_CALLS = 200;
/** A tool's line in the description, at most. */
const LINE_CHARS = 120;
const OUTPUT_CAP = `${OUTPUT_CAP_BYTES / 1024 / 1024}MB`;
const PRINT_LESS = "Print less: what the script doesn't print stays out of your context.";

/** A codemode call's result's details, for the UI and the transcript; the worker never sees them. */
export interface CodemodeDetails {
  /** Its tools.* calls in the order made, the first LISTED_CALLS: `ok` when one gave no error. */
  readonly calls: readonly { readonly tool: string; readonly ok: boolean; readonly ms: number }[];
  /** The calls past those. */
  readonly more?: number;
  /** A call that ran read outside content. */
  readonly external?: true;
  readonly end: ScriptEnd;
  readonly exitCode?: number;
  readonly seconds: number;
  readonly truncation?: Omit<TruncationResult, "content">;
}

/**
 * `tool`'s line in the description: its snippet, or for one with none, as an MCP tool's, its
 * description's first line.
 */
function toolLine(tool: AssistantTool): string {
  const { name, description } = tool.schema;
  const said = tool.snippet.trim() || (description.split("\n")[0] ?? "");
  return `tools.${name}: ${sliceHead(said.trim(), LINE_CHARS)}`;
}

function description(callable: readonly AssistantTool[]): string {
  return [
    "Run a JavaScript program with Node, in a process of its own in the task's folder, as the " +
      "body of an async function: top-level await and return work, and require(), __dirname, " +
      "__filename and await import() resolve from the task's folder. `await tools.<name>(args)` " +
      "calls one of the task's tools listed below with the arguments its own call takes, and " +
      "returns the text that call would; one that fails throws an Error with that text. What it " +
      "prints comes back, and then the value it returns, as JSON.",
    "It pays off for loops (the same call over many files, pages or searches), for big results " +
      "filtered to what matters, and for chains where one call's result picks the next. For one " +
      "call, call the tool directly. What tools.* return stays in the script: print or return " +
      "only what you need.",
    "Each script can wait for the owner's OK before it runs, as a command does, and runs as the " +
      "owner with no sandbox. A tools.* call that would need the owner's OK fails inside the " +
      `script: make it directly. At most ${MAX_PENDING_CALLS} calls run at once; more wait ` +
      "their turn.",
    `Limits: the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB of its output ` +
      `come back; it is stopped at its timeout (${SCRIPT_DEFAULT_TIMEOUT_S} seconds unless you ` +
      `say, at most ${SCRIPT_MAX_TIMEOUT_S}, its calls' time included) or once its output passes ` +
      `${OUTPUT_CAP}; whatever it leaves running is stopped when it returns; it has no input and ` +
      "no terminal.",
    `The tools it can call:\n${callable.map(toolLine).join("\n")}`,
  ].join("\n\n");
}

/** What follows the output when only its end is shown. */
function truncationNote(tail: TruncationResult): string {
  const end = tail.totalLines;
  if (tail.lastLinePartial) {
    return `\n\n[Showing the last ${formatSize(tail.outputBytes)} of line ${end}. ${PRINT_LESS}]`;
  }
  const limit = tail.truncatedBy === "lines" ? "" : ` (${formatSize(tail.maxBytes)} limit)`;
  return `\n\n[Showing lines ${end - tail.outputLines + 1}-${end} of ${end}${limit}. ${PRINT_LESS}]`;
}

/** The line after the output saying how the script ended; null when it returned. */
function endLine(run: ScriptRun, timeoutSeconds: number): string | null {
  switch (run.end) {
    case "returned":
      return null;
    case "threw":
      return "The script threw: its error is above.";
    case "exit":
      return `The script's process exited with code ${run.exitCode} before the script ended.`;
    case "failed":
      return `Couldn't run the script: ${run.why}`;
    case "timeout":
      return `The script timed out after ${timeoutSeconds} seconds, and was stopped with everything it started.`;
    case "output-limit":
      return (
        `The script was stopped: its output passed ${OUTPUT_CAP}. Print less, or write big ` +
        "output to a file in the task's folder, then read or grep it."
      );
    case "broke":
      return `The script was stopped: its process broke the rules of its channel to Eidolon (${run.why}).`;
    case "stopped":
      return ABORTED;
  }
}

/**
 * codemode, offering a script `tools`' tools but the commands, todo and itself: its description
 * lists them in their order, and is the same for the same tools.
 */
export function createCodemodeTool(
  guard: PathGuard,
  tools: readonly AssistantTool[],
  left?: AbortSignal,
): AssistantTool {
  const callable = tools.filter((tool) => !UNCALLABLE.has(tool.schema.name));
  const names = callable.map((tool) => tool.schema.name);
  return {
    schema: {
      name: CODEMODE,
      description: description(callable),
      properties: {
        code: {
          type: "string",
          description: "The JavaScript to run, as the body of an async function",
        },
        timeout: {
          type: "integer",
          description: `Seconds before it is stopped, its calls' time included: default ${SCRIPT_DEFAULT_TIMEOUT_S}, at most ${SCRIPT_MAX_TIMEOUT_S}`,
        },
      },
      required: ["code"],
    },
    snippet: "Run a JavaScript program that calls the other tools in loops and chains",
    guidelines: [
      "Use codemode for loops, big results and chains of calls; make a single call directly.",
      "A script runs with the owner's own access, outside the folder rules the file tools keep: change files through tools.write and tools.edit, which keep the rules and record what changed, and stay inside the task's folders.",
    ],
    // A script a restart caught may have done its work: it is reported, never run again unasked.
    replay: "never",
    executionMode: "sequential",
    elided: (_details, characters) =>
      `[Result elided to save context: a codemode script printed ${characters} characters. ` +
      "Don't run it again to see them: it would do its work again, and may ask the owner again.]",
    async execute(args, { signal, call }) {
      const problems: string[] = [];
      const code = scriptCode(args);
      if (typeof args.code !== "string") stringArgument(args, "code", problems);
      else if (code === null) problems.push("code: must not be empty");
      const timeout = integerArgument(args, "timeout", problems, 1);
      if (code === null || problems.length > 0) return invalidArguments(CODEMODE, problems, args);
      const timeoutSeconds = scriptTimeoutSeconds({ timeout });
      const calls: { tool: string; ok: boolean; ms: number }[] = [];
      let more = 0;
      let external = false;
      const read = new Set<string>();
      const written = new Set<string>();
      const run = await runScript({
        folder: guard.folder,
        env: await shellEnv(guard),
        code,
        tools: names,
        call: async (tool, toolArgs, stop) => {
          const made = { tool, ok: false, ms: 0 };
          if (calls.length < LISTED_CALLS) calls.push(made);
          else more++;
          const started = Date.now();
          try {
            // The task's loop gives each call of its tools one.
            const { result, ran } = await call!(tool, toolArgs, stop);
            const failed = result.isError === true;
            made.ok = !failed;
            // An MCP server's every answer, its errors included: what it says is its own.
            if (
              ran &&
              (readsOutside(tool, failed, result.details) || tool.startsWith(MCP_TOOL_PREFIX))
            ) {
              external = true;
            }
            for (const path of result.files?.read ?? []) read.add(path);
            for (const path of result.files?.written ?? []) written.add(path);
            return { ok: !failed, text: result.content };
          } finally {
            made.ms = Date.now() - started;
          }
        },
        timeoutMs: timeoutSeconds * 1000,
        signal: left === undefined ? signal : AbortSignal.any([signal, left]),
      });
      // Only the tail is cleaned, as bash's is: up to 16 MB of it would hold the server's thread.
      const cut = truncateTail(run.output);
      const tail = { ...cut, content: sanitize(cut.content) };
      const shown = tail.truncated ? `${tail.content}${truncationNote(tail)}` : tail.content;
      const ending = endLine(run, timeoutSeconds);
      let content =
        ending === null ? shown || "(no output)" : `${shown ? `${shown}\n\n` : ""}${ending}`;
      if (timeout !== undefined && timeout > SCRIPT_MAX_TIMEOUT_S) {
        content += `\n\n[timeout cut to ${SCRIPT_MAX_TIMEOUT_S} s, the longest a script may run.]`;
      }
      const { content: _, ...truncation } = tail;
      const details: CodemodeDetails = {
        calls,
        ...(more > 0 ? { more } : {}),
        ...(external ? { external: true } : {}),
        end: run.end,
        ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode }),
        seconds: run.ms / 1000,
        ...(tail.truncated ? { truncation } : {}),
      };
      const files: TaskFiles = {
        ...(read.size > 0 ? { read: [...read] } : {}),
        ...(written.size > 0 ? { written: [...written] } : {}),
      };
      return {
        content,
        ...(ending === null ? {} : { isError: true }),
        details,
        ...(read.size + written.size > 0 ? { files } : {}),
      };
    },
  };
}
