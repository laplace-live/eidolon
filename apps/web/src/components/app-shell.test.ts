// A page has no row the window drags by: the desktop app's strip at the window's top stands in for
// the title bar, and an error in the frame gets no strip of its own. Setup, outside the
// frame, scrolls below its own header, so no scrollbar runs under Windows' caption buttons, which
// take a press over them.
import { createElement, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as callProvider from "@/features/call/call-provider";
import * as voiceAutoPlay from "@/features/chats/voice-auto-play";
import { Component as Setup } from "@/features/setup/route";
import { classesOf, type MountedApp, markup, mountApp } from "@/test/app";
import { inCall } from "@/test/call";
import { AppShell, PageLayout } from "./app-shell";
import * as appSidebar from "./app-sidebar";
import { RouteError } from "./route-error";
import { SidebarProvider } from "./ui/sidebar";

let mounted: MountedApp | null = null;

beforeEach(() => {
  // The call's engine and the sidebar's queries aren't what the frame shows.
  vi.spyOn(callProvider, "CallProvider").mockImplementation(({ children }) => inCall(children));
  vi.spyOn(voiceAutoPlay, "VoiceAutoPlay").mockReturnValue(null);
  vi.spyOn(appSidebar, "AppSidebar").mockReturnValue(createElement("nav"));
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Where the opening tag of the first element with `className` starts, and its classes. */
function element(html: string, className: string): { at: number; classes: string[] } {
  const tags = [...html.matchAll(/<\w+[^>]*>/g)];
  const found = tags.find((tag) => classesOf(tag[0]).includes(className));
  return { at: found?.index ?? -1, classes: found ? classesOf(found[0]) : [] };
}

test("a page has no row the window drags by, and sits in the box the skip link focuses", () => {
  const page = createElement(PageLayout, null, createElement("p", null, "Settings"));
  const html = markup(createElement(SidebarProvider, null, page));
  expect(html).not.toContain("data-window-drag");
  const box = html.indexOf('<div id="content" tabindex="-1"');
  expect(box).toBeGreaterThan(0);
  expect(html.indexOf("<p>Settings</p>")).toBeGreaterThan(box);
});

test("setup scrolls below its header, in a window-high frame", () => {
  // React puts the logo's preload ahead of the page.
  const html = markup(createElement(Setup), { path: "/setup" }).replace(/^(<link [^>]*>)*/, "");
  expect(element(html, "shell:h-svh").at).toBe(0);
  const box = element(html, "shell:overflow-y-auto");
  expect(box.classes).toEqual(expect.arrayContaining(["shell:min-h-0", "flex-1"]));
  expect(html).toContain("data-window-drag");
  expect(html.lastIndexOf("data-window-drag")).toBeLessThan(box.at);
  expect(html.indexOf("<main")).toBeGreaterThan(box.at);
});

test("an error in the frame gets no drag strip below the title strip, and one outside it does", async () => {
  const Boom = () => {
    throw new Error("boom");
  };
  mounted = await mountApp(createElement(AppShell, null, createElement(Boom)));
  const inside = mounted.container.innerHTML;
  expect(inside).toContain("Something went wrong");
  expect(inside).toContain("mac:md:pt-[calc(var(--strip)+1.5rem)]");
  const rows = [...inside.matchAll(/<[^>]*data-window-drag[^>]*>/g)].map((row) => row[0]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain("data-title-strip");

  const outside = markup(createElement(RouteError, { error: new Error("boom") }));
  expect(outside).toContain("data-window-drag");
  expect(outside).not.toContain("mac:md:pt-[calc(var(--strip)+1.5rem)]");
});

test("the sidebar is resized by a separator, and macOS' strip over it lets presses through", () => {
  const html = markup(createElement(AppShell));
  const handle = html.match(/<div [^>]*data-slot="resizable-handle"[^>]*>/)?.[0] ?? "";
  expect(handle).toContain('role="separator"');
  expect(handle).toContain('aria-label="Resize Sidebar"');
  const strip = html.match(/<div [^>]*data-title-strip[^>]*>/)?.[0] ?? "";
  expect(classesOf(strip)).toEqual(
    expect.arrayContaining(["mac:md:pointer-events-none", "mac:md:*:pointer-events-auto"]),
  );
});

test("crossing the mobile breakpoint keeps the active route subtree mounted", async () => {
  let mounts = 0;
  const Child = () => {
    useState(() => mounts++);
    return createElement("p", null, "Draft alive");
  };
  const shell = () => createElement(AppShell, null, createElement(Child));
  mounted = await mountApp(shell());
  const media = vi.spyOn(globalThis, "matchMedia");
  for (const matches of [false, true, false]) {
    const query = { matches, addEventListener() {}, removeEventListener() {} };
    media.mockReturnValue(query as unknown as MediaQueryList);
    await mounted.render(shell());
    expect(mounts).toBe(1);
    expect(mounted.container.innerHTML.includes('id="sidebar-panel"')).toBe(!matches);
    expect(mounted.container.innerHTML).toContain("Draft alive");
  }
});

test("mounting restores a saved custom sidebar width and collapsed state onto the resizable panel", async () => {
  /** The sidebar in the 1024px wide fake viewport, over what this browser saved. */
  const sidebar = async (saved: Readonly<Record<string, string>>) => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved[key] ?? null,
      setItem() {},
      removeItem() {},
    });
    mounted = await mountApp(createElement(AppShell));
    const html = mounted.container.innerHTML;
    await mounted.unmount();
    const panel = html.match(/<div [^>]*id="sidebar-panel"[^>]*>/)?.[0] ?? "";
    return {
      share: Number(panel.match(/flex-grow:\s*([\d.]+)/)?.[1]),
      width: html.match(/--sidebar-current-width: ([^;"]*)/)?.[1],
    };
  };
  const width = { "eidolon.sidebar.width": "320" };
  const share = (px: number) => expect.closeTo(px / 1024, 2);
  expect(await sidebar({})).toEqual({ share: share(256), width: "16rem" });
  expect(await sidebar(width)).toEqual({ share: share(320), width: "320px" });
  const collapsed = { ...width, "eidolon.sidebar.collapsed": "1" };
  expect(await sidebar(collapsed)).toEqual({ share: share(48), width: "3rem" });
});
