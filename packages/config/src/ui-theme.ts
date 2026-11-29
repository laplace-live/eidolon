// The local app's look on this computer: <data home>/ui/theme.json, colors and a corner radius over
// index.css's, which `eidolon theme` writes and the local server streams to the app's pages. A
// subpath of its own (@eidolon/config/ui-theme), so production never loads it.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome } from "./home.ts";
import { isPlainObject } from "./py.ts";

export type UiScheme = "light" | "dark";
export const UI_SCHEMES: readonly UiScheme[] = ["light", "dark"];

export interface UiToken {
  readonly name: string;
  /** What it colors, as `eidolon theme` and the folder's AGENTS.md list it. */
  readonly colors: string;
  /** index.css's value in each theme. */
  readonly light: string;
  readonly dark: string;
}

/** index.css's color variables, in its order; ui-theme.test.ts holds the two together. */
export const UI_TOKENS: readonly UiToken[] = [
  token("background", "the page's ground", "oklch(1 0 0)", "oklch(0.145 0 0)"),
  token("foreground", "text on the page", "oklch(0.145 0 0)", "oklch(0.985 0 0)"),
  token("card", "cards and panels", "oklch(1 0 0)", "oklch(0.205 0 0)"),
  token("card-foreground", "text on cards", "oklch(0.145 0 0)", "oklch(0.985 0 0)"),
  token("popover", "menus, popovers and dropdowns", "oklch(1 0 0)", "oklch(0.205 0 0)"),
  token("popover-foreground", "text in menus and popovers", "oklch(0.145 0 0)", "oklch(0.985 0 0)"),
  token(
    "primary",
    "main buttons and the accent color",
    "oklch(0.488 0.243 264.376)",
    "oklch(0.546 0.245 262.881)",
  ),
  token(
    "primary-foreground",
    "text and icons on primary",
    "oklch(0.97 0.014 254.604)",
    "oklch(0.97 0.014 254.604)",
  ),
  token(
    "secondary",
    "secondary buttons",
    "oklch(0.967 0.001 286.375)",
    "oklch(0.274 0.006 286.033)",
  ),
  token(
    "secondary-foreground",
    "text on secondary",
    "oklch(0.21 0.006 285.885)",
    "oklch(0.985 0 0)",
  ),
  token(
    "muted",
    "quiet fills: tracks, chips, skeletons, code",
    "oklch(0.97 0 0)",
    "oklch(0.269 0 0)",
  ),
  token(
    "muted-foreground",
    "quieter text: descriptions, hints, times",
    "oklch(0.556 0 0)",
    "oklch(0.708 0 0)",
  ),
  token("accent", "hovered and selected items", "oklch(0.97 0 0)", "oklch(0.269 0 0)"),
  token("accent-foreground", "text on accent", "oklch(0.205 0 0)", "oklch(0.985 0 0)"),
  token(
    "destructive",
    "errors and buttons that delete",
    "oklch(0.577 0.245 27.325)",
    "oklch(0.704 0.191 22.216)",
  ),
  token("success", "success marks", "oklch(0.527 0.154 150.069)", "oklch(0.792 0.209 151.711)"),
  token("warning", "warnings", "oklch(0.555 0.163 48.998)", "oklch(0.828 0.189 84.429)"),
  token(
    "link",
    "links and text in the accent color",
    "var(--primary)",
    "oklch(0.707 0.165 254.624)",
  ),
  token("border", "borders and dividers", "oklch(0.922 0 0)", "oklch(1 0 0 / 10%)"),
  token("input", "form fields' borders", "oklch(0.922 0 0)", "oklch(1 0 0 / 15%)"),
  token("ring", "focus rings", "oklch(0.708 0 0)", "oklch(0.556 0 0)"),
  token("chart-1", "charts' grayscale steps", "oklch(0.87 0 0)", "oklch(0.87 0 0)"),
  token("chart-2", "charts' grayscale steps", "oklch(0.556 0 0)", "oklch(0.556 0 0)"),
  token("chart-3", "charts' grayscale steps", "oklch(0.439 0 0)", "oklch(0.439 0 0)"),
  token("chart-4", "charts' grayscale steps", "oklch(0.371 0 0)", "oklch(0.371 0 0)"),
  token("chart-5", "charts' grayscale steps", "oklch(0.269 0 0)", "oklch(0.269 0 0)"),
  token("series-1", "a chart's first series", "#2a78d6", "#3987e5"),
  token("series-2", "a chart's second series", "#eb6834", "#d95926"),
  token("series-3", "a chart's third series", "#1baf7a", "#199e70"),
  token("series-4", "a chart's fourth series", "#eda100", "#c98500"),
  token("series-5", "a chart's fifth series", "#e87ba4", "#d55181"),
  token("series-6", "a chart's sixth series", "#008300", "#008300"),
  token("series-7", "a chart's seventh series", "#6250d6", "#9085e9"),
  token("series-8", "a chart's eighth series", "#e34948", "#e66767"),
  token("series-other", "the chart series that sums the rest", "#898781", "#898781"),
  token(
    "sidebar",
    "the sidebar's ground, translucent in the desktop app",
    "oklch(0.985 0 0)",
    "oklch(0.205 0 0)",
  ),
  token("sidebar-foreground", "text in the sidebar", "oklch(0.145 0 0)", "oklch(0.985 0 0)"),
  token(
    "sidebar-primary",
    "the sidebar's accent",
    "oklch(0.546 0.245 262.881)",
    "oklch(0.623 0.214 259.815)",
  ),
  token(
    "sidebar-primary-foreground",
    "text on sidebar-primary",
    "oklch(0.97 0.014 254.604)",
    "oklch(0.97 0.014 254.604)",
  ),
  token(
    "sidebar-accent",
    "hovered and active entries in the sidebar",
    "oklch(0.97 0 0)",
    "oklch(0.269 0 0)",
  ),
  token(
    "sidebar-accent-foreground",
    "text on sidebar-accent",
    "oklch(0.205 0 0)",
    "oklch(0.985 0 0)",
  ),
  token("sidebar-border", "the sidebar's borders", "oklch(0.922 0 0)", "oklch(1 0 0 / 10%)"),
  token("sidebar-ring", "focus rings in the sidebar", "oklch(0.708 0 0)", "oklch(0.556 0 0)"),
];

