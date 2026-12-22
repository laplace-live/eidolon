// Skydive's island, under the menu bar at the top of the display: the composer where the owner asks
// in words, which gives way, while Skydive listens or works, to its orb over a pill saying what it is
// doing, with a stop button; and a pill under the composer for how the last request went.

import { useLingui } from "@lingui/react/macro";
import {
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  GaugeIcon,
  MicIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { type ReactNode, type Ref, type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Arrow } from "./overlay";

/** The longest request the server takes: a longer one would fail the exchange, and the session with it. */
const MAX_REQUEST_CHARS = 4000;

/** The island's pointer handlers: over them, its window takes clicks. */
export interface Hover {
  readonly onPointerEnter: () => void;
  readonly onPointerMove: () => void;
  readonly onPointerLeave: () => void;
}

export interface Notice {
  readonly kind: "done" | "info" | "error" | "fast" | "ultrafast";
  readonly text: string;
  /** A second, quieter line: what failed, for an error the labels don't name. */
  readonly detail?: string | null;
  /** Offers Try Again, which opens a new session. */
  readonly retry?: boolean;
}

type OrbMode = "idle" | "connecting" | "broken" | "listening" | "working";

/** Skydive's orb: its mark in the composer, and on its own while it listens or works. */
function Orb({
  ref,
  size,
  mode,
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly size: "mark" | "full";
  readonly mode: OrbMode;
}) {
  return (
    <div
      ref={ref}
      data-mode={mode}
      aria-hidden="true"
      className={cn(
        "skydive-orb grid shrink-0 place-items-center",
        size === "full" ? "size-11" : "size-5.5",
      )}
    >
      <Arrow tone="white" className={size === "full" ? "size-4.5" : "size-2.5"} />
    </div>
  );
}

/** The mic's loudness as `target`'s --level, 0 to 1, each frame while `stream` is given. */
function useLevel(stream: MediaStream | null, target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = target.current;
    if (stream === null || element === null) return;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let level = 0;
    let frame = 0;
    const tick = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const loud = Math.min(1, Math.sqrt(sum / samples.length) * 7);
      // Up at once with the voice, back down gently.
      level = loud > level ? loud : level * 0.86 + loud * 0.14;
      element.style.setProperty("--level", level.toFixed(3));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty("--level");
      void context.close();
    };
  }, [stream, target]);
}

function RoundButton({
  label,
  title,
  pressed,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly title?: string;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 shrink-0 place-items-center rounded-full opacity-70 outline-none transition-[opacity,background-color] hover:bg-current/10 hover:opacity-100 focus-visible:bg-current/10 focus-visible:opacity-100 disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}

export function Composer({
  shown,
  connecting,
  broken,
  ready,
  text,
  onText,
  onSubmit,
  ultrafast,
  onSpeed,
  onTalk,
  onOff,
  shortcut,
  hover,
}: {
  readonly shown: boolean;
  readonly connecting: boolean;
  /** Skydive's session failed: the mark greys. */
  readonly broken: boolean;
  /** A session is up to take a request. */
  readonly ready: boolean;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly onSubmit: () => void;
  readonly ultrafast: boolean;
  readonly onSpeed: () => void;
  readonly onTalk: () => void;
  readonly onOff: () => void;
  readonly shortcut: string;
  readonly hover: Hover;
}) {
  const { t } = useLingui();
  const [focused, setFocused] = useState(false);
  const sendable = ready && text.trim() !== "";
  let mark: OrbMode = "idle";
  if (connecting) mark = "connecting";
  else if (broken) mark = "broken";
  return (
    <form
      inert={!shown}
      data-ring={focused}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
      className={cn(
        "skydive-glass group/composer pointer-events-auto relative flex h-11 w-[min(21rem,calc(100vw-2rem))] items-center gap-0.5 rounded-full ps-2.5 pe-1.5",
        "origin-top transition-[opacity,scale,translate] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
        !shown && "pointer-events-none -translate-y-1 scale-90 opacity-0",
      )}
      {...hover}
    >
      <Orb size="mark" mode={mark} />
      <input
        value={text}
        maxLength={MAX_REQUEST_CHARS}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event) => {
          // An Esc while an IME composes dismisses its candidates alone.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key !== "Escape") return;
          // Esc clears what was typed, then gives the keyboard up.
          if (text !== "") onText("");
          else event.currentTarget.blur();
        }}
        aria-label={t`What should Skydive do?`}
        placeholder={connecting ? t`Connecting to Skydive…` : t`Ask Skydive`}
        disabled={!ready}
        spellCheck={false}
        className="h-full min-w-0 flex-1 bg-transparent px-2 text-[15px] outline-none placeholder:text-current/45 disabled:placeholder:text-current/40"
      />
      <RoundButton
        label={t`Ultrafast`}
        title={t`Ultrafast: answers sooner, spends the plan's quota up to 10× faster`}
        pressed={ultrafast}
        onClick={onSpeed}
      >
        {ultrafast ? <ZapIcon className="fill-amber-400/40 text-amber-500" /> : <GaugeIcon />}
      </RoundButton>
      <RoundButton
        label={t`Talk to Skydive`}
        title={t`Talk to Skydive (${shortcut})`}
        disabled={!ready}
        onClick={onTalk}
      >
        <MicIcon />
      </RoundButton>
      {sendable && (
        <button
          type="submit"
          aria-label={t`Send`}
          className="skydive-solid zoom-in-50 fade-in-0 ms-0.5 grid size-7.5 shrink-0 animate-in place-items-center rounded-full duration-150 hover:opacity-90 [&_svg]:size-4"
        >
          <ArrowUpIcon strokeWidth={2.5} />
        </button>
      )}
      <button
        type="button"
        aria-label={t`Turn Off Skydive`}
        title={t`Turn Off Skydive`}
        onClick={onOff}
        className="skydive-close absolute -start-1.5 -top-1.5 grid size-5 place-items-center rounded-full opacity-0 outline-none transition-opacity focus-visible:opacity-100 group-hover/composer:opacity-100 [&_svg]:size-3"
      >
        <XIcon strokeWidth={2.5} />
      </button>
    </form>
  );
}

