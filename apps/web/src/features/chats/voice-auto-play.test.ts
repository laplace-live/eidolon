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
      input: { params: { id: string }; query: { afterSeq: number } },
    ): Promise<unknown> => {
      if (route !== "GET /api/local/chats/:id") throw new Error(`unexpected ${route}`);
      const events = logs.get(input.params.id) ?? [];
      return { events: events.filter((event) => event.seq > input.query.afterSeq) };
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
  constructor(src: string) {
    this.src = src;
    FakeAudio.made.push(this);
  }
  addEventListener(type: string, listener: () => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }
  play() {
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

const listed = (id: string, lastSeq: number) =>
  [{ id, lastSeq }] as unknown as readonly LocalChatSummary[];

let mounted: MountedRoot | null = null;
let client: QueryClient | null = null;
let shown = true;
const visibility = new Set<() => void>();

/** VoiceAutoPlay in a fake page whose visibility the test sets, the chat list as `chats` has it. */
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
  client.setQueryData(chatsQuery.queryKey, chats);
  await mounted.render(
    createElement(QueryClientProvider, { client }, createElement(VoiceAutoPlay)),
  );
}

async function settle() {
  await mounted?.act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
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
  shown = true;
  inDesktop = false;
  vi.unstubAllGlobals();
});

describe("VoiceAutoPlay in the desktop app", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000a1";

  test("plays a voice message main asks for, once, and reads the chat list again", async () => {
    inDesktop = true;
    logs.set(CHAT, [voice(2, true), voice(3, false)]);
    await mount(listed(CHAT, 1));
    for (const listener of playListeners) listener(CHAT, 2);
    await settle();
    expect(FakeAudio.made.map((audio) => audio.src)).toEqual([
      `/api/local/chats/${CHAT}/files/voice-2.mp3`,
    ]);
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
    await mount(listed(QUEUED, 1));
    const files = () => FakeAudio.made.map((audio) => audio.src.split("/").at(-1));
    async function ask(seq: number) {
      for (const listener of playListeners) listener(QUEUED, seq);
      await settle();
    }
    await ask(2);
    await ask(3);
    expect(files()).toEqual(["voice-2.mp3"]);
    FakeAudio.made[0]?.finish();
    await settle();
    expect(files()).toEqual(["voice-2.mp3", "voice-3.mp3"]);

    // The owner's own bubble, or a call, pauses the one playing: what waits behind it never plays.
    await ask(4);
    FakeAudio.made[1]?.pause();
    await settle();
    expect(files()).toEqual(["voice-2.mp3", "voice-3.mp3"]);
    await ask(5);
    expect(files()).toEqual(["voice-2.mp3", "voice-3.mp3", "voice-5.mp3"]);
  });
});

describe("VoiceAutoPlay in a browser tab", () => {
  const CHAT = "01900000-0000-7000-8000-0000000000b2";

  test("plays one that asked as the list shows it, never one that landed while hidden", async () => {
    logs.set(CHAT, [voice(2, true)]);
    await mount(listed(CHAT, 1));
    await mounted?.act(() => {
      client?.setQueryData(chatsQuery.queryKey, listed(CHAT, 2));
    });
    await settle();
    expect(FakeAudio.made.map((audio) => audio.src)).toEqual([
      `/api/local/chats/${CHAT}/files/voice-2.mp3`,
    ]);
    await endAll();

    shown = false;
    for (const listener of visibility) listener();
    logs.set(CHAT, [voice(2, true), voice(3, true)]);
    shown = true;
    for (const listener of visibility) listener();
    await mounted?.act(() => {
      client?.setQueryData(chatsQuery.queryKey, listed(CHAT, 3));
    });
    await settle();
    expect(FakeAudio.made).toHaveLength(1);

    logs.set(CHAT, [voice(2, true), voice(3, true), voice(4, true)]);
    await mounted?.act(() => {
      client?.setQueryData(chatsQuery.queryKey, listed(CHAT, 4));
    });
    await settle();
    expect(FakeAudio.made.map((audio) => audio.src).at(-1)).toBe(
      `/api/local/chats/${CHAT}/files/voice-4.mp3`,
    );
  });
});
