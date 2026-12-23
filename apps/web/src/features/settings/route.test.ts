// The settings page's sections as it lists and opens them: Desktop only in a desktop app that offers
// its options, and Advanced opening on Developer Mode.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, expect, test } from "vitest";
import type { SsrContext } from "wouter";
import type { EidolonDesktop } from "@/lib/desktop";
import { statusQuery } from "@/lib/query";
import { markup } from "@/test/app";
import { MILKY } from "@/test/call";
import { desktopApp } from "@/test/desktop";
import { Component as Settings } from "./route";

const older = desktopApp();
const off = { state: "off" } as const;
const absent = { state: "absent", path: "/usr/local/bin/eidolon" } as const;
const current: EidolonDesktop = {
  ...older,
  loginItem: async () => off,
  setLoginItem: async () => off,
  terminalCommand: async () => absent,
  setTerminalCommand: async () => ({ command: absent }),
};
const withPermissions: EidolonDesktop = {
  ...current,
  permissions: async () => ({
    background: false,
    items: [{ id: "microphone", status: "granted" }],
  }),
  requestPermission: async (id) => ({ id, status: "granted", openedSettings: false }),
  openPermissionSettings: async () => true,
  testLocalNetwork: async ({ host, port }) => ({ ok: true, host, port, testedAt: 1 }),
};

afterEach(() => {
  globalThis.eidolonDesktop = undefined;
});

/** The page at `path`, in `app` or a browser. */
function render(path: string, app: EidolonDesktop | undefined) {
  globalThis.eidolonDesktop = app;
  const client = new QueryClient();
  // The page reads only the persona from the status.
  const status: readonly unknown[] = statusQuery.queryKey;
  client.setQueryData(status, { persona: MILKY });
  const ssrContext: SsrContext = {};
  const html = markup(createElement(Settings), { client, path, ssrContext });
  return { html, redirectTo: ssrContext.redirectTo };
}

/** The sections the nav links to, in order. */
const tabs = (page: string) => [...page.matchAll(/href="[^"]*\?tab=([a-z]+)"/g)].map((m) => m[1]);

test("the nav lists Desktop, before Advanced, only in a desktop app that offers its options", () => {
  const others = [
    "providers",
    "general",
    "memory",
    "downloads",
    "assistant",
    "skills",
    "mods",
    "subspace",
    "advanced",
  ];
  expect(tabs(render("/settings?tab=general", undefined).html)).toEqual(others);
  expect(tabs(render("/settings?tab=general", older).html)).toEqual(others);
  expect(tabs(render("/settings?tab=general", current).html)).toEqual([
    ...others.slice(0, -1),
    "desktop",
    "advanced",
  ]);
  expect(tabs(render("/settings?tab=general", withPermissions).html)).toEqual([
    ...others.slice(0, -1),
    "desktop",
    "permissions",
    "advanced",
  ]);
});

test("?tab=desktop opens the Desktop App card there, and leads elsewhere in a browser", () => {
  const desktop = render("/settings?tab=desktop", current);
  expect(desktop.redirectTo).toBeUndefined();
  expect(desktop.html).toContain("Desktop App");

  const browser = render("/settings?tab=desktop", undefined);
  expect(browser.html).toBe("");
  expect(browser.redirectTo).toBe("?tab=providers");

  const stale = render("/settings?tab=desktop", older);
  expect(stale.html).toBe("");
  expect(stale.redirectTo).toBe("?tab=providers");
});

test("?tab=advanced opens on Developer Mode's switch, off until this browser turns it on", () => {
  const { html } = render("/settings?tab=advanced", undefined);
  const control = /<button[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? "";
  expect(control).toContain('aria-label="Developer Mode"');
  expect(control).toContain('aria-checked="false"');
  expect(html.indexOf("Developer Mode")).toBeLessThan(
    html.indexOf("Everything the other sections"),
  );
});

test("?tab=permissions opens the Permissions card when supported, and leads elsewhere otherwise", () => {
  const perms = render("/settings?tab=permissions", withPermissions);
  expect(perms.redirectTo).toBeUndefined();
  expect(perms.html).toContain("System permissions for LAPLACE Eidolon on this computer");

  const browser = render("/settings?tab=permissions", undefined);
  expect(browser.html).toBe("");
  expect(browser.redirectTo).toBe("?tab=providers");

  const stale = render("/settings?tab=permissions", current);
  expect(stale.html).toBe("");
  expect(stale.redirectTo).toBe("?tab=providers");
});
