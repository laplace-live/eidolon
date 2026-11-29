// Chat Settings' Task Display and Wait While I Type fields: rendered to markup, with the macros
// stubbed.
import type { ChatDisplay } from "@eidolon/chat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { linguiMacro, linguiReactMacro } from "@/test/lingui-macro";

vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@lingui/react/macro", linguiReactMacro);
const { chainLimitChoices, DisplayField, WaitWhileTypingField } = await import("./chat-settings");
const { DISPLAY_HELP } = await import("./labels");

function field(display: ChatDisplay | null, fallback: ChatDisplay): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(DisplayField, { id: "chat-1", display, fallback }),
    ),
  );
}

/** The label of the item pressed, or null. */
const chosen = (markup: string): string | null =>
  /aria-checked="true"[^>]*>([^<]+)</.exec(markup)?.[1] ?? null;

const LABELS = { focus: "Focus", normal: "Normal", verbose: "Verbose" } as const;

test("a chat that sets no display names the app's it follows, and none is chosen", () => {
  const markup = field(null, "verbose");
  expect(markup).toContain("Until you choose, this chat follows Settings: Verbose.");
  expect(chosen(markup)).toBeNull();
  expect(markup).toContain("You can also type /focus, /normal or /verbose in the message box.");
});

test("a chat's own display is chosen, and says what it shows", () => {
  for (const display of ["focus", "normal", "verbose"] as const) {
    const markup = field(display, "normal");
    expect(chosen(markup)).toBe(LABELS[display]);
    expect(markup).toContain(DISPLAY_HELP[display].message?.replaceAll("'", "&#x27;") ?? "?");
    expect(markup).not.toContain("Until you choose");
  }
});

test("Wait While I Type is a switch, on as the chat's setting says", () => {
  const markup = (waitWhileTyping: boolean) =>
    renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(WaitWhileTypingField, { id: "chat-1", waitWhileTyping }),
      ),
    );
  const on = markup(true);
  expect(on).toContain("Wait While I Type");
  expect(on).toContain("everyone waits until you stop typing for a moment");
  expect(on).toMatch(/role="switch" aria-checked="true"/);
  expect(markup(false)).toMatch(/role="switch" aria-checked="false"/);
});

test("chainLimitChoices shows the presets and preserves an older custom value", () => {
  expect(chainLimitChoices(5)).toEqual(["0", "1", "5", "10", "100"]);
  expect(chainLimitChoices(3)).toEqual(["0", "1", "3", "5", "10", "100"]);
});
