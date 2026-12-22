// Skydive's page, alone in the desktop app's transparent window over one display: the island under
// the menu bar where the owner asks Skydive for something, typed or said, and Skydive's own cursor,
// which glides to each place it clicks while the owner's arrow stays where they left it. Every click
// but the island's goes through to the app beneath. In a browser it renders nothing.

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  errorDetail,
  type HandsModel,
  type HandsOutcome,
  type HandsState,
} from "@/lib/api";
import { type EidolonSkydive, type SkydiveScreen, skydiveBridge } from "@/lib/desktop";
import { errorMessage } from "@/lib/labels";
import { chime } from "./chime";
import { Activity, Composer, type Hover, type Notice, NoticePill } from "./island";
import { Overlay, useOverlay } from "./overlay";
import { openSkydive, type SkydiveLink } from "./session";

/** Skydive's cursor fades this long after a request ends. */
const REST_MS = 1500;
/** How long the pill under the composer says how a request went. */
const OUTCOME_MS = 4000;
const SPENT_MS = 10_000;
/** How long the first hint stays, and the word on a change of speed. */
const HINT_MS = 7000;
const SPEED_MS = 3500;
/**
 * How long the island lets clicks through after Skydive last moved the pointer, as long as the server
 * waits before calling a quiet request done: commands it refuses after a stop start no request.
 */
const DRIVEN_MS = 4000;
/** The island's gap under the menu bar, as Skydive's own composer keeps. */
const ISLAND_GAP = 12;
/** The menu bar's usual height, until main says the display's own. */
const MENU_BAR = 24;
const MODEL_KEY = "eidolon.skydive.model";

/** How a request that ended reads in the pill; a lost one shows as the session's own failure. */
const OUTCOMES: Record<
  Exclude<HandsOutcome, "lost">,
  readonly [kind: Notice["kind"], text: MessageDescriptor]
> = {
  done: ["done", msg`Done.`],
  nothing: ["info", msg`Skydive found nothing to do.`],
  stopped: ["info", msg`Stopped.`],
  takeover: ["info", msg`Skydive stopped because you used the mouse or keyboard.`],
  refused: ["error", msg`Stopped: that is something Skydive never does here.`],
  "rate-limited": ["error", msg`Your ChatGPT plan's Skydive quota is used up for now.`],
};

function storedModel(): HandsModel {
  try {
    return localStorage.getItem(MODEL_KEY) === "sd-ultrafast" ? "sd-ultrafast" : "sd-fast";
  } catch {
    return "sd-fast";
  }
}

export function Component() {
  const bridge = skydiveBridge();
  if (bridge === null) return null;
  return <Skydive bridge={bridge} />;
}

