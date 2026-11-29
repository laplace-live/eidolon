import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { MAX_UI_FILE_BYTES } from "../src/ui.ts";
import {
  colorProblem,
  DEFAULT_RADIUS,
  parseTheme,
  radiusProblem,
  readTheme,
  removeTheme,
  themeGuide,
  themeText,
  UI_TOKENS,
  writeTheme,
} from "../src/ui-theme.ts";

const INDEX_CSS = join(import.meta.dirname, "../../../apps/web/src/index.css");

/** The custom properties of the rule `selector {` at the start of a line, in order. */
function properties(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf("}", start)).replace(/\/\*[\s\S]*?\*\//g, "");
  return new Map(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1] as string, m[2] as string]),
  );
}

describe("the tokens", () => {
  test("are index.css's color variables, in its order, with its values", () => {
    const css = readFileSync(INDEX_CSS, "utf8");
    const light = properties(css, ":root");
    const dark = properties(css, ".dark");
    expect([...light.keys()].filter((name) => name !== "radius")).toEqual(
      UI_TOKENS.map((t) => t.name),
    );
    expect(light.get("radius")).toBe(DEFAULT_RADIUS);
    for (const t of UI_TOKENS) {
      expect(light.get(t.name), t.name).toBe(t.light);
      // A variable .dark doesn't set keeps :root's.
      expect(dark.get(t.name) ?? light.get(t.name), t.name).toBe(t.dark);
    }
    expect([...dark.keys()].filter((name) => !light.has(name))).toEqual([]);
  });

  test("every default is a color theme.json takes", () => {
    for (const t of UI_TOKENS) {
      expect(colorProblem(t.light), t.name).toBeNull();
      expect(colorProblem(t.dark), t.name).toBeNull();
    }
  });

  test("the folder's guide lists each with its defaults", () => {
    const guide = themeGuide();
    for (const t of UI_TOKENS) {
      expect(guide).toContain(`| \`${t.name}\` | ${t.colors} | \`${t.light}\` | \`${t.dark}\` |`);
    }
    expect(guide).toContain(DEFAULT_RADIUS);
  });
});

describe("colorProblem", () => {
  test.each([
    "#fff",
    "#FFFA",
    "#c2410c",
    "#c2410c80",
    "white",
    "Transparent",
    "rgb(37 99 235)",
    "rgb(37, 99, 235)",
    "rgb(10%, 20%, 30%)",
    "rgba(37, 99, 235, 0.5)",
    "rgb(10% 20 30% / 50%)",
    "hsl(221 83% 53%)",
    "hsl(221deg, 83%, 53%)",
    "hsla(221, 83%, 53%, .5)",
    "hwb(221 15% 8%)",
    "lab(45 18 -75)",
    "oklab(0.55 0 -0.2)",
    "lch(45 77 285)",
    "oklch(0.55 0.2 262)",
    "OKLCH(1 0 0 / 10%)",
    "oklch(none 0 0)",
    "oklch(0.6 0.1 0.5turn / none)",
    "oklch(6e-1 1e-1 30)",
    "color(display-p3 0.2 0.4 0.9)",
    "color(srgb 20% 40% 90% / 0.5)",
    "color-mix(in oklab, #c2410c 30%, white)",
    "color-mix(in oklch longer hue, red, 40% blue)",
    "color-mix(in srgb, var(--primary), transparent)",
    "var(--primary)",
    "VAR(--primary)",
    "Color-Mix(IN OKLAB, #C2410C 30%, White)",
    "  oklch(0.5 0.1 200)  ",
  ])("takes %s", (value) => {
    expect(colorProblem(value)).toBeNull();
  });

  test.each([
    ["url(https://example.com/x.png)", "url() isn't one this file takes"],
    ["image-set(x)", "image-set() isn't one this file takes"],
    ["calc(1px)", "calc() isn't one this file takes"],
    ["notacolor", '"notacolor" is not a CSS color name'],
    ["none", '"none" is not a CSS color name'],
    ["#12", "#12 is not a hex color"],
    ["#gggggg", "#gggggg is not a hex color"],
    ["oklch(0.5 0.2)", "write oklch() as in oklch(0.55 0.2 262)"],
    ["oklch(from red l c h)", "write oklch() as in"],
    ["oklch(0.5 0.2 262%)", "write oklch() as in"],
    ["oklch(0.5 0.2 5.)", 'a color can\'t hold "."'],
    ["rgb(1 2 3 4)", "write rgb() as in"],
    ["rgb(10, 50%, 20)", "write rgb() as in"],
    ["rgb(10, 20, 30 / 1)", "write rgb() as in"],
    ["rgb(none, 20, 30)", "write rgb() as in"],
    ["hsl(221, 83, 53)", "write hsl() as in"],
    ["hsl(221 83% 53% /)", "write hsl() as in"],
    ["color(rainbow 1 2 3)", "write color() as in"],
    ["color-mix(in srgb shorter hue, red, blue)", "write color-mix() as in"],
    ["color-mix(in oklab, red 0%, blue 0%)", "write color-mix() as in"],
    ["color-mix(in oklab, red 120%, blue)", "write color-mix() as in"],
    ["color-mix(oklab, red, blue)", "write color-mix() as in"],
    ["var(--nope)", "var(--nope) names no token"],
    // A --name is the one part of a color whose case counts: index.css has --primary alone.
    ["var(--PRIMARY)", "var(--PRIMARY) names no token"],
    // A name an object has from its prototype is no function a color takes.
    ["constructor(1 2 3)", "constructor() isn't one this file takes"],
    ["var(--primary, red)", "write var() as in var(--primary)"],
    ["var(primary)", "write var() as in"],
    ["red blue", "it holds more than one color"],
    ["oklch(0.5 0.2 262); background: url(x)", 'a color can\'t hold ";"'],
    ["red}body{color:red", 'a color can\'t hold "}"'],
    ["\\75 rl(x)", 'a color can\'t hold "\\\\"'],
    ['"red"', "a color can't hold"],
    ["", "write oklch(), oklab()"],
    [`oklch(${"0".repeat(200)})`, "is over 200 characters"],
  ])("refuses %s", (value, problem) => {
    expect(colorProblem(value)).toContain(problem);
  });
});

