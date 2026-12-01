// laplace-mod (`eidolon mod`): lists, makes, shows, turns on and off, and removes the local app's
// mods, code in the data home's ui/mods folder that the app's open windows (main.js) and the local
// server (server.js) run while ui/mods.json turns it on, and adds the ones people share on GitHub,
// each pinned to the commit it came from. Her task's command that changes a mod always waits for
// the owner's OK on its card.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, type Stats, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { errorText, jsRuntime } from "@eidolon/config";
import {
  EMPTY_MODS,
  findMods,
  listMods,
  MAX_MOD_BYTES,
  MOD_MAIN,
  MOD_SERVER,
  MODS_DIR,
  MODS_FILE,
  type ModFile,
  type ModFound,
  type ModOriginFound,
  type ModsFile,
  modFound,
  modNameProblem,
  modOriginText,
  modScaffold,
  modsDir,
  parseModOrigin,
  readModSource,
  readMods,
  removeMod,
  removeModFile,
  sameModFolder,
  writeModOrigin,
  writeModSource,
  writeMods,
} from "@eidolon/config/ui-mods";
import { ArgparseExit, type ParserSpec, parseArgs, parserError } from "./argparse.ts";
import { type CommandDeps, reportExit, resolveIo } from "./io.ts";
import { editable, refuse, type UiRun, uiRun } from "./ui-command.ts";

const PROG = "laplace-mod";
const ACTIONS = ["list", "new", "add", "show", "on", "off", "remove"] as const;
type Action = (typeof ACTIONS)[number];

const USAGE = `usage: ${PROG} [-h] [--on] [--all] [--server] [--from URL] [--json]
                   [{list,new,add,show,on,off,remove}] [values ...]
`;

const HELP = `${USAGE}
List or change the local app's mods: code in the data home's ui/mods folder,
mods/<name>/main.js, that every open window of the app runs while ui/mods.json
turns it on, and mods/<name>/server.js, which the local server runs and which
gives her text and tools; each runs again as soon as it is saved.

positional arguments:
  {list,new,add,show,on,off,remove}
                        What to do (default: list)
  values                new, on, off, remove: NAMEs; show: the NAME whose
                        main.js to print; add: NAME and the FILE to copy in
                        as its main.js, or a FOLDER whose main.js and
                        server.js become the mod's, or a shared mod's
                        FOLDER, which holds them in mods/: mods/NAME/, or
                        its only one

options:
  -h, --help            show this help message and exit
  --on                  new, add: turn the mod on too
  --all                 off: every mod, whatever mods.json holds
  --server              show: print its server.js instead
  --from URL            add: the FILE's or FOLDER's folder on GitHub, at the
                        commit read:
                        https://github.com/<owner>/<repo>/tree/<commit>/<folder>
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
    { dest: "server", flags: ["--server"], kind: "store_true" },
    { dest: "from", flags: ["--from"], kind: "store" },
    { dest: "json", flags: ["--json"], kind: "store_true" },
  ],
};

/** mods.json's list to change, or null after saying why it can't be changed as it stands. */
function current(run: UiRun): ModsFile | null {
  return editable(run, PROG, MODS_FILE, readMods(run.dir), EMPTY_MODS, "eidolon mod off --all");
}

/** Whether mods.json turns `name` on now. */
function isOn(run: UiRun, name: string): boolean {
  return (readMods(run.dir).value?.on ?? []).includes(name);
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

/** `From owner/repo/folder at 1a2b3c4.`, and whether its main.js changed here since. */
function fromText(origin: ModOriginFound): string {
  return `From ${modOriginText(origin)}${origin.changed ? ", changed here since" : ""}.`;
}

function list(run: UiRun): number {
  const read = readMods(run.dir);
  const mods = listMods(read.value?.on ?? [], run.dir);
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
  const indent = " ".repeat(width + 2);
  for (const mod of mods) {
    const state = mod.on ? "on " : "off";
    run.out(`${mod.name.padEnd(width)}  ${state}  ${filesText(mod)}`);
    if (mod.origin !== null) run.out(`${indent}${fromText(mod.origin)}`);
    if (mod.error !== null) {
      run.out(`${indent}The last page to run it found, in main.error:`);
      for (const line of mod.error.split("\n")) run.out(`${indent}  ${line}`);
    }
    if (mod.server?.error) {
      run.out(`${indent}Its server.js, as the local server last ran it, in server.error:`);
      for (const line of mod.server.error.split("\n")) run.out(`${indent}  ${line}`);
    }
  }
  return read.problem === null ? 0 : 1;
}

/** `2.0 KiB`, or `main.js 2.0 KiB, server.js 1.1 KiB`: its files, or why one can't run. */
function filesText(mod: ModFound): string {
  if (mod.server === null) return mod.problem ?? sizeText(mod.size ?? 0);
  const main = mod.problem ?? (mod.size === null ? null : `main.js ${sizeText(mod.size)}`);
  const server = mod.server.problem ?? `server.js ${sizeText(mod.server.size ?? 0)}`;
  return main === null ? server : `${main}, ${server}`;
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
  const before = turnOn ? current(run) : EMPTY_MODS;
  if (before === null) return 1;
  writeModSource(name, modScaffold(name), run.dir);
  const path = join(modsDir(run.dir), name, MOD_MAIN);
  // mods.json can list a mod whose folder went: it is on again, and listed once.
  if (turnOn && !before.on.includes(name)) save(run, before, [...before.on, name]);
  const on = isOn(run, name);
  if (run.json) run.out(JSON.stringify({ path, on }, null, 2));
  else {
    run.out(`Wrote ${path}${on ? ": the app's open windows run it now." : "."}`);
    if (!on) run.out(`\`eidolon mod on ${name}\` runs it in the app's open windows.`);
  }
  return 0;
}