function Skydive({ bridge }: { readonly bridge: EidolonSkydive }) {
  const { t } = useLingui();
  const [screen, setScreen] = useState<SkydiveScreen | null>(null);
  const [link, setLink] = useState<SkydiveLink | null>(null);
  const [state, setState] = useState<HandsState | null>(null);
  const [problem, setProblem] = useState<Error | "lost" | "recording" | null>(null);
  const [talking, setTalking] = useState(false);
  const [mic, setMic] = useState<MediaStream | null>(null);
  const [model, setModel] = useState<HandsModel>(storedModel);
  const [text, setText] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [noticeOn, setNoticeOn] = useState(false);
  const linkRef = useRef(link);
  linkRef.current = link;
  const stopRef = useRef<HTMLButtonElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Shows `shown` in the pill under the composer for `ms`; it fades as it was. */
  const say = useCallback((shown: Notice, ms: number) => {
    setNotice(shown);
    setNoticeOn(true);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNoticeOn(false), ms);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  // Over the island the window takes clicks, unless Skydive is moving the pointer: its clicks, and
  // the pointer's moves that come with them, are for the apps beneath.
  const drivenUntil = useRef(0);
  const hitting = useRef(false);
  const hit = useCallback(
    (over: boolean) => {
      const on = over && performance.now() >= drivenUntil.current;
      if (on === hitting.current) return;
      hitting.current = on;
      bridge.hit(on);
    },
    [bridge],
  );
  const hover: Hover = {
    onPointerEnter: () => hit(true),
    onPointerMove: () => hit(true),
    onPointerLeave: () => hit(false),
  };
  const composerHover: Hover = {
    ...hover,
    // The app in front is noted each time the pointer comes to type, since the owner may have
    // switched apps, and a typed request brings it back. Not while the composer has the keyboard.
    onPointerEnter: () => {
      hit(true);
      const typing = document.hasFocus() && document.activeElement instanceof HTMLInputElement;
      if (!typing) link?.note();
    },
  };

  const frameOf = useCallback(
    () => linkRef.current?.frame() ?? { width: innerWidth, height: innerHeight },
    [],
  );
  const overlay = useOverlay(frameOf, () => {
    drivenUntil.current = performance.now() + DRIVEN_MS;
    hit(false);
  });

  // One session for each attempt and model; a new one ends the last.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each Try Again opens a new session.
  useEffect(() => {
    const superseded = new AbortController();
    let gone = false;
    let opened: SkydiveLink | null = null;
    let recording = true;
    setProblem(null);
    setState(null);
    void (async () => {
      try {
        const shown = await bridge.screen();
        if (gone) return;
        setScreen(shown);
        recording = shown.recording;
        opened = await openSkydive({
          signal: superseded.signal,
          screen: shown,
          model,
          onState: (next) => {
            if (!gone) setState(next);
          },
          onCommands: (updates) => {
            if (!gone) overlay.take(updates);
          },
          onCut: (at) => {
            if (!gone) overlay.cut(at);
          },
          stopButton: () => {
            const button = stopRef.current;
            // Its pill stays there while the composer shows instead.
            if (button === null || button.closest("[inert]") !== null) return null;
            const shows = button.getBoundingClientRect();
            const { x, y } = shown.display;
            return { x: x + shows.x, y: y + shows.y, width: shows.width, height: shows.height };
          },
          onLost: () => {
            if (gone) return;
            setLink(null);
            setTalking(false);
            setProblem("lost");
          },
        });
        if (gone) opened.close();
        else setLink(opened);
      } catch (error) {
        if (gone) return;
        // The server's refusals say what they are; a capture macOS refused doesn't.
        if (!recording && !(error instanceof ApiError)) setProblem("recording");
        else setProblem(error instanceof Error ? error : new Error(String(error)));
      }
    })();
    return () => {
      gone = true;
      superseded.abort();
      opened?.close();
      setLink(null);
    };
  }, [bridge, model, attempt, overlay.take, overlay.cut]);
  // A session can come up under a pointer already on the composer, as after a change of speed: it
  // won't enter again, so the app in front is noted now.
  useEffect(() => link?.note(), [link]);

  // The mic is on only while the owner talks: macOS shows it in use, and headphones sound worse.
  useEffect(() => {
    if (!talking || link === null) return;
    let gone = false;
    let stream: MediaStream | null = null;
    const letGo = () => {
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
    const deaf = (text: string, detail?: string) => {
      if (gone) return;
      setTalking(false);
      say({ kind: "error", text, detail }, OUTCOME_MS);
    };
    navigator.mediaDevices
      .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(
        (started) => {
          stream = started;
          if (gone) return letGo();
          started.getAudioTracks()[0]?.addEventListener("ended", () => {
            deaf(t`Skydive can't hear you: the microphone went away.`);
          });
          setMic(started);
        },
        (error: unknown) => {
          deaf(t`Skydive can't hear you: the microphone didn't start.`, errorDetail(error));
        },
      );
    return () => {
      gone = true;
      letGo();
      setMic(null);
    };
  }, [talking, link, say, t]);
  useEffect(() => {
    link?.talk(mic?.getAudioTracks()[0] ?? null);
  }, [link, mic]);

  // The bridge keeps each listener for the page's life: one, however often this mounts.
  const subscribed = useRef(false);
  useEffect(() => {
    if (subscribed.current) return;
    subscribed.current = true;
    bridge.onTalk(() => {
      if (linkRef.current !== null) setTalking((on) => !on);
    });
  }, [bridge]);

  // The first note once the mic is on, which is when to start talking.
  const heard = useRef(false);
  useEffect(() => {
    const hears = mic !== null;
    if (hears === heard.current) return;
    heard.current = hears;
    chime(hears ? "listen" : "done");
  }, [mic]);

  const turn = state?.turn ?? null;
  const turnId = turn?.id ?? null;
  const working = turn !== null && turn.outcome === null;
  const outcome = turn?.outcome ?? null;
  const halted = state?.halted ?? false;

  // Skydive's cursor rests once a request has ended; the next one's first command drops it in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request can end before it shows as working.
  useEffect(() => {
    if (working) return;
    const timer = setTimeout(overlay.rest, REST_MS);
    return () => clearTimeout(timer);
  }, [working, turnId, overlay.rest]);

  // How the request went, once it ends; the pointer is the owner's again.
  const ended = useRef<number | null>(null);
  useEffect(() => {
    if (turnId === null) {
      // A new session counts its requests afresh, and nothing of the last one's plays on.
      ended.current = null;
      drivenUntil.current = 0;
      overlay.restart();
      return;
    }
    if (outcome === null || ended.current === turnId) return;
    ended.current = turnId;
    drivenUntil.current = 0;
    overlay.cut();
    // Nothing runs until they ask again, so the mic goes off too: pressing to talk asks.
    if (halted) setTalking(false);
    if (outcome === "lost") return;
    const [kind, words] = OUTCOMES[outcome];
    say({ kind, text: t(words) }, outcome === "rate-limited" ? SPENT_MS : OUTCOME_MS);
  }, [turnId, outcome, halted, overlay.cut, overlay.restart, say, t]);

  const shortcut = screen?.shortcut ?? "";
  const open = link !== null && state?.phase === "open";
  const hinted = useRef(false);
  useEffect(() => {
    if (!open || hinted.current) return;
    hinted.current = true;
    say({ kind: "info", text: t`Or press ${shortcut} to talk.` }, HINT_MS);
  }, [open, say, t, shortcut]);

  const live = problem === null;
  const listening = live && talking;
  let mode: "composer" | "listening" | "working" = "composer";
  if (listening) mode = "listening";
  else if (live && working) mode = "working";

  // The island changed under a still pointer: it takes clicks again once the pointer moves over it,
  // and the server takes the one on Stop until then.
  useEffect(() => {
    hit(false);
    if (mode === "composer") return;
    setNoticeOn(false);
    linkRef.current?.showsStop();
  }, [mode, hit]);
  // Try Again takes its pill away from under the pointer, which then never leaves it: the window
  // would go on taking every click on the display.
  useEffect(() => {
    if (live) hit(false);
  }, [live, hit]);

  const submit = () => {
    const request = text.trim();
    if (request === "" || link === null) return;
    link.instruct(request);
    overlay.cut();
    setText("");
    // The keyboard goes back to the app Skydive works in.
    (document.activeElement as HTMLElement | null)?.blur();
    hit(false);
  };
  const stop = () => {
    setTalking(false);
    if (working) void link?.stop();
  };
  const switchSpeed = () => {
    const next: HandsModel = model === "sd-fast" ? "sd-ultrafast" : "sd-fast";
    try {
      if (next === "sd-fast") localStorage.removeItem(MODEL_KEY);
      else localStorage.setItem(MODEL_KEY, next);
    } catch {
      // It still applies to this session.
    }
    setModel(next);
    say(
      next === "sd-ultrafast"
        ? {
            kind: "ultrafast",
            text: t`Ultrafast: answers sooner, spends the plan's quota up to 10× faster`,
          }
        : { kind: "fast", text: t`Fast: Skydive's usual pace and quota` },
      SPEED_MS,
    );
  };

  const connecting = live && (link === null || state === null || state.phase === "opening");
  const latest = turn?.labels.at(-1);
  let activity: string;
  if (listening) activity = working && latest !== undefined ? latest : t`Listening`;
  else activity = latest ?? turn?.text ?? t`Working…`;

  let failure: Notice | null = null;
  if (problem === "lost") {
    failure = { kind: "error", text: t`Skydive's connection dropped.`, retry: true };
  } else if (problem === "recording") {
    failure = {
      kind: "error",
      text: t`macOS hasn't let Eidolon see your screen. Turn it on under Privacy & Security → Screen Recording, then open Eidolon again.`,
      retry: true,
    };
  } else if (problem !== null) {
    failure = {
      kind: "error",
      text: t(errorMessage(problem)),
      detail: problem instanceof ApiError ? null : errorDetail(problem),
      retry: true,
    };
  }

  return (
    <div className="pointer-events-none fixed inset-0 select-none overflow-hidden antialiased">
      <Overlay overlay={overlay} busy={mode === "working"} />
      <div
        className="absolute inset-x-0 flex flex-col items-center"
        style={{ top: (screen?.menuBar ?? MENU_BAR) + ISLAND_GAP }}
      >
        <div className="relative flex justify-center">
          <Composer
            shown={mode === "composer"}
            connecting={connecting}
            broken={!live}
            ready={link !== null && live}
            text={text}
            onText={setText}
            onSubmit={submit}
            ultrafast={model === "sd-ultrafast"}
            onSpeed={switchSpeed}
            onTalk={() => setTalking(true)}
            onOff={bridge.off}
            shortcut={shortcut}
            hover={composerHover}
          />
          <Activity
            shown={mode !== "composer"}
            listening={listening}
            working={working}
            text={activity}
            stopRef={stopRef}
            onStop={stop}
            mic={mic}
            hover={hover}
          />
        </div>
        <NoticePill
          notice={failure ?? notice}
          shown={mode === "composer" && (failure !== null || noticeOn)}
          onRetry={() => setAttempt((n) => n + 1)}
          hover={hover}
        />
      </div>
    </div>
  );
}
