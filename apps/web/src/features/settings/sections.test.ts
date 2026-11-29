import { SETTINGS } from "@eidolon/config";
import { describe, expect, test } from "vitest";
import { cardSections, visibleRows } from "@/components/settings-form/controls";
import type { SettingRow } from "@/lib/api";
import type { EidolonDesktop } from "@/lib/desktop";
import {
  CARDS,
  NAMED,
  offersCompanion,
  offersPermissions,
  offersSystemOptions,
  resolveSection,
  SECTIONS,
  shownSections,
} from "./sections";

const rows: SettingRow[] = SETTINGS.map((setting) => ({
  ...setting,
  value: null,
  source: "default",
  envValue: null,
  envName: null,
  envOverride: false,
  productionOnly: setting.path.startsWith("mcp."),
  readOnly: false,
}));

const pathsOf = (sections: ReturnType<typeof cardSections>) =>
  sections.flatMap((section) => section.lines.flat().map((row) => row.path));

describe("the cards", () => {
  test("name each row once, and only app rows the local app shows", () => {
    expect(new Set(NAMED).size).toBe(NAMED.length);
    const shown = new Set(visibleRows(rows, "app").map((row) => row.path));
    expect(NAMED.filter((path) => !shown.has(path))).toEqual([]);
  });

  test("with Advanced, show every row the local app shows exactly once", () => {
    const cards = Object.values(CARDS).flatMap((section) =>
      section.map((card) => pathsOf(cardSections(rows, "app", card.paths))),
    );
    const advanced = pathsOf(cardSections(rows, "app", undefined, NAMED));
    const listed = [...cards.flat(), ...advanced];
    expect(listed.toSorted()).toEqual(
      visibleRows(rows, "app")
        .map((row) => row.path)
        .toSorted(),
    );
    expect(new Set(listed).size).toBe(listed.length);
    expect(advanced).toContain("providers.openrouter.appName");
    // Edited as an account's API base: a file's value applies, but no card shows it.
    expect(listed).not.toContain("providers.openrouter.apiBase");
  });

  test("Assistant Mode has a section of its own, with every assistant row and the task display last", () => {
    const [card, kinds, ...others] = CARDS.assistant;
    expect(others).toEqual([]);
    expect(card?.paths).toEqual([
      "assistant.enabled",
      ["assistant.provider", "assistant.model"],
      ["assistant.search.provider", "assistant.search.model"],
      "assistant.folders",
      "assistant.bash",
      "assistant.permissions",
      ["assistant.spendPauseUsd", "assistant.contextTokens"],
      "chats.display",
    ]);
    const rows = SETTINGS.filter(
      (setting) => setting.path.startsWith("assistant.") || setting.path === "chats.display",
    );
    expect(rows.map((setting) => setting.path).toSorted()).toEqual(
      [...(card?.paths ?? []), ...(kinds?.paths ?? [])].flat().toSorted(),
    );
  });

  test("Models by Kind follows the mode's card, each kind's account beside its model, and Advanced leaves them out", () => {
    const kinds = CARDS.assistant.find((card) => card.id === "kinds");
    expect(CARDS.assistant.map((card) => card.id)).toEqual(["assistant", "kinds"]);
    expect(kinds?.paths).toEqual([
      ["assistant.quick.provider", "assistant.quick.model"],
      ["assistant.coding.provider", "assistant.coding.model"],
      ["assistant.research.provider", "assistant.research.model"],
    ]);
    const advanced = pathsOf(cardSections(rows, "app", undefined, NAMED));
    expect(advanced.filter((path) => path.startsWith("assistant."))).toEqual([]);
  });

  test("the embedding provider and model, and cookie browser and file, sit side by side", () => {
    const lines = Object.values(CARDS).flatMap((section) =>
      section.flatMap((card) => card.paths.filter((line) => typeof line !== "string")),
    );
    expect(lines).toContainEqual(["embeddings.provider", "embeddings.model"]);
    expect(lines).toContainEqual(["sources.cookiesFromBrowser", "sources.cookiesFile"]);
  });

  test("General's Chats card holds follow-ups, which run whether or not Assistant Mode is on", () => {
    expect(CARDS.general.find((card) => card.id === "chats")?.paths).toEqual(["chats.followUps"]);
  });
});

describe("?tab=", () => {
  const resolve = (query: string) =>
    resolveSection(new URLSearchParams(query), "milky-green", shownSections(null));

  test("names a section, and Providers without one", () => {
    expect(resolve("")).toEqual({ section: "providers" });
    expect(resolve("tab=providers")).toEqual({ section: "providers" });
    expect(resolve("tab=memory")).toEqual({ section: "memory" });
    expect(resolve("tab=assistant")).toEqual({ section: "assistant" });
    expect(resolve("tab=subspace")).toEqual({ section: "subspace" });
    expect(resolve("tab=advanced")).toEqual({ section: "advanced" });
  });

  test("the old General and Keys ids, and an unknown one, lead to a section", () => {
    expect(resolve("tab=app")).toEqual({ redirect: "?tab=general" });
    expect(resolve("tab=app&persona=ada")).toEqual({ redirect: "?tab=general" });
    expect(resolve("tab=keys")).toEqual({ redirect: "?tab=providers" });
    expect(resolve("tab=nope")).toEqual({ redirect: "?tab=providers" });
    expect(resolve("tab=")).toEqual({ redirect: "?tab=providers" });
  });

  test("the old persona tab opens her own settings in the studio, the active one's by default", () => {
    expect(resolve("tab=persona&persona=ada")).toEqual({ redirect: "/personas/ada/advanced" });
    expect(resolve("tab=persona")).toEqual({ redirect: "/personas/milky-green/advanced" });
    expect(resolve("tab=persona&persona=")).toEqual({ redirect: "/personas/milky-green/advanced" });
    expect(resolve("tab=persona&persona=a%20b")).toEqual({ redirect: "/personas/a%20b/advanced" });
  });
});