function token(name: string, colors: string, light: string, dark: string): UiToken {
  return { name, colors, light, dark };
}

const TOKENS: ReadonlyMap<string, UiToken> = new Map(UI_TOKENS.map((t) => [t.name, t]));

/** index.css's `--radius`, which every corner scales from. */
export const DEFAULT_RADIUS = "0.625rem";

/** What theme.json sets: colors by token name for each theme, and the corner radius. */
export interface ThemeFile {
  readonly light: Readonly<Record<string, string>>;
  readonly dark: Readonly<Record<string, string>>;
  readonly radius: string | null;
}

export const EMPTY_THEME: ThemeFile = { light: {}, dark: {}, radius: null };

/** A hand-written theme is a few dozen lines; anything near this is something else. */
export const MAX_THEME_BYTES = 64 * 1024;
export const THEME_FILE = "theme.json";
/** Why the local server last found theme.json wanting, beside it until it checks out again. */
export const THEME_ERROR_FILE = "theme.error";
const MAX_VALUE_CHARS = 200;

/** `<home>/ui`: the app's look, and the AGENTS.md the local server writes there at each start. */
export function uiDir(home: string = dataHome()): string {
  return join(home, "ui");
}

export function isUiToken(name: string): boolean {
  return TOKENS.has(name);
}

