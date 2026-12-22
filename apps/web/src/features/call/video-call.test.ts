// The video screen names the call as the dock does, keeps its controls and a chat's waiting bar in
// reach, holds /call's transcript in a panel that never covers them, and offers Pop Out only where
// the desktop companion can carry the call: rendered to markup, with the macros, her picture and her
// stage stubbed.
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Router, type RouterOptions } from "wouter";
import type { Status } from "@/lib/api";
import type { EidolonDesktop } from "@/lib/desktop";
import { linguiMacro, linguiReactMacro } from "@/test/lingui-macro";
import { type CallPhase, IDLE, type PhaseEvent, reducePhase } from "./phase";
import type { CallTarget, CastMember } from "./target";
import { EMPTY_TRANSCRIPT, reduceTranscript, type Transcript } from "./transcript";

vi.doMock("@lingui/core/macro", linguiMacro);
vi.doMock("@lingui/react/macro", linguiReactMacro);
// Her picture's version store has no server snapshot, and her stage needs a browser.
vi.doMock("@/components/avatar", () => ({ PersonaAvatar: () => null }));
vi.doMock("./avatar-view", () => ({ AvatarView: () => null }));
vi.doMock("./call-tiles", () => ({ CallTiles: () => null }));
const { VideoCall } = await import("./video-call");
const { CallPresenceContext, ShellCallContext } = await import("./call-context");
const { CallSignals } = await import("./signals");
const { CallStages } = await import("./stages");
const { chatTarget, isUp, soloTarget } = await import("./target");
const { NO_CALL } = await import("./use-call");
const { TooltipProvider } = await import("@/components/ui/tooltip");

function run(...events: PhaseEvent[]): CallPhase {
  return events.reduce(reducePhase, IDLE);
}

const LIVE = run({ type: "start", at: 1 }, { type: "dial" }, { type: "ready" });
const ENDED = run(
  { type: "start", at: 1 },
  { type: "dial" },
  { type: "ready" },
  { type: "hang-up" },
  { type: "disconnected", at: 2, end: { kind: "hung-up" } },
);

const member = (id: string, name: string, shortName: string): CastMember => ({
  id,
  name,
  shortName,
  avatar: false,
  appearance: {
    model: {
      id: "tml",
      name: "TML",
      kind: "psd2live",
      sha256: "0".repeat(64),
      updatedAt: "2026-11-23T00:00:00.000Z",
    },
  },
});
const MILKY = member("milky-green", "明前奶绿", "奶绿");
const MINT = member("mint", "薄荷", "薄荷");

const STATUS = {
  persona: { id: "milky-green", voice: { ok: true } },
  lastSessionError: null,
} as unknown as Status;

interface Render {
  readonly target?: CallTarget;
  readonly phase?: CallPhase;
  readonly transcript?: Transcript;
  readonly thinking?: boolean;
  readonly botSpeaking?: boolean;
  /** The browser holds her voice back: a notice with Play. */
  readonly audioBlocked?: boolean;
  readonly props?: Partial<Parameters<typeof VideoCall>[0]>;
}

