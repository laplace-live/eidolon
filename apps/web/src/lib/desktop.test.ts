import { i18n } from "@lingui/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { desktopApp } from "@/test/desktop";
import {
  type CompanionCallPick,
  companion,
  connectDesktop,
  desktop,
  type EidolonCompanion,
  holdUnsaved,
  offersPopOut,
  onCompanionPort,
  runCommand,
  setUpdateState,
  subscribeCompanionPick,
  subscribePlayVoice,
  subscribeUpdateState,
  subscribeWindowShows,
  type UpdateState,
  updateState,
  windowShows,
} from "./desktop";
import { setTheme } from "./theme";

afterEach(() => {
  globalThis.eidolonDesktop = undefined;
  globalThis.eidolonCompanion = undefined;
  setUpdateState({ phase: "unsupported" });
  vi.unstubAllGlobals();
});

test("a browser has no bridge, and connecting there touches nothing", () => {
  expect(desktop()).toBeNull();
  expect(companion()).toBeNull();
  expect(offersPopOut(desktop())).toBe(false);
  const navigate = vi.fn();
  connectDesktop(navigate);
  expect(navigate).not.toHaveBeenCalled();
});

test("the desktop companion's page has her own bridge and never the app's", () => {
  const bridge = { platform: "darwin" } as EidolonCompanion;
  globalThis.eidolonCompanion = bridge;
  expect(companion()).toBe(bridge);
  expect(desktop()).toBeNull();
});

const CHAT = "0b7f5f2e-3c1d-4e8a-9f60-1a2b3c4d5e6f";
const TASK = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";

test("main's play-voice hands its chat and seq to each listener, and a malformed one to none", () => {
  const heard: [string, number][] = [];
  const stop = subscribePlayVoice((chat, seq) => heard.push([chat, seq]));
  runCommand(`play-voice:${CHAT}:12`, vi.fn());
  runCommand(`play-voice:${CHAT}:0`, vi.fn());
  runCommand("play-voice:nope:3", vi.fn());
  stop();
  runCommand(`play-voice:${CHAT}:13`, vi.fn());
  expect(heard).toEqual([[CHAT, 12]]);
});

test("a command opens its page, and a notification's click its chat, or its task in that chat", () => {
  const navigate = vi.fn();
  // Her menu's Call is sent here while nothing in the page can place it.
  for (const command of ["settings", "tasks", "call"]) runCommand(command, navigate);
  runCommand(`open-chat:${CHAT}`, navigate);
  runCommand(`open-task:${CHAT}:${TASK}`, navigate);
  expect(navigate.mock.calls.flat()).toEqual([
    "/settings",
    "/tasks",
    "/call",
    `/chats/${CHAT}`,
    `/chats/${CHAT}?task=${TASK}`,
  ]);
});

test("any other command opens nothing, one whose ids aren't the server's, whole, among them", () => {
  const navigate = vi.fn();
  for (const command of [
    "quit",
    "toString",
    `open-chat:${CHAT.toUpperCase()}`,
    `open-chat:${CHAT}:x`,
    `open-chat:../../settings`,
    `open-chat:${CHAT}\n`,
    "open-chat:",
    "open-chat",
    `open-task:${CHAT}`,
    `open-task:${CHAT}:${TASK}:x`,
    `open-task:${CHAT.toUpperCase()}:${TASK}`,
    `open-task:${CHAT}:../../settings`,
    `open-task:${CHAT}:${TASK}\n`,
    `open-task:${CHAT}:${TASK}?x=1`,
    `open-task::${TASK}`,
    ` open-task:${CHAT}:${TASK}`,
    `Open-Task:${CHAT}:${TASK}`,
    "open-task",
  ]) {
    runCommand(command, navigate);
  }
  expect(navigate).not.toHaveBeenCalled();
});

test("an app whose bridge predates the desktop companion offers no Pop Out, and connects all the same", () => {
  globalThis.eidolonDesktop = desktopApp();
  expect(offersPopOut(desktop())).toBe(false);
  connectDesktop(vi.fn());
  expect(windowShows()).toBe(true);
  globalThis.eidolonDesktop = desktopApp({ popOut: () => Promise.reject() });
  expect(offersPopOut(desktop())).toBe(true);
});

describe("holdUnsaved", () => {
  /** Puts an app here that keeps what the page says of its unsaved edits. */
  function editsApp(): boolean[] {
    const said: boolean[] = [];
    globalThis.eidolonDesktop = desktopApp({ unsaved: (held) => said.push(held) });
    return said;
  }

  test("tells the app true as the first hold starts and false as the last ends, in any order", () => {
    const said = editsApp();
    const prompt = holdUnsaved();
    const glossary = holdUnsaved();
    expect(said).toEqual([true]);
    prompt();
    const facts = holdUnsaved();
    glossary();
    expect(said).toEqual([true]);
    facts();
    expect(said).toEqual([true, false]);
    holdUnsaved()();
    expect(said).toEqual([true, false, true, false]);
  });

  test("a browser and an app whose bridge predates it hear nothing, and the count holds there too", () => {
    const inBrowser = holdUnsaved();
    globalThis.eidolonDesktop = desktopApp();
    const inOlderApp = holdUnsaved();
    inBrowser();
    inOlderApp();
    const said = editsApp();
    holdUnsaved()();
    expect(said).toEqual([true, false]);
  });
});

