import { QueryClient, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import type { ChatContents, LocalChatSummary } from "@/lib/chats";
import * as chats from "@/lib/chats";
import { type MountedHook, mountHook } from "@/test/app";
import { chatContents, herLine, userLine } from "@/test/chats";
import { soon } from "@/test/soon";
import { chatQuery, chatsQuery, useMarkRead } from "./queries";

const CHAT_ID = "01900000-0000-7000-8000-000000000001";

const summary = (lastSeq: number, unread: number): LocalChatSummary => ({
  id: CHAT_ID,
  title: null,
  participants: ["mio"],
  createdAt: 0,
  updatedAt: lastSeq,
  lastText: "hi",
  lastSeq,
  unread,
  active: false,
});

const READ = chatContents([userLine(1, "hi"), herLine(2, "a"), herLine(3, "b")]);

describe("useMarkRead", () => {
  let list: MockInstance<typeof chats.listChats>;
  let read: MockInstance<typeof chats.readChat>;
  let mark: MockInstance<typeof chats.markChatRead>;
  let client: QueryClient;
  let mounted: MountedHook<void> | null = null;

  beforeEach(() => {
    list = vi.spyOn(chats, "listChats").mockResolvedValue([summary(3, 2)]);
    read = vi.spyOn(chats, "readChat").mockResolvedValue(READ);
    mark = vi.spyOn(chats, "markChatRead").mockResolvedValue(undefined);
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchIntervalInBackground: false } },
    });
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    vi.restoreAllMocks();
  });

  /** The page with the chat open: its list, its log, and what marks it read. */
  async function openChat(): Promise<void> {
    mounted = await mountHook(
      () => {
        useQuery(chatsQuery);
        const chat = useQuery(chatQuery(CHAT_ID));
        useMarkRead(CHAT_ID, chat.data?.events, !chat.isFetching && !chat.isError);
      },
      { client },
    );
  }

  /** Past the timer TanStack Query batches its notices with, after `change`. */
  const settle = (change: () => void = () => {}) =>
    mounted?.act(async () => {
      change();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  const unread = () => client.getQueryData(chatsQuery.queryKey)?.[0]?.unread;

  test("waits for readChat to settle instead of posting stale cached events on reopen", async () => {
    const reading = Promise.withResolvers<ChatContents>();
    read.mockReturnValue(reading.promise);
    client.setQueryData(chatsQuery.queryKey, [summary(3, 2)]);
    client.setQueryData(chatQuery(CHAT_ID).queryKey, chatContents([userLine(1, "hi")]));
    await openChat();
    await settle();
    expect(mark).not.toHaveBeenCalled();
    expect(unread()).toBe(2);

    await settle(() => reading.resolve(READ));
    await soon(() => {
      expect(mark.mock.calls).toEqual([[CHAT_ID, 3]]);
      expect(unread()).toBe(0);
    });
  });

  test("cancels an in-flight chats poll and refreshes after markChatRead settles", async () => {
    const stalePoll = Promise.withResolvers<readonly LocalChatSummary[]>();
    const marking = Promise.withResolvers<void>();
    list.mockReturnValueOnce(stalePoll.promise);
    mark.mockReturnValue(marking.promise);
    client.setQueryData(chatsQuery.queryKey, [summary(3, 2)]);
    await openChat();
    await settle();

    await soon(() => expect(list.mock.calls[0]?.[0]?.aborted).toBe(true));
    await settle(() => stalePoll.resolve([summary(3, 2)]));
    expect(unread()).toBe(0);

    list.mockResolvedValue([summary(3, 0)]);
    await settle(() => marking.resolve());
    await soon(() => {
      expect(list).toHaveBeenCalledTimes(2);
      expect(unread()).toBe(0);
    });
  });

  test("refreshes chats if a poll started while markChatRead was in flight", async () => {
    const reading = Promise.withResolvers<ChatContents>();
    const marking = Promise.withResolvers<void>();
    const midPoll = Promise.withResolvers<readonly LocalChatSummary[]>();
    read.mockReturnValue(reading.promise);
    mark.mockReturnValue(marking.promise);
    await openChat();
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    await settle(() => reading.resolve(READ));
    await soon(() => expect(unread()).toBe(0));

    // Trigger a list poll while POST /read is still in flight.
    list.mockReturnValueOnce(midPoll.promise).mockResolvedValue([summary(3, 0)]);
    void client.invalidateQueries({ queryKey: chatsQuery.queryKey, exact: true });
    await settle(() => marking.resolve());
    await settle(() => midPoll.resolve([summary(3, 2)]));
    await soon(() => {
      expect(list).toHaveBeenCalledTimes(3);
      expect(unread()).toBe(0);
    });
  });

  test("handles an in-flight initial chats load without erroring and refreshes after markChatRead", async () => {
    const initialPoll = Promise.withResolvers<readonly LocalChatSummary[]>();
    list.mockReturnValueOnce(initialPoll.promise).mockResolvedValue([summary(3, 0)]);
    await openChat();
    await settle();
    expect(client.getQueryState(chatsQuery.queryKey)?.status).toBe("pending");

    await settle(() => initialPoll.resolve([summary(3, 1)]));
    await soon(() => {
      expect(list).toHaveBeenCalledTimes(2);
      expect(unread()).toBe(0);
    });
  });

  test("retries markChatRead while the chat stays open after a transient failure", async () => {
    vi.useFakeTimers();
    try {
      mark.mockRejectedValueOnce(new Error("temporary failure"));
      client.setQueryData(chatsQuery.queryKey, [summary(3, 2)]);
      await openChat();
      await mounted?.act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mark).toHaveBeenCalledTimes(1);

      await mounted?.act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(mark).toHaveBeenCalledTimes(2);
      expect(unread()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
