// A page has no row the window drags by: the desktop app's strip at the window's top stands in for
// the title bar, and an error in the frame gets no strip of its own. Setup, outside the
// frame, scrolls below its own header, so no scrollbar runs under Windows' caption buttons, which
// take a press over them. Rendered to markup, with the macros stubbed.
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type FunctionComponent, type ReactNode, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Route, Router, type RouterOptions, Switch } from "wouter";
import { createBrowserHistory } from "@/lib/navigation";
import { mountFakeDom } from "@/test/fake-dom";
import { linguiMacro, linguiReactMacro } from "@/test/lingui-macro";

let mobileViewport = false;
vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@lingui/react/macro", linguiReactMacro);
// Their stores have no server snapshot, and neither a phone's sheet nor the theme is checked here.
vi.doMock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobileViewport }));
vi.doMock("@/components/preferences", () => ({
  LanguageSwitch: () => null,
  ThemeMenu: () => null,
}));
// The call's engine and the sidebar's queries aren't what the frame's error checks.
vi.doMock("@/features/call/call-provider", () => ({
  CallProvider: ({ children }: { readonly children: ReactNode }) => children,
}));
vi.doMock("@/features/call/call-bar", () => ({ CallBar: () => null }));
vi.doMock("@/features/chats/voice-auto-play", () => ({ VoiceAutoPlay: () => null }));
vi.doMock("@/components/app-sidebar", () => ({ AppSidebar: () => null }));
const { AppShell, PageLayout } = await import("./app-shell");
const { SidebarProvider } = await import("./ui/sidebar");
const { TooltipProvider } = await import("./ui/tooltip");
const { Component: Setup } = await import("@/features/setup/route");
const { RouteError } = await import("./route-error");

function render(path: string, node: ReactNode): string {
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(Router as FunctionComponent<RouterOptions>, { ssrPath: path }, node),
      ),
    ),
  );
}

const classesOf = (tag: string): string[] => tag.match(/ class="([^"]*)"/)?.[1]?.split(" ") ?? [];

/** Where the opening tag of the first element with `className` starts, and its classes. */
function element(markup: string, className: string): { at: number; classes: string[] } {
  const tags = [...markup.matchAll(/<\w+[^>]*>/g)];
  const found = tags.find((tag) => classesOf(tag[0]).includes(className));
  return { at: found?.index ?? -1, classes: found ? classesOf(found[0]) : [] };
}

test("a page has no row the window drags by, and sits in the box the skip link focuses", () => {
  const markup = render(
    "/settings",
    createElement(
      SidebarProvider,
      null,
      createElement(
        Switch,
        null,
        createElement(
          Route,
          { path: "/settings" },
          createElement(PageLayout, null, createElement("p", null, "Settings")),
        ),
      ),
    ),
  );
  expect(markup).not.toContain("data-window-drag");
  const box = markup.indexOf('<div id="content" tabindex="-1"');
  expect(box).toBeGreaterThan(0);
  expect(markup.indexOf("<p>Settings</p>")).toBeGreaterThan(box);
});

test("setup scrolls below its header, in a window-high frame", () => {
  // React puts the logo's preload ahead of the page.
  const markup = render("/setup", createElement(Setup)).replace(/^(<link [^>]*>)*/, "");
  expect(element(markup, "shell:h-svh").at).toBe(0);
  const box = element(markup, "shell:overflow-y-auto");
  expect(box.classes).toEqual(expect.arrayContaining(["shell:min-h-0", "flex-1"]));
  expect(markup).toContain("data-window-drag");
  expect(markup.lastIndexOf("data-window-drag")).toBeLessThan(box.at);
  expect(markup.indexOf("<main")).toBeGreaterThan(box.at);
});

test("an error in the frame gets no drag strip below the title strip, and one outside it does", async () => {
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  const history = createBrowserHistory(null);
  const Boom = () => {
    throw new Error("boom");
  };
  const mounted = await mountFakeDom(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          TooltipProvider,
          null,
          createElement(
            Router as FunctionComponent<RouterOptions>,
            { hook: history.hook, searchHook: history.searchHook },
            createElement(AppShell, null, createElement(Boom)),
          ),
        ),
      ),
    ),
  );
  try {
    const inside = mounted.container.innerHTML;
    expect(inside).toContain("Something went wrong");
    expect(inside).toContain("mac:md:pt-[calc(var(--strip)+1.5rem)]");
    const rows = [...inside.matchAll(/<[^>]*data-window-drag[^>]*>/g)].map((row) => row[0]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("data-title-strip");
  } finally {
    history.dispose();
    await mounted.unmount();
  }

  const outside = renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          TooltipProvider,
          null,
          createElement(
            Router as FunctionComponent<RouterOptions>,
            { ssrPath: "/outside" },
            createElement(RouteError, { error: new Error("boom") }),
          ),
        ),
      ),
    ),
  );
  expect(outside).toContain("data-window-drag");
  expect(outside).not.toContain("mac:md:pt-[calc(var(--strip)+1.5rem)]");
});

