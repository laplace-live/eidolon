// Settings' Permissions section: what each status badge, note, button, and card shows on macOS,
// Windows, and background/unpackaged copies.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { subspaceQuery } from "@/features/subspace/queries";
import type { EidolonDesktop, PermissionItem, PermissionsState } from "@/lib/desktop";
import { markup, mountApp, textOf } from "@/test/app";
import { desktopApp } from "@/test/desktop";
import { PermissionsSection, permissionsQuery } from "./permissions-card";
import {
  LOCAL_NETWORK_STORAGE_KEY,
  loadVerifiedLocalNetwork,
  requestResultNotice,
} from "./permissions-notes";
import { offersPermissions } from "./sections";

const refuse = () => Promise.reject(new Error("card reads seeded state"));

/** The desktop app on `platform`, and a cache with the permissions it would answer. */
function app(platform: string, state: PermissionsState, extra: Partial<EidolonDesktop> = {}) {
  const bridge = desktopApp({
    platform,
    permissions: refuse,
    requestPermission: refuse,
    openPermissionSettings: refuse,
    testLocalNetwork: refuse,
    ...extra,
  });
  vi.stubGlobal("eidolonDesktop", bridge);
  if (!offersPermissions(bridge)) throw new Error("expected permissions bridge");
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
  });
  client.setQueryData(permissionsQuery(bridge).queryKey, state);
  return client;
}

/** The section over `items`: all it says, and each permission's row by id. */
function render(platform: string, items: readonly PermissionItem[], background = false) {
  const client = app(platform, { background, items });
  const html = markup(createElement(PermissionsSection), { client });
  const [, ...parts] = html.split('data-permission="');
  const rows = Object.fromEntries(parts.map((part) => [part.split('"', 1)[0], part]));
  return { said: textOf(html), rows };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a request's notice says how it went, with a way to the settings where no answer came", () => {
  expect(
    requestResultNotice(
      { id: "local-network", status: "unknown", openedSettings: false },
      "darwin",
    ),
  ).toMatchObject({ kind: "info", showSettingsButton: true });
  expect(
    requestResultNotice({ id: "microphone", status: "granted", openedSettings: false }, "darwin"),
  ).toMatchObject({ kind: "success" });
});

test("a saved test of the local network counts only with a time a date can hold", () => {
  const saved = (testedAt: number) => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === LOCAL_NETWORK_STORAGE_KEY
          ? JSON.stringify({ host: "10.0.1.5", port: 63427, testedAt })
          : null,
    });
    return loadVerifiedLocalNetwork();
  };
  expect(saved(1e20)).toBeNull();
  expect(saved(-1)).toBeNull();
  expect(saved(1_795_000_000_000)).toEqual({
    host: "10.0.1.5",
    port: 63427,
    testedAt: 1_795_000_000_000,
  });
});

describe("PermissionsSection", () => {
  test("renders nothing in a browser or older desktop shell without permissions bridge", () => {
    expect(markup(createElement(PermissionsSection))).toBe("");
    vi.stubGlobal("eidolonDesktop", desktopApp());
    expect(markup(createElement(PermissionsSection))).toBe("");
  });

  test("splits macOS permissions into Permissions and Assistant Tools cards with Test Connection", () => {
    const { said, rows } = render("darwin", [
      { id: "microphone", status: "not-determined" },
      { id: "notifications", status: "granted" },
      { id: "local-network", status: "unknown" },
      { id: "screen", status: "denied" },
      { id: "accessibility", status: "unknown" },
    ]);
    expect(Object.keys(rows)).toEqual([
      "microphone",
      "notifications",
      "local-network",
      "screen",
      "accessibility",
    ]);
    expect(said).toContain("Permissions");
    expect(said).toContain("Assistant Tools");
    expect(said).toContain("Microphone Not Requested");
    expect(said).toContain("Notifications Granted");
    expect(said).toContain("Local Network Managed by macOS");
    expect(said).toContain("Test Connection");
    expect(said).toContain("No successful test saved.");
    expect(said).toContain("Screen Recording Denied");
    expect(said).toContain("Accessibility Check Manually");
    expect(rows.microphone).toContain(">Request<");
    expect(rows["local-network"]).toContain(">Request Access<");
    expect(rows.notifications).not.toContain(">Request<");
    // macOS asks once: from then on only System Settings turns it on.
    expect(rows.screen).toContain("macOS no longer prompts");
    expect(rows.screen).not.toContain(">Request<");
  });

  test("shows Windows permissions alone without Assistant Tools or Local Network", () => {
    const { said, rows } = render("win32", [
      { id: "microphone", status: "not-determined" },
      { id: "notifications", status: "unknown" },
    ]);
    expect(Object.keys(rows)).toEqual(["microphone", "notifications"]);
    expect(said).toContain("Permissions");
    expect(said).not.toContain("Assistant Tools");
    expect(said).toContain("Notifications Managed by Windows");
    expect(said).toContain("Open Settings");
    expect(said).not.toContain("Open System Settings");
    // An app there has no prompt to bring up.
    expect(rows.microphone).not.toContain(">Request<");
  });

  test("disables permission actions and says why in background mode", () => {
    const off = { status: "unavailable", unavailable: "background" } as const;
    const items = [
      { id: "microphone", ...off },
      { id: "notifications", ...off },
      { id: "local-network", ...off },
    ] as const;
    const { said, rows } = render("darwin", items, true);
    expect(said).toContain("Background mode leaves this computer as it is.");
    expect(rows.microphone).toContain('data-disabled="true"');
    expect(rows.microphone).toContain('disabled=""');
    expect(rows["local-network"]).toContain('disabled=""');
  });

  test("clears the local-network success status once host or port is edited", async () => {
    const target = { host: "10.0.1.5", port: 63427 };
    const testLocalNetwork = vi.fn(async () => ({
      ok: true as const,
      ...target,
      testedAt: 1_795_773_000_000,
    }));
    const items = [{ id: "local-network", status: "unknown" }] as const;
    const client = app("darwin", { background: false, items }, { testLocalNetwork });
    client.setQueryData(subspaceQuery.queryKey, {
      activeHostId: null,
      servers: [],
      relayAuth: { status: "signed-out" },
    } as never);
    const page = await mountApp(createElement(PermissionsSection), { client });
    try {
      await page.click("Test Connection");
      await page.type({ name: "host" }, target.host);
      await page.type({ name: "port" }, String(target.port));
      await page.submit();
      expect(testLocalNetwork).toHaveBeenCalledWith(target);
      const succeeded = "Connection succeeded over your local network.";
      expect(page.container.textContent).toContain(succeeded);

      await page.type({ name: "host" }, "10.0.1.6");
      expect(page.container.textContent).not.toContain(succeeded);
    } finally {
      await page.unmount();
    }
  });
});
