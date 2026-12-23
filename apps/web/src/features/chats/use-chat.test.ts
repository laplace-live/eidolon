import type { ChatEvent } from "@eidolon/chat";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import type { ChatContents } from "@/lib/chats";
import * as chats from "@/lib/chats";
import { type MountedApp, mountApp } from "@/test/app";
import { chatContents, herLine, userLine } from "@/test/chats";
import { chatQuery } from "./queries";
import { useChat } from "./use-chat";

const CHAT_ID = "01900000-0000-7000-8000-000000000099";

interface Listed {
  readonly active?: boolean;
  readonly lastSeq: number;
}

/** The page of the open chat, and what GET chats says of it. */
function Page({ active = false, lastSeq }: Listed) {
  useQuery(chatQuery(CHAT_ID));
  useChat(CHAT_ID, false, null, false, active, lastSeq);
  return null;
}

describe("useChat background recovery", () => {
  const HI = userLine(1, "hi");
  let follow: MockInstance<typeof chats.followLive>;
  let read: MockInstance<typeof chats.readChat>;
  let mounted: MountedApp;

  beforeEach(() => {
    vi.useFakeTimers();
    follow = vi.spyOn(chats, "followLive").mockImplementation(async function* () {});
    read = vi.spyOn(chats, "readChat");
  });

  afterEach(async () => {
    await mounted.unmount();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const wait = (ms: number) =>
    mounted.act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.advanceTimersByTimeAsync(0);
    });

  /** Opens the chat, whose log is `events`, in the page's cache and on the server. */
  async function open(events: readonly ChatEvent[], listed: Listed): Promise<void> {
    read.mockResolvedValue(chatContents(events));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchIntervalInBackground: false } },
    });
    client.setQueryData(chatQuery(CHAT_ID).queryKey, chatContents(events));
    mounted = await mountApp(createElement(Page, listed), { client });
    await wait(0);
  }

  const log = () => mounted.client.getQueryData(chatQuery(CHAT_ID).queryKey)?.events;

  test("rejoins live stream while serverActive stays true after initial 204", async () => {
    const reply = herLine(2, "转完之后回复啦");
    await open([HI], { active: true, lastSeq: 1 });
    expect(follow).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalled();

    // The read after the stream stays out until what the stream carried is seen in the log.
    const reading = Promise.withResolvers<ChatContents>();
    read.mockReturnValue(reading.promise);
    follow.mockImplementation(async function* () {
      yield { type: "events", events: [reply] };
    });
    await wait(2000);
    expect(follow).toHaveBeenCalledTimes(2);
    expect(log()).toEqual([HI, reply]);
    reading.resolve(chatContents([HI, reply]));
  });

  test("rereads an empty loaded chat when serverLastSeq advances while idle", async () => {
    await open([], { lastSeq: 0 });
    const events = [HI, herLine(2, "群聊第一条")];
    read.mockResolvedValue(chatContents(events));
    await mounted.render(createElement(Page, { lastSeq: 2 }));
    await wait(0);
    expect(log()).toEqual(events);
  });

  test("retries idle catch-up reread after a transient read failure", async () => {
    await open([HI], { lastSeq: 1 });
    const events = [HI, herLine(2, "恢复了")];
    read.mockRejectedValueOnce(new Error("temporary read error"));
    read.mockResolvedValue(chatContents(events));
    read.mockClear();
    await mounted.render(createElement(Page, { lastSeq: 2 }));
    await wait(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(log()).toEqual([HI]);

    await wait(2000);
    expect(log()).toEqual(events);
  });
});
