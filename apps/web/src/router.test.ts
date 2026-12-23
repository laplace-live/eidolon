import { QueryClient } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { expect, test, vi } from "vitest";
import type { SsrContext } from "wouter";
import * as appShell from "@/components/app-shell";
import { RouteError } from "@/components/route-error";
import { ApiError, type Status } from "@/lib/api";
import { statusQuery } from "@/lib/query";
import { markup, mountApp } from "@/test/app";
import { HEALTHY, withoutKeys } from "@/test/status";
import { AppRoutes, createSessionStore, SessionGate } from "./router";

const LINK_EXPIRED = new ApiError(401, "link-expired", "expired");
const NO_SESSION = new ApiError(401, "unauthorized", "no session");

/** A store whose server answers `status`, or fails with it, over a client of its own. */
function sessionStore(status: () => Status, exchanged: ApiError | null = null) {
  const client = new QueryClient();
  const store = createSessionStore({
    queryClient: client,
    exchanged: Promise.resolve(exchanged),
    fetchStatus: async () => status(),
  });
  return { client, store };
}

function fail(error: Error): never {
  throw error;
}

/** What the gate over that store shows at `path` once the session is checked. */
async function gate(path: string, node: ReactNode, ...args: Parameters<typeof sessionStore>) {
  const { client, store } = sessionStore(...args);
  await store.revalidate();
  const ssrContext: SsrContext = {};
  const html = markup(createElement(SessionGate, { store }, node), { client, path, ssrContext });
  return { html, redirectTo: ssrContext.redirectTo };
}

test("session store primes statusQuery on success and transitions loading -> ready", async () => {
  const { client, store } = sessionStore(() => HEALTHY);
  expect(store.getSnapshot()).toEqual({ kind: "loading" });
  expect(store.hasStarted()).toBe(false);

  await store.revalidate();
  expect(store.hasStarted()).toBe(true);
  expect(store.getSnapshot()).toEqual({ kind: "ready" });
  expect(client.getQueryData(statusQuery.queryKey)).toEqual(HEALTHY);
});

test("session store marks 401 expired only when the initial link-code exchange failed", async () => {
  const { store } = sessionStore(() => fail(NO_SESSION), LINK_EXPIRED);
  await store.revalidate();
  expect(store.getSnapshot()).toEqual({ kind: "locked", expired: true });

  // Signing out after a valid session never blames the initial boot link code.
  let signedIn = true;
  const { store: later } = sessionStore(
    () => (signedIn ? HEALTHY : fail(NO_SESSION)),
    LINK_EXPIRED,
  );
  await later.revalidate();
  expect(later.getSnapshot()).toEqual({ kind: "ready" });
  signedIn = false;
  await later.revalidate();
  expect(later.getSnapshot()).toEqual({ kind: "locked", expired: false });
});

test("SessionGate renders locked screen, errors, redirects to /setup when keys miss, and 404 RouteError", async () => {
  const app = createElement("p", null, "App");
  const locked = await gate("/", app, () => fail(NO_SESSION), LINK_EXPIRED);
  expect(locked.html).toContain("Open Eidolon from Your Terminal");
  expect(locked.html).toContain("That link has expired");

  const errored = await gate("/", app, () => fail(new Error("server down")));
  expect(errored.html).toContain("Something went wrong");
  expect(errored.html).toContain("server down");

  const keyless = () => withoutKeys("openrouter");
  expect(await gate("/", app, keyless)).toEqual({ html: "", redirectTo: "/setup" });
  expect(await gate("/setup", app, keyless)).toEqual({ html: "<p>App</p>", redirectTo: undefined });

  expect(markup(createElement(RouteError, { status: 404 }), { path: "/missing" })).toContain(
    "This page doesn&#x27;t exist.",
  );
});

test("AppRoutes wraps AppShell in RouteBoundary so shell failures render RouteError", async () => {
  vi.spyOn(appShell, "AppShell").mockImplementation(() => fail(new Error("shell boom")));
  const mounted = await mountApp(createElement(AppRoutes));
  try {
    expect(mounted.container.textContent).toContain("Something went wrong");
    expect(mounted.container.textContent).toContain("shell boom");
  } finally {
    await mounted.unmount();
  }
});
