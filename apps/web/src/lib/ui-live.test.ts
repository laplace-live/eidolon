import { afterEach, describe, expect, test, vi } from "vitest";
import type { UiState, UiTheme } from "./api";
import { followUi } from "./ui-live";

afterEach(() => {
  vi.restoreAllMocks();
});

const THEME: UiTheme = { light: { primary: "#c2410c" }, dark: {}, radius: null };
const NOTHING: UiState = {
  theme: null,
  themeProblem: null,
  layout: null,
  layoutProblem: null,
  mods: [],
  modsProblem: null,
};

describe("followUi", () => {
  const lines = (states: readonly UiState[]) =>
    new Response(states.map((state) => `${JSON.stringify(state)}\n`).join(""), {
      headers: { "content-type": "application/x-ndjson" },
    });

  test("hands on each state, follows again once a stream ends, and stops at a refusal", async () => {
    const first = NOTHING;
    const second: UiState = { ...NOTHING, theme: THEME };
    const third: UiState = { ...second, layoutProblem: 'start: "x" is not a page' };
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

  test("stops when its signal aborts, without waiting out a retry first", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(lines([NOTHING]));
    const timers = vi.spyOn(globalThis, "setTimeout");
    const controller = new AbortController();
    const seen: UiState[] = [];
    await followUi(controller.signal, (state) => {
      seen.push(state);
      controller.abort();
    });
    expect(seen).toHaveLength(1);
    // The stream ends quietly on an abort: no retry is waited for after it.
    expect(timers.mock.calls.filter(([, ms]) => ms === 500)).toEqual([]);
  });
});
