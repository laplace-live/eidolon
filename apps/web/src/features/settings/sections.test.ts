import { describe, expect, test } from "vitest";
import { cardSections, visibleRows } from "@/components/settings-form/controls";
import { desktopApp } from "@/test/desktop";
import { settingRows } from "@/test/settings";
import {
  CARDS,
  NAMED,
  offersCompanion,
  offersPermissions,
  offersSystemOptions,
  resolveSection,
  shownSections,
} from "./sections";

test("the cards and Advanced show every row the local app has exactly once", () => {
  const rows = settingRows();
  const pathsOf = (sections: ReturnType<typeof cardSections>) =>
    sections.flatMap((section) => section.lines.flat().map((row) => row.path));
  const cards = Object.values(CARDS).flatMap((section) =>
    section.flatMap((card) => pathsOf(cardSections(rows, "app", card.paths))),
  );
  const advanced = pathsOf(cardSections(rows, "app", undefined, NAMED));
  const shown = visibleRows(rows, "app").map((row) => row.path);
  expect([...cards, ...advanced].toSorted()).toEqual(shown.toSorted());
  // A card names no row the app doesn't show.
  expect(cards.toSorted()).toEqual(NAMED.toSorted());
  expect(advanced).toContain("providers.openrouter.appName");
  expect(advanced.filter((path) => path.startsWith("assistant."))).toEqual([]);
  // Edited as an account's API base: a file's value applies, but no card shows it.
  expect(shown).not.toContain("providers.openrouter.apiBase");
});

describe("?tab=", () => {
  const resolve = (query: string) =>
    resolveSection(new URLSearchParams(query), "milky-green", shownSections(null));

  test("names a section, and Providers without one", () => {
    expect(resolve("")).toEqual({ section: "providers" });
    expect(resolve("tab=memory")).toEqual({ section: "memory" });
  });

  test("the old General and Keys ids, and an unknown one, lead to a section", () => {
    expect(resolve("tab=app&persona=ada")).toEqual({ redirect: "?tab=general" });
    expect(resolve("tab=keys")).toEqual({ redirect: "?tab=providers" });
    expect(resolve("tab=")).toEqual({ redirect: "?tab=providers" });
  });

  test("the old persona tab opens her own settings in the studio, the active one's by default", () => {
    expect(resolve("tab=persona&persona=a%20b")).toEqual({ redirect: "/personas/a%20b/advanced" });
    expect(resolve("tab=persona")).toEqual({ redirect: "/personas/milky-green/advanced" });
    expect(resolve("tab=persona&persona=")).toEqual({ redirect: "/personas/milky-green/advanced" });
  });
});

test("Desktop and Permissions show only in an app with every member one of their cards uses", () => {
  const off = { state: "off" } as const;
  const absent = { state: "absent", path: "/usr/local/bin/eidolon" } as const;
  const her = { on: false, showAtLogin: true, background: false };
  for (const [offers, section, members] of [
    [
      offersSystemOptions,
      "desktop",
      {
        loginItem: async () => off,
        setLoginItem: async () => off,
        terminalCommand: async () => absent,
        setTerminalCommand: async () => ({ command: absent }),
      },
    ],
    [offersCompanion, "desktop", { companion: async () => her, setCompanion: async () => her }],
    [
      offersPermissions,
      "permissions",
      {
        permissions: async () => ({ background: false, items: [] }),
        requestPermission: async (id: "microphone") => ({
          id,
          status: "granted" as const,
          openedSettings: false,
        }),
        openPermissionSettings: async () => true,
        testLocalNetwork: async (to: { host: string; port: number }) => ({
          ...to,
          ok: true as const,
          testedAt: 1,
        }),
      },
    ],
  ] as const) {
    expect(offers(null)).toBe(false);
    expect(offers(desktopApp(members as object))).toBe(true);
    expect(shownSections(desktopApp(members as object))).toContain(section);
    for (const missing of Object.keys(members)) {
      const app = desktopApp({ ...(members as object), [missing]: undefined });
      expect([missing, offers(app)]).toEqual([missing, false]);
      expect(shownSections(app)).not.toContain(section);
    }
  }
});
