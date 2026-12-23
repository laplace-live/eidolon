// The video screen names the call as the dock does, keeps its controls and a chat's waiting bar in
// reach, holds /call's transcript in a panel that never covers them, and offers Pop Out only where
// the desktop companion can carry the call.
import { createElement } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { Status } from "@/lib/api";
import { classesOf, markup } from "@/test/app";
import { castMember, HUNG_UP, inCall, LIVE, MODEL } from "@/test/call";
import { desktopApp } from "@/test/desktop";
import { announce, said, transcriptOf } from "@/test/transcript";
import type { ShellCall } from "./call-context";
import { chatTarget, soloTarget } from "./target";
import { VideoCall } from "./video-call";

const MILKY = castMember("milky-green", "明前奶绿", "奶绿", MODEL);
const MINT = castMember("mint", "薄荷", "薄荷", MODEL);

const STATUS = {
  persona: { id: "milky-green", voice: { ok: true } },
  lastSessionError: null,
} as unknown as Status;

/** Live with `call` of its own, and the screen's `props`. */
function render(
  call: Partial<ShellCall> = {},
  props: Partial<Parameters<typeof VideoCall>[0]> = {},
): string {
  return markup(
    inCall(createElement(VideoCall, { status: STATUS, titled: true, ...props }), {
      phase: LIVE,
      target: chatTarget("c1", MILKY, null),
      video: true,
      shown: true,
      ...call,
    }),
  );
}

const THINKING = { wait: { thinking: true, stuck: false } };

const announced = transcriptOf(announce(1, "[开心地] 看得到呀，你也在笑！"));
const shot = transcriptOf({ type: "selfie", paths: ["/api/selfie/a.png"] });

const VOID = new Set(["img", "input", "br", "hr", "meta", "link"]);

/** The tags still open at `at` in `screen`, outermost first. */
function openAt(screen: string, at: number): string[] {
  const open: string[] = [];
  for (const [tag, closing, name = "", selfClosing] of screen
    .slice(0, at)
    .matchAll(/<(\/?)([a-z][a-z0-9-]*)[^>]*?(\/?)>/g)) {
    if (closing === "/") open.pop();
    else if (selfClosing !== "/" && !VOID.has(name)) open.push(tag);
  }
  return open;
}

test("names the call as the dock does, and is never a drag row", () => {
  const screen = render({}, { onShrink: () => {} });
  expect(screen.match(/aria-label="Call with [^"]*"/g)).toEqual(['aria-label="Call with 奶绿"']);
  expect(screen.match(/<section [^>]*>/)?.[0]).toContain("data-call-screen");
  expect(screen).not.toContain("data-window-drag");
  expect(screen).toContain("明前奶绿");
  expect(screen).toContain('aria-label="Captions"');
  expect(screen).toContain('aria-label="Shrink"');
  expect(screen).toContain("Hang Up");
  expect(screen).not.toContain("Type a Message");
  expect(screen).not.toContain('aria-label="Transcript"');
  expect(screen).not.toContain("data-call-transcript");
});

test("backs the state line under her name, which the shade over her model has faded behind", () => {
  const screen = render();
  const at = screen.indexOf("Waiting for 奶绿 to answer…");
  expect(at).toBeGreaterThan(-1);
  const line = openAt(screen, at)
    .filter((tag) => tag.startsWith("<p"))
    .at(-1);
  expect(classesOf(line ?? "")).toEqual(
    expect.arrayContaining(["bg-background/80", "rounded-full", "text-muted-foreground"]),
  );
});

test("offers Shrink only where the call can dock", () => {
  expect(render()).not.toContain("Shrink");
  expect(render({}, { onShrink: null })).not.toContain("Shrink");
});

test("keeps /call's transcript mounted beside the call, or below it, never over its controls", () => {
  const screen = render(
    { target: soloTarget(MILKY) },
    {
      titled: false,
      typing: true,
      transcript: createElement("div", { role: "log" }, "她说的话"),
    },
  );
  expect(screen).toContain('aria-label="Type a Message"');
  expect(screen).toContain('aria-label="Transcript"');
  expect(screen).not.toContain("明前奶绿");
  const at = screen.indexOf("<div data-call-transcript");
  expect(at).toBeGreaterThan(-1);
  const panel = screen.slice(at);
  const tag = panel.match(/^<div [^>]*>/)?.[0] ?? "";
  expect(tag).toContain(' hidden=""');
  // Beside the stage only from lg: at md, beside the open sidebar, a 20rem panel left the stage
  // 192 px of a 768-px window, and its 290-px controls row lost Mute and half of Hang Up.
  const root = screen.match(/<section [^>]*>/)?.[0] ?? "";
  expect(classesOf(root)).toContain("max-lg:flex-col");
  expect(classesOf(tag)).toEqual(expect.arrayContaining(["max-lg:h-[55%]", "lg:w-80"]));
  expect(
    [...classesOf(root), ...classesOf(tag)].filter((name) => /^(max-)?md:/.test(name)),
  ).toEqual([]);
  expect(classesOf(tag)).not.toContain("absolute");
  expect(panel).toContain("她说的话");
  expect(panel).not.toContain("Hang Up");
  expect(screen.indexOf("Hang Up")).toBeLessThan(at);
});

test("marks its toggles pressed or not: Captions on by default, Type a Message and Transcript off", () => {
  const screen = render(
    { target: soloTarget(MILKY) },
    { titled: false, typing: true, transcript: createElement("div", { role: "log" }) },
  );
  const pressed = (label: string) =>
    screen
      .match(new RegExp(`<button [^>]*aria-label="${label}"[^>]*>`))?.[0]
      .match(/ aria-pressed="([^"]*)"/)?.[1];
  expect(pressed("Captions")).toBe("true");
  expect(pressed("Type a Message")).toBe("false");
  expect(pressed("Transcript")).toBe("false");
});

