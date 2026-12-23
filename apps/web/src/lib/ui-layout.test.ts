import {
  arrangedSidebar,
  type LayoutFile,
  UI_PAGES,
  type UI_SIDEBAR,
  UI_STARTS,
} from "@eidolon/config/ui-layout";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Status, UiLayout, UiPage } from "./api";
import {
  arrangeSidebar,
  confirmUiLayout,
  homePath,
  initUiLayout,
  setUiLayout,
  sidebarShows,
  startPath,
  storedUiLayout,
  subscribeUiLayout,
  uiLayoutState,
} from "./ui-layout";

const LAYOUT: UiLayout = {
  start: "chats",
  sidebar: { order: ["call", "tasks"], hidden: ["new-chat", "jobs", "usage"] },
};

const STATUS = {
  persona: { id: "milky-green" },
  assistant: { enabled: true },
} as Pick<Status, "persona" | "assistant">;

const PAGES = UI_PAGES.map((page) => ({ id: page.name }));

afterEach(() => {
  vi.unstubAllGlobals();
  setUiLayout(null);
});

test("the sidebar has the pages the app lists now, arranged as `eidolon layout` shows them", () => {
  const shown = (pages: typeof PAGES, layout: UiLayout | null) =>
    arrangeSidebar(pages, layout).map((page) => page.id);
  expect(arrangeSidebar(PAGES, null)).toEqual(PAGES);
  const layouts: readonly LayoutFile[] = [
    LAYOUT,
    { start: null, sidebar: { order: ["usage", "home"], hidden: [] } },
    { start: null, sidebar: { order: [], hidden: ["home", "chats"] } },
    { start: null, sidebar: { order: ["jobs"], hidden: ["jobs", "studio"] } },
  ];
  for (const layout of layouts) {
    const listed = arrangedSidebar(layout)
      .filter((place) => !place.hidden && UI_PAGES.some((page) => page.name === place.name))
      .map((place) => place.name);
    expect(shown(PAGES, layout)).toEqual(listed);
  }
  // Tasks, with her assistant off.
  const pages = PAGES.filter((page) => page.id !== "tasks");
  expect(shown(pages, LAYOUT)).toEqual(["call", "home", "studio"]);
});

test("New Chat and the chats show unless the layout leaves them out", () => {
  expect(sidebarShows(null, "new-chat")).toBe(true);
  expect(sidebarShows(LAYOUT, "new-chat")).toBe(false);
  expect(sidebarShows(LAYOUT, "chats")).toBe(true);
});

describe("startPath", () => {
  const at = (start: UiLayout["start"], status = STATUS) =>
    startPath({ start, sidebar: { order: [], hidden: [] } }, status);

  test("leads to every page layout.json can open the app on, and to Home by default", () => {
    expect(UI_STARTS.map((start) => at(start))).toEqual([
      "/",
      "/call",
      "/chats",
      "/personas/milky-green",
      "/tasks",
      "/jobs",
      "/usage",
      "/settings",
    ]);
    expect(at(null)).toBe("/");
    expect(startPath(null, STATUS)).toBe("/");
  });

  test("opens on Home while the page named can't show", () => {
    const off = { ...STATUS, assistant: { enabled: false } } as typeof STATUS;
    expect(at("tasks", off)).toBe("/");
    expect(startPath({ ...LAYOUT, start: "studio" }, undefined)).toBe("/");
  });

  test("moves the sidebar's Home to /home while / opens another page", () => {
    expect(homePath(null, STATUS)).toBe("/");
    expect(homePath(LAYOUT, STATUS)).toBe("/home");
    const off = { ...STATUS, assistant: { enabled: false } } as typeof STATUS;
    expect(homePath({ ...LAYOUT, start: "tasks" }, off)).toBe("/");
  });
});

describe("storedUiLayout", () => {
  const storage = (value: unknown) => ({ getItem: () => JSON.stringify(value) });

  test("reads the layout a page kept", () => {
    expect(storedUiLayout(storage(LAYOUT))).toEqual(LAYOUT);
    expect(storedUiLayout({ getItem: () => null })).toBeNull();
  });

  test("forgets what isn't a layout", () => {
    const { sidebar } = LAYOUT;
    for (const value of [
      "chats",
      { sidebar, start: "constructor" },
      { start: null },
      { start: null, sidebar: { order: "call", hidden: [] } },
      { start: null, sidebar: { order: [1], hidden: [] } },
    ]) {
      expect([value, storedUiLayout(storage(value))]).toEqual([value, null]);
    }
    expect(storedUiLayout({ getItem: () => "{" })).toBeNull();
  });
});

describe("the store", () => {
  test("starts from what the last page kept, not yet the server's word", () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(LAYOUT) });
    initUiLayout();
    expect(uiLayoutState()).toEqual({ layout: LAYOUT, confirmed: false });
    const listener = vi.fn();
    const unsubscribe = subscribeUiLayout(listener);
    confirmUiLayout();
    expect(uiLayoutState()).toEqual({ layout: LAYOUT, confirmed: true });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  test("tells its listeners when the layout changes, and only then", () => {
    setUiLayout(LAYOUT);
    const listener = vi.fn();
    const unsubscribe = subscribeUiLayout(listener);
    setUiLayout(JSON.parse(JSON.stringify(LAYOUT)) as UiLayout);
    expect(listener).not.toHaveBeenCalled();
    setUiLayout(null);
    expect(uiLayoutState()).toEqual({ layout: null, confirmed: true });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setUiLayout(LAYOUT);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

test("the API's names are @eidolon/config's, both ways", () => {
  type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
  type Hideable = Exclude<(typeof UI_SIDEBAR)[number]["name"], "settings">;
  const pages: Same<UiPage, (typeof UI_PAGES)[number]["name"]> = true;
  const starts: Same<NonNullable<UiLayout["start"]>, (typeof UI_STARTS)[number]> = true;
  const hidden: Same<UiLayout["sidebar"]["hidden"][number], Hideable> = true;
  expect([pages, starts, hidden]).toEqual([true, true, true]);
});
