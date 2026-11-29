import "../../../packages/config/test/isolated-guard.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import { UI_TOKENS } from "@eidolon/config/ui-theme";
import { afterEach, describe, expect, test } from "vitest";
import { themeMain } from "../src/theme.ts";
import { captureIo } from "./helpers.ts";

const FILE = () => join(uiDir(), "theme.json");

afterEach(() => {
  rmSync(uiDir(), { recursive: true, force: true });
});

async function theme(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const captured = captureIo();
  const code = await themeMain(argv, captured.io);
  return { code, out: captured.stdout(), err: captured.stderr() };
}

function written(): unknown {
  return JSON.parse(readFileSync(FILE(), "utf8"));
}

describe("show", () => {
  test("lists every token with its defaults, and says there is no file", async () => {
    const { code, out } = await theme();
    expect(code).toBe(0);
    const lines = out.split("\n");
    expect(lines[0]).toBe(`theme.json: ${FILE()}`);
    expect(lines[1]).toBe("No such file: every token is at its default.");
    expect(lines[3]).toMatch(/^token +light +dark +colors$/);
    expect(lines[4]).toMatch(
      /^background +oklch\(1 0 0\) +oklch\(0\.145 0 0\) +the page's ground$/,
    );
    for (const t of UI_TOKENS) expect(out).toContain(`  ${t.light}`);
    expect(out).toMatch(/\nradius +0\.625rem +the corner radius every other corner scales from\n/);
  });

  test("marks what theme.json sets", async () => {
    await theme("set", "dark.sidebar=#202020", "radius=0");
    const { code, out } = await theme("show");
    expect(code).toBe(0);
    expect(out).toContain("* marks what it sets; every other token is at its default.");
    expect(out).toMatch(/\nsidebar +oklch\(0\.985 0 0\) +\* #202020 +the sidebar's ground/);
    expect(out).toMatch(/\nradius +\* 0 +the corner radius/);
  });

  test("names what a file that doesn't check out gets wrong, and exits 1", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), JSON.stringify({ light: { nope: "red" } }));
    const { code, out } = await theme();
    expect(code).toBe(1);
    expect(out).toContain(
      "It doesn't check out, so the app keeps the colors it had:\n" +
        "  light.nope: no such token (eidolon theme lists them)\n",
    );
  });

  test("--json gives each token's default and value", async () => {
    await theme("set", "light.primary=#c2410c");
    const { code, out } = await theme("--json");
    expect(code).toBe(0);
    const shown = JSON.parse(out) as {
      path: string;
      problem: string | null;
      radius: { default: string; value: string | null };
      tokens: { name: string; light: { default: string; value: string | null } }[];
    };
    expect(shown.path).toBe(FILE());
    expect(shown.problem).toBeNull();
    expect(shown.radius).toEqual({ default: "0.625rem", value: null });
    expect(shown.tokens.map((t) => t.name)).toEqual(UI_TOKENS.map((t) => t.name));
    expect(shown.tokens.find((t) => t.name === "primary")).toEqual({
      name: "primary",
      colors: "main buttons and the accent color",
      light: { default: "oklch(0.488 0.243 264.376)", value: "#c2410c" },
      dark: { default: "oklch(0.546 0.245 262.881)", value: null },
    });
  });
});

