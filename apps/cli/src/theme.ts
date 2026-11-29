// laplace-theme (`eidolon theme`): shows or changes the local app's colors and corner radius,
// theme.json in the data home's ui folder, which the app's open windows apply as it is saved.
import { join } from "node:path";
import {
  colorProblem,
  DEFAULT_RADIUS,
  EMPTY_THEME,
  effectiveColors,
  isEmptyTheme,
  isUiToken,
  parseTheme,
  radiusProblem,
  readTheme,
  removeTheme,
  THEME_FILE,
  type ThemeFile,
  themeText,
  UI_SCHEMES,
  UI_TOKENS,
  type UiScheme,
  writeTheme,
} from "@eidolon/config/ui-theme";
import type { ParserSpec } from "./argparse.ts";
import type { CommandDeps } from "./io.ts";
import { leftAsItIs, refuse, runUiCommand, type UiRun, uiParser } from "./ui-command.ts";

const PROG = "laplace-theme";

const USAGE = `usage: ${PROG} [-h] [--json] [{show,set,unset,reset}] [values ...]
`;

const HELP = `${USAGE}
Show or change the local app's colors and corner radius: theme.json in the data
home's ui folder, which every open window of the app applies as soon as it is
saved.

positional arguments:
  {show,set,unset,reset}
                        What to do (default: show)
  values                set: NAME=VALUE pairs; unset: NAMEs. A NAME is
                        light.TOKEN, dark.TOKEN or radius

options:
  -h, --help            show this help message and exit
  --json                Write JSON to stdout
`;

export const THEME_PARSER: ParserSpec = uiParser(PROG, USAGE, HELP);

/** A value's name: a token in one theme, or the radius. */
type Name = { readonly scheme: UiScheme; readonly token: string } | "radius";

function nameOf(text: string): Name | null {
  if (text === "radius") return text;
  const dot = text.indexOf(".");
  const scheme = text.slice(0, dot);
  const token = text.slice(dot + 1);
  return (scheme === "light" || scheme === "dark") && isUiToken(token) ? { scheme, token } : null;
}

function unknownName(text: string): string {
  return `${JSON.stringify(text)} names nothing: write light.TOKEN, dark.TOKEN or radius, a TOKEN as eidolon theme lists them`;
}

/** What `name` is under `theme`: its own value, else its default. */
function currentValue(theme: ThemeFile, name: Name): string {
  if (name === "radius") return theme.radius ?? DEFAULT_RADIUS;
  return effectiveColors(theme, name.scheme).get(name.token) as string;
}

function textOf(name: Name): string {
  return name === "radius" ? name : `${name.scheme}.${name.token}`;
}

function withValue(theme: ThemeFile, name: Name, value: string | null): ThemeFile {
  if (name === "radius") return { ...theme, radius: value };
  const colors: Record<string, string> = { ...theme[name.scheme] };
  if (value === null) delete colors[name.token];
  else colors[name.token] = value;
  return { ...theme, [name.scheme]: colors };
}

