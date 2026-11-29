// laplace-mod (`eidolon mod`): lists, makes, turns on and off, and removes the local app's mods,
// code in the data home's ui/mods folder that the app's open windows run while ui/mods.json turns
// it on. Her task's command that changes a mod always waits for the owner's OK on its card.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import {
  findMods,
  MAX_MOD_BYTES,
  MOD_MAIN,
  MODS_FILE,
  type ModsFile,
  modFound,
  modNameProblem,
  modScaffold,
  modsDir,
  readMods,
  removeMod,
  writeModSource,
  writeMods,
} from "@eidolon/config/ui-mods";
import { ArgparseExit, type ParserSpec, parseArgs, parserError } from "./argparse.ts";
import { type CommandDeps, printer, reportExit, resolveIo } from "./io.ts";
import { leftAsItIs, refuse, type UiRun } from "./ui-command.ts";

const PROG = "laplace-mod";
const ACTIONS = ["list", "new", "add", "on", "off", "remove"] as const;
type Action = (typeof ACTIONS)[number];

const USAGE = `usage: ${PROG} [-h] [--on] [--all] [--json]
                   [{list,new,add,on,off,remove}] [values ...]
`;

const HELP = `${USAGE}
List or change the local app's mods: code in the data home's ui/mods folder,
mods/<name>/main.js, that every open window of the app runs while ui/mods.json
turns it on, and runs again as soon as it is saved.

positional arguments:
  {list,new,add,on,off,remove}
                        What to do (default: list)
  values                new, on, off, remove: NAMEs; add: NAME and the FILE
                        to copy in as its main.js

options:
  -h, --help            show this help message and exit
  --on                  new, add: turn the mod on too
  --all                 off: every mod, whatever mods.json holds
  --json                Write JSON to stdout
`;

export const MOD_PARSER: ParserSpec = {
  prog: PROG,
  usage: USAGE,
  help: HELP,
  actions: [
    {
      dest: "action",
      flags: [],
      kind: "store",
      nargs: "?",
      default: "list",
      choices: [...ACTIONS],
    },
    { dest: "values", flags: [], kind: "store", nargs: "*" },
    { dest: "on", flags: ["--on"], kind: "store_true" },
    { dest: "all", flags: ["--all"], kind: "store_true" },
    { dest: "json", flags: ["--json"], kind: "store_true" },
  ],
};

/** mods.json's list to change, or null after saying why it can't be changed as it stands. */
function current(run: UiRun): ModsFile | null {
  const read = readMods(run.dir);
  if (read.problem === null) return read.mods ?? { on: [] };
  leftAsItIs(run, PROG, join(run.dir, MODS_FILE), read.problem, "eidolon mod off --all");
  return null;
}

/** Writes `on` as mods.json's list, saying what it turned on or off. */
function save(run: UiRun, before: ModsFile, on: readonly string[]): void {
  writeMods({ on }, run.dir);
  if (run.json) return;
  for (const name of on) if (!before.on.includes(name)) run.out(`${name}: on`);
  for (const name of before.on) if (!on.includes(name)) run.out(`${name}: off`);
}