// The colors this file takes are CSS Color 4's and color-mix(), never url(), env() or attr(), so no
// value can make the page fetch anything; ThemeFile values reach the page only through a declared
// custom property.
const NAMED_COLORS: ReadonlySet<string> = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
    "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk " +
    "crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki " +
    "darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen " +
    "darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue " +
    "dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite " +
    "gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
    "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan " +
    "lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen " +
    "lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
    "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
    "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream " +
    "mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
    "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum " +
    "powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
    "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen " +
    "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow " +
    "yellowgreen transparent currentcolor"
  ).split(" "),
);

/** A number or a percentage; a number or an angle; a percentage alone. */
type Slot = "number" | "hue" | "percent";

const RGB: readonly Slot[] = ["number", "number", "number"];
const HSL: readonly Slot[] = ["hue", "number", "number"];

interface ColorFunction {
  readonly slots: readonly Slot[];
  /** The comma-separated form's, rgb(37, 99, 235): it takes no `none`, and its alpha follows a comma. */
  readonly legacy: readonly Slot[] | null;
  readonly example: string;
}

const FUNCTIONS: Readonly<Record<string, ColorFunction>> = {
  rgb: { slots: RGB, legacy: RGB, example: "rgb(37 99 235 / 50%)" },
  rgba: { slots: RGB, legacy: RGB, example: "rgba(37, 99, 235, 0.5)" },
  hsl: { slots: HSL, legacy: ["hue", "percent", "percent"], example: "hsl(221 83% 53%)" },
  hsla: { slots: HSL, legacy: ["hue", "percent", "percent"], example: "hsla(221, 83%, 53%, 0.5)" },
  hwb: { slots: HSL, legacy: null, example: "hwb(221 15% 8%)" },
  lab: { slots: RGB, legacy: null, example: "lab(45 18 -75)" },
  oklab: { slots: RGB, legacy: null, example: "oklab(0.55 0 -0.2)" },
  lch: { slots: ["number", "number", "hue"], legacy: null, example: "lch(45 77 285)" },
  oklch: {
    slots: ["number", "number", "hue"],
    legacy: null,
    example: "oklch(0.55 0.2 262) or oklch(1 0 0 / 10%)",
  },
};

const PREDEFINED_SPACES: ReadonlySet<string> = new Set([
  "srgb",
  "srgb-linear",
  "display-p3",
  "a98-rgb",
  "prophoto-rgb",
  "rec2020",
  "xyz",
  "xyz-d50",
  "xyz-d65",
]);
const POLAR_SPACES: ReadonlySet<string> = new Set(["hsl", "hwb", "lch", "oklch"]);
const MIX_SPACES: ReadonlySet<string> = new Set([
  ...PREDEFINED_SPACES,
  "lab",
  "oklab",
  ...POLAR_SPACES,
]);
const HUE_METHODS: ReadonlySet<string> = new Set(["shorter", "longer", "increasing", "decreasing"]);

const COLOR_FORMS =
  "oklch(), oklab(), lch(), lab(), rgb(), hsl(), hwb(), color(), color-mix(), var(--token), " +
  "#rrggbb or a color name";
const EXAMPLES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(FUNCTIONS).map(([name, f]) => [name, f.example])),
  color: "color(display-p3 0.2 0.4 0.9)",
  "color-mix": "color-mix(in oklab, #c2410c 30%, white)",
  var: "var(--primary)",
};

type Lexeme =
  | { readonly kind: "number"; readonly value: number; readonly unit: string }
  | { readonly kind: "ident" | "function" | "hash"; readonly value: string }
  | { readonly kind: "(" | ")" | "," | "/" };