interface Change {
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

/** The theme to change, or null after saying why the file can't be changed as it stands. */
function current(run: UiRun): ThemeFile | null {
  const read = readTheme(run.dir);
  if (read.problem === null) return read.theme ?? EMPTY_THEME;
  leftAsItIs(run, PROG, join(run.dir, THEME_FILE), read.problem);
  return null;
}

/** Writes `theme`, or removes the file when it sets nothing, and reports `changes`. */
function save(run: UiRun, theme: ThemeFile, changes: readonly Change[]): number {
  const path = join(run.dir, THEME_FILE);
  const empty = isEmptyTheme(theme);
  if (empty) removeTheme(run.dir);
  else writeTheme(theme, run.dir);
  if (run.json) {
    run.out(JSON.stringify({ path, changed: changes, theme: empty ? null : theme }, null, 2));
    return 0;
  }
  for (const change of changes) run.out(`${change.name}: ${change.from} → ${change.to}`);
  run.out(
    empty
      ? `Removed ${path}: every token is at its default.`
      : `Saved ${path}: the app's open windows apply it now.`,
  );
  return 0;
}

/** Why `theme` doesn't check out as a whole: a var() chain loops only across its values. */
function wholeProblems(theme: ThemeFile): string[] {
  const whole = parseTheme(themeText(theme));
  return "problem" in whole ? whole.problem.split("\n") : [];
}

function set(run: UiRun, values: readonly string[]): number {
  const problems: string[] = [];
  const pairs: [Name, string][] = [];
  for (const pair of values) {
    const eq = pair.indexOf("=");
    if (eq <= 0) {
      problems.push(`${JSON.stringify(pair)}: write NAME=VALUE, such as 'light.primary=#c2410c'`);
      continue;
    }
    const text = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const name = nameOf(text);
    if (name === null) {
      problems.push(unknownName(text));
      continue;
    }
    const problem = name === "radius" ? radiusProblem(value) : colorProblem(value);
    if (problem === null) pairs.push([name, value]);
    else problems.push(`${text}: ${JSON.stringify(value)} ${problem}`);
  }
  if (problems.length > 0) return refuse(run, PROG, problems);
  const before = current(run);
  if (before === null) return 1;
  let theme = before;
  for (const [name, value] of pairs) theme = withValue(theme, name, value);
  const loops = wholeProblems(theme);
  if (loops.length > 0) return refuse(run, PROG, loops);
  const changes = pairs.map(([name]) => ({
    name: textOf(name),
    from: currentValue(before, name),
    to: currentValue(theme, name),
  }));
  return save(run, theme, changes);
}

function unset(run: UiRun, values: readonly string[]): number {
  const names: Name[] = [];
  for (const text of values) {
    const name = nameOf(text);
    if (name === null) return refuse(run, PROG, [unknownName(text)]);
    names.push(name);
  }
  const before = current(run);
  if (before === null) return 1;
  let theme = before;
  const changes: Change[] = [];
  for (const name of names) {
    const own = name === "radius" ? before.radius : before[name.scheme][name.token];
    if (own === undefined || own === null) {
      run.err(`${textOf(name)} wasn't set.`);
      continue;
    }
    theme = withValue(theme, name, null);
    changes.push({
      name: textOf(name),
      from: own,
      to: `${currentValue(theme, name)}, its default`,
    });
  }
  if (changes.length === 0) return 0;
  // Taking a value away can leave a var() pointing back through a default.
  const loops = wholeProblems(theme);
  if (loops.length > 0) return refuse(run, PROG, loops);
  return save(run, theme, changes);
}

function reset(run: UiRun): number {
  const path = join(run.dir, THEME_FILE);
  const removed = removeTheme(run.dir);
  if (run.json) run.out(JSON.stringify({ path, removed }, null, 2));
  else if (removed) run.out(`Removed ${path}: every token is back to its default.`);
  else run.out(`No ${path}: every token is at its default already.`);
  return 0;
}

function show(run: UiRun): number {
  const path = join(run.dir, THEME_FILE);
  const read = readTheme(run.dir);
  const theme = read.theme ?? EMPTY_THEME;
  const own = (scheme: UiScheme, token: string): string | null => theme[scheme][token] ?? null;
  if (run.json) {
    run.out(
      JSON.stringify(
        {
          path,
          problem: read.problem,
          radius: { default: DEFAULT_RADIUS, value: theme.radius },
          tokens: UI_TOKENS.map((t) => ({
            name: t.name,
            colors: t.colors,
            ...Object.fromEntries(
              UI_SCHEMES.map((scheme) => [
                scheme,
                { default: t[scheme], value: own(scheme, t.name) },
              ]),
            ),
          })),
        },
        null,
        2,
      ),
    );
    return read.problem === null ? 0 : 1;
  }
  run.out(`theme.json: ${path}`);
  if (read.problem !== null) {
    run.out("It doesn't check out, so the app keeps the colors it had:");
    for (const line of read.problem.split("\n")) run.out(`  ${line}`);
    run.out("Fix it, or start over with `eidolon theme reset`. Below are the defaults.");
  } else if (read.theme === null) {
    run.out("No such file: every token is at its default.");
  } else {
    run.out("* marks what it sets; every other token is at its default.");
  }
  run.out();
  const cell = (scheme: UiScheme, t: (typeof UI_TOKENS)[number]): string => {
    const value = own(scheme, t.name);
    return value === null ? `  ${t[scheme]}` : `* ${value}`;
  };
  const rows = [
    ["token", "  light", "  dark", "colors"],
    ...UI_TOKENS.map((t) => [t.name, cell("light", t), cell("dark", t), t.colors]),
    [
      "radius",
      theme.radius === null ? `  ${DEFAULT_RADIUS}` : `* ${theme.radius}`,
      "",
      "the corner radius every other corner scales from",
    ],
  ];
  const widths = [0, 1, 2].map((i) => Math.max(...rows.map((row) => (row[i] as string).length)));
  for (const row of rows) {
    run.out(
      row
        .map((text, i) => (i < 3 ? text.padEnd((widths[i] as number) + 2) : text))
        .join("")
        .trimEnd(),
    );
  }
  return read.problem === null ? 0 : 1;
}

export async function themeMain(argv: readonly string[], deps: CommandDeps = {}): Promise<number> {
  return runUiCommand(
    {
      parser: THEME_PARSER,
      examples: { set: "'light.primary=#c2410c'", unset: "light.primary" },
      show,
      set,
      unset,
      reset,
    },
    argv,
    deps,
  );
}
