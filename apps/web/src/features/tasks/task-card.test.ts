// A task's card: the steps it opens as the chat's display says, and its details. Rendered to markup,
// with the macros stubbed.
import type { ChatDisplay } from "@eidolon/chat";
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { Router, type RouterOptions } from "wouter";
import type { TaskSnapshot, TaskStatus } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { statusQuery } from "@/lib/query";
import { linguiMacro, linguiReactMacro } from "@/test/lingui-macro";

vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@lingui/react/macro", linguiReactMacro);
const { TaskCard } = await import("./task-card");
const { chatTasksQuery } = await import("./queries");

const CHAT = "chat-1";

function task(n: number, status: TaskStatus): TaskSnapshot {
  return {
    v: 1,
    id: `0190f5c8-0000-7000-8000-00000000a00${n}`,
    createdAt: 1000 + n,
    status,
    chat: { id: CHAT, persona: "milky-green", call: `c${n}` },
    brief: { goal: `goal ${n}`, folder: "/Users/me/site" },
    model: { account: "openrouter", model: "test/model" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
  };
}

/** The markup of `shown`'s card, with the chat's tasks `tasks`. */
function card(
  display: ChatDisplay,
  tasks: readonly TaskSnapshot[],
  shown: TaskSnapshot,
  final: { readonly seq: number; readonly result: Record<string, unknown> } | null = null,
  mode: { readonly enabled: boolean; readonly ready: boolean } = { enabled: true, ready: true },
): string {
  const client = new QueryClient();
  client.setQueryData(statusQuery.queryKey, {
    assistant: {
      ...mode,
      problem: null,
      running: 0,
      search: { on: false, problem: null },
      kinds: { quick: null, coding: null, research: null },
    },
  } as never);
  client.setQueryData(chatTasksQuery(CHAT).queryKey, { tasks });
  const item = {
    kind: "task",
    seq: 3,
    persona: "milky-green",
    task: shown.id,
    call: {
      seq: 3,
      callId: "c1",
      persona: "milky-green",
      goal: shown.brief.goal,
      folder: shown.brief.folder,
      task: shown.id,
      final,
    },
  } as never;
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  return renderToStaticMarkup(
    createElement(
      Router as FunctionComponent<RouterOptions>,
      { ssrPath: "/" },
      createElement(
        I18nProvider,
        { i18n },
        createElement(
          QueryClientProvider,
          { client },
          createElement(TaskCard, { chatId: CHAT, item, display }),
        ),
      ),
    ),
  );
}

const STEPS = 'role="log" aria-label="Steps"';
const opens = (markup: string) => markup.includes(STEPS) && markup.includes('aria-expanded="true"');

const older = task(1, "running");
const newest = task(2, "running");
const waiting = task(3, "waiting");
const done = task(4, "succeeded");
const tasks = [older, newest, waiting, done];

test("a card whose task is gone lists the files its end named, and how many more it wrote", () => {
  const files = ["/Users/me/site/a.html", "/Users/me/site/b.css"];
  const result = { status: "succeeded", report: "Done.", files, moreFiles: 48, spentUsd: 0.1 };
  const markup = card("normal", [], done, { seq: 9, result });
  expect(markup).toContain("a.html");
  expect(markup).toContain("and 48 more");
});

test("in verbose, only the newest running task's card opens its steps", () => {
  expect(opens(card("verbose", tasks, newest))).toBe(true);
  for (const other of [older, waiting, done]) {
    expect([other.status, opens(card("verbose", tasks, other))]).toEqual([other.status, false]);
  }
});

test("in normal and focus, no card opens its steps by itself", () => {
  for (const display of ["normal", "focus"] as const) {
    for (const shown of tasks) {
      const markup = card(display, tasks, shown);
      expect([display, shown.status, markup.includes(STEPS)]).toEqual([
        display,
        shown.status,
        false,
      ]);
      expect(markup).toContain('aria-expanded="false"');
    }
  }
});

/** `markup`'s text, its tags dropped and its entities read. */
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

test("a card that waits says so and answers nothing: the waiting bar does", () => {
  const action = { kind: "command", command: "npm test" } as const;
  const shown: TaskSnapshot = {
    ...task(5, "waiting"),
    pending: { kind: "approval", id: "q1", at: 1000, call: "c5", action },
  };
  const markup = card("normal", [shown], shown);
  expect(text(markup)).toContain("Waiting for You");
  expect(markup).not.toContain("data-answer");
});

describe("the card's details", () => {
  test("names the kind she gave the task before its model, and none for any other", () => {
    const coding = { ...task(6, "running"), profile: "coding" } as const;
    const said = text(card("normal", [coding], coding));
    expect(said).toContain("Kind Coding Model test/model");
    const other = task(7, "running");
    expect(text(card("normal", [other], other))).not.toContain("Kind");
  });

  test("says what it spent, when it asks next and that some of it has no known price, both at once", () => {
    const spent = { ...task(10, "running"), spentUsd: 0.25, spendPauseUsd: 1 };
    const spend = (shown: TaskSnapshot) =>
      /Spent (.*?) Show Steps/.exec(text(card("normal", [shown], shown)))?.[1];
    expect(spend(spent)).toBe("$0.25 · asks at $1.00");
    const unpriced = { ...spent, unpriced: "no price for test/model" };
    expect(spend(unpriced)).toBe("$0.25 · asks at $1.00 · some of it has no known price");
  });

  test("says the owner let it do anything, on an ended task too, since it goes on that way", () => {
    for (const status of ["running", "succeeded"] as const) {
      const full = { ...task(11, status), full: true } as const;
      expect(card("normal", [full], full)).toContain("data-full");
    }
    const asks = task(12, "succeeded");
    expect(card("normal", [asks], asks)).not.toContain("data-full");
  });

  test("lists its commands in the background, each escaped on one line with when its timeout stops it", () => {
    const endsAt = Date.UTC(2026, 10, 17, 14, 32, 5);
    const running = {
      ...task(8, "running"),
      background: [{ id: 3, command: "npm run dev\u200B", startedAt: endsAt - 120_000, endsAt }],
    };
    const markup = card("normal", [running], running);
    expect(text(markup)).toContain("In the Background");
    expect(markup).toContain("npm run dev");
    expect(markup).toContain("\\u{200B}</mark>");
    expect(text(markup)).toContain(`Stops at ${formatClock(endsAt, "en")}`);
    // An ended task's are stopped already.
    const done = { ...running, status: "succeeded" } as const;
    expect(text(card("normal", [done], done))).not.toContain("In the Background");
  });

  test("says which MCP servers didn't start, and how many tools of one were left out", () => {
    const shown = {
      ...task(9, "running"),
      mcp: {
        failed: [
          { server: "github", error: "github needs GITHUB_TOKEN" },
          { error: "/home/mcp.json isn't valid JSON" },
        ],
        left: [{ server: "big", count: 12 }],
      },
    };
    const said = text(card("normal", [shown], shown));
    expect(said).toContain(
      "github didn't start, so this task works without it: github needs GITHUB_TOKEN",
    );
    expect(said).toContain("This task works without MCP servers: /home/mcp.json isn't valid JSON");
    expect(said).toContain(
      "12 of big's tools were left out: list the ones tasks need in its tools in mcp.json.",
    );
  });
});