const LEXEME =
  /\s*(?:(?<number>[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(?<unit>%|deg|grad|rad|turn)?|(?<fn>[a-z][a-z0-9-]*)\(|(?<ident>-{0,2}[a-z][a-z0-9-]*)|(?<hash>#[0-9a-z]+)|(?<punct>[(),/]))/y;

class Unreadable extends Error {
  override readonly name = "Unreadable";
}

/**
 * `text`'s lexemes up to the first character none starts with, and that character's problem: read
 * only once the reader gets there, so `url(https://…)` is refused for its url(), not its colon.
 */
function lex(text: string): { lexemes: Lexeme[]; stuck: string | null } {
  const lexemes: Lexeme[] = [];
  LEXEME.lastIndex = 0;
  for (let at = 0; text.slice(at).trim() !== ""; at = LEXEME.lastIndex) {
    const groups = LEXEME.exec(text)?.groups;
    if (groups === undefined) {
      return { lexemes, stuck: `a color can't hold ${JSON.stringify(text.slice(at).trim()[0])}` };
    }
    if (groups.number !== undefined) {
      lexemes.push({ kind: "number", value: Number(groups.number), unit: groups.unit ?? "" });
    } else if (groups.fn !== undefined) {
      lexemes.push({ kind: "function", value: groups.fn });
    } else if (groups.ident !== undefined) {
      lexemes.push({ kind: "ident", value: groups.ident });
    } else if (groups.hash !== undefined) {
      lexemes.push({ kind: "hash", value: groups.hash });
    } else {
      lexemes.push({ kind: groups.punct as "(" | ")" | "," | "/" });
    }
  }
  return { lexemes, stuck: null };
}

/** A recursive descent over one color, collecting the tokens its var()s name. */
class ColorReader {
  readonly refs = new Set<string>();
  #at = 0;
  readonly #lexemes: readonly Lexeme[];
  readonly #stuck: string | null;

  constructor(text: string) {
    ({ lexemes: this.#lexemes, stuck: this.#stuck } = lex(text));
  }

  /** After the color: nothing may follow it. */
  end(): void {
    if (this.#at < this.#lexemes.length) {
      throw new Unreadable(`it holds more than one color: write ${COLOR_FORMS}`);
    }
    if (this.#stuck !== null) throw new Unreadable(this.#stuck);
  }

  #peek(): Lexeme | undefined {
    const next = this.#lexemes[this.#at];
    if (next === undefined && this.#stuck !== null) throw new Unreadable(this.#stuck);
    return next;
  }

  #next(): Lexeme | undefined {
    const next = this.#peek();
    this.#at++;
    return next;
  }

  #eat(kind: "," | "/" | ")"): boolean {
    if (this.#peek()?.kind !== kind) return false;
    this.#at++;
    return true;
  }

  #ident(): string | null {
    const next = this.#peek();
    if (next?.kind !== "ident") return null;
    this.#at++;
    return next.value;
  }

  color(): void {
    const next = this.#next();
    if (next?.kind === "hash") {
      if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(next.value)) {
        throw new Unreadable(`${next.value} is not a hex color such as #c2410c`);
      }
      return;
    }
    if (next?.kind === "ident") {
      if (!NAMED_COLORS.has(next.value)) {
        throw new Unreadable(`"${next.value}" is not a CSS color name`);
      }
      return;
    }
    if (next?.kind !== "function") throw new Unreadable(`write ${COLOR_FORMS}`);
    const name = next.value;
    const example = EXAMPLES[name];
    if (example === undefined) {
      throw new Unreadable(`${name}() isn't one this file takes: write ${COLOR_FORMS}`);
    }
    try {
      this.#body(name);
      if (!this.#eat(")")) throw new Unreadable("");
    } catch (error) {
      if (!(error instanceof Unreadable) || error.message !== "") throw error;
      throw new Unreadable(`write ${name}() as in ${example}`);
    }
  }

  /** What follows `name(`; an empty Unreadable stands for "not as `name()` is written". */
  #body(name: string): void {
    if (name === "var") {
      const ref = this.#ident();
      if (ref === null || !ref.startsWith("--")) throw new Unreadable("");
      if (!TOKENS.has(ref.slice(2))) throw new Unreadable(`var(${ref}) names no token`);
      this.refs.add(ref.slice(2));
      return;
    }
    if (name === "color") {
      const space = this.#ident();
      if (space === null || !PREDEFINED_SPACES.has(space)) throw new Unreadable("");
      this.#components(RGB, false);
      return;
    }
    if (name === "color-mix") {
      this.#mix();
      return;
    }
    const f = FUNCTIONS[name] as ColorFunction;
    if (f.legacy === null || this.#lexemes[this.#at + 1]?.kind !== ",") {
      this.#components(f.slots, false);
      return;
    }
    const units = this.#components(f.legacy, true);
    // The comma-separated rgb() takes three numbers or three percentages, never a mix.
    if (f.legacy === RGB && new Set(units.slice(0, 3)).size > 1) throw new Unreadable("");
  }

  /** One component's unit; "none" for `none`. */
  #component(slot: Slot, none: boolean): string {
    const next = this.#next();
    if (next?.kind === "ident" && next.value === "none" && none) return "none";
    if (next?.kind !== "number") throw new Unreadable("");
    const fits =
      slot === "percent"
        ? next.unit === "%"
        : next.unit === "" || (slot === "number" ? next.unit === "%" : next.unit !== "%");
    if (!fits) throw new Unreadable("");
    return next.unit;
  }

  /** Three components, then an alpha if one follows; each one's unit. */
  #components(slots: readonly Slot[], legacy: boolean): string[] {
    const units = slots.map((slot, i) => {
      if (legacy && i > 0 && !this.#eat(",")) throw new Unreadable("");
      return this.#component(slot, !legacy);
    });
    if (legacy ? this.#eat(",") : this.#eat("/")) units.push(this.#component("number", !legacy));
    return units;
  }

  #mix(): void {
    const space = this.#ident() === "in" ? this.#ident() : null;
    if (space === null || !MIX_SPACES.has(space)) throw new Unreadable("");
    const method = this.#ident();
    if (method !== null && (!POLAR_SPACES.has(space) || !HUE_METHODS.has(method))) {
      throw new Unreadable("");
    }
    if (method !== null && this.#ident() !== "hue") throw new Unreadable("");
    if (!this.#eat(",")) throw new Unreadable("");
    const first = this.#mixed();
    if (!this.#eat(",")) throw new Unreadable("");
    const second = this.#mixed();
    if (first === 0 && second === 0) throw new Unreadable("");
  }

  /** One color of a mix, with its share before or after it; the share, or null without one. */
  #mixed(): number | null {
    const share = (): number | null => {
      const next = this.#peek();
      if (next?.kind !== "number" || next.unit !== "%") return null;
      this.#at++;
      if (next.value < 0 || next.value > 100) throw new Unreadable("");
      return next.value;
    };
    const before = share();
    this.color();
    return before ?? share();
  }
}

/** The tokens `value` refers to through var(), or why it isn't a color this file takes. */
function readColor(value: string): { refs: ReadonlySet<string> } | { problem: string } {
  if (value.length > MAX_VALUE_CHARS) {
    return { problem: `is over ${MAX_VALUE_CHARS} characters` };
  }
  try {
    const reader = new ColorReader(value.toLowerCase());
    reader.color();
    reader.end();
    return { refs: reader.refs };
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    return { problem: `doesn't read as a color: ${error.message}` };
  }
}

/** Why `value` isn't a color theme.json takes, or null when it is. */
export function colorProblem(value: string): string | null {
  const read = readColor(value);
  return "problem" in read ? read.problem : null;
}

/** Why `value` isn't a corner radius theme.json takes, or null when it is. */
export function radiusProblem(value: string): string | null {
  return /^(?:0|(?:\d{1,3}(?:\.\d{1,4})?|\.\d{1,4})(?:rem|px|em))$/.test(value)
    ? null
    : "is not a length such as 0.75rem, 12px or 0";
}

/** The value each token has in `scheme` once `theme` is over index.css's. */
export function effectiveColors(theme: ThemeFile, scheme: UiScheme): Map<string, string> {
  return new Map(UI_TOKENS.map((t) => [t.name, theme[scheme][t.name] ?? t[scheme]]));
}

/** Each var() chain in `theme` that leads back where it started, as a problem naming it. */
function loops(theme: ThemeFile): string[] {
  const problems: string[] = [];
  for (const scheme of UI_SCHEMES) {
    const colors = effectiveColors(theme, scheme);
    const refsOf = (name: string): ReadonlySet<string> => {
      const read = readColor(colors.get(name) ?? "");
      return "refs" in read ? read.refs : new Set();
    };
    for (const start of Object.keys(theme[scheme])) {
      const path = [start];
      const seen = new Set<string>();
      const walk = (name: string): boolean => {
        for (const ref of refsOf(name)) {
          if (ref === start) return true;
          if (seen.has(ref)) continue;
          seen.add(ref);
          path.push(ref);
          if (walk(ref)) return true;
          path.pop();
        }
        return false;
      };
      if (walk(start)) {
        problems.push(
          `${scheme}.${start}: var() leads back to it (${[...path, start].join(" → ")})`,
        );
      }
    }
  }
  return problems;
}

/** `colors` in UI_TOKENS' order, which is how a theme is written and shown. */
function ordered(colors: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    UI_TOKENS.flatMap((t) => (colors[t.name] === undefined ? [] : [[t.name, colors[t.name]]])),
  );
}

/** theme.json's text read as a theme, or every reason it doesn't check out, one to a line. */
export function parseTheme(text: string): { theme: ThemeFile } | { problem: string } {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    return { problem: `theme.json is not JSON: ${(error as Error).message}` };
  }
  if (!isPlainObject(value)) {
    return { problem: 'theme.json holds an object: {"light": {…}, "dark": {…}, "radius": …}' };
  }
  const problems: string[] = [];
  for (const key of Object.keys(value)) {
    if (key !== "light" && key !== "dark" && key !== "radius") {
      problems.push(`${JSON.stringify(key)}: theme.json takes light, dark and radius`);
    }
  }
  const colors: Record<UiScheme, Record<string, string>> = { light: {}, dark: {} };
  for (const scheme of UI_SCHEMES) {
    const given = value[scheme];
    if (given === undefined) continue;
    if (!isPlainObject(given)) {
      problems.push(`${scheme}: an object of colors by token name`);
      continue;
    }
    for (const [name, color] of Object.entries(given)) {
      if (!TOKENS.has(name)) {
        problems.push(`${scheme}.${name}: no such token (eidolon theme lists them)`);
      } else if (typeof color !== "string") {
        problems.push(`${scheme}.${name}: a color is a string, such as "oklch(0.55 0.2 262)"`);
      } else {
        const problem = colorProblem(color.trim());
        if (problem === null) colors[scheme][name] = color.trim();
        else problems.push(`${scheme}.${name}: ${JSON.stringify(color)} ${problem}`);
      }
    }
  }
  let radius: string | null = null;
  if (value.radius !== undefined) {
    const problem =
      typeof value.radius === "string"
        ? radiusProblem(value.radius.trim())
        : "is not a length such as 0.75rem, 12px or 0";
    if (problem === null) radius = (value.radius as string).trim();
    else problems.push(`radius: ${JSON.stringify(value.radius)} ${problem}`);
  }
  const theme: ThemeFile = { light: ordered(colors.light), dark: ordered(colors.dark), radius };
  problems.push(...loops(theme));
  return problems.length === 0 ? { theme } : { problem: problems.join("\n") };
}

export interface ThemeRead {
  /** Null without a theme.json, and while it doesn't check out. */
  readonly theme: ThemeFile | null;
  /** Why theme.json doesn't check out, one reason to a line; null when it does or is missing. */
  readonly problem: string | null;
}

/** The folder's theme.json, read whole. */
export function readTheme(dir: string = uiDir()): ThemeRead {
  const path = join(dir, THEME_FILE);
  let text: string;
  try {
    if (statSync(path).size > MAX_THEME_BYTES) {
      return { theme: null, problem: `theme.json is over ${MAX_THEME_BYTES / 1024} KiB` };
    }
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { theme: null, problem: null };
    return { theme: null, problem: `theme.json can't be read: ${(error as Error).message}` };
  }
  const parsed = parseTheme(text);
  return "theme" in parsed ? { theme: parsed.theme, problem: null } : { theme: null, ...parsed };
}

/** Whether `theme` sets nothing, so every token keeps its default. */
export function isEmptyTheme(theme: ThemeFile): boolean {
  return (
    Object.keys(theme.light).length === 0 &&
    Object.keys(theme.dark).length === 0 &&
    theme.radius === null
  );
}

/** theme.json's text for `theme`: only what it sets, in token order. */
export function themeText(theme: ThemeFile): string {
  const file: Record<string, unknown> = {};
  for (const scheme of UI_SCHEMES) {
    if (Object.keys(theme[scheme]).length > 0) file[scheme] = ordered(theme[scheme]);
  }
  if (theme.radius !== null) file.radius = theme.radius;
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Replaces the folder's theme.json with `theme`, through a temporary file, so no reader sees half. */
export function writeTheme(theme: ThemeFile, dir: string = uiDir()): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, THEME_FILE);
  const temp = join(dir, `.${THEME_FILE}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, themeText(theme), { flag: "wx", mode: 0o644 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Removes the folder's theme.json, which leaves every token at its default. */
export function removeTheme(dir: string = uiDir()): boolean {
  try {
    rmSync(join(dir, THEME_FILE));
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw error;
  }
}

/** The folder's AGENTS.md: how theme.json works, for whichever agent works there. */
export function uiGuide(): string {
  const rows = UI_TOKENS.map(
    (t) => `| \`${t.name}\` | ${t.colors} | \`${t.light}\` | \`${t.dark}\` |`,
  ).join("\n");
  return `# The app's look

LAPLACE Eidolon's app, in its window or a browser tab, takes the colors and corner radius in
\`theme.json\` here over its own. Eidolon writes this file and \`CLAUDE.md\` again each time it
starts: change \`theme.json\`, never these two.

## theme.json

Every key is optional, and a token the file doesn't set keeps its default:

\`\`\`json
{
  "light": { "sidebar": "oklch(0.96 0.02 75)", "primary": "#c2410c" },
  "dark": { "sidebar": "oklch(0.24 0.02 60)", "primary": "#fb923c" },
  "radius": "0.75rem"
}
\`\`\`

- \`light\` and \`dark\` set the tokens below, by name, for each theme.
- A color is one CSS color: \`oklch()\`, as the defaults are written, \`oklab()\`, \`lch()\`,
  \`lab()\`, \`rgb()\`, \`hsl()\`, \`hwb()\`, \`color()\`, \`color-mix(in …)\`, a hex color, a color
  name, or \`var(--token)\` for another token's color. Nothing else: no \`url()\`, \`calc()\` or
  fallback.
- \`radius\` is the base corner radius, a length in \`rem\`, \`px\` or \`em\` (default
  \`${DEFAULT_RADIUS}\`); every smaller and larger corner scales from it.

Every window of the app open on this computer applies the file as soon as it is saved, and keeps
it across restarts. A file that doesn't check out changes nothing: the app keeps the colors it had
and writes why to \`theme.error\` here, which it deletes once the file checks out again.

Keep text readable. A \`*-foreground\` token is the text on the token of its name, and
\`muted-foreground\` is quieter text on \`background\` and \`card\`. In oklch, keep a text color at
least 0.45 apart in lightness (L) from the surface under it, which is about 4.5:1 contrast.

\`eidolon theme\` (\`pnpm laplace-theme\` in a checkout) prints the tokens with what theme.json
sets, and \`eidolon theme set 'light.primary=#c2410c'\` checks a value before it writes it.

## Tokens

| Token | Colors | Light | Dark |
| --- | --- | --- | --- |
${rows}
`;
}