export function Activity({
  shown,
  listening,
  working,
  text,
  stopRef,
  onStop,
  mic,
  hover,
}: {
  readonly shown: boolean;
  readonly listening: boolean;
  /** A request goes on, which Stop ends. */
  readonly working: boolean;
  readonly text: string;
  readonly stopRef: Ref<HTMLButtonElement>;
  readonly onStop: () => void;
  /** The owner's mic while Skydive listens, which the orb swells with. */
  readonly mic: MediaStream | null;
  readonly hover: Hover;
}) {
  const { t } = useLingui();
  const orb = useRef<HTMLDivElement>(null);
  // Still while hidden: its window covers the display, and would be drawn again for nothing.
  let mode: OrbMode = "idle";
  if (shown) mode = listening ? "listening" : "working";
  useLevel(shown && listening ? mic : null, orb);
  return (
    <div
      inert={!shown}
      className={cn(
        "absolute top-0 left-1/2 flex -translate-x-1/2 flex-col items-center gap-2",
        "origin-top transition-[opacity,scale] motion-reduce:transition-none",
        // It springs in as the composer folds away, and goes quietly.
        shown
          ? "duration-[420ms] ease-[cubic-bezier(0.34,1.45,0.64,1)]"
          : "pointer-events-none scale-50 opacity-0 duration-200 ease-out",
      )}
    >
      <Orb ref={orb} size="full" mode={mode} />
      <div
        className="skydive-glass pointer-events-auto flex h-8 max-w-[min(22rem,calc(100vw-2rem))] items-center gap-2 rounded-full ps-3.5 pe-1 font-medium text-[13px]"
        {...hover}
      >
        <span role="status" className="min-w-0 truncate">
          {text}
        </span>
        <button
          ref={stopRef}
          type="button"
          aria-label={working ? t`Stop` : t`Stop Listening`}
          title={working ? t`Stop (Esc twice)` : t`Stop Listening`}
          onClick={onStop}
          className="skydive-solid grid size-6 shrink-0 place-items-center rounded-full outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-[#0a84ff]"
        >
          <span className="size-2 rounded-[2.5px] bg-current" />
        </button>
      </div>
    </div>
  );
}

const ICONS: Record<Notice["kind"], ReactNode> = {
  done: (
    <span className="grid size-4.5 shrink-0 place-items-center rounded-full bg-[#30d158] text-white">
      <CheckIcon className="size-3" strokeWidth={3} />
    </span>
  ),
  info: null,
  error: <CircleAlertIcon className="size-4 shrink-0 text-[#ff453a]" />,
  fast: <GaugeIcon className="size-4 shrink-0 opacity-70" />,
  ultrafast: <ZapIcon className="size-4 shrink-0 fill-amber-400/40 text-amber-500" />,
};

export function NoticePill({
  notice,
  shown,
  onRetry,
  hover,
}: {
  /** The notice to show, kept as it fades. */
  readonly notice: Notice | null;
  readonly shown: boolean;
  readonly onRetry: () => void;
  readonly hover: Hover;
}) {
  const { t } = useLingui();
  if (notice === null) return null;
  const retry = notice.retry === true;
  return (
    <div
      inert={!shown}
      className={cn(
        "skydive-glass pointer-events-auto mt-2 flex min-h-8 max-w-[min(26rem,calc(100vw-2rem))] items-center gap-2 rounded-2xl py-1 ps-3 text-[13px]",
        retry ? "pe-1" : "pe-3.5",
        "origin-top transition-[opacity,scale,translate] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
        !shown && "pointer-events-none -translate-y-1.5 scale-95 opacity-0",
      )}
      {...hover}
    >
      {ICONS[notice.kind]}
      <div role="status" className="min-w-0 flex-1">
        <p className="text-pretty font-medium">{notice.text}</p>
        {notice.detail && <p className="text-pretty text-[11px] opacity-60">{notice.detail}</p>}
      </div>
      {retry && (
        <button
          type="button"
          onClick={onRetry}
          className="skydive-solid h-6 shrink-0 rounded-full px-2.5 font-medium text-[12px] outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-[#0a84ff]"
        >
          {t`Try Again`}
        </button>
      )}
    </div>
  );
}