test("holds a chat's waiting bar opaque, and the one part that shrinks", () => {
  const waiting = createElement("section", { "data-waiting": "t1" }, "Waiting for You");
  const screen = render({}, { waiting });
  const wrapper = screen.match(/<div class="([^"]*)"><section data-waiting="t1"/)?.[1]?.split(" ");
  // A column, so the bar in it shrinks too, and scrolls what it asks about over its answers.
  expect(wrapper).toEqual(expect.arrayContaining(["bg-background", "flex", "flex-col", "min-h-0"]));
  // It shrinks only within a bound: the foot holding it keeps to 70% of the stage, from its bottom.
  const foot = openAt(screen, screen.indexOf("<section data-waiting")).at(-2) ?? "";
  expect(classesOf(foot)).toEqual(expect.arrayContaining(["absolute", "bottom-0", "max-h-[70%]"]));
});

test("waits for one persona by her name, and for a group's reply without one", () => {
  expect(render(THINKING)).toContain("奶绿 is thinking…");
  const group = render({ target: chatTarget("c1", MILKY, [MILKY, MINT]), ...THINKING });
  expect(group).toContain('aria-label="Call with 奶绿, 薄荷"');
  expect(group).toContain("Waiting for a reply…");
  expect(group).not.toContain("is thinking…");
});

test("captions her last sentence while she says it, and asks a group call to start", () => {
  const screen = render({ transcript: announced, botSpeaking: true });
  expect(screen).toMatch(/<p data-captions="true" data-live="true"[^>]*>/);
  expect(screen).toContain('<span data-caption-text="true">看得到呀，你也在笑！</span>');
  expect(render({ transcript: announced })).toContain('data-live="false"');
  const quiet = render({ target: chatTarget("c1", MILKY, [MILKY, MINT]) });
  expect(quiet).toContain("Everyone can hear you. Say something to start.");
  expect(quiet).not.toContain("data-captions");
});