test("the frame renders a resizable sidebar panel group with a separator instead of a toggle rail", () => {
  const expanded = render("/", createElement(TooltipProvider, null, createElement(AppShell)));
  const strip = expanded.match(/<div [^>]*data-title-strip[^>]*>/)?.[0] ?? "";
  expect(classesOf(strip)).toEqual(
    expect.arrayContaining(["mac:md:pointer-events-none", "mac:md:*:pointer-events-auto"]),
  );
  expect(expanded).toContain("--sidebar-current-width:16rem");
  expect(expanded).toContain('data-slot="resizable-panel-group"');
  expect(expanded).toContain('id="sidebar-panel"');
  expect(expanded).toContain("flex-basis:16rem");
  const handle = expanded.match(/<div [^>]*data-slot="resizable-handle"[^>]*>/)?.[0] ?? "";
  expect(handle).toContain('role="separator"');
  expect(handle).toContain('aria-label="Resize Sidebar"');
  expect(expanded).not.toContain('data-slot="sidebar-rail"');
  const main = expanded.match(/<main [^>]*id="main"[^>]*>/)?.[0] ?? "";
  expect(classesOf(main)).toEqual(
    expect.arrayContaining([
      "shell:mt-(--strip)",
      "shell:md:mt-0",
      "mac:md:rounded-none",
      "mac:md:border-0",
    ]),
  );

  const store = new Map<string, string>([
    ["eidolon.sidebar.collapsed", "1"],
    ["eidolon.sidebar.width", "320"],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  try {
    const collapsed = render("/", createElement(TooltipProvider, null, createElement(AppShell)));
    expect(collapsed).toContain("--sidebar-current-width:3rem");

    store.delete("eidolon.sidebar.collapsed");
    const widened = render("/", createElement(TooltipProvider, null, createElement(AppShell)));
    expect(widened).toContain("--sidebar-current-width:320px");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("crossing the mobile breakpoint keeps the active route subtree mounted", async () => {
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  const history = createBrowserHistory(null);
  let mounts = 0;
  let rerenderShell: (() => void) | null = null;
  const Child = () => {
    useState(() => {
      mounts++;
      return 0;
    });
    return createElement("p", null, "Draft alive");
  };
  const Probe = () => {
    const [, setTick] = useState(0);
    rerenderShell = () => setTick((n) => n + 1);
    return createElement(AppShell, null, createElement(Child));
  };
  mobileViewport = false;
  const mounted = await mountFakeDom(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          TooltipProvider,
          null,
          createElement(
            Router as FunctionComponent<RouterOptions>,
            { hook: history.hook, searchHook: history.searchHook },
            createElement(Probe),
          ),
        ),
      ),
    ),
  );
  try {
    expect(mounts).toBe(1);
    expect(mounted.container.innerHTML).toContain('id="sidebar-panel"');
    mobileViewport = true;
    await mounted.act(() => rerenderShell?.());
    expect(mounts).toBe(1);
    expect(mounted.container.innerHTML).not.toContain('id="sidebar-panel"');
    expect(mounted.container.innerHTML).toContain("Draft alive");
    mobileViewport = false;
    await mounted.act(() => rerenderShell?.());
    expect(mounts).toBe(1);
    expect(mounted.container.innerHTML).toContain('id="sidebar-panel"');
  } finally {
    mobileViewport = false;
    history.dispose();
    await mounted.unmount();
  }
});

test("mounting restores a saved custom sidebar width and collapsed state onto the resizable panel", async () => {
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  const store = new Map<string, string>([["eidolon.sidebar.width", "320"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  const mountShell = async () => {
    const history = createBrowserHistory(null);
    const mounted = await mountFakeDom(
      createElement(
        I18nProvider,
        { i18n },
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(
            TooltipProvider,
            null,
            createElement(
              Router as FunctionComponent<RouterOptions>,
              { hook: history.hook, searchHook: history.searchHook },
              createElement(AppShell),
            ),
          ),
        ),
      ),
    );
    return {
      html: () => mounted.container.innerHTML,
      dispose: async () => {
        history.dispose();
        await mounted.unmount();
      },
    };
  };
  const flexGrowOf = (html: string): number => {
    const panelTag = html.match(/<div [^>]*id="sidebar-panel"[^>]*>/)?.[0] ?? "";
    return Number(panelTag.match(/flex-grow:\s*([\d.]+)/)?.[1] ?? Number.NaN);
  };
  try {
    // 320px inside the 1024px fake viewport ≈ 31.25% (vs 25% for the 256px default).
    const widened = await mountShell();
    try {
      expect(flexGrowOf(widened.html())).toBeCloseTo(320 / 1024, 2);
      expect(widened.html()).toContain("--sidebar-current-width: 320px");
    } finally {
      await widened.dispose();
    }

    // Collapsed on reload: 3rem = 48px inside 1024px ≈ 4.69%.
    store.set("eidolon.sidebar.collapsed", "1");
    const collapsed = await mountShell();
    try {
      expect(flexGrowOf(collapsed.html())).toBeCloseTo(48 / 1024, 2);
      expect(collapsed.html()).toContain("--sidebar-current-width: 3rem");
    } finally {
      await collapsed.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
