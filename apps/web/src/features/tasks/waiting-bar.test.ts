// The waiting bar asks a task's question whole, with the only answers to it, and the Tasks list
// says it in a line: rendered to markup, with the macros stubbed.
import { QueryClient } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { expect, test } from "vitest";
import type { TaskAction, TaskPending, TaskSnapshot } from "@/lib/api";
import { statusQuery } from "@/lib/query";
import { markup, textOf } from "@/test/app";
import { HEALTHY } from "@/test/status";
import { task } from "@/test/tasks";
import { useWaitingText } from "./question";
import { WaitingBar } from "./waiting-bar";

/** `element`'s markup while Assistant Mode is as `mode` says. */
function rendered(element: ReactElement, mode = {}): string {
  const client = new QueryClient();
  const assistant = { ...HEALTHY.assistant, ...mode };
  client.setQueryData(statusQuery.queryKey, { ...HEALTHY, assistant });
  return markup(element, { client });
}

/** The bar's markup for a waiting task with `more`, while Assistant Mode is as `mode` says. */
const bar = (more: Partial<TaskSnapshot>, others = 0, mode = {}): string =>
  rendered(
    createElement(WaitingBar, { task: task(1, "waiting", more), others, onShow: () => {} }),
    mode,
  );

const asking = (
  action: TaskAction,
  more: Partial<Extract<TaskPending, { kind: "approval" }>> = {},
): Partial<TaskSnapshot> => ({
  pending: { kind: "approval", id: "q1", at: 1000, call: "c9", action, ...more },
});

/** The bar's markup while its task asks about `action`. */
const about = (...asks: Parameters<typeof asking>): string => bar(asking(...asks));

/** Each answer's value and label in `html`, in order. */
const answersOf = (html: string): string[][] =>
  [...html.matchAll(/data-answer="([\w-]+)"[^>]*>(?:<[^>]+>)*([^<]+)</g)].map(
    ([, answer, label]) => [answer as string, (label as string).replaceAll("&#x27;", "'")],
  );

test("the Tasks list says in a line what a task waits for, and leaves the command or the code to the bar", () => {
  const Line = ({ asks }: { readonly asks: TaskSnapshot }) => useWaitingText(asks);
  const line = (more: Partial<TaskSnapshot>) =>
    textOf(rendered(createElement(Line, { asks: task(1, "waiting", more) })));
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
  const html = about({ kind: "command", command: "echo ok\u202E; rm -rf ~/x" });
  const said = textOf(html);
  expect(said).toContain("Let it run this command?");
  // Its size, so a tail out of the box's view is never news.
  expect(said).toContain("20 characters");
  expect(said).toContain("It runs as you in /Users/me/site, with bash and no sandbox.");
  // The bidi control would turn the rest around on screen: it shows spelled out instead.
  expect(html).toContain("\\u{202E}</mark>");
  expect(html).not.toContain("\u202E");
  expect(html).toContain("; rm -rf ~/x");
  const box = /<pre data-command="[^"]*" class="([^"]*)"/.exec(html)?.[1]?.split(" ") ?? [];
  expect(box).toContain("overflow-y-auto");
  expect(box).toContain("whitespace-pre-wrap");
  expect(answersOf(html)).toEqual([
    ["deny", "Deny"],
    ["allow-all", "Allow All"],
    ["allow", "Allow"],
  ]);
  const powershell = { kind: "command", command: "dir", shell: "powershell" } as const;
  expect(textOf(about(powershell))).toContain("with PowerShell and no sandbox");
});

test("a tall question scrolls in the bar, and its answers stay in view under it", () => {
  const html = about({ kind: "command", command: "npm test" });
  // The bar's own bound, and what the question is about in a part that scrolls inside it.
  expect(html).toMatch(/<section[^>]*class="[^"]*\bmax-h-\[50dvh\]/);
  const scrolls = /<div class="flex min-h-0 [^"]*\boverflow-y-auto\b[^"]*">/.exec(html);
  const after = html.indexOf('<div class="flex shrink-0 flex-wrap');
  expect(scrolls?.index).toBeLessThan(html.indexOf("<pre data-command"));
  expect(after).toBeGreaterThan(html.indexOf("</pre>"));
  expect(html.indexOf("data-answer")).toBeGreaterThan(after);
});

