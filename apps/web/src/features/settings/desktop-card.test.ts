// Settings' Desktop App card: the options an app offers, the controls each state of them leaves
// usable, and what it says of it.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { ActiveCharacterModel, Status } from "@/lib/api";
import type {
  CommandChange,
  CommandState,
  CompanionState,
  EidolonDesktop,
  LoginItemState,
} from "@/lib/desktop";
import { statusQuery } from "@/lib/query";
import { markup, textOf } from "@/test/app";
import { MODEL } from "@/test/call";
import { desktopApp } from "@/test/desktop";
import { HEALTHY } from "@/test/status";
import { companionQuery, DesktopCard, loginItemQuery, terminalCommandQuery } from "./desktop-card";
import { changeFailed } from "./desktop-notes";
import { offersCompanion, offersSystemOptions } from "./sections";

const LINK = "/usr/local/bin/eidolon";
const FOLDER = "C:\\Users\\me\\AppData\\Local\\Programs\\Eidolon\\resources\\bin";

const unread = () => Promise.reject(new Error("the card reads the seeded state"));
const SYSTEM = {
  loginItem: unread,
  setLoginItem: unread,
  terminalCommand: unread,
  setTerminalCommand: unread,
};
const HER = { companion: unread, setCompanion: unread };

afterEach(() => {
  globalThis.eidolonDesktop = undefined;
});

/** The card's rows by name, in order, in an app of `members` that has read these states. */
function rows(
  members: Partial<EidolonDesktop>,
  read: {
    readonly login?: LoginItemState;
    readonly command?: CommandState;
    readonly her?: CompanionState;
    readonly model?: ActiveCharacterModel | null;
  } = {},
): Readonly<Record<string, string>> {
  const app = desktopApp(members);
  globalThis.eidolonDesktop = app;
  const client = new QueryClient();
  if (offersSystemOptions(app)) {
    client.setQueryData(loginItemQuery(app).queryKey, read.login);
    client.setQueryData(terminalCommandQuery(app).queryKey, read.command);
  }
  if (offersCompanion(app)) client.setQueryData(companionQuery(app).queryKey, read.her);
  const { model = MODEL } = read;
  const persona: Status["persona"] = { ...HEALTHY.persona, appearance: { model } };
  client.setQueryData(statusQuery.queryKey, { ...HEALTHY, persona });
  const [, ...parts] = markup(createElement(DesktopCard), { client }).split(
    'data-desktop-option="',
  );
  return Object.fromEntries(parts.map((part) => [part.slice(0, part.indexOf('"')), part]));
}

/** A row's switch, or its button by its label, and whether it can be used. */
function control(row = ""): string {
  const [, tag = "", inside = ""] = row.match(/(<button[^>]*>)(.*?)<\/button>/) ?? [];
  const checked = tag.match(/aria-checked="(\w+)"/)?.[1];
  const state = checked === undefined ? textOf(inside).trim() : checked === "true" ? "on" : "off";
  return tag.includes('disabled=""') ? `${state}, locked` : state;
}

test("shows the rows of what the app offers, and nothing in a browser or an app from before them", () => {
  const { setLoginItem: _, ...older } = SYSTEM;
  expect(rows(older)).toEqual({});
  expect(rows({ companion: unread })).toEqual({});
  globalThis.eidolonDesktop = undefined;
  expect(markup(createElement(DesktopCard))).toBe("");
  expect(Object.keys(rows(SYSTEM))).toEqual(["login-item", "terminal-command"]);
  expect(Object.keys(rows(HER))).toEqual(["companion", "companion-at-login"]);
  expect(Object.keys(rows({ ...SYSTEM, ...HER, resetCompanionPlace: unread }))).toEqual([
    "login-item",
    "companion",
    "companion-at-login",
    "companion-place",
    "terminal-command",
  ]);
});

test("Open at Login's switch follows the OS, on while macOS waits for an OK, and locked where it can't be used or isn't read", () => {
  const shown = (login?: LoginItemState) => rows(SYSTEM, { login })["login-item"];
  expect(control(shown({ state: "off" }))).toBe("off");
  expect(control(shown({ state: "on" }))).toBe("on");
  const waiting = shown({ state: "needs-approval" });
  expect(control(waiting)).toBe("on");
  expect(textOf(waiting ?? "")).toContain("Waiting for your OK in System Settings");
  const outside = shown({ state: "unavailable", reason: "outside-applications" });
  expect(control(outside)).toBe("off, locked");
  expect(textOf(outside ?? "")).toContain("Move LAPLACE Eidolon to the Applications folder");
  expect(control(shown())).toBe("off, locked");
});

