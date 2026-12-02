import type { ChatEvent } from "@eidolon/chat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { LocalChatSummary } from "@/lib/chats";
import { type MountedRoot, mountFakeDom } from "@/test/fake-dom";
import { linguiMacro } from "@/test/lingui-macro";

let inDesktop = false;
const playListeners = new Set<(chat: string, seq: number) => void>();
const logs = new Map<string, ChatEvent[]>();
/** The chat list the server answers GET chats with. */
let serverChats: readonly LocalChatSummary[] = [];
/** While set, a chat's read waits for it. */
let reading: Promise<void> | null = null;

vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@/features/call/call-context", () => ({ useCallPresence: () => ({ up: false }) }));
vi.doMock("@/features/companion/chat-facts", () => ({ tellCompanion: () => {} }));
vi.doMock("@/lib/desktop", () => ({
  desktop: () => (inDesktop ? {} : null),
  subscribePlayVoice: (listener: (chat: string, seq: number) => void) => {
    playListeners.add(listener);
    return () => playListeners.delete(listener);
  },
}));
vi.doMock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    call: async (
      route: string,
      input: { params?: { id: string }; query?: { afterSeq: number } },
    ): Promise<unknown> => {
      if (route === "GET /api/local/chats") return serverChats;
      if (route !== "GET /api/local/chats/:id") throw new Error(`unexpected ${route}`);
      if (reading !== null) await reading;
      const events = logs.get(input.params?.id ?? "") ?? [];
      return { events: events.filter((event) => event.seq > (input.query?.afterSeq ?? 0)) };
    },
  };
});

const { chatsQuery } = await import("./queries");
const { VoiceAutoPlay } = await import("./voice-auto-play");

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

const voice = (seq: number, autoPlay: boolean): ChatEvent => ({
  seq,
  at: 1000 + seq,
  type: "message",
  id: `e${seq}`,
  speaker: { kind: "persona", id: "milky-green" },
  text: "到点啦，起来走走吧。",
  modality: "voice",
  attachments: [{ kind: "audio", name: `voice-${seq}.mp3`, mime: "audio/mpeg" }],
  ...(autoPlay ? { autoPlay: true as const } : {}),
});

const listed = (...chats: [string, number][]) =>
  chats.map(([id, lastSeq]) => ({ id, lastSeq })) as unknown as readonly LocalChatSummary[];

let mounted: MountedRoot | null = null;
let client: QueryClient | null = null;
let shown = true;
const visibility = new Set<() => void>();

/** Its page, keyed as the shell keys it by host, under the client the test holds. */
function page(host = 1) {
  if (client === null) throw new Error("mount first");
  return createElement(
    QueryClientProvider,
    { client },
    createElement(VoiceAutoPlay, { key: `host-${host}` }),
  );
}

/**
 * VoiceAutoPlay in a fake page whose visibility the test sets. The server's chat list is `chats`:
 * a browser tab reads it as it mounts; the desktop app's page, which reads none, has it in cache.
 */
async function mount(chats: readonly LocalChatSummary[]) {
  vi.stubGlobal("Audio", FakeAudio);
  mounted = await mountFakeDom(null);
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
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  serverChats = chats;
  if (inDesktop) client.setQueryData(chatsQuery.queryKey, chats);
  await mounted.render(page());
  await settle();
}