describe("radiusProblem", () => {
  test.each(["0", "0px", "0.75rem", ".5rem", "12px", "1em"])("takes %s", (value) => {
    expect(radiusProblem(value)).toBeNull();
  });

  test.each(["-1rem", "1", "1vw", "calc(1px)", "10 px", "1e2px", ""])("refuses %s", (value) => {
    expect(radiusProblem(value)).toBe("is not a length such as 0.75rem, 12px or 0");
  });
});

describe("parseTheme", () => {
  test("reads each theme's colors in token order, trimmed, and the radius", () => {
    const parsed = parseTheme(
      JSON.stringify({
        light: { sidebar: " oklch(0.96 0.02 75) ", primary: "#c2410c" },
        dark: {},
        radius: "0.75rem",
      }),
    );
    expect(parsed).toEqual({
      value: {
        light: { primary: "#c2410c", sidebar: "oklch(0.96 0.02 75)" },
        dark: {},
        radius: "0.75rem",
      },
    });
    expect(Object.keys((parsed as { value: { light: object } }).value.light)).toEqual([
      "primary",
      "sidebar",
    ]);
  });

  test("takes an empty object, and a byte order mark before it", () => {
    expect(parseTheme("\uFEFF{}")).toEqual({ value: { light: {}, dark: {}, radius: null } });
  });

  test("names every reason a file doesn't check out, one to a line", () => {
    const parsed = parseTheme(
      JSON.stringify({
        lite: {},
        light: { nope: "red", primary: 3, sidebar: "url(x)" },
        dark: "red",
        radius: 8,
      }),
    );
    expect("problem" in parsed && parsed.problem.split("\n")).toEqual([
      '"lite": theme.json takes light, dark and radius',
      "light.nope: no such token (eidolon theme lists them)",
      'light.primary: a color is a string, such as "oklch(0.55 0.2 262)"',
      `light.sidebar: "url(x)" doesn't read as a color: url() isn't one this file takes: write ` +
        "oklch(), oklab(), lch(), lab(), rgb(), hsl(), hwb(), color(), color-mix(), " +
        "var(--token), #rrggbb or a color name",
      "dark: an object of colors by token name",
      "radius: 8 is not a length such as 0.75rem, 12px or 0",
    ]);
  });

  test("names a color an object's prototype names as a problem, rather than throwing", () => {
    const parsed = parseTheme('{"light": {"sidebar": "constructor()"}}');
    expect("problem" in parsed && parsed.problem).toContain(
      "constructor() isn't one this file takes",
    );
  });

  test("refuses what isn't a JSON object", () => {
    expect(parseTheme("{")).toEqual({
      problem: expect.stringMatching(/^theme\.json is not JSON: /),
    });
    expect(parseTheme("[]")).toEqual({ problem: expect.stringMatching(/^theme\.json holds/) });
  });

  test("refuses a var() that leads back to its token, through the defaults too", () => {
    // In the light theme link is var(--primary).
    expect(parseTheme(JSON.stringify({ light: { primary: "var(--link)" } }))).toEqual({
      problem: "light.primary: var() leads back to it (primary → link → primary)",
    });
    expect(parseTheme(JSON.stringify({ dark: { ring: "var(--ring)" } }))).toEqual({
      problem: "dark.ring: var() leads back to it (ring → ring)",
    });
    // Dark's link is a color of its own.
    expect(parseTheme(JSON.stringify({ dark: { primary: "var(--link)" } }))).toEqual({
      value: { light: {}, dark: { primary: "var(--link)" }, radius: null },
    });
  });
});

describe("the file", () => {
  let dir: string;
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("is written with only what it sets, read back, and removed", () => {
    dir = join(mkdtempSync(join(tmpdir(), "eidolon-ui-")), "ui");
    // The temporary folder whole, not only its ui folder.
    root = join(dir, "..");
    expect(readTheme(dir)).toEqual({ value: null, problem: null });
    const theme = { light: { sidebar: "white", primary: "#c2410c" }, dark: {}, radius: null };
    writeTheme(theme, dir);
    expect(readFileSync(join(dir, "theme.json"), "utf8")).toBe(
      '{\n  "light": {\n    "primary": "#c2410c",\n    "sidebar": "white"\n  }\n}\n',
    );
    expect(themeText(theme)).toBe(readFileSync(join(dir, "theme.json"), "utf8"));
    expect(readTheme(dir)).toEqual({
      value: { light: { primary: "#c2410c", sidebar: "white" }, dark: {}, radius: null },
      problem: null,
    });
    expect(removeTheme(dir)).toBe(true);
    expect(removeTheme(dir)).toBe(false);
  });

  test("over its size limit is refused unread", () => {
    dir = mkdtempSync(join(tmpdir(), "eidolon-ui-"));
    root = dir;
    writeFileSync(join(dir, "theme.json"), " ".repeat(MAX_UI_FILE_BYTES + 1));
    expect(readTheme(dir)).toEqual({ value: null, problem: "theme.json is over 64 KiB" });
  });
});