test("Open at Login is read again on its own only while macOS waits for the OK System Settings gives", () => {
  const app = desktopApp(SYSTEM);
  if (!offersSystemOptions(app)) throw new Error("the fake bridge offers the options");
  const { refetchInterval } = loginItemQuery(app);
  if (typeof refetchInterval !== "function") throw new Error("it depends on the state");
  const every = (data?: LoginItemState) =>
    refetchInterval({ state: { data } } as Parameters<typeof refetchInterval>[0]);
  expect(every({ state: "needs-approval" })).toBeGreaterThan(0);
  for (const data of [{ state: "on" }, { state: "off" }, undefined] as const) {
    expect(every(data)).toBe(false);
  }
});

describe("the terminal command", () => {
  test("installs where it's absent, is removed where installed, and is locked otherwise", () => {
    const shown = (platform: string, command?: CommandState) => {
      const row = rows({ ...SYSTEM, platform }, { command })["terminal-command"];
      return [control(row), textOf(row ?? "")];
    };
    for (const [platform, command, button, said] of [
      ["darwin", { state: "absent", path: LINK }, "Install", `Install puts it at ${LINK}`],
      ["win32", { state: "absent", path: FOLDER }, "Install", `adds ${FOLDER} to your PATH.`],
      ["darwin", { state: "installed", path: LINK }, "Remove", `Installed at ${LINK}.`],
      ["win32", { state: "installed", path: FOLDER }, "Remove", "Open a new terminal to use it."],
      ["darwin", { state: "taken", path: LINK }, "Install, locked", "Another eidolon is at"],
      [
        "win32",
        { state: "unavailable", reason: "not-installed" },
        "Install, locked",
        "Install LAPLACE Eidolon with its installer",
      ],
      ["darwin", undefined, "Install, locked", ""],
    ] as const) {
      expect(shown(platform, command)).toEqual([button, expect.stringContaining(said)]);
    }
  });

  test("a failed change says what didn't happen, and where Show Logs is; one made or cancelled, nothing", () => {
    const said = (
      error: CommandChange["error"],
      action: "install" | "remove",
      platform: string,
    ) => {
      const failed = changeFailed(
        { command: { state: "absent", path: LINK }, error },
        action,
        platform,
      );
      return failed && [failed.title.message, failed.detail.message];
    };
    expect(said("failed", "install", "darwin")).toEqual([
      "Couldn't install the eidolon command.",
      "Show Logs in the Help menu has the details.",
    ]);
    expect(said("failed", "remove", "win32")).toEqual([
      "Couldn't remove the eidolon command.",
      "Show Logs in the tray icon's menu has the details.",
    ]);
    expect(said("cancelled", "install", "darwin")).toBeNull();
    expect(said(undefined, "install", "darwin")).toBeNull();
  });
});

describe("the desktop companion", () => {
  const ON: CompanionState = { on: true, showAtLogin: true, background: false };

  test("her switch follows her, and Show at Login's is locked while she is off; both until she is read", () => {
    const shown = (her?: CompanionState) => {
      const { companion, "companion-at-login": atLogin } = rows(HER, { her });
      return [control(companion), control(atLogin)];
    };
    expect(shown(ON)).toEqual(["on", "on"]);
    expect(shown({ ...ON, showAtLogin: false })).toEqual(["on", "off"]);
    expect(shown({ ...ON, on: false })).toEqual(["off", "on, locked"]);
    expect(shown()).toEqual(["off, locked", "off, locked"]);
  });

  test("says when background mode keeps her off screen, and when she shows as her picture", () => {
    const background = "Background mode never shows her.";
    const picture = "She shows as her picture until she has an active character model.";
    const said = (her: CompanionState, model?: null) => {
      const text = textOf(rows(HER, { her, model }).companion ?? "");
      return [background, picture].filter((note) => text.includes(note));
    };
    expect(said(ON)).toEqual([]);
    expect(said({ ...ON, background: true })).toEqual([background]);
    expect(said(ON, null)).toEqual([picture]);
    expect(said({ ...ON, background: true }, null)).toEqual([background, picture]);
  });
});
