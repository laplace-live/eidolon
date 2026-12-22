// The waiting bar asks a task's question whole, with the only answers to it, and the Tasks list
// says it in a line: rendered to markup, with the macros stubbed.
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type FunctionComponent, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { Router, type RouterOptions } from "wouter";
import type { TaskAction, TaskPending, TaskSnapshot } from "@/lib/api";
import { statusQuery } from "@/lib/query";
import { linguiMacro, linguiReactMacro } from "@/test/lingui-macro";

vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@lingui/react/macro", linguiReactMacro);
const { useWaitingText } = await import("./question");
const { WaitingBar } = await import("./waiting-bar");

const READY = { enabled: true, ready: true };

/** A waiting task with `more`. */
const waits = (more: Partial<TaskSnapshot>): TaskSnapshot => ({
  v: 1,
  id: "0190f5c8-0000-7000-8000-00000000a001",
  createdAt: 1000,
  status: "waiting",
  chat: { id: "chat-1", persona: "milky-green", call: "c1" },
  brief: { goal: "写一个待办网页", folder: "/Users/me/site" },
  model: { account: "openrouter", model: "test/model" },
  grants: [],
  spendPauseUsd: 10,
  spentUsd: 0,
  files: { read: [], written: [] },
  ...more,
});

/** `element`'s markup in the app's providers, while Assistant Mode is as `mode` says. */
function rendered(element: ReactElement, mode = READY): string {
  const client = new QueryClient();
  client.setQueryData(statusQuery.queryKey, { assistant: { ...mode, problem: null } } as never);
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  return renderToStaticMarkup(
    createElement(
      Router as FunctionComponent<RouterOptions>,
      { ssrPath: "/" },
      createElement(
        I18nProvider,
        { i18n },
        createElement(QueryClientProvider, { client }, element),
      ),
    ),
  );
}

/** The bar's markup for a task with `more`, while Assistant Mode is as `mode` says. */
const bar = (more: Partial<TaskSnapshot>, others = 0, mode = READY): string =>
  rendered(createElement(WaitingBar, { task: waits(more), others, onShow: () => {} }), mode);

const asking = (
  action: TaskAction,
  more: Partial<Extract<TaskPending, { kind: "approval" }>> = {},
): Partial<TaskSnapshot> => ({
  pending: { kind: "approval", id: "q1", at: 1000, call: "c9", action, ...more },
});

/** The bar's markup while its task asks about `action`. */
const about = (...asks: Parameters<typeof asking>): string => bar(asking(...asks));

/** `markup`'s text, its tags dropped and its entities read. */
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

/** Each answer's value and label in `markup`, in order. */
const answersOf = (markup: string): string[][] =>
  [...markup.matchAll(/data-answer="([\w-]+)"[^>]*>(?:<[^>]+>)*([^<]+)</g)].map(
    ([, answer, label]) => [answer as string, (label as string).replaceAll("&#x27;", "'")],
  );

test("the Tasks list says in a line what a task waits for, and leaves the command or the code to the bar", () => {
  const Line = ({ task }: { readonly task: TaskSnapshot }) => useWaitingText(task);
  const line = (more: Partial<TaskSnapshot>) =>
    text(rendered(createElement(Line, { task: waits(more) })));
  const command = asking({ kind: "command", command: "npm test" });
  const script = { kind: "script", head: "await tools.ls({})", chars: 18, lines: 1 } as const;
  const tool = { kind: "mcp", server: "github", tool: "create_issue", args: [] } as const;
  expect([
    line(command),
    line(asking(script)),
    line(asking({ kind: "write", path: "/etc/x", folder: "/etc" })),
    line(asking(tool)),
    line(asking({ kind: "fetch", url: "https://a.com:8080/x?q=1" })),
    line({ pending: { kind: "spend", id: "q2", at: 1000, spentUsd: 1.02 } }),
    line({ status: "interrupted" }),
    line({ ...command, status: "running" }),
  ]).toEqual([
    "Waiting for your OK to run a command in /Users/me/site",
    "Waiting for your OK to run a script in /Users/me/site",
    "Waiting for your OK to write /etc/x",
    "Waiting for your OK to run create_issue on github",
    "Waiting for your OK to open a page on a.com:8080",
    "Waiting for your OK to spend more than $1.02",
    "Waiting for you to continue it",
    "",
  ]);
});

test("a command shows whole and escaped, in a box that scrolls, with its size, shell and folder, and three answers", () => {
  const markup = about({ kind: "command", command: "echo ok\u202E; rm -rf ~/x" });
  const said = text(markup);
  expect(said).toContain("Let it run this command?");
  // Its size, so a tail out of the box's view is never news.
  expect(said).toContain("20 characters");
  expect(said).toContain("It runs as you in /Users/me/site, with bash and no sandbox.");
  // The bidi control would turn the rest around on screen: it shows spelled out instead.
  expect(markup).toContain("\\u{202E}</mark>");
  expect(markup).not.toContain("\u202E");
  expect(markup).toContain("; rm -rf ~/x");
  const box = /<pre data-command="[^"]*" class="([^"]*)"/.exec(markup)?.[1]?.split(" ") ?? [];
  expect(box).toContain("overflow-y-auto");
  expect(box).toContain("whitespace-pre-wrap");
  expect(answersOf(markup)).toEqual([
    ["deny", "Deny"],
    ["allow-all", "Allow All"],
    ["allow", "Allow"],
  ]);
  const powershell = { kind: "command", command: "dir", shell: "powershell" } as const;
  expect(text(about(powershell))).toContain("with PowerShell and no sandbox");
});

test("a tall question scrolls in the bar, and its answers stay in view under it", () => {
  const markup = about({ kind: "command", command: "npm test" });
  // The bar's own bound, and what the question is about in a part that scrolls inside it.
  expect(markup).toMatch(/<section[^>]*class="[^"]*\bmax-h-\[50dvh\]/);
  const scrolls = /<div class="flex min-h-0 [^"]*\boverflow-y-auto\b[^"]*">/.exec(markup);
  const after = markup.indexOf('<div class="flex shrink-0 flex-wrap');
  expect(scrolls?.index).toBeLessThan(markup.indexOf("<pre data-command"));
  expect(after).toBeGreaterThan(markup.indexOf("</pre>"));
  expect(markup.indexOf("data-answer")).toBeGreaterThan(after);
});