async function settle() {
  await mounted?.act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

/** A chat list read anew, as the tab's poll reads it. */
async function poll(chats: readonly LocalChatSummary[]) {
  serverChats = chats;
  await mounted?.act(() => {
    client?.setQueryData(chatsQuery.queryKey, chats);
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

afterEach(async () => {
  await endAll();
  await mounted?.unmount();
  mounted = null;
  client?.clear();
  client = null;
  FakeAudio.made = [];
  logs.clear();
  playListeners.clear();
  visibility.clear();
  serverChats = [];
  reading = null;
  shown = true;
  inDesktop = false;
  vi.unstubAllGlobals();
});

describe("VoiceAutoPlay in the desktop app", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000a1";

  test("plays a voice message main asks for, once, and reads the chat list again", async () => {
    inDesktop = true;
    logs.set(CHAT, [voice(2, true), voice(3, false)]);
    await mount(listed([CHAT, 1]));
    for (const listener of playListeners) listener(CHAT, 2);
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    expect(FakeAudio.made[0]?.src).toBe(`/api/local/chats/${CHAT}/files/voice-2.mp3`);
    expect(client?.getQueryState(chatsQuery.queryKey)?.isInvalidated).toBe(true);

    await endAll();
    for (const listener of playListeners) {
      listener(CHAT, 2);
      listener(CHAT, 3);
    }
    await settle();
    expect(FakeAudio.made).toHaveLength(1);
  });

  test("plays those it queued in turn, but none queued behind one paused short", async () => {
    inDesktop = true;
    const QUEUED = "01900000-0000-7000-8000-0000000000a3";
    logs.set(
      QUEUED,
      [2, 3, 4, 5].map((seq) => voice(seq, true)),
    );
    await mount(listed([QUEUED, 1]));
    async function ask(seq: number) {
      for (const listener of playListeners) listener(QUEUED, seq);
      await settle();
    }
    await ask(2);
    await ask(3);
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    FakeAudio.made[0]?.finish();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3"]);

    // The owner's own bubble, or a call, pauses the one playing: what waits behind it never plays.
    await ask(4);
    FakeAudio.made[1]?.pause();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3"]);
    await ask(5);
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-3.mp3", "voice-5.mp3"]);
  });

  test("leaving the host stops the one playing and drops those waiting", async () => {
    inDesktop = true;
    const LEFT = "01900000-0000-7000-8000-0000000000a4";
    logs.set(LEFT, [voice(2, true), voice(3, true)]);
    await mount(listed([LEFT, 1]));
    for (const listener of playListeners) {
      listener(LEFT, 2);
      listener(LEFT, 3);
    }
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    const stopped = vi.fn();
    FakeAudio.made[0]?.addEventListener("pause", stopped);
    await mounted?.render(page(2));
    await settle();
    expect(stopped).toHaveBeenCalled();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("a read it started before leaving the host plays nothing once it answers", async () => {
    inDesktop = true;
    const OLD = "01900000-0000-7000-8000-0000000000a5";
    logs.set(OLD, [voice(2, true)]);
    await mount(listed([OLD, 1]));
    let open: () => void = () => {};
    reading = new Promise((resolve) => {
      open = resolve;
    });
    for (const listener of playListeners) listener(OLD, 2);
    await settle();
    await mounted?.render(page(2));
    await settle();
    open();
    await settle();
    expect(FakeAudio.made).toHaveLength(0);
  });
});

describe("VoiceAutoPlay in a browser tab", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000b2";

  test("plays one that asked as the list shows it, never one that landed while hidden", async () => {
    logs.set(CHAT, [voice(2, true)]);
    await mount(listed([CHAT, 1]));
    await poll(listed([CHAT, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    await endAll();

    await setShown(false);
    logs.set(CHAT, [voice(2, true), voice(3, true)]);
    serverChats = listed([CHAT, 3]);
    await setShown(true);
    await poll(listed([CHAT, 3]));
    expect(FakeAudio.made).toHaveLength(1);

    logs.set(CHAT, [voice(2, true), voice(3, true), voice(4, true)]);
    await poll(listed([CHAT, 4]));
    expect(playedFiles()).toEqual(["voice-2.mp3", "voice-4.mp3"]);
  });

  test("back in view, plays the next one even before its list has moved", async () => {
    const BACK = "01900000-0000-7000-8000-0000000000b5";
    logs.set(BACK, [voice(2, true)]);
    await mount(listed([BACK, 1]));
    await setShown(false);
    await setShown(true);
    await poll(listed([BACK, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("plays the first reminder in a chat made after it read the list", async () => {
    const MADE = "01900000-0000-7000-8000-0000000000b3";
    logs.set(MADE, [voice(1, false), voice(2, true)]);
    await mount(listed([CHAT, 1]));
    await poll(listed([CHAT, 1], [MADE, 2]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("starts none once the tab is hidden, queued or still being read", async () => {
    const HID = "01900000-0000-7000-8000-0000000000b4";
    logs.set(HID, [voice(2, true), voice(3, true)]);
    await mount(listed([HID, 1]));
    await poll(listed([HID, 3]));
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
    await setShown(false);
    FakeAudio.made[0]?.finish();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);

    await setShown(true);
    logs.set(HID, [voice(2, true), voice(3, true), voice(4, true)]);
    let open: () => void = () => {};
    reading = new Promise((resolve) => {
      open = resolve;
    });
    await poll(listed([HID, 4]));
    await setShown(false);
    open();
    await settle();
    expect(playedFiles()).toEqual(["voice-2.mp3"]);
  });

  test("on another host, never plays what its chats already hold", async () => {
    const OTHER = "01900000-0000-7000-8000-0000000000b6";
    logs.set(OTHER, [voice(4, true), voice(5, true)]);
    await mount(listed([CHAT, 1]));
    // The new host's page mounts while the last host's list is still in the cache.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await mounted?.render(page(2));
    await settle();
    await poll(listed([OTHER, 5]));
    expect(FakeAudio.made).toHaveLength(0);
  });
});
