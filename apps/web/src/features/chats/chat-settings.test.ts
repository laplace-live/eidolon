// Chat Settings' Task Display and Wait While I Type fields: rendered to markup, with the macros
// stubbed.
import type { ChatDisplay } from "@eidolon/chat";
import { createElement } from "react";
import { expect, test } from "vitest";
import { markup, textOf } from "@/test/app";
import { chainLimitChoices, DisplayField, WaitWhileTypingField } from "./chat-settings";
import { DISPLAY_HELP } from "./labels";

const field = (display: ChatDisplay | null, fallback: ChatDisplay): string =>
  markup(createElement(DisplayField, { id: "chat-1", display, fallback }));

/** The label of the item pressed, or null. */
const chosen = (html: string): string | null =>
  /aria-checked="true"[^>]*>([^<]+)</.exec(html)?.[1] ?? null;

const LABELS = { focus: "Focus", normal: "Normal", verbose: "Verbose" } as const;

test("a chat that sets no display names the app's it follows, and none is chosen", () => {
  const html = field(null, "verbose");
  expect(html).toContain("Until you choose, this chat follows Settings: Verbose.");
  expect(chosen(html)).toBeNull();
  expect(html).toContain("You can also type /focus, /normal or /verbose in the message box.");
});

test("a chat's own display is chosen, and says what it shows", () => {
  for (const display of ["focus", "normal", "verbose"] as const) {
    const html = field(display, "normal");
    expect(chosen(html)).toBe(LABELS[display]);
    expect(textOf(html)).toContain(DISPLAY_HELP[display].message);
    expect(html).not.toContain("Until you choose");
  }
});

test("Wait While I Type is a switch, on as the chat's setting says", () => {
  const field = (waitWhileTyping: boolean) =>
    markup(createElement(WaitWhileTypingField, { id: "chat-1", waitWhileTyping }));
  const on = field(true);
  expect(on).toContain("Wait While I Type");
  expect(on).toContain("everyone waits until you stop typing for a moment");
  expect(on).toMatch(/role="switch" aria-checked="true"/);
  expect(field(false)).toMatch(/role="switch" aria-checked="false"/);
});

test("chainLimitChoices shows the presets and preserves an older custom value", () => {
  expect(chainLimitChoices(5)).toEqual(["0", "1", "5", "10", "100"]);
  expect(chainLimitChoices(3)).toEqual(["0", "1", "3", "5", "10", "100"]);
});