test("a question Approve for Me's review sent says what the review saw in it", () => {
  const command = { kind: "command", command: "rm -rf ~/Photos" } as const;
  const risk = "It could delete or overwrite something of yours for good.";
  expect(textOf(about(command, { review: "delete" }))).toContain(risk);
  expect(textOf(about(command, { review: "failed" }))).toContain("The review didn't answer");
  expect(about(command)).not.toContain("data-review");
});

test("a file outside its folders shows its path, and the folder an Allow opens with it", () => {
  const said = textOf(about({ kind: "write", path: "/Users/me/x/a.md", folder: "/Users/me/x" }));
  expect(said).toContain("Let it write outside its folders?");
  expect(said).toContain("/Users/me/x/a.md");
  expect(said).toContain(
    "Allow also lets it write anything else in /Users/me/x for the rest of this task.",
  );
  // Right in home: that file alone.
  expect(textOf(about({ kind: "write", path: "/Users/me/.zshrc" }))).not.toContain(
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
  const html = about(write);
  const said = textOf(html);
  expect(said).toContain("Let it run write_file on fs?");
  expect(said).toContain("The server says this tool only reads.");
  expect(textOf(about({ ...write, hint: "destructive" }))).toContain(
    "The server says this tool can change or delete things.",
  );
  // Shortest first, as the server listed them: the path is never hidden behind the content.
  expect(html.indexOf('data-argument="path"')).toBeLessThan(
    html.indexOf('data-argument="content"'),
  );
  expect(said).toContain("path 8 characters ~/.zshrc");
  expect(said).toContain(`content 3,000 characters · 40 lines ${"y".repeat(300)}…`);
  expect(said).toContain("Show All");
  expect(textOf(about({ ...write, args: [], hint: undefined }))).toContain(
    "It sends no arguments.",
  );
});

test("a tool call's argument names are spelled out too, since the worker writes them", () => {
  const hidden = { ...write, args: [{ name: "path\u202E", head: "x", chars: 1, lines: 1 }] };
  const shown = /data-argument="[^"]*"><dt[^>]*>(.*?)<\/dt>/.exec(about(hidden))?.[1] ?? "";
  expect(shown).toContain("\\u{202E}</mark>");
  expect(shown).not.toContain("\u202E");
});

test("a page at an address it put together shows the address whole, and the site Allow opens", () => {
  const said = textOf(about({ kind: "fetch", url: "https://a.com/?q=secret" }));
  expect(said).toContain("Let it open this page?");
  expect(said).toContain("https://a.com/?q=secret");
  expect(said).toContain("Allow also lets it open anything else on a.com");
});

test("its spend asks to go on, to stop asking, or to stop", () => {
  const html = bar({
    pending: { kind: "spend", id: "q2", at: 1000, spentUsd: 10.02 },
    spendPauseUsd: 10,
  });
  expect(textOf(html)).toContain("It has spent $10.02. Let it go on?");
  expect(textOf(html)).toContain("It asks each time it spends another $10.00.");
  expect(answersOf(html)).toEqual([
    ["deny", "Stop Task"],
    ["allow-all", "Don't Ask Again"],
    ["allow", "Go On"],
  ]);
});

test("an interrupted task has Continue, which waits for Assistant Mode", () => {
  const ready = bar({ status: "interrupted" });
  expect(answersOf(ready)).toEqual([["continue", "Continue"]]);
  expect(ready).not.toMatch(/data-answer="continue"[^>]*disabled/);
  const off = bar({ status: "interrupted" }, 0, { enabled: false });
  expect(off).toMatch(
    /<button[^>]*disabled=""[^>]*data-answer="continue"|data-answer="continue"[^>]*disabled=""/,
  );
  expect(textOf(off)).toContain("Assistant Mode is off, so this task can't go on.");
});

test("it names the task, and how many more wait their turn", () => {
  const said = textOf(bar({ status: "interrupted" }, 2));
  expect(said).toContain("goal 1");
  expect(said).toContain("2 more waiting");
  expect(textOf(bar({ status: "interrupted" }))).not.toContain("more waiting");
});