test("a question Approve for Me's review sent says what the review saw in it", () => {
  const command = { kind: "command", command: "rm -rf ~/Photos" } as const;
  const risk = "It could delete or overwrite something of yours for good.";
  expect(text(about(command, { review: "delete" }))).toContain(risk);
  expect(text(about(command, { review: "failed" }))).toContain("The review didn't answer");
  expect(about(command)).not.toContain("data-review");
});

test("a file outside its folders shows its path, and the folder an Allow opens with it", () => {
  const said = text(about({ kind: "write", path: "/Users/me/x/a.md", folder: "/Users/me/x" }));
  expect(said).toContain("Let it write outside its folders?");
  expect(said).toContain("/Users/me/x/a.md");
  expect(said).toContain(
    "Allow also lets it write anything else in /Users/me/x for the rest of this task.",
  );
  // Right in home: that file alone.
  expect(text(about({ kind: "write", path: "/Users/me/.zshrc" }))).not.toContain(
    "anything else in",
  );
});

const write = {
  kind: "mcp",
  server: "fs",
  tool: "write_file",
  args: [
    { name: "path", head: "~/.zshrc", chars: 8, lines: 1 },
    { name: "content", head: "y".repeat(300), chars: 3000, lines: 40 },
  ],
  hint: "read-only",
} as const satisfies TaskAction;

test("a tool call lists every argument with its size, cut ones marked, and the server's claim", () => {
  const markup = about(write);
  const said = text(markup);
  expect(said).toContain("Let it run write_file on fs?");
  expect(said).toContain("The server says this tool only reads.");
  // Shortest first, as the server listed them: the path is never hidden behind the content.
  expect(markup.indexOf('data-argument="path"')).toBeLessThan(
    markup.indexOf('data-argument="content"'),
  );
  expect(said).toContain("path 8 characters ~/.zshrc");
  expect(said).toContain(`content 3,000 characters · 40 lines ${"y".repeat(300)}…`);
  expect(said).toContain("Show All");
  expect(text(about({ ...write, args: [], hint: undefined }))).toContain("It sends no arguments.");
});

test("a tool call's argument names are spelled out too, since the worker writes them", () => {
  const hidden = { ...write, args: [{ name: "path\u202E", head: "x", chars: 1, lines: 1 }] };
  const shown = /data-argument="[^"]*"><dt[^>]*>(.*?)<\/dt>/.exec(about(hidden))?.[1] ?? "";
  expect(shown).toContain("\\u{202E}</mark>");
  expect(shown).not.toContain("\u202E");
});

test("a page at an address it put together shows the address whole, and the site Allow opens", () => {
  const said = text(about({ kind: "fetch", url: "https://a.com/?q=secret" }));
  expect(said).toContain("Let it open this page?");
  expect(said).toContain("https://a.com/?q=secret");
  expect(said).toContain("Allow also lets it open anything else on a.com");
});

test("its spend asks to go on, to stop asking, or to stop", () => {
  const markup = bar({
    pending: { kind: "spend", id: "q2", at: 1000, spentUsd: 10.02 },
    spentUsd: 10.02,
  });
  expect(text(markup)).toContain("It has spent $10.02. Let it go on?");
  expect(text(markup)).toContain("It asks each time it spends another $10.00.");
  expect(answersOf(markup)).toEqual([
    ["deny", "Stop Task"],
    ["allow-all", "Don't Ask Again"],
    ["allow", "Go On"],
  ]);
});

test("an interrupted task has Continue, which waits for Assistant Mode", () => {
  const ready = bar({ status: "interrupted" });
  expect(answersOf(ready)).toEqual([["continue", "Continue"]]);
  expect(ready).not.toMatch(/data-answer="continue"[^>]*disabled/);
  const off = bar({ status: "interrupted" }, 0, { enabled: false, ready: false });
  expect(off).toMatch(
    /<button[^>]*disabled=""[^>]*data-answer="continue"|data-answer="continue"[^>]*disabled=""/,
  );
  expect(text(off)).toContain("Assistant Mode is off, so this task can't go on.");
});

test("it names the task, and how many more wait their turn", () => {
  const said = text(bar({ status: "interrupted" }, 2));
  expect(said).toContain("写一个待办网页");
  expect(said).toContain("2 more waiting");
  expect(text(bar({ status: "interrupted" }))).not.toContain("more waiting");
});