/**
 * Why `source` doesn't parse as an ES module, as Node says it, where and with a caret, or null when
 * it does or Node can't be asked: the page then says what it finds.
 */
function syntaxProblem(source: string, file: string): string | null {
  const runtime = jsRuntime();
  const checked = spawnSync(
    runtime.command,
    [...runtime.args, "--input-type=module", "--check", "-"],
    { env: { ...process.env, ...runtime.env }, input: source, encoding: "utf8", timeout: 20_000 },
  );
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

/** What `add` copies in: a file as main.js, or a folder's main.js and server.js. */
interface Sources {
  /** Each of the mod's files, its source, or null where the folder has none. */
  readonly files: Readonly<Record<ModFile, string | null>>;
  /** Whether it was a folder, which replaces both: a half it lacks goes. */
  readonly folder: boolean;
}

/** `path` read whole, under the limit, and parsed: its source, or why not. */
function readSource(path: string, problems: string[]): string | null {
  let source: string;
  try {
    const size = statSync(resolve(path)).size;
    if (size > MAX_MOD_BYTES) {
      problems.push(`${path} is over ${MAX_MOD_BYTES / 1024 / 1024} MiB`);
      return null;
    }
    source = readFileSync(resolve(path), "utf8");
  } catch (error) {
    problems.push(`${path} can't be read: ${errorText(error)}`);
    return null;
  }
  const syntax = syntaxProblem(source, path);
  if (syntax !== null) problems.push(`${path} doesn't parse as a module:\n${syntax}`);
  return source;
}

/** Whether `folder` has a main.js or a server.js, of whatever kind. */
function holdsMod(folder: string): boolean {
  return [MOD_MAIN, MOD_SERVER].some((file) => existsSync(join(folder, file)));
}

/** The mods a shared mod's folder holds in its mods/, by name. */
function sharedMods(path: string): string[] {
  try {
    return readdirSync(join(path, MODS_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && holdsMod(join(path, MODS_DIR, entry.name)))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function readSources(path: string, name: string, problems: string[]): Sources | null {
  let stat: Stats;
  try {
    stat = statSync(resolve(path));
  } catch (error) {
    problems.push(`${path} can't be read: ${errorText(error)}`);
    return null;
  }
  if (!stat.isDirectory()) {
    const main = readSource(path, problems);
    return main === null
      ? null
      : { files: { [MOD_MAIN]: main, [MOD_SERVER]: null }, folder: false };
  }
  // A shared mod's folder, beside its RECIPE.md, holds the mod as mods/<its name>/: the one named
  // so, or its only one, which a name already taken here adds under another.
  let folder = path;
  if (!holdsMod(path)) {
    const held = sharedMods(path);
    const pick = held.includes(name) ? name : held.length === 1 ? held[0] : undefined;
    if (pick !== undefined) folder = join(path, MODS_DIR, pick);
    else if (held.length > 1) {
      problems.push(
        `${path} holds ${held.join(", ")} in ${MODS_DIR}/: add one by its name, or pass its folder`,
      );
      return null;
    }
  }
  const files = { [MOD_MAIN]: null, [MOD_SERVER]: null } as Record<ModFile, string | null>;
  for (const file of [MOD_MAIN, MOD_SERVER] as const) {
    const inside = join(folder, file);
    // Only a file that isn't there is a half the folder lacks, which adding it removes.
    let found: Stats;
    try {
      found = statSync(resolve(inside));
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") continue;
      problems.push(`${inside} can't be read: ${errorText(error)}`);
      return null;
    }
    if (!found.isFile()) {
      problems.push(`${inside} is not a file`);
      return null;
    }
    files[file] = readSource(inside, problems);
    if (files[file] === null) return null;
  }
  if (files[MOD_MAIN] === null && files[MOD_SERVER] === null) {
    problems.push(`${path} holds no ${MOD_MAIN} or ${MOD_SERVER}, nor a mod in ${MODS_DIR}/`);
    return null;
  }
  return { files, folder: true };
}

function add(
  run: UiRun,
  values: readonly string[],
  turnOn: boolean,
  from: string | undefined,
): number {
  const [name, file, ...rest] = values;
  if (name === undefined || file === undefined || rest.length > 0) {
    return refuse(run, PROG, [
      "add takes a NAME and the FILE to copy in as its main.js, or a FOLDER with its main.js and server.js",
    ]);
  }
  const problems = badNames([name]);
  const origin = from === undefined ? null : parseModOrigin(from);
  if (origin !== null && "problem" in origin) problems.push(origin.problem);
  const sources = readSources(file, name, problems);
  const existing = findMods(run.dir).find((mod) => mod.name === name);
  if (origin !== null && !("problem" in origin) && existing !== undefined) {
    // Someone's mod never takes the place of one made here, or of one from another folder.
    const taken =
      existing.origin === null
        ? `${name} is a mod made here`
        : sameModFolder(existing.origin, origin)
          ? null
          : `${name} came from ${modOriginText(existing.origin)}`;
    if (taken !== null) {
      problems.push(`${taken}: add this one under another name, or remove that one first`);
    }
    // origin.json keeps the hash of each file added from there: a main.js alone would vouch for a
    // server.js it never brought.
    if (taken === null && sources !== null && !sources.folder && existing.server !== null) {
      problems.push(
        `${name} has a server.js: add the mod's folder from there, not its main.js alone`,
      );
    }
  }
  if (problems.length > 0 || sources === null) return refuse(run, PROG, problems);
  const before = turnOn ? current(run) : EMPTY_MODS;
  if (before === null) return 1;
  const folder = join(modsDir(run.dir), name);
  const paths: string[] = [];
  const removed: string[] = [];
  for (const each of [MOD_MAIN, MOD_SERVER] as const) {
    const source = sources.files[each];
    if (source !== null) {
      writeModSource(name, source, run.dir, each);
      paths.push(join(folder, each));
    } else if (sources.folder) {
      if (existsSync(join(folder, each))) removed.push(join(folder, each));
      removeModFile(name, each, run.dir);
    }
  }
  if (origin !== null && !("problem" in origin)) {
    const written = modFound(name, run.dir);
    writeModOrigin(
      name,
      origin,
      { main: written.hash, server: written.server?.hash ?? null },
      run.dir,
    );
  }
  if (turnOn && !before.on.includes(name)) save(run, before, [...before.on, name]);
  const path = paths[0] as string;
  const now = modFound(name, run.dir);
  const replaced = existing !== undefined;
  const on = isOn(run, name);
  if (run.json) {
    run.out(JSON.stringify({ path, paths, removed, replaced, on, origin: now.origin }, null, 2));
  } else {
    // The mod as it stands now: a lone main.js leaves a server.js it had running too.
    const runs = now.server === null ? "the app's open windows run it" : "it runs";
    run.out(
      `${replaced ? "Replaced" : "Wrote"} ${paths.join(" and ")}${on ? `: ${runs} now.` : "."}`,
    );
    for (const gone of removed) run.out(`Removed ${gone}, which the folder doesn't have.`);
    if (now.origin !== null) run.out(fromText(now.origin));
    const where = now.server === null ? " in the app's open windows" : "";
    if (!on) run.out(`\`eidolon mod on ${name}\` runs it${where}.`);
  }
  return 0;
}

/**
 * Prints `name`'s main.js, or its server.js, as it is, or with `--json`, with what `eidolon mod`
 * lists of it.
 */
function show(run: UiRun, write: (text: string) => void, name: string, file: ModFile): number {
  const read = readModSource(name, run.dir, file);
  if ("problem" in read) {
    run.err(`${PROG}: ${read.problem}: \`eidolon mod\` lists the mods`);
    return 1;
  }
  if (!run.json) {
    write(read.source);
    return 0;
  }
  const mod = modFound(name, run.dir);
  run.out(
    JSON.stringify(
      {
        name,
        path: join(modsDir(run.dir), name, file),
        on: isOn(run, name),
        hash: read.hash,
        origin: mod.origin,
        source: read.source,
      },
      null,
      2,
    ),
  );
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
    writeMods(EMPTY_MODS, run.dir);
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
  if (ns.server === true && action !== "show") return usage("--server goes with show");
  const from = typeof ns.from === "string" ? ns.from : undefined;
  if (from !== undefined && action !== "add") return usage("--from goes with add");
  if (action === "show" && values.length !== 1) return usage("show takes one NAME, such as notes");
  const nameProblem = action === "show" ? modNameProblem(values[0] as string) : null;
  if (nameProblem !== null) return usage(nameProblem);
  const run = uiRun(io, Boolean(ns.json));
  switch (action) {
    case "list":
      return list(run);
    case "new":
      return create(run, values, ns.on === true);
    case "add":
      return add(run, values, ns.on === true, from);
    case "show":
      return show(run, io.stdout, values[0] as string, ns.server === true ? MOD_SERVER : MOD_MAIN);
    case "on":
      return turnOn(run, values);
    case "off":
      return turnOff(run, values, ns.all === true);
    case "remove":
      return remove(run, values);
  }
}