test("clamps the caption to three lines at every size, inside its padding", () => {
  const screen = render({ transcript: announced, botSpeaking: true });
  const caption = screen.match(/<p data-captions[^>]*>/)?.[0] ?? "";
  // Clamped on the padded p, a fourth line's top showed in the padding; clamped below sm alone, a
  // long line climbed past the foot over her name and the timer.
  expect(classesOf(caption).filter((name) => name.includes("line-clamp"))).toEqual([]);
  expect(classesOf(caption)).toEqual(expect.arrayContaining(["px-4", "py-2"]));
  const inner = screen.slice(screen.indexOf(caption) + caption.length).match(/^<span [^>]*>/)?.[0];
  expect(classesOf(inner ?? "")).toContain("line-clamp-3");
});

test("keeps the newest of the viewer's words in the caption's three lines", () => {
  const heard = transcriptOf(said("我刚才说到哪里了", false));
  const screen = render({ transcript: heard });
  const caption = screen.match(/<p data-captions[^>]*>/)?.[0] ?? "";
  expect(caption).not.toBe("");
  const inner = screen.slice(screen.indexOf(caption) + caption.length).match(/^<span [^>]*>/)?.[0];
  // A clamp keeps a line's start: while the viewer goes on, their newest words would hide behind it.
  expect(classesOf(inner ?? "").filter((name) => name.includes("line-clamp"))).toEqual([]);
  expect(classesOf(inner ?? "")).toEqual(
    expect.arrayContaining(["max-h-[3lh]", "flex-col", "justify-end", "overflow-hidden"]),
  );
});

test("shows her newest photo in the corner while the call is up", () => {
  const screen = render({ transcript: shot });
  expect(screen).toMatch(/<img src="\/api\/selfie\/a.png" alt="A selfie from 奶绿"/);
  expect(render()).not.toContain("<img");
});

test("keeps the notices beside her photo, never over it", () => {
  // The layer over the stage that holds the notice.
  const layer = (screen: string): string[] => {
    const at = screen.indexOf("Your browser is holding back");
    expect(at).toBeGreaterThan(-1);
    return classesOf(openAt(screen, at).find((tag) => classesOf(tag).includes("absolute")) ?? "");
  };
  for (const titled of [true, false]) {
    const beside = layer(render({ transcript: shot, audioBlocked: true }, { titled }));
    expect(beside).toEqual(expect.arrayContaining(["left-0", "right-20"]));
    expect(beside).not.toContain("inset-x-0");
  }
  expect(layer(render({ audioBlocked: true }))).toContain("inset-x-0");
});

describe("Pop Out", () => {
  const app = desktopApp({
    popOut: async () => ({ on: true, showAtLogin: true, background: false }),
  });

  afterEach(() => {
    globalThis.eidolonDesktop = undefined;
  });

  test("shows on a call whose cast holds the active persona, last before Hang Up", () => {
    globalThis.eidolonDesktop = app;
    const screen = render({}, { onShrink: () => {} });
    const at = screen.indexOf('aria-label="Pop Out"');
    expect(at).toBeGreaterThan(screen.indexOf('aria-label="Shrink"'));
    // The next button is Hang Up.
    expect(screen.slice(at).split("<button ")[1]).toContain("Hang Up</span></button>");
    // A group call another persona hosts, and /call's own.
    const group = render({ target: chatTarget("c1", MINT, [MINT, MILKY]) });
    expect(group).toContain('aria-label="Pop Out"');
    const solo = render({ target: soloTarget(MILKY) }, { titled: false });
    expect(solo).toContain('aria-label="Pop Out"');
  });

  test("not in a browser, nor in an app whose bridge predates her", () => {
    expect(render()).not.toContain("Pop Out");
    globalThis.eidolonDesktop = desktopApp();
    expect(render()).not.toContain("Pop Out");
  });

  test("not on a call with another persona, nor before status names the active one", () => {
    globalThis.eidolonDesktop = app;
    expect(render({ target: chatTarget("c1", MINT, null) })).not.toContain("Pop Out");
    expect(render({ target: chatTarget("c1", MINT, [MINT]) })).not.toContain("Pop Out");
    expect(render({}, { status: undefined })).not.toContain("Pop Out");
  });

  test("not once the call ended", () => {
    globalThis.eidolonDesktop = app;
    const screen = render({ phase: HUNG_UP });
    expect(screen).toContain("Hang Up");
    expect(screen).not.toContain("Pop Out");
  });
});