test("the window shows until the app's bridge says otherwise, and each change reaches its listeners", () => {
  let tell: ((shows: boolean) => void) | undefined;
  globalThis.eidolonDesktop = desktopApp({
    onWindowShows: (callback) => {
      tell = callback;
      callback(false);
    },
  });
  const heard = vi.fn();
  const stop = subscribeWindowShows(heard);
  expect(windowShows()).toBe(true);
  connectDesktop(vi.fn());
  expect(windowShows()).toBe(false);
  tell?.(false);
  tell?.(true);
  expect(windowShows()).toBe(true);
  stop();
  tell?.(false);
  tell?.(true);
  // Told false, then true again: two changes heard while subscribed, none repeated.
  expect(heard).toHaveBeenCalledTimes(2);
});

test("her menu's call picks reach each listener subscribed then, and one with none is dropped", () => {
  let send: ((pick: CompanionCallPick) => void) | undefined;
  globalThis.eidolonDesktop = desktopApp({
    onCompanionPick: (callback) => {
      send = callback;
    },
  });
  connectDesktop(vi.fn());
  expect(send).toBeDefined();

  // Nobody listens yet: the pick goes nowhere, and no later listener ever hears it.
  send?.("call");
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = subscribeCompanionPick(first);
  const stopSecond = subscribeCompanionPick(second);
  send?.("mute");
  stopFirst();
  send?.("hang-up");
  stopSecond();
  send?.("unmute");
  expect(first.mock.calls).toEqual([["mute"]]);
  expect(second.mock.calls).toEqual([["mute"], ["hang-up"]]);
});

test("a port is taken only from this window's own tagged message with exactly one port", () => {
  const listeners = new Set<(event: unknown) => void>();
  vi.stubGlobal("addEventListener", (type: string, listener: (event: unknown) => void) => {
    if (type === "message") listeners.add(listener);
  });
  vi.stubGlobal("removeEventListener", (type: string, listener: (event: unknown) => void) => {
    if (type === "message") listeners.delete(listener);
  });
  const post = (event: unknown) => {
    for (const listener of listeners) listener(event);
  };
  const port = { name: "port" } as unknown as MessagePort;
  const other = { name: "other" } as unknown as MessagePort;
  const tag = { eidolon: "companion-port" };
  const got = vi.fn();
  const stop = onCompanionPort(got);
  expect(listeners.size).toBe(1);

  post({ source: {}, data: tag, ports: [port] });
  post({ source: null, data: tag, ports: [port] });
  post({ source: globalThis, data: {}, ports: [port] });
  post({ source: globalThis, data: "companion-port", ports: [port] });
  post({ source: globalThis, data: null, ports: [port] });
  post({ source: globalThis, data: { eidolon: "companion-ports" }, ports: [port] });
  post({ source: globalThis, data: tag, ports: [] });
  post({ source: globalThis, data: tag, ports: [port, other] });
  expect(got).not.toHaveBeenCalled();

  post({ source: globalThis, data: tag, ports: [port] });
  expect(got.mock.calls).toEqual([[port]]);

  stop();
  expect(listeners.size).toBe(0);
  post({ source: globalThis, data: tag, ports: [other] });
  expect(got).toHaveBeenCalledTimes(1);
});

test("the theme setting and the language reach the app at once and on each change", async () => {
  // What theme.ts's apply() touches, outside a browser.
  vi.stubGlobal("document", { documentElement: { classList: { toggle() {} }, style: {} } });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const [themes, languages]: string[][] = [[], []];
  globalThis.eidolonDesktop = desktopApp({
    setTheme: (setting) => themes.push(setting),
    setLanguage: (language) => languages.push(language),
  });
  connectDesktop(vi.fn());
  expect(themes).toEqual(["system"]);
  expect(languages).toEqual([]);

  setTheme("dark");
  setTheme("system");
  // As the OS's own change of theme applies it: the setting is still System, so nothing new.
  setTheme("system");
  expect(themes).toEqual(["system", "dark", "system"]);

  i18n.load("zh-Hans", {});
  i18n.activate("zh-Hans");
  i18n.load("en", {});
  expect(languages).toEqual(["zh-Hans"]);
  i18n.activate("en");
  expect(languages).toEqual(["zh-Hans", "en"]);
});

test("updater state syncs on connectDesktop, notifies subscribers, and routes the menu's commands", () => {
  let push: ((state: UpdateState) => void) | undefined;
  let send: ((command: string) => void) | undefined;
  globalThis.eidolonDesktop = desktopApp({
    onUpdateState: (callback) => {
      push = callback;
      callback({ phase: "idle" });
    },
    onCommand: (callback) => {
      send = callback;
    },
  });
  const seenStates: UpdateState[] = [];
  const stopState = subscribeUpdateState(() => seenStates.push(updateState()));
  const onCheck = vi.fn();

  const navigate = vi.fn();
  connectDesktop(navigate, onCheck);
  expect(updateState()).toEqual({ phase: "idle" });
  push?.({ phase: "idle" });
  push?.({ phase: "available", version: "0.7.0", notes: [] });
  push?.({ phase: "available", version: "0.7.0", notes: [] });
  expect(seenStates).toEqual([
    { phase: "idle" },
    { phase: "available", version: "0.7.0", notes: [] },
  ]);

  send?.("check-updates");
  expect(onCheck).toHaveBeenCalledOnce();
  send?.("settings");
  expect(navigate.mock.calls).toEqual([["/settings"]]);

  stopState();
});
