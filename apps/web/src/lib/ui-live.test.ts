import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UiState } from "./api";
import { followUi } from "./ui-live";

const NOTHING: UiState = {
  theme: null,
  themeProblem: null,
  layout: null,
  layoutProblem: null,
  mods: [],
  modsProblem: null,
};
const lines = (...states: readonly UiState[]) =>
  new Response(states.map((state) => `${JSON.stringify(state)}\n`).join(""));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("hands on each state, follows again once a stream ends, and stops at a refusal", async () => {
  const theme = { light: { primary: "#c2410c" }, dark: {}, radius: null };
  const [first, second, third] = [
    NOTHING,
    { ...NOTHING, theme },
    { ...NOTHING, theme, layoutProblem: 'start: "x" is not a page' },
  ] as const;
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(lines(first, second))
    .mockResolvedValueOnce(lines(third))
    .mockResolvedValueOnce(
      Response.json({ error: { code: "unauthorized", message: "no" } }, { status: 401 }),
    );
  const seen: UiState[] = [];
  let ended = false;
  void followUi(new AbortController().signal, (state) => seen.push(state)).then(() => {
    ended = true;
  });
  while (!ended) await vi.advanceTimersToNextTimerAsync();
  expect(seen).toEqual([first, second, third]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/local/ui/live");
});

test("stops when its signal aborts, without waiting out a retry first", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => lines(NOTHING));
  const controller = new AbortController();
  const seen: UiState[] = [];
  await followUi(controller.signal, (state) => {
    seen.push(state);
    controller.abort();
  });
  expect(seen).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});
