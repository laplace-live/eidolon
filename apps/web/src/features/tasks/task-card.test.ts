// A task's card: the steps it opens as the chat's display says, and its details. Rendered to markup,
// with the macros stubbed.
import type { ChatDisplay } from "@eidolon/chat";
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { describe, expect, test } from "vitest";
import type { TaskSnapshot } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { statusQuery } from "@/lib/query";
import { markup, textOf } from "@/test/app";
import { HEALTHY } from "@/test/status";
import { task } from "@/test/tasks";
import { chatTasksQuery } from "./queries";
import { TaskCard } from "./task-card";

const CHAT = "chat-1";

/** The markup of `shown`'s card, with the chat's tasks `tasks`. */
function card(
  shown: TaskSnapshot,
  {
    display = "normal",
    tasks = [shown],
    final = null,
  }: {
    readonly display?: ChatDisplay;
    readonly tasks?: readonly TaskSnapshot[];
    readonly final?: { readonly seq: number; readonly result: Record<string, unknown> } | null;
  } = {},
): string {
  const client = new QueryClient();
  client.setQueryData(statusQuery.queryKey, HEALTHY);
  client.setQueryData(chatTasksQuery(CHAT).queryKey, { tasks: [...tasks] });
  const { goal, folder } = shown.brief;
  const persona = "milky-green";
  const call = { seq: 3, callId: "c1", persona, goal, folder, task: shown.id, final };
  const item = { kind: "task", seq: 3, persona, task: shown.id, call } as never;
  return markup(createElement(TaskCard, { chatId: CHAT, item, display }), { client });
}

test("a card whose task is gone lists the files its end named, and how many more it wrote", () => {
  const files = ["/Users/me/site/a.html", "/Users/me/site/b.css"];
  const result = { status: "succeeded", report: "Done.", files, moreFiles: 48, spentUsd: 0.1 };
  const html = card(task(4, "succeeded"), { tasks: [], final: { seq: 9, result } });
  expect(html).toContain("a.html");
  expect(html).toContain("and 48 more");
});

test("only the newest running task's card opens its steps by itself, and only in verbose", () => {
  const older = task(1, "running");
  const newest = task(2, "running");
  const waiting = task(3, "waiting");
  const done = task(4, "succeeded");
  const tasks = [older, newest, waiting, done];
  const opens = (shown: TaskSnapshot, display: ChatDisplay) => {
    const html = card(shown, { display, tasks });
    const open = html.includes('role="log" aria-label="Steps"');
    expect(html).toContain(`aria-expanded="${open}"`);
    return open;
  };
  expect(tasks.filter((shown) => opens(shown, "verbose"))).toEqual([newest]);
  expect(opens(newest, "normal")).toBe(false);
  expect(opens(newest, "focus")).toBe(false);
});

test("a card that waits says so and answers nothing: the waiting bar does", () => {
  const action = { kind: "command", command: "npm test" } as const;
  const pending = { kind: "approval", id: "q1", at: 1000, call: "c5", action } as const;
  const html = card(task(5, "waiting", { pending }));
  expect(textOf(html)).toContain("Waiting for You");
  expect(html).not.toContain("data-answer");
});

describe("the card's details", () => {
  test("names the kind she gave the task before its model, and none for any other", () => {
    const said = textOf(card(task(6, "running", { profile: "coding" })));
    expect(said).toContain("Kind Coding Model test/model");
    expect(textOf(card(task(7, "running")))).not.toContain("Kind");
  });

  test("says what it spent, when it asks next and that some of it has no known price, both at once", () => {
    const spend = (more: Partial<TaskSnapshot>) =>
      /Spent (.*?) Show Steps/.exec(
        textOf(card(task(8, "running", { spentUsd: 0.25, spendPauseUsd: 1, ...more }))),
      )?.[1];
    expect(spend({})).toBe("$0.25 · asks at $1.00");
    expect(spend({ unpriced: "no price for test/model" })).toBe(
      "$0.25 · asks at $1.00 · some of it has no known price",
    );
  });

  test("says the owner let it do anything, on an ended task too, since it goes on that way", () => {
    for (const status of ["running", "succeeded"] as const) {
      expect(card(task(9, status, { full: true }))).toContain("data-full");
    }
    expect(card(task(9, "succeeded"))).not.toContain("data-full");
  });

  test("lists its commands in the background, each escaped on one line with when its timeout stops it", () => {
    const endsAt = Date.UTC(2026, 10, 17, 14, 32, 5);
    const command = { id: 3, command: "npm run dev\u200B", startedAt: endsAt - 120_000, endsAt };
    const html = card(task(8, "running", { background: [command] }));
    expect(textOf(html)).toContain("In the Background");
    expect(html).toContain("npm run dev");
    expect(html).toContain("\\u{200B}</mark>");
    expect(textOf(html)).toContain(`Stops at ${formatClock(endsAt, "en")}`);
    // An ended task's are stopped already.
    const ended = card(task(8, "succeeded", { background: [command] }));
    expect(textOf(ended)).not.toContain("In the Background");
  });

  test("says which MCP servers didn't start, and how many tools of one were left out", () => {
    const failed = [
      { server: "github", error: "github needs GITHUB_TOKEN" },
      { error: "/home/mcp.json isn't valid JSON" },
    ];
    const left = [{ server: "big", count: 12 }];
    const said = textOf(card(task(9, "running", { mcp: { failed, left } })));
    expect(said).toContain(
      "github didn't start, so this task works without it: github needs GITHUB_TOKEN",
    );
    expect(said).toContain("This task works without MCP servers: /home/mcp.json isn't valid JSON");
    expect(said).toContain(
      "12 of big's tools were left out: list the ones tasks need in its tools in mcp.json.",
    );
  });
});
