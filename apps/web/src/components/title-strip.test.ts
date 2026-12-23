// The desktop app's strip, the row its window drags by: Back and Forward go only where the Navigation
// API's entries do, never to the loading page before the app's first.
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { markup } from "@/test/app";
import { TitleStrip, traverse } from "./title-strip";
import { SidebarProvider } from "./ui/sidebar";

afterEach(() => {
  vi.unstubAllGlobals();
});

const render = () => markup(createElement(SidebarProvider, null, createElement(TitleStrip)));

/** Whether the button named `label` is disabled. */
function disabled(strip: string, label: string): boolean {
  const tag = [...strip.matchAll(/<button[^>]*>/g)]
    .map((match) => match[0])
    .find((tag) => tag.includes(`aria-label="${label}"`));
  if (tag === undefined) throw new Error(`no button named ${label}`);
  return / disabled=""/.test(tag);
}

function entries(canGoBack: boolean, canGoForward: boolean) {
  return {
    canGoBack,
    canGoForward,
    back: vi.fn(() => ({
      committed: Promise.reject(new Error("aborted")),
      finished: Promise.reject(new Error("aborted")),
    })),
    forward: vi.fn(() => ({ committed: Promise.resolve(), finished: Promise.resolve() })),
  };
}

test("the strip drags the window, Back, Forward and the sidebar's toggle in it", () => {
  vi.stubGlobal("navigation", entries(false, false));
  const strip = render();
  expect(strip.match(/<div [^>]*data-title-strip[^>]*>/)?.[0]).toContain("data-window-drag");
  expect([...strip.matchAll(/<button/g)]).toHaveLength(3);
  expect(strip).toContain("Toggle Sidebar");
});

test("Back and Forward follow the Navigation API's entries", () => {
  vi.stubGlobal("navigation", entries(true, false));
  const strip = render();
  expect(disabled(strip, "Go Back")).toBe(false);
  expect(disabled(strip, "Go Forward")).toBe(true);
});

test("without the Navigation API, neither goes anywhere", () => {
  vi.stubGlobal("navigation", undefined);
  const strip = render();
  expect(disabled(strip, "Go Back")).toBe(true);
  expect(disabled(strip, "Go Forward")).toBe(true);
});

test("a step goes through the Navigation API, and one that doesn't happen rejects nothing unhandled", async () => {
  const navigation = entries(true, true);
  const history = vi.fn();
  vi.stubGlobal("navigation", navigation);
  vi.stubGlobal("history", { back: history, forward: history, go: history });
  traverse("back");
  traverse("forward");
  expect(navigation.back).toHaveBeenCalledOnce();
  expect(navigation.forward).toHaveBeenCalledOnce();
  expect(history).not.toHaveBeenCalled();
  // An unhandled rejection would fail the run once the microtasks settle.
  await new Promise((done) => setTimeout(done, 0));
});
