// The dock offers her model, and with it the screen, only while a call that opened as video is up,
// and the header's Call waits while the tab's call is elsewhere.
import { createElement } from "react";
import { afterEach, expect, test } from "vitest";
import type { CallPhase } from "@/features/call/phase";
import { chatTarget } from "@/features/call/target";
import { type MountedApp, markup, mountApp } from "@/test/app";
import { castMember, DROPPED, inCall, LIVE, MILKY } from "@/test/call";
import { showMenus } from "@/test/parts";
import { CallButton, CallDock } from "./call-dock";

const KURO = castMember("kuro", "黑川茶茶", "茶茶");

let mounted: MountedApp | null = null;

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

function dock(phase: CallPhase, video: boolean): string {
  return markup(
    inCall(createElement(CallDock, { status: undefined, onCallAgain: () => {} }), {
      phase,
      video,
      target: chatTarget("c1", MILKY, null),
      layout: "dock",
      shown: true,
    }),
  );
}

test("a call up with her model offers Expand, which holds her stage", () => {
  const live = dock(LIVE, true);
  expect(live).toContain('aria-label="Call with 奶绿"');
  expect(live).toMatch(/<button [^>]*aria-label="Expand"/);
  expect(live).toContain("Hang Up");
});

test("a call whose stages all failed or found none offers no Expand", () => {
  expect(dock(LIVE, false)).not.toContain('aria-label="Expand"');
});

test("the dock's region can take the focus the screen or the bar's Return to Call leaves", () => {
  for (const video of [true, false]) {
    const region = dock(LIVE, video).match(/<section [^>]*>/)?.[0] ?? "";
    expect(region).toContain('aria-label="Call with 奶绿"');
    expect(region).toContain('tabindex="-1"');
  }
});

test("a call that ended never offers Expand, but Call Again and Close", () => {
  const ended = dock(DROPPED, true);
  expect(ended).not.toContain('aria-label="Expand"');
  expect(ended).toContain("Call Again");
  expect(ended).toContain('aria-label="Close"');
  expect(ended).not.toContain("Hang Up");
});

const button = (props: Partial<Parameters<typeof CallButton>[0]>) =>
  createElement(CallButton, {
    personas: [MILKY, KURO],
    groupCall: true,
    disabled: false,
    onCall: () => {},
    ...props,
  });

test("the header's Call waits, with no menu, while the tab's call is elsewhere", () => {
  const unavailable = "You're already in a call. Hang up first.";
  for (const personas of [[MILKY], [MILKY, KURO]]) {
    const waiting = markup(button({ personas, unavailable }));
    expect(waiting).toMatch(/<button [^>]*aria-disabled="true"[^>]*>.*Call.*<\/button>/);
    expect(waiting).not.toContain("aria-haspopup");
    expect(waiting).not.toContain(" disabled=");
  }
  expect(markup(button({}))).toContain("aria-haspopup");
  expect(markup(button({ personas: [MILKY] }))).not.toContain("aria-disabled");
});

test("disabledPersonas disables uncallable participants and picks a callable host for Everyone", async () => {
  showMenus();
  const picks: [string, boolean][] = [];
  mounted = await mountApp(
    button({
      disabledPersonas: [MILKY.id],
      onCall: (persona, group) => picks.push([persona, group]),
    }),
  );
  const items = mounted.findAll("button", { role: "menuitem" });
  expect(items.map((item) => [item.text, item.props.disabled === true])).toEqual([
    ["Everyone", false],
    ["奶绿明前奶绿", true],
    ["茶茶黑川茶茶", false],
  ]);
  await mounted.click("Everyone");
  expect(picks).toEqual([[KURO.id, true]]);
});