describe("the Desktop section", () => {
  const ignore = () => {};
  const bridge: EidolonDesktop = {
    platform: "darwin",
    version: "0.2.0",
    serverVersion: "0.14.0",
    setTheme: ignore,
    setLanguage: ignore,
    onCommand: ignore,
  };
  const off = { state: "off" } as const;
  const absent = { state: "absent", path: "/usr/local/bin/eidolon" } as const;
  const options = {
    loginItem: async () => off,
    setLoginItem: async () => off,
    terminalCommand: async () => absent,
    setTerminalCommand: async () => ({ command: absent }),
  };
  const desktopApp: EidolonDesktop = { ...bridge, ...options };
  const her = { on: false, showAtLogin: true, background: false };
  const companion = {
    companion: async () => her,
    setCompanion: async () => her,
  };

  test("shows in a desktop app that offers Open at Login and the terminal command, last before Advanced", () => {
    expect(offersSystemOptions(desktopApp)).toBe(true);
    expect(shownSections(desktopApp)).toEqual([
      "providers",
      "general",
      "memory",
      "downloads",
      "assistant",
      "skills",
      "mods",
      "subspace",
      "desktop",
      "advanced",
    ]);
  });

  test("shows in a desktop app that offers the desktop companion alone", () => {
    const companionApp: EidolonDesktop = { ...bridge, ...companion };
    expect(offersSystemOptions(companionApp)).toBe(false);
    expect(offersCompanion(companionApp)).toBe(true);
    expect(offersCompanion({ ...desktopApp, ...companion })).toBe(true);
    expect(shownSections(companionApp)).toEqual(SECTIONS.filter((id) => id !== "permissions"));
  });

  test("a browser, or an app whose bridge predates the options, shows every other section", () => {
    const others = SECTIONS.filter((id) => id !== "desktop" && id !== "permissions");
    expect(shownSections(null)).toEqual(others);
    expect(shownSections(bridge)).toEqual(others);
    expect(shownSections({ ...bridge, chooseFolder: async () => null })).toEqual(others);
    for (const member of Object.keys(options) as (keyof typeof options)[]) {
      const { [member]: _, ...withoutOne } = options;
      expect(offersSystemOptions({ ...bridge, ...withoutOne }), member).toBe(false);
    }
    expect(offersCompanion(null)).toBe(false);
    expect(offersCompanion(desktopApp)).toBe(false);
    for (const member of Object.keys(companion) as (keyof typeof companion)[]) {
      const { [member]: _, ...withoutOne } = companion;
      const app = { ...bridge, ...withoutOne };
      expect(offersCompanion(app), member).toBe(false);
      expect(shownSections(app), member).toEqual(others);
    }
  });

  test("?tab=desktop opens it where it shows, and the default section anywhere else", () => {
    const params = new URLSearchParams("tab=desktop");
    expect(resolveSection(params, "milky-green", shownSections(desktopApp))).toEqual({
      section: "desktop",
    });
    expect(resolveSection(params, "milky-green", shownSections(null))).toEqual({
      redirect: "?tab=providers",
    });
    expect(resolveSection(params, "milky-green", shownSections(bridge))).toEqual({
      redirect: "?tab=providers",
    });
  });

  test("has no rows of its own, so Advanced still shows every app row no card names", () => {
    expect(CARDS.desktop).toEqual([]);
  });
});

describe("the Permissions section", () => {
  const ignore = () => {};
  const bridge: EidolonDesktop = {
    platform: "darwin",
    version: "0.9.0",
    serverVersion: "0.20.0",
    setTheme: ignore,
    setLanguage: ignore,
    onCommand: ignore,
  };
  const perms = {
    permissions: async () => ({ background: false, items: [] }),
    requestPermission: async (
      id: "microphone" | "notifications" | "local-network" | "screen" | "accessibility",
    ) => ({
      id,
      status: "granted" as const,
      openedSettings: false,
    }),
    openPermissionSettings: async () => true,
    testLocalNetwork: async ({ host, port }: { host: string; port: number }) => ({
      ok: true as const,
      host,
      port,
      testedAt: 1,
    }),
  };

  test("shows when the desktop bridge offers permissions, and requires all four members", () => {
    expect(offersPermissions(null)).toBe(false);
    expect(offersPermissions(bridge)).toBe(false);
    const withPerms: EidolonDesktop = { ...bridge, ...perms };
    expect(offersPermissions(withPerms)).toBe(true);
    expect(shownSections(withPerms)).toEqual(SECTIONS.filter((id) => id !== "desktop"));

    for (const member of Object.keys(perms) as (keyof typeof perms)[]) {
      const { [member]: _, ...withoutOne } = perms;
      const incomplete = { ...bridge, ...withoutOne };
      expect(offersPermissions(incomplete), member).toBe(false);
    }
    expect(
      resolveSection(
        new URLSearchParams("tab=permissions"),
        "milky-green",
        shownSections(withPerms),
      ),
    ).toEqual({ section: "permissions" });
    expect(
      resolveSection(new URLSearchParams("tab=permissions"), "milky-green", shownSections(null)),
    ).toEqual({ redirect: "?tab=providers" });
    expect(CARDS.permissions).toEqual([]);
  });
});
