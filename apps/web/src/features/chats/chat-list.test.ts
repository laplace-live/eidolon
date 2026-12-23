import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { describe, expect, test } from "vitest";
import { personasQuery } from "@/components/settings-form/queries";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { LocalChatSummary, Status } from "@/lib/api";
import { statusQuery } from "@/lib/query";
import { markup } from "@/test/app";
import { MILKY } from "@/test/call";
import { SidebarChats } from "./chat-list";
import { CHATS_ACTIVE_POLL_MS, CHATS_IDLE_POLL_MS, chatsPoll, chatsQuery } from "./queries";

function renderSidebar(chats: readonly LocalChatSummary[], path = "/"): string {
  const client = new QueryClient();
  client.setQueryData(personasQuery.queryKey, {
    active: MILKY.id,
    personas: [{ ...MILKY, template: true, own: false }],
  });
  client.setQueryData(statusQuery.queryKey, { persona: MILKY } as unknown as Status);
  client.setQueryData(chatsQuery.queryKey, chats);
  return markup(createElement(SidebarProvider, null, createElement(SidebarChats)), {
    client,
    path,
  });
}

function itemMarkup(sidebar: string, chatId: string): string {
  const at = sidebar.indexOf(`href="/chats/${chatId}"`);
  expect(at).toBeGreaterThan(-1);
  return sidebar.slice(sidebar.lastIndexOf("<li ", at), sidebar.indexOf("</li>", at));
}

describe("chatsPoll", () => {
  test("polls fast while any chat is active and slowly when all chats are idle", () => {
    expect(chatsPoll(undefined)).toBe(false);
    expect(chatsPoll([])).toBe(CHATS_IDLE_POLL_MS);
    expect(chatsPoll([{ active: false }, { active: false }])).toBe(CHATS_IDLE_POLL_MS);
    expect(chatsPoll([{ active: false }, { active: true }])).toBe(CHATS_ACTIVE_POLL_MS);
  });
});

describe("SidebarChats unread badges", () => {
  const base = {
    title: null,
    participants: [MILKY.id],
    createdAt: 1000,
    updatedAt: 2000,
    lastText: "新消息",
    lastSeq: 4,
    active: false,
  };

  test("renders unread pill, sr-only label, and collapsed dot for unread chats not currently open", () => {
    const unreadId = "01900000-0000-7000-8000-000000000001";
    const cappedId = "01900000-0000-7000-8000-000000000002";
    const openId = "01900000-0000-7000-8000-000000000003";
    const readId = "01900000-0000-7000-8000-000000000004";

    const html = renderSidebar(
      [
        { ...base, id: unreadId, unread: 3 },
        { ...base, id: cappedId, unread: 120 },
        { ...base, id: openId, unread: 5 },
        { ...base, id: readId, unread: 0 },
      ],
      `/chats/${openId}`,
    );

    const unreadRow = itemMarkup(html, unreadId);
    expect(unreadRow).toContain("data-unread-count");
    expect(unreadRow).toContain(">3<");
    expect(unreadRow).toContain(", 3 unread");
    expect(unreadRow).toContain("data-unread-dot");

    const cappedRow = itemMarkup(html, cappedId);
    expect(cappedRow).toContain(">99+<");
    expect(cappedRow).toContain(", 120 unread");

    const openRow = itemMarkup(html, openId);
    expect(openRow).not.toContain("data-unread-count");
    expect(openRow).not.toContain("data-unread-dot");

    const readRow = itemMarkup(html, readId);
    expect(readRow).not.toContain("data-unread-count");
    expect(readRow).not.toContain("data-unread-dot");
  });
});