function sizeText(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function list(run: UiRun): number {
  const read = readMods(run.dir);
  const on = read.mods?.on ?? [];
  const found = findMods(run.dir);
  const mods = [
    ...on.map((name) => ({
      ...(found.find((mod) => mod.name === name) ?? modFound(name, run.dir)),
      on: true,
    })),
    ...found.filter((mod) => !on.includes(mod.name)).map((mod) => ({ ...mod, on: false })),
  ];
  if (run.json) {
    run.out(JSON.stringify({ folder: modsDir(run.dir), problem: read.problem, mods }, null, 2));
    return read.problem === null ? 0 : 1;
  }
  run.out(`mods: ${modsDir(run.dir)}`);
  if (read.problem !== null) {
    run.out("mods.json doesn't check out, so the app keeps the mods it had on:");
    for (const line of read.problem.split("\n")) run.out(`  ${line}`);
    run.out("Fix it, or start over with `eidolon mod off --all`. Below, the mods as none were on.");
  }
  if (mods.length === 0) {
    run.out("No mods yet: `eidolon mod new <name>` starts one.");
    return read.problem === null ? 0 : 1;
  }
  run.out();
  const width = Math.max(...mods.map((mod) => mod.name.length));
  for (const mod of mods) {
    const state = mod.on ? "on " : "off";
    const what = mod.problem ?? sizeText(mod.size ?? 0);
    run.out(`${mod.name.padEnd(width)}  ${state}  ${what}`);
    if (mod.error !== null) {
      run.out(`${" ".repeat(width + 2)}The last page to run it found, in main.error:`);
      for (const line of mod.error.split("\n")) run.out(`${" ".repeat(width + 4)}${line}`);
    }
  }
  return read.problem === null ? 0 : 1;
}

/** Each of `names` a mod can't be named after, as problems. */
function badNames(names: readonly string[]): string[] {
  return names.flatMap((name) => {
    const problem = modNameProblem(name);
    return problem === null ? [] : [problem];
  });
}

function create(run: UiRun, names: readonly string[], turnOn: boolean): number {
  const [name, ...rest] = names;
  if (name === undefined || rest.length > 0) return refuse(run, PROG, ["new takes one NAME"]);
  const problems = badNames([name]);
  if (problems.length > 0) return refuse(run, PROG, problems);
  if (findMods(run.dir).some((mod) => mod.name === name)) {
    return refuse(run, PROG, [
      `${name} is a mod already: \`eidolon mod add ${name} <file>\` replaces its main.js`,
    ]);
  }
  const before = turnOn ? current(run) : { on: [] };
  if (before === null) return 1;
  writeModSource(name, modScaffold(name), run.dir);
  const path = join(modsDir(run.dir), name, MOD_MAIN);
  if (turnOn) save(run, before, [...before.on, name]);
  if (run.json) run.out(JSON.stringify({ path, on: turnOn }, null, 2));
  else {
    run.out(`Wrote ${path}${turnOn ? ": the app's open windows run it now." : "."}`);
    if (!turnOn) run.out(`\`eidolon mod on ${name}\` runs it in the app's open windows.`);
  }
  return 0;
}

/**
 * Why `source` doesn't parse as an ES module, as Node says it, where and with a caret, or null when
 * it does or Node can't be asked: the page then says what it finds.
 */
export function syntaxProblem(source: string, file: string): string | null {
  // The app's own runtime: in the desktop app, Electron, which ELECTRON_RUN_AS_NODE keeps Node.
  const checked = spawnSync(process.execPath, ["--input-type=module", "--check", "-"], {
    input: source,
    encoding: "utf8",
    timeout: 20_000,
  });
  if (checked.error !== undefined || checked.status === 0 || checked.status === null) return null;
  const lines = checked.stderr.split("\n");
  const end = lines.findIndex((line) => /^[A-Za-z]*Error: /.test(line));
  if (end === -1) return null;
  return lines
    .slice(0, end + 1)
    .filter((line) => line.trim() !== "")
    .join("\n")
    .replace(/^\[stdin\]/, file);
}

function add(run: UiRun, values: readonly string[], turnOn: boolean): number {
  const [name, file, ...rest] = values;
  if (name === undefined || file === undefined || rest.length > 0) {
    return refuse(run, PROG, ["add takes a NAME and the FILE to copy in as its main.js"]);
  }
  const problems = badNames([name]);
  const from = resolve(file);
  let source = "";
  try {
    const size = statSync(from).size;
    if (size > MAX_MOD_BYTES) problems.push(`${file} is over ${MAX_MOD_BYTES / 1024 / 1024} MiB`);
    else source = readFileSync(from, "utf8");
  } catch (error) {
    problems.push(`${file} can't be read: ${(error as Error).message}`);
  }
  const syntax = problems.length === 0 ? syntaxProblem(source, file) : null;
  if (syntax !== null) problems.push(`${file} doesn't parse as a module:\n${syntax}`);
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = turnOn ? current(run) : { on: [] };
  if (before === null) return 1;
  const replaced = findMods(run.dir).some((mod) => mod.name === name);
  writeModSource(name, source, run.dir);
  if (turnOn && !before.on.includes(name)) save(run, before, [...before.on, name]);
  const path = join(modsDir(run.dir), name, MOD_MAIN);
  if (run.json) run.out(JSON.stringify({ path, replaced, on: turnOn }, null, 2));
  else {
    const isOn = (readMods(run.dir).mods?.on ?? []).includes(name);
    run.out(
      `${replaced ? "Replaced" : "Wrote"} ${path}${isOn ? ": the app's open windows run it now." : "."}`,
    );
    if (!isOn) run.out(`\`eidolon mod on ${name}\` runs it in the app's open windows.`);
  }
  return 0;
}

function turnOn(run: UiRun, names: readonly string[]): number {
  const problems = badNames(names);
  const found = findMods(run.dir);
  for (const name of names) {
    if (problems.length === 0 && !found.some((mod) => mod.name === name)) {
      problems.push(`${name} is no mod: \`eidolon mod\` lists them`);
    }
  }
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = current(run);
  if (before === null) return 1;
  const on = [
    ...before.on,
    ...names.filter((name, i) => !before.on.includes(name) && names.indexOf(name) === i),
  ];
  save(run, before, on);
  if (run.json) run.out(JSON.stringify({ on }, null, 2));
  return 0;
}

function turnOff(run: UiRun, names: readonly string[], all: boolean): number {
  if (all !== (names.length === 0)) {
    return refuse(run, PROG, ["off takes NAMEs, or --all for every mod"]);
  }
  if (all) {
    // Whatever mods.json holds: the way back from one that doesn't check out.
    writeMods({ on: [] }, run.dir);
    if (run.json) run.out(JSON.stringify({ on: [] }, null, 2));
    else run.out("Every mod is off: the app's open windows stop running them now.");
    return 0;
  }
  const problems = badNames(names);
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = current(run);
  if (before === null) return 1;
  for (const name of names) if (!before.on.includes(name)) run.err(`${name} wasn't on.`);
  const on = before.on.filter((name) => !names.includes(name));
  save(run, before, on);
  if (run.json) run.out(JSON.stringify({ on }, null, 2));
  return 0;
}

function remove(run: UiRun, names: readonly string[]): number {
  const problems = badNames(names);
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = current(run);
  if (before === null) return 1;
  const on = before.on.filter((name) => !names.includes(name));
  if (on.length !== before.on.length) save(run, before, on);
  const removed: string[] = [];
  for (const name of names) {
    if (removeMod(name, run.dir)) removed.push(name);
    else run.err(`${name} is no mod.`);
  }
  if (run.json) run.out(JSON.stringify({ removed, on }, null, 2));
  else for (const name of removed) run.out(`Removed ${join(modsDir(run.dir), name)}.`);
  return 0;
}

export async function modMain(argv: readonly string[], deps: CommandDeps = {}): Promise<number> {
  const io = resolveIo(deps);
  let ns: Record<string, unknown>;
  try {
    ns = parseArgs(MOD_PARSER, argv);
  } catch (error) {
    if (error instanceof ArgparseExit) return reportExit(io, error);
    throw error;
  }
  const action = ns.action as Action;
  const values = (ns.values as string[] | undefined) ?? [];
  const usage = (message: string) => reportExit(io, parserError(MOD_PARSER, message));
  if (action === "list" && values.length > 0) return usage("list takes no values");
  if ((action === "on" || action === "remove") && values.length === 0) {
    return usage(`${action} needs a NAME, such as ${action === "on" ? "clock" : "notes"}`);
  }
  if (ns.on === true && action !== "new" && action !== "add")
    return usage("--on goes with new or add");
  if (ns.all === true && action !== "off") return usage("--all goes with off");
  const run: UiRun = {
    dir: uiDir(),
    json: Boolean(ns.json),
    out: printer(io.stdout),
    err: printer(io.stderr),
  };
  switch (action) {
    case "list":
      return list(run);
    case "new":
      return create(run, values, ns.on === true);
    case "add":
      return add(run, values, ns.on === true);
    case "on":
      return turnOn(run, values);
    case "off":
      return turnOff(run, values, ns.all === true);
    case "remove":
      return remove(run, values);
  }
}
