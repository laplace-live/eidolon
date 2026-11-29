// laplace-layout (`eidolon layout`): shows or changes the local app's layout, layout.json in the
// data home's ui folder: the page the app opens on, and the sidebar's pages, their order and which
// show, which the app's open windows apply as it is saved.
import { join } from "node:path";
import {
  arrangedSidebar,
  EMPTY_LAYOUT,
  isEmptyLayout,
  LAYOUT_FILE,
  type LayoutFile,
  readHidden,
  readLayout,
  readOrder,
  readStart,
  removeLayout,
  writeLayout,
} from "@eidolon/config/ui-layout";
import type { ParserSpec } from "./argparse.ts";
import type { CommandDeps } from "./io.ts";
import { leftAsItIs, refuse, runUiCommand, type UiRun, uiParser } from "./ui-command.ts";

const PROG = "laplace-layout";

const USAGE = `usage: ${PROG} [-h] [--json] [{show,set,unset,reset}] [values ...]
`;

const HELP = `${USAGE}
Show or change the local app's layout: layout.json in the data home's ui
folder, the page the app opens on and the sidebar's pages, their order and
which show, which every open window of the app applies as soon as it is saved.

positional arguments:
  {show,set,unset,reset}
                        What to do (default: show)
  values                set: NAME=VALUE pairs; unset: NAMEs. A NAME is start,
                        sidebar.order or sidebar.hidden; a list's VALUE is
                        names separated by commas

options:
  -h, --help            show this help message and exit
  --json                Write JSON to stdout
`;

export const LAYOUT_PARSER: ParserSpec = uiParser(PROG, USAGE, HELP);

const NAMES = ["start", "sidebar.order", "sidebar.hidden"] as const;
type Name = (typeof NAMES)[number];
type Value = string | readonly string[];

function isName(text: string): text is Name {
  return (NAMES as readonly string[]).includes(text);
}

function unknownName(text: string): string {
  return `${JSON.stringify(text)} names nothing: write start, sidebar.order or sidebar.hidden`;
}

/** What `name` is under `layout`: its own value, else its default. */
function currentValue(layout: LayoutFile, name: Name): Value {
  if (name === "start") return layout.start ?? "home";
  return name === "sidebar.order" ? layout.sidebar.order : layout.sidebar.hidden;
}

/** Whether `layout` sets `name`. */
function sets(layout: LayoutFile, name: Name): boolean {
  return name === "start" ? layout.start !== null : currentValue(layout, name).length > 0;
}

/** `value` as the change lines write `name`'s. */
function shown(name: Name, value: Value): string {
  if (typeof value === "string") return value;
  if (value.length > 0) return value.join(", ");
  return name === "sidebar.order" ? "the app's order" : "none";
}

/** `text`, a NAME=VALUE pair's VALUE, read as `name`'s value, or every reason it isn't one. */
function readValue(name: Name, text: string): { value: Value } | { problems: string[] } {
  if (name === "start") {
    const read = readStart(text);
    return "start" in read ? { value: read.start } : { problems: [read.problem] };
  }
  const names = text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  const read = name === "sidebar.order" ? readOrder(names) : readHidden(names);
  return read.problems.length === 0 ? { value: read.names } : { problems: read.problems };
}

/** `layout` with `name` at `value`, or at its default for null. */
function withValue(layout: LayoutFile, name: Name, value: Value | null): LayoutFile {
  if (name === "start") return { ...layout, start: (value ?? null) as LayoutFile["start"] };
  const list = value ?? [];
  return {
    ...layout,
    sidebar:
      name === "sidebar.order"
        ? { ...layout.sidebar, order: list as LayoutFile["sidebar"]["order"] }
        : { ...layout.sidebar, hidden: list as LayoutFile["sidebar"]["hidden"] },
  };
}

interface Change {
  readonly name: Name;
  readonly from: Value;
  readonly to: Value;
}

/** The layout to change, or null after saying why the file can't be changed as it stands. */
function current(run: UiRun): LayoutFile | null {
  const read = readLayout(run.dir);
  if (read.problem === null) return read.layout ?? EMPTY_LAYOUT;
  leftAsItIs(run, PROG, join(run.dir, LAYOUT_FILE), read.problem);
  return null;
}

/** Writes `layout`, or removes the file when it sets nothing, and reports `changes`. */
function save(run: UiRun, layout: LayoutFile, changes: readonly Change[]): number {
  const path = join(run.dir, LAYOUT_FILE);
  const empty = isEmptyLayout(layout);
  if (empty) removeLayout(run.dir);
  else writeLayout(layout, run.dir);
  if (run.json) {
    run.out(JSON.stringify({ path, changed: changes, layout: empty ? null : layout }, null, 2));
    return 0;
  }
  for (const { name, from, to } of changes) {
    run.out(`${name}: ${shown(name, from)} → ${shown(name, to)}`);
  }
  run.out(
    empty
      ? `Removed ${path}: the app's layout is its own again.`
      : `Saved ${path}: the app's open windows apply it now.`,
  );
  return 0;
}

