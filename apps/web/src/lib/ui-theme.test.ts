import { afterEach, describe, expect, test, vi } from "vitest";
import type { UiState, UiTheme } from "./api";
import { followUi, storedUiTheme, themeRules } from "./ui-theme";

afterEach(() => {
  vi.restoreAllMocks();
});

const THEME: UiTheme = {
  light: { sidebar: "oklch(0.96 0.02 75)", primary: "#c2410c" },
  dark: { sidebar: "oklch(0.24 0.02 60)" },
  radius: "0.75rem",
};

describe("themeRules", () => {
  test("puts each theme's colors on its own rule, and the radius on both", () => {
    expect(themeRules(THEME)).toEqual([
      {
        selector: ":root:not(.dark)",
        properties: [
          ["--sidebar", "oklch(0.96 0.02 75)"],
          ["--primary", "#c2410c"],
          ["--radius", "0.75rem"],
        ],
      },
      {
        selector: ":root.dark",
        properties: [
          ["--sidebar", "oklch(0.24 0.02 60)"],
          ["--radius", "0.75rem"],
        ],
      },
    ]);
  });

  test("leaves index.css's radius alone when the theme sets none", () => {
    const rules = themeRules({ light: {}, dark: { ring: "red" }, radius: null });
    expect(rules.map((rule) => rule.properties)).toEqual([[], [["--ring", "red"]]]);
  });
});

describe("storedUiTheme", () => {
  const storage = (value: string | null) => ({ getItem: () => value });

  test("reads the theme a page kept", () => {
    expect(storedUiTheme(storage(JSON.stringify(THEME)))).toEqual(THEME);
  });

  test.each([
    null,
    "not json",
    "null",
    "[]",
    JSON.stringify({ light: {}, dark: [] }),
    JSON.stringify({ light: { sidebar: 3 }, dark: {}, radius: null }),
    JSON.stringify({ light: {}, dark: {}, radius: 12 }),
  ])("takes %s for none", (value) => {
    expect(storedUiTheme(storage(value))).toBeNull();
  });
});

describe("followUi", () => {
  const lines = (states: readonly UiState[]) =>
    new Response(states.map((state) => `${JSON.stringify(state)}\n`).join(""), {
      headers: { "content-type": "application/x-ndjson" },
    });

  test("hands on each state, follows again once a stream ends, and stops at a refusal", async () => {
    const first: UiState = { theme: null, themeProblem: null };
    const second: UiState = { theme: THEME, themeProblem: null };
    const third: UiState = { theme: THEME, themeProblem: 'light.sidebar: "x" is wrong' };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(lines([first, second]))
      .mockResolvedValueOnce(lines([third]))
      .mockResolvedValueOnce(
        Response.json({ error: { code: "unauthorized", message: "no" } }, { status: 401 }),
      );
    const seen: UiState[] = [];
    await followUi(new AbortController().signal, (state) => seen.push(state));
    expect(seen).toEqual([first, second, third]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/local/ui/live");
  });

  test("stops when its signal aborts", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(lines([{ theme: null, themeProblem: null }]));
    const controller = new AbortController();
    const seen: UiState[] = [];
    await followUi(controller.signal, (state) => {
      seen.push(state);
      controller.abort();
    });
    expect(seen).toHaveLength(1);
  });
});