function render({
  target = chatTarget("c1", MILKY, null),
  phase = LIVE,
  transcript = EMPTY_TRANSCRIPT,
  thinking = false,
  botSpeaking = false,
  audioBlocked = false,
  props,
}: Render = {}): string {
  const signals = new CallSignals();
  const call = {
    ...NO_CALL,
    phase,
    transcript,
    wait: { thinking, stuck: false },
    botSpeaking,
    audioBlocked,
    target,
    up: isUp(phase),
    serverCall: null,
    layout: "screen" as const,
    video: true,
    shown: true,
    start: () => {},
    close: () => {},
    setLayout: () => {},
    show: () => () => {},
    signals,
    stages: new CallStages(signals),
  };
  const i18n = setupI18n({ locale: "en", messages: { en: {} } });
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(
          TooltipProvider,
          null,
          createElement(
            Router as FunctionComponent<RouterOptions>,
            { ssrPath: "/" },
            createElement(
              CallPresenceContext.Provider,
              { value: call },
              createElement(
                ShellCallContext.Provider,
                { value: call },
                createElement(VideoCall, { status: STATUS, titled: true, ...props }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

const classesOf = (tag: string): string[] => tag.match(/ class="([^"]*)"/)?.[1]?.split(" ") ?? [];

const VOID = new Set(["img", "input", "br", "hr", "meta", "link"]);

/** The tags still open at `at` in `markup`, outermost first. */
function openAt(markup: string, at: number): string[] {
  const open: string[] = [];
  for (const [tag, closing, name = "", selfClosing] of markup
    .slice(0, at)
    .matchAll(/<(\/?)([a-z][a-z0-9-]*)[^>]*?(\/?)>/g)) {
    if (closing === "/") open.pop();
    else if (selfClosing !== "/" && !VOID.has(name)) open.push(tag);
  }
  return open;
}

test("names the call as the dock does, and is never a drag row", () => {
  const markup = render({ props: { onShrink: () => {} } });
  expect(markup.match(/aria-label="Call with [^"]*"/g)).toEqual(['aria-label="Call with 奶绿"']);
  expect(markup.match(/<section [^>]*>/)?.[0]).toContain("data-call-screen");
  expect(markup).not.toContain("data-window-drag");
  expect(markup).toContain("明前奶绿");
  expect(markup).toContain('aria-label="Captions"');
  expect(markup).toContain('aria-label="Shrink"');
  expect(markup).toContain("Hang Up");
  expect(markup).not.toContain("Type a Message");
  expect(markup).not.toContain('aria-label="Transcript"');
  expect(markup).not.toContain("data-call-transcript");
});

test("backs the state line under her name, which the shade over her model has faded behind", () => {
  const markup = render();
  const at = markup.indexOf("Waiting for 奶绿 to answer…");
  expect(at).toBeGreaterThan(-1);
  const line = openAt(markup, at)
    .filter((tag) => tag.startsWith("<p"))
    .at(-1);
  expect(classesOf(line ?? "")).toEqual(
    expect.arrayContaining(["bg-background/80", "rounded-full", "text-muted-foreground"]),
  );
});

test("offers Shrink only where the call can dock", () => {
  expect(render()).not.toContain("Shrink");
  expect(render({ props: { onShrink: null } })).not.toContain("Shrink");
});

test("keeps /call's transcript mounted beside the call, or below it, never over its controls", () => {
  const markup = render({
    target: soloTarget(MILKY),
    props: {
      titled: false,
      typing: true,
      transcript: createElement("div", { role: "log" }, "她说的话"),
    },
  });
  expect(markup).toContain('aria-label="Type a Message"');
  expect(markup).toContain('aria-label="Transcript"');
  expect(markup).not.toContain("明前奶绿");
  const at = markup.indexOf("<div data-call-transcript");
  expect(at).toBeGreaterThan(-1);
  const panel = markup.slice(at);
  const tag = panel.match(/^<div [^>]*>/)?.[0] ?? "";
  expect(tag).toContain(' hidden=""');
  // Beside the stage only from lg: at md, beside the open sidebar, a 20rem panel left the stage
  // 192 px of a 768-px window, and its 290-px controls row lost Mute and half of Hang Up.
  const root = markup.match(/<section [^>]*>/)?.[0] ?? "";
  expect(classesOf(root)).toContain("max-lg:flex-col");
  expect(classesOf(tag)).toEqual(expect.arrayContaining(["max-lg:h-[55%]", "lg:w-80"]));
  expect(
    [...classesOf(root), ...classesOf(tag)].filter((name) => /^(max-)?md:/.test(name)),
  ).toEqual([]);
  expect(classesOf(tag)).not.toContain("absolute");
  expect(panel).toContain("她说的话");
  expect(panel).not.toContain("Hang Up");
  expect(markup.indexOf("Hang Up")).toBeLessThan(at);
});

test("marks its toggles pressed or not: Captions on by default, Type a Message and Transcript off", () => {
  const markup = render({
    target: soloTarget(MILKY),
    props: { titled: false, typing: true, transcript: createElement("div", { role: "log" }) },
  });
  const pressed = (label: string) =>
    markup
      .match(new RegExp(`<button [^>]*aria-label="${label}"[^>]*>`))?.[0]
      .match(/ aria-pressed="([^"]*)"/)?.[1];
  expect(pressed("Captions")).toBe("true");
  expect(pressed("Type a Message")).toBe("false");
  expect(pressed("Transcript")).toBe("false");
});

test("holds a chat's waiting bar opaque, and the one part that shrinks", () => {
  const markup = render({
    props: { waiting: createElement("section", { "data-waiting": "t1" }, "Waiting for You") },
  });
  const wrapper = markup.match(/<div class="([^"]*)"><section data-waiting="t1"/)?.[1]?.split(" ");
  // A column, so the bar in it shrinks too, and scrolls what it asks about over its answers.
  expect(wrapper).toEqual(expect.arrayContaining(["bg-background", "flex", "flex-col", "min-h-0"]));
  // It shrinks only within a bound: the foot holding it keeps to 70% of the stage, from its bottom.
  const foot = openAt(markup, markup.indexOf("<section data-waiting")).at(-2) ?? "";
  expect(classesOf(foot)).toEqual(expect.arrayContaining(["absolute", "bottom-0", "max-h-[70%]"]));
});

test("waits for one persona by her name, and for a group's reply without one", () => {
  expect(render({ thinking: true })).toContain("奶绿 is thinking…");
  const group = render({ target: chatTarget("c1", MILKY, [MILKY, MINT]), thinking: true });
  expect(group).toContain('aria-label="Call with 奶绿, 薄荷"');
  expect(group).toContain("Waiting for a reply…");
  expect(group).not.toContain("is thinking…");
});

test("captions her last sentence while she says it, and asks a group call to start", () => {
  const announced = reduceTranscript(EMPTY_TRANSCRIPT, {
    type: "bot-output",
    data: {
      text: "[开心地] 看得到呀，你也在笑！",
      segment_id: 1,
      output_type: "sentence",
      will_be_spoken: true,
      spoken_status: "new",
    },
  });
  const markup = render({ transcript: announced, botSpeaking: true });
  expect(markup).toMatch(/<p data-captions="true" data-live="true"[^>]*>/);
  expect(markup).toContain('<span data-caption-text="true">看得到呀，你也在笑！</span>');
  expect(render({ transcript: announced })).toContain('data-live="false"');
  const quiet = render({ target: chatTarget("c1", MILKY, [MILKY, MINT]) });
  expect(quiet).toContain("Everyone can hear you. Say something to start.");
  expect(quiet).not.toContain("data-captions");
});

test("clamps the caption to three lines at every size, inside its padding", () => {
  const announced = reduceTranscript(EMPTY_TRANSCRIPT, {
    type: "bot-output",
    data: {
      text: "看得到呀，你也在笑！",
      segment_id: 1,
      output_type: "sentence",
      will_be_spoken: true,
      spoken_status: "new",
    },
  });
  const markup = render({ transcript: announced, botSpeaking: true });
  const caption = markup.match(/<p data-captions[^>]*>/)?.[0] ?? "";
  // Clamped on the padded p, a fourth line's top showed in the padding; clamped below sm alone, a
  // long line climbed past the foot over her name and the timer.
  expect(classesOf(caption).filter((name) => name.includes("line-clamp"))).toEqual([]);
  expect(classesOf(caption)).toEqual(expect.arrayContaining(["px-4", "py-2"]));
  const inner = markup.slice(markup.indexOf(caption) + caption.length).match(/^<span [^>]*>/)?.[0];
  expect(classesOf(inner ?? "")).toContain("line-clamp-3");
});

test("keeps the newest of the viewer's words in the caption's three lines", () => {
  const heard = reduceTranscript(EMPTY_TRANSCRIPT, {
    type: "user-transcript",
    data: { text: "我刚才说到哪里了", final: false },
  });
  const markup = render({ transcript: heard });
  const caption = markup.match(/<p data-captions[^>]*>/)?.[0] ?? "";
  expect(caption).not.toBe("");
  const inner = markup.slice(markup.indexOf(caption) + caption.length).match(/^<span [^>]*>/)?.[0];
  // A clamp keeps a line's start: while the viewer goes on, their newest words would hide behind it.
  expect(classesOf(inner ?? "").filter((name) => name.includes("line-clamp"))).toEqual([]);
  expect(classesOf(inner ?? "")).toEqual(
    expect.arrayContaining(["max-h-[3lh]", "flex-col", "justify-end", "overflow-hidden"]),
  );
});

test("shows her newest photo in the corner while the call is up", () => {
  const shot = reduceTranscript(EMPTY_TRANSCRIPT, {
    type: "selfie",
    paths: ["/api/selfie/a.png"],
  });
  const markup = render({ transcript: shot });
  expect(markup).toMatch(/<img src="\/api\/selfie\/a.png" alt="A selfie from 奶绿"/);
  expect(render()).not.toContain("<img");
});

test("keeps the notices beside her photo, never over it", () => {
  const shot = reduceTranscript(EMPTY_TRANSCRIPT, {
    type: "selfie",
    paths: ["/api/selfie/a.png"],
  });
  // The layer over the stage that holds the notice.
  const layer = (markup: string): string[] => {
    const at = markup.indexOf("Your browser is holding back");
    expect(at).toBeGreaterThan(-1);
    return classesOf(openAt(markup, at).find((tag) => classesOf(tag).includes("absolute")) ?? "");
  };
  for (const titled of [true, false]) {
    const beside = layer(render({ transcript: shot, audioBlocked: true, props: { titled } }));
    expect(beside).toEqual(expect.arrayContaining(["left-0", "right-20"]));
    expect(beside).not.toContain("inset-x-0");
  }
  expect(layer(render({ audioBlocked: true }))).toContain("inset-x-0");
});

/** A desktop app's bridge, with Pop Out unless it predates the desktop companion. */
function desktopApp({ popOut = true } = {}): EidolonDesktop {
  const ignore = () => {};
  const state = { on: true, showAtLogin: true, background: false };
  return {
    platform: "darwin",
    version: "0.3.0",
    serverVersion: "0.14.0",
    setTheme: ignore,
    setLanguage: ignore,
    onCommand: ignore,
    ...(popOut ? { popOut: async () => state } : {}),
  };
}

describe("Pop Out", () => {
  afterEach(() => {
    globalThis.eidolonDesktop = undefined;
  });

  test("shows on a call whose cast holds the active persona, last before Hang Up", () => {
    globalThis.eidolonDesktop = desktopApp();
    const markup = render({ props: { onShrink: () => {} } });
    const at = markup.indexOf('aria-label="Pop Out"');
    expect(at).toBeGreaterThan(markup.indexOf('aria-label="Shrink"'));
    // The next button is Hang Up.
    expect(markup.slice(at).split("<button ")[1]).toContain("Hang Up</span></button>");
    // A group call another persona hosts, and /call's own.
    const group = render({ target: chatTarget("c1", MINT, [MINT, MILKY]) });
    expect(group).toContain('aria-label="Pop Out"');
    const solo = render({ target: soloTarget(MILKY), props: { titled: false } });
    expect(solo).toContain('aria-label="Pop Out"');
  });

  test("not in a browser, nor in an app whose bridge predates her", () => {
    expect(render()).not.toContain("Pop Out");
    globalThis.eidolonDesktop = desktopApp({ popOut: false });
    expect(render()).not.toContain("Pop Out");
  });

  test("not on a call with another persona, nor before status names the active one", () => {
    globalThis.eidolonDesktop = desktopApp();
    expect(render({ target: chatTarget("c1", MINT, null) })).not.toContain("Pop Out");
    expect(render({ target: chatTarget("c1", MINT, [MINT]) })).not.toContain("Pop Out");
    expect(render({ props: { status: undefined } })).not.toContain("Pop Out");
  });

  test("not once the call ended", () => {
    globalThis.eidolonDesktop = desktopApp();
    const markup = render({ phase: ENDED });
    expect(markup).toContain("Hang Up");
    expect(markup).not.toContain("Pop Out");
  });
});
