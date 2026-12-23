// What every page of the app has around it, for the tests that render one: English strings, a query
// cache the test seeds, tooltips and a router.
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type FunctionComponent, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Router, type RouterOptions, type SsrContext } from "wouter";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type BrowserHistoryController, createBrowserHistory } from "@/lib/navigation";
import { type MountedRoot, mountFakeDom } from "./fake-dom";

const i18n = setupI18n({ locale: "en", messages: { en: {} } });

function framed(node: ReactNode, client: QueryClient, router: RouterOptions): ReactNode {
  return createElement(
    I18nProvider,
    { i18n },
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        TooltipProvider,
        null,
        createElement(Router as FunctionComponent<RouterOptions>, router, node),
      ),
    ),
  );
}

/** The markup a server would send: no effect runs, and a dialog or menu shows nothing. */
export function markup(
  node: ReactNode,
  {
    client = new QueryClient(),
    path = "/",
    ssrContext,
  }: {
    readonly client?: QueryClient;
    readonly path?: string;
    readonly ssrContext?: SsrContext;
  } = {},
): string {
  return renderToStaticMarkup(framed(node, client, { ssrPath: path, ssrContext }));
}

/** What `html` says, a space where each tag was. */
export const textOf = (html: string): string =>
  html
    .split(/<[^>]*>/)
    .join(" ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

/** The class names an opening tag gives. */
export const classesOf = (tag: string): string[] =>
  tag.match(/ class="([^"]*)"/)?.[1]?.split(" ") ?? [];

export interface MountedApp extends MountedRoot {
  readonly client: QueryClient;
  readonly history: BrowserHistoryController;
}

/** The node mounted in fake-dom.ts, on a history of its own; call `unmount()` in `afterEach`. */
export async function mountApp(
  node: ReactNode,
  {
    client = new QueryClient(),
    history = createBrowserHistory(null),
  }: { readonly client?: QueryClient; readonly history?: BrowserHistoryController } = {},
): Promise<MountedApp> {
  const router = { hook: history.hook, searchHook: history.searchHook };
  const mounted = await mountFakeDom(framed(node, client, router));
  return {
    ...mounted,
    client,
    history,
    render: (next) => mounted.render(framed(next, client, router)),
    unmount: async () => {
      await mounted.unmount();
      history.dispose();
      client.clear();
    },
  };
}

export interface MountedHook<T> extends MountedApp {
  /** What the hook last returned. */
  readonly current: T;
}

/** A page that only calls `hook`. */
export async function mountHook<T>(
  hook: () => T,
  options?: Parameters<typeof mountApp>[1],
): Promise<MountedHook<T>> {
  let current!: T;
  function Page() {
    current = hook();
    return null;
  }
  const mounted = await mountApp(createElement(Page), options);
  return {
    ...mounted,
    get current() {
      return current;
    },
  };
}