describe("set", () => {
  test("checks each pair, writes them over what the file had, and says what changed", async () => {
    expect((await theme("set", "light.sidebar=oklch(0.96 0.02 75)")).code).toBe(0);
    const { code, out, err } = await theme(
      "set",
      "dark.sidebar = oklch(0.24 0.02 60)",
      "light.primary=#c2410c",
      "radius=0.75rem",
    );
    expect([code, err]).toEqual([0, ""]);
    expect(out).toBe(
      "dark.sidebar: oklch(0.205 0 0) → oklch(0.24 0.02 60)\n" +
        "light.primary: oklch(0.488 0.243 264.376) → #c2410c\n" +
        "radius: 0.625rem → 0.75rem\n" +
        `Saved ${FILE()}: the app's open windows apply it now.\n`,
    );
    expect(written()).toEqual({
      light: { primary: "#c2410c", sidebar: "oklch(0.96 0.02 75)" },
      dark: { sidebar: "oklch(0.24 0.02 60)" },
      radius: "0.75rem",
    });
  });

  test("writes nothing when any pair is wrong, and names each", async () => {
    const { code, out, err } = await theme(
      "set",
      "light.primary=#c2410c",
      "light.sidebar=url(x)",
      "light.nope=red",
      "radius=big",
      "primary",
    );
    expect([code, out]).toEqual([2, ""]);
    expect(err.split("\n")).toEqual([
      `laplace-theme: light.sidebar: "url(x)" doesn't read as a color: url() isn't one this file ` +
        "takes: write oklch(), oklab(), lch(), lab(), rgb(), hsl(), hwb(), color(), color-mix(), " +
        "var(--token), #rrggbb or a color name",
      'laplace-theme: "light.nope" names nothing: write light.TOKEN, dark.TOKEN or radius, a ' +
        "TOKEN as eidolon theme lists them",
      'laplace-theme: radius: "big" is not a length such as 0.75rem, 12px or 0',
      `laplace-theme: "primary": write NAME=VALUE, such as 'light.primary=#c2410c'`,
      "Nothing was written.",
      "",
    ]);
    expect(existsSync(FILE())).toBe(false);
  });

  test("refuses a var() that would lead back to its token", async () => {
    const { code, err } = await theme("set", "light.primary=var(--link)");
    expect(code).toBe(2);
    expect(err).toBe(
      "laplace-theme: light.primary: var() leads back to it (primary → link → primary)\n" +
        "Nothing was written.\n",
    );
    expect(existsSync(FILE())).toBe(false);
  });

  test("leaves a file that doesn't check out as it is", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), "{");
    const { code, err } = await theme("set", "light.primary=red");
    expect(code).toBe(1);
    expect(err).toContain(`laplace-theme: ${FILE()} doesn't check out, so it was left as it is:\n`);
    expect(err).toContain("Fix it, or start over with `eidolon theme reset`.\n");
    expect(readFileSync(FILE(), "utf8")).toBe("{");
  });

  test("--json gives what changed and the theme written", async () => {
    const { code, out } = await theme("set", "--json", "dark.ring=red");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({
      path: FILE(),
      changed: [{ name: "dark.ring", from: "oklch(0.556 0 0)", to: "red" }],
      theme: { light: {}, dark: { ring: "red" }, radius: null },
    });
  });

  test("needs a pair", async () => {
    const { code, err } = await theme("set");
    expect(code).toBe(2);
    expect(err).toContain(
      "laplace-theme: error: set needs a NAME, such as 'light.primary=#c2410c'",
    );
  });
});

describe("unset", () => {
  test("puts values back to their defaults, and removes the file once it sets nothing", async () => {
    await theme("set", "light.primary=#c2410c", "radius=1rem");
    const first = await theme("unset", "light.primary", "dark.primary");
    expect(first.code).toBe(0);
    expect(first.err).toBe("dark.primary wasn't set.\n");
    expect(first.out).toBe(
      "light.primary: #c2410c → oklch(0.488 0.243 264.376), its default\n" +
        `Saved ${FILE()}: the app's open windows apply it now.\n`,
    );
    expect(written()).toEqual({ radius: "1rem" });
    const last = await theme("unset", "radius");
    expect(last.out).toBe(
      `radius: 1rem → 0.625rem, its default\nRemoved ${FILE()}: every token is at its default.\n`,
    );
    expect(existsSync(FILE())).toBe(false);
  });

  test("refuses to leave a var() leading back through a default", async () => {
    await theme("set", "light.link=#2563eb", "light.primary=var(--link)");
    const { code, err } = await theme("unset", "light.link");
    expect(code).toBe(2);
    expect(err).toContain("light.primary: var() leads back to it (primary → link → primary)");
    expect(written()).toEqual({ light: { primary: "var(--link)", link: "#2563eb" } });
  });

  test("refuses a name that names nothing", async () => {
    const { code, err } = await theme("unset", "sidebar");
    expect(code).toBe(2);
    expect(err).toContain('"sidebar" names nothing');
  });
});

describe("reset", () => {
  test("removes the file, whatever it holds", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), "not json");
    expect(await theme("reset")).toEqual({
      code: 0,
      out: `Removed ${FILE()}: every token is back to its default.\n`,
      err: "",
    });
    expect(await theme("reset")).toEqual({
      code: 0,
      out: `No ${FILE()}: every token is at its default already.\n`,
      err: "",
    });
  });

  test("takes no values", async () => {
    const { code, err } = await theme("reset", "light.primary");
    expect(code).toBe(2);
    expect(err).toContain("laplace-theme: error: reset takes no values");
  });
});
