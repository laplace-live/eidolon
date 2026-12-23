// The call bar shows the tab's call wherever no view of it is mounted, and keeps an ending's reason
// until Close.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { expect, test } from "vitest";
import { statusQuery } from "@/lib/query";
import { classesOf, markup } from "@/test/app";
import { DROPPED, HUNG_UP, inCall, LIVE, MILKY } from "@/test/call";
import { CallBar } from "./call-bar";
import type { CallPhase } from "./phase";
import { chatTarget } from "./target";

function render(phase: CallPhase, shown: boolean): string {
  const client = new QueryClient();
  client.setQueryData(statusQuery.queryKey, {
    persona: { id: "milky-green", voice: { ok: true } },
    lastSessionError: null,
  } as never);
  const call = { phase, shown, target: chatTarget("c1", MILKY, null) };
  return markup(inCall(createElement(CallBar), call), { client });
}

test("hides while a view shows the call", () => {
  expect(render(LIVE, true)).toBe("");
});

test("shows a live call on any other page, or on its own page while that throws", () => {
  const bar = render(LIVE, false);
  const section = bar.match(/<section[^>]*>/)?.[0] ?? "";
  expect(section).toContain('aria-label="Ongoing Call"');
  expect(classesOf(section)).toContain("mt-auto");
  expect(bar).not.toContain("data-window-drag");
  expect(bar).toMatch(/<a [^>]*href="\/chats\/c1"[^>]*>.*Return to Call.*<\/a>/);
  expect(bar).toContain("Hang Up");
  expect(bar).not.toMatch(/>Call</);
});

test("keeps a call that ended on its own, with its reason, until Close", () => {
  const bar = render(DROPPED, false);
  expect(bar).toContain('aria-label="Close"');
  expect(bar).toContain("The connection dropped.");
  expect(bar).toMatch(/<a [^>]*href="\/chats\/c1"[^>]*>.*Return to Call.*<\/a>/);
  expect(bar).not.toContain("Hang Up");
});

test("leaves nothing of a call the viewer hung up", () => {
  expect(render(HUNG_UP, false)).toBe("");
  expect(render(HUNG_UP, true)).toBe("");
});
