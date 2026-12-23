import type { ChatEvent } from "@eidolon/chat";
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as api from "@/lib/api";
import type { ChatContents, LocalChatSummary } from "@/lib/chats";
import { runCommand } from "@/lib/desktop";
import { type MountedApp, mountApp } from "@/test/app";
import { inCall } from "@/test/call";
import { chatContents, herLine } from "@/test/chats";
import { desktopApp } from "@/test/desktop";
import { chatsQuery } from "./queries";
import { VoiceAutoPlay } from "./voice-auto-play";

/** What `new Audio(src)` made, played and heard. */
class FakeAudio {
  static made: FakeAudio[] = [];
  readonly #listeners = new Map<string, (() => void)[]>();
  readonly src: string;
  currentTime = 0;
  ended = false;
  played = 0;
  constructor(src: string) {
    this.src = src;
    FakeAudio.made.push(this);
  }
  addEventListener(type: string, listener: () => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  play() {
    this.played += 1;
    this.emit("playing");
    return Promise.resolve();
  }
  pause() {
    this.emit("pause");
  }
  /** Plays through, as a browser ends a clip: pause, then ended. */
  finish() {
    this.ended = true;
    this.emit("pause");
    this.emit("ended");
  }
  emit(type: string) {
    for (const listener of this.#listeners.get(type) ?? []) listener();
  }
}

/** The files each audio made so far played. */
const playedFiles = () =>
  FakeAudio.made.filter((audio) => audio.played > 0).map((audio) => audio.src.split("/").at(-1));

const voice = (seq: number, autoPlay = true): ChatEvent =>
  herLine(seq, "到点啦，起来走走吧。", {
    modality: "voice",
    attachments: [{ kind: "audio", name: `voice-${seq}.mp3`, mime: "audio/mpeg" }],
    ...(autoPlay ? { autoPlay: true } : {}),
  });

const listed = (...summaries: [string, number][]) =>
  summaries.map(([id, lastSeq]) => ({ id, lastSeq })) as unknown as readonly LocalChatSummary[];

/** What the server's chats hold, by id. A tab plays each message once, so each test has its own. */
const logs = new Map<string, ChatEvent[]>();
let listing: readonly LocalChatSummary[] = [];
/** The server's answer to a read of a chat's events past `afterSeq`. */
const read = vi.fn<(id: string, afterSeq: number) => Promise<ChatContents>>();
let mounted: MountedApp;
let shown = true;
const visibility = new Set<() => void>();

beforeEach(async () => {
  vi.stubGlobal("Audio", FakeAudio);
  read
    .mockReset()
    .mockImplementation(async (id, afterSeq) =>
      chatContents((logs.get(id) ?? []).filter((event) => event.seq > afterSeq)),
    );
  vi.spyOn(api, "call").mockImplementation(async (route, input) => {
    if (route === "GET /api/local/chats") return listing as never;
    const { params, query } = input as { params: { id: string }; query?: { afterSeq: number } };
    return (await read(params.id, query?.afterSeq ?? 0)) as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  mounted = await mountApp(null, { client });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (shown ? "visible" : "hidden"),
  });
  Object.assign(document, {
    addEventListener: (type: string, listener: () => void) => {
      if (type === "visibilitychange") visibility.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => visibility.delete(listener),
  });
});

afterEach(async () => {
  await endAll();
  await mounted.unmount();
  FakeAudio.made = [];
  logs.clear();
  visibility.clear();
  shown = true;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => mounted.act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** Its page, keyed as the shell keys it by host. */
async function render(host = 1) {
  await mounted.render(inCall(createElement(VoiceAutoPlay, { key: `host-${host}` })));
  await settle();
}

/** A chat list read anew, as the tab's poll reads it. */
async function poll(summaries: readonly LocalChatSummary[]) {
  listing = summaries;
  await mounted.act(() => {
    mounted.client.setQueryData(chatsQuery.queryKey, summaries);
  });
  await settle();
}

async function setShown(next: boolean) {
  shown = next;
  for (const listener of [...visibility]) listener();
  await settle();
}

/** Each audio made so far ends, so the next one plays. */
async function endAll() {
  for (const audio of FakeAudio.made) audio.emit("ended");
  await settle();
}

describe("VoiceAutoPlay in the desktop app", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000a1";

  /** The desktop app's page, which reads no chat list of its own: it has it in cache. */
  async function openApp(chat: string, events: ChatEvent[]) {
    vi.stubGlobal("eidolonDesktop", desktopApp());
    logs.set(chat, events);
    mounted.client.setQueryData(chatsQuery.queryKey, listed([chat, 1]));
    await render();
  }

  async function ask(chat: string, ...seqs: number[]) {
    for (const seq of seqs) runCommand(`play-voice:${chat}:${seq}`, () => {});
    await settle();
  }

  test("plays a voice message main asks for, once, and reads the chat list again", async () => {
    await openApp(CHAT, [voice(2), voice(3, false)]);
    await ask(CHAT, 2);
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    expect(FakeAudio.made[0]?.src).toBe(`/api/local/chats/${CHAT}/files/voice-2.mp3`);
    expect(mounted.client.getQueryState(chatsQuery.queryKey)?.isInvalidated).toBe(true);

    await endAll();
    await ask(CHAT, 2, 3);
    expect(FakeAudio.made).toHaveLength(1);
  });

  test("plays those it queued in turn, but none queued behind one paused short", async () => {
    const QUEUED = "01900000-0000-7000-8000-0000000000a3";
    await openApp(QUEUED, [voice(2), voice(3), voice(4), voice(5)]);
    await ask(QUEUED, 2);
    await ask(QUEUED, 3);
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    FakeAudio.made[0]?.finish();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3"]);

    // The owner's own bubble, or a call, pauses the one playing: what waits behind it never plays.
    await ask(QUEUED, 4);
    FakeAudio.made[1]?.pause();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3"]);
    await ask(QUEUED, 5);
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3", "voice-5.mp3"]);
  });

  test("leaving the host stops the one playing and drops those waiting", async () => {
    const LEFT = "01900000-0000-7000-8000-0000000000a4";
    await openApp(LEFT, [voice(2), voice(3)]);
    await ask(LEFT, 2, 3);
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    const stopped = vi.fn();
    FakeAudio.made[0]?.addEventListener("pause", stopped);
    await render(2);
    expect(stopped).toHaveBeenCalled();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("a read it started before leaving the host plays nothing once it answers", async () => {
    const OLD = "01900000-0000-7000-8000-0000000000a5";
    await openApp(OLD, []);
    const reading = Promise.withResolvers<ChatContents>();
    read.mockReturnValueOnce(reading.promise);
    await ask(OLD, 2);
    await render(2);
    reading.resolve(chatContents([voice(2)]));
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(FakeAudio.made).toHaveLength(0);
  });
});

describe("VoiceAutoPlay in a browser tab", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000b2";

  /** A tab, which reads the chat list as it mounts. */
  async function openTab(summaries: readonly LocalChatSummary[]) {
    listing = summaries;
    await render();
  }

  test("plays one that asked as the list shows it, never one that landed while hidden", async () => {
    logs.set(CHAT, [voice(2)]);
    await openTab(listed([CHAT, 1]));
    await poll(listed([CHAT, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    await endAll();

    await setShown(false);
    logs.set(CHAT, [voice(2), voice(3)]);
    listing = listed([CHAT, 3]);
    await setShown(true);
    await poll(listed([CHAT, 3]));
    expect(FakeAudio.made).toHaveLength(1);

    logs.set(CHAT, [voice(2), voice(3), voice(4)]);
    await poll(listed([CHAT, 4]));
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-4.mp3"]);
  });

  test("back in view, plays the next one even before its list has moved", async () => {
    const BACK = "01900000-0000-7000-8000-0000000000b5";
    logs.set(BACK, [voice(2)]);
    // The list it reads back in view then changes nothing, its time included.
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    await openTab(listed([BACK, 1]));
    await setShown(false);
    await setShown(true);
    await poll(listed([BACK, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("plays the first reminder in a chat made after it read the list", async () => {
    const MADE = "01900000-0000-7000-8000-0000000000b3";
    logs.set(MADE, [voice(1, false), voice(2)]);
    await openTab(listed([CHAT, 1]));
    await poll(listed([CHAT, 1], [MADE, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("starts none once the tab is hidden, queued or still being read", async () => {
    const HID = "01900000-0000-7000-8000-0000000000b4";
    logs.set(HID, [voice(2), voice(3)]);
    await openTab(listed([HID, 1]));
    await poll(listed([HID, 3]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    await setShown(false);
    FakeAudio.made[0]?.finish();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);

    await setShown(true);
    const reading = Promise.withResolvers<ChatContents>();
    read.mockClear().mockReturnValueOnce(reading.promise);
    await poll(listed([HID, 4]));
    expect(read).toHaveBeenCalledTimes(1);
    await setShown(false);
    reading.resolve(chatContents([voice(4)]));
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("on another host, never plays what its chats already hold", async () => {
    const OTHER = "01900000-0000-7000-8000-0000000000b6";
    logs.set(OTHER, [voice(4), voice(5)]);
    await openTab(listed([CHAT, 1]));
    // The new host's page mounts while the last host's list is still in the cache.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await render(2);
    await poll(listed([OTHER, 5]));
    expect(FakeAudio.made).toHaveLength(0);
  });
});
