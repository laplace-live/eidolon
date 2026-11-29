// What `eidolon theme`, `eidolon layout` and `eidolon mod` share: a run over the data home's ui
// folder, and how each says it wrote nothing; theme and layout also take an action on one file,
// show by default.
import { join } from "node:path";
import { type UiRead, uiDir } from "@eidolon/config/ui";
import { ArgparseExit, type ParserSpec, parseArgs, parserError } from "./argparse.ts";
import { type CliIo, type CommandDeps, printer, reportExit, resolveIo } from "./io.ts";

export interface UiRun {
  /** The data home's ui folder. */
  readonly dir: string;
  readonly json: boolean;
  readonly out: (line?: string) => void;
  readonly err: (line?: string) => void;
}

export interface UiCommand {
  readonly parser: ParserSpec;
  /** A value set and unset each take, for the error when there is none. */
  readonly examples: { readonly set: string; readonly unset: string };
  readonly show: (run: UiRun) => number;
  readonly set: (run: UiRun, values: readonly string[]) => number;
  readonly unset: (run: UiRun, values: readonly string[]) => number;
  readonly reset: (run: UiRun) => number;
}

/** A command's run over the data home's ui folder. */
export function uiRun(io: CliIo, json: boolean): UiRun {
  return { dir: uiDir(), json, out: printer(io.stdout), err: printer(io.stderr) };
}

/** The parser of a command over `[{show,set,unset,reset}] [values ...]` and `--json`. */
export function uiParser(prog: string, usage: string, help: string): ParserSpec {
  return {
    prog,
    usage,
    help,
    actions: [
      {
        dest: "action",
        flags: [],
        kind: "store",
        nargs: "?",
        default: "show",
        choices: ["show", "set", "unset", "reset"],
      },
      { dest: "values", flags: [], kind: "store", nargs: "*" },
      { dest: "json", flags: ["--json"], kind: "store_true" },
    ],
  };
}

export async function runUiCommand(
  command: UiCommand,
  argv: readonly string[],
  deps: CommandDeps,
): Promise<number> {
  const io = resolveIo(deps);
  let ns: Record<string, unknown>;
  try {
    ns = parseArgs(command.parser, argv);
  } catch (error) {
    if (error instanceof ArgparseExit) return reportExit(io, error);
    throw error;
  }
  const action = ns.action as "show" | "set" | "unset" | "reset";
  const values = (ns.values as string[] | undefined) ?? [];
  if ((action === "show" || action === "reset") && values.length > 0) {
    return reportExit(io, parserError(command.parser, `${action} takes no values`));
  }
  if ((action === "set" || action === "unset") && values.length === 0) {
    const example = command.examples[action];
    return reportExit(
      io,
      parserError(command.parser, `${action} needs a NAME, such as ${example}`),
    );
  }
  const run = uiRun(io, Boolean(ns.json));
  if (action === "set" || action === "unset") return command[action](run, values);
  return command[action](run);
}

/** Says why nothing was written, and exits 2. */
export function refuse(run: UiRun, prog: string, problems: readonly string[]): number {
  for (const problem of problems) run.err(`${prog}: ${problem}`);
  run.err("Nothing was written.");
  return 2;
}

/**
 * What the file `name` sets, `empty` without one, to change: null, for an exit 1, after saying why
 * it can't be changed as it stands.
 */
export function editable<T>(
  run: UiRun,
  prog: string,
  name: string,
  read: UiRead<T>,
  empty: T,
  startOver = `eidolon ${prog.replace(/^laplace-/, "")} reset`,
): T | null {
  if (read.problem === null) return read.value ?? empty;
  run.err(`${prog}: ${join(run.dir, name)} doesn't check out, so it was left as it is:`);
  for (const line of read.problem.split("\n")) run.err(`  ${line}`);
  run.err(`Fix it, or start over with \`${startOver}\`.`);
  return null;
}