function set(run: UiRun, values: readonly string[]): number {
  const problems: string[] = [];
  const pairs: [Name, Value][] = [];
  for (const pair of values) {
    const eq = pair.indexOf("=");
    if (eq <= 0) {
      problems.push(
        `${JSON.stringify(pair)}: write NAME=VALUE, such as start=chats or 'sidebar.hidden=jobs,usage'`,
      );
      continue;
    }
    const text = pair.slice(0, eq).trim();
    if (!isName(text)) {
      problems.push(unknownName(text));
      continue;
    }
    const read = readValue(text, pair.slice(eq + 1).trim());
    if ("value" in read) pairs.push([text, read.value]);
    else problems.push(...read.problems);
  }
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = current(run);
  if (before === null) return 1;
  let layout = before;
  for (const [name, value] of pairs) layout = withValue(layout, name, value);
  const changes = pairs.map(([name]) => ({
    name,
    from: currentValue(before, name),
    to: currentValue(layout, name),
  }));
  return save(run, layout, changes);
}

function unset(run: UiRun, values: readonly string[]): number {
  const names: Name[] = [];
  for (const text of values) {
    if (!isName(text)) return refuse(run, PROG, [unknownName(text)]);
    names.push(text);
  }
  const before = current(run);
  if (before === null) return 1;
  let layout = before;
  const changes: Change[] = [];
  for (const name of names) {
    if (!sets(layout, name)) {
      run.err(`${name} wasn't set.`);
      continue;
    }
    const from = currentValue(layout, name);
    layout = withValue(layout, name, null);
    changes.push({ name, from, to: currentValue(layout, name) });
  }
  if (changes.length === 0) return 0;
  return save(run, layout, changes);
}

function reset(run: UiRun): number {
  const path = join(run.dir, LAYOUT_FILE);
  const removed = removeLayout(run.dir);
  if (run.json) run.out(JSON.stringify({ path, removed }, null, 2));
  else if (removed) run.out(`Removed ${path}: the app's layout is its own again.`);
  else run.out(`No ${path}: the app's layout is its own already.`);
  return 0;
}

function show(run: UiRun): number {
  const path = join(run.dir, LAYOUT_FILE);
  const read = readLayout(run.dir);
  const layout = read.layout ?? EMPTY_LAYOUT;
  const sidebar = arrangedSidebar(layout);
  if (run.json) {
    run.out(
      JSON.stringify(
        {
          path,
          problem: read.problem,
          layout: read.layout,
          start: currentValue(layout, "start"),
          sidebar,
        },
        null,
        2,
      ),
    );
    return read.problem === null ? 0 : 1;
  }
  run.out(`layout.json: ${path}`);
  if (read.problem !== null) {
    run.out("It doesn't check out, so the app keeps the layout it had:");
    for (const line of read.problem.split("\n")) run.out(`  ${line}`);
    run.out("Fix it, or start over with `eidolon layout reset`. Below is the app's own.");
  } else if (read.layout === null) {
    run.out("No such file: the app opens on Home, and the sidebar is the app's own.");
  } else {
    run.out("* marks what it sets; everything else is the app's own.");
  }
  run.out();
  run.out(`The app opens on: ${layout.start === null ? "home" : `* ${layout.start}`}`);
  run.out();
  run.out("The sidebar, top to bottom:");
  const ordered = new Set<string>(layout.sidebar.order);
  const rows = sidebar.map((place) => [
    place.name,
    place.hidden ? "* hidden" : ordered.has(place.name) ? "* order" : "",
    place.what,
  ]);
  const [nameWidth, markWidth] = [0, 1].map((i) =>
    Math.max(...rows.map((row) => (row[i] as string).length)),
  ) as [number, number];
  for (const [name, mark, what] of rows as [string, string, string][]) {
    const cells = [
      name.padEnd(nameWidth),
      ...(markWidth > 0 ? [mark.padEnd(markWidth)] : []),
      what,
    ];
    run.out(`  ${cells.join("  ")}`);
  }
  return read.problem === null ? 0 : 1;
}

export async function layoutMain(argv: readonly string[], deps: CommandDeps = {}): Promise<number> {
  return runUiCommand(
    {
      parser: LAYOUT_PARSER,
      examples: { set: "start=chats", unset: "start" },
      show,
      set,
      unset,
      reset,
    },
    argv,
    deps,
  );
}
