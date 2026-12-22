// Skydive's cursor over the display, played from its commands at the server's own pace: it glides to
// each place it points, leaning into the move, presses as it clicks, and shows the lines Skydive
// writes beside the place they name, while the owner's own arrow stays where they left it.

import { useCallback, useId, useRef, useState } from "react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import type { HANDS_GLIDE_MS } from "@/lib/api";
import { cn } from "@/lib/utils";

const GLIDE_MS: typeof HANDS_GLIDE_MS = 240;
/** How long a line Skydive wrote stays. */
const LABEL_MS = 8000;
const LABEL_FADE_MS = 250;
const RIPPLE_MS = 600;
const PRESS_MS = 140;
/** A click shows this long after it lands: by then the page has heard of one the owner held back. */
const CLICK_MS = 50;
/** The furthest the cursor leans into a move, in degrees, and the glide that leans it all the way. */
const LEAN_DEGREES = 28;
const LEAN_PX = 180;
const LABEL_WIDTH = 320;
/** The commands that move Skydive's pointer, which it borrows the Mac's one pointer for. */
const POINTER = new Set(["move", "click", "scroll"]);

/** Whether `command` puts Skydive's pointer somewhere: holding a button down does, a key doesn't. */
function points(command: Record<string, unknown>): boolean {
  const type = typeOf(command);
  return POINTER.has(type) || (type === "hold" && typeof command.button === "string");
}

/** An arrowhead, its tip at (2.5, 2.5): Skydive's cursor, and its mark. */
const ARROW =
  "M3.6 2.4 L22.4 10.1 C23.5 10.6 23.4 12.1 22.3 12.4 L14.9 14.9 L12.4 22.3 C12.1 23.4 10.6 23.5 10.1 22.4 L2.4 3.6 C2.1 2.8 2.8 2.1 3.6 2.4 Z";

export function Arrow({
  tone,
  className,
}: {
  readonly tone: "agent" | "white";
  readonly className?: string;
}) {
  const id = useId();
  return (
    <svg viewBox="0 0 26 26" className={className} aria-hidden="true">
      {tone === "agent" && (
        <defs>
          <linearGradient id={id} x1="3" y1="3" x2="19" y2="19" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#62c6ff" />
            <stop offset="0.55" stopColor="#2f7bff" />
            <stop offset="1" stopColor="#5a3ff0" />
          </linearGradient>
        </defs>
      )}
      <path
        d={ARROW}
        fill={tone === "agent" ? `url(#${id})` : "white"}
        stroke={tone === "agent" ? "white" : "none"}
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Spot {
  readonly x: number;
  readonly y: number;
}

interface AgentCursor extends Spot {
  /** Degrees it leans into the glide under way; 0 once there. */
  readonly lean: number;
  readonly pressed: boolean;
  /** The first place of a request, which it drops onto instead of gliding to. */
  readonly dropped: boolean;
}

interface Ripple extends Spot {
  readonly id: number;
}

interface Label extends Spot {
  readonly id: number;
  readonly text: string;
  readonly leaving: boolean;
}

/** One axis of a command's place, in frame pixels: absolute, relative to `from`, or left as it is. */
function axis(value: unknown, from: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "object" && value !== null) {
    const { absolute, relative } = value as { absolute?: unknown; relative?: unknown };
    if (typeof absolute === "number") return absolute;
    if (typeof relative === "number") return from + relative;
  }
  return from;
}

/** A place on the frame, kept inside it as the server keeps its own. */
function placeOf(x: unknown, y: unknown, from: Spot, size: Size): Spot {
  return {
    x: Math.min(Math.max(axis(x, from.x), 0), size.width - 1),
    y: Math.min(Math.max(axis(y, from.y), 0), size.height - 1),
  };
}

function typeOf(command: Record<string, unknown>): string {
  return typeof command.type === "string" ? command.type.replace(/^computer\./, "") : "";
}

/**
 * How far the arrowhead, pointing up and left, turns toward a glide of (dx, dy): clockwise is
 * positive, as CSS turns, and a short glide turns it less.
 */
function leanOf(dx: number, dy: number): number {
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return 0;
  const turn = Math.atan2(dx - dy, -dx - dy) * (180 / Math.PI);
  const lean = Math.max(-LEAN_DEGREES, Math.min(LEAN_DEGREES, turn));
  return lean * Math.min(1, distance / LEAN_PX);
}

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Skydive's cursor and what it wrote, from each batch of its commands. `onPointer` hears a batch
 * that moves Skydive's pointer as it arrives, before the server runs it, and each such command as
 * it plays, in step with the server.
 */
export function useOverlay(frame: () => Size, onPointer: () => void) {
  const [cursor, setCursor] = useState<AgentCursor | null>(null);
  const [shown, setShown] = useState(false);
  const [ripples, setRipples] = useState<readonly Ripple[]>([]);
  const [labels, setLabels] = useState<readonly Label[]>([]);
  const queue = useRef<Record<string, unknown>[]>([]);
  /** Where Skydive's pointer is, as fractions of the frame: it starts in the middle, as the server's. */
  const at = useRef<Spot>({ x: 0.5, y: 0.5 });
  /** The cursor is off between requests: the next one's first place drops it in. */
  const resting = useRef(true);
  /** The run of `play` under way, by number; `cut` ends it. */
  const run = useRef(0);
  const playing = useRef(false);
  const next = useRef(0);
  const pointed = useRef(onPointer);
  pointed.current = onPointer;

  /** A frame pixel as this window's CSS pixel: the window covers the display point for point. */
  const css = useCallback(
    (point: Spot): Spot => {
      const size = frame();
      return {
        x: ((point.x + 0.5) * window.innerWidth) / size.width,
        y: ((point.y + 0.5) * window.innerHeight) / size.height,
      };
    },
    [frame],
  );

  const play = useCallback(async () => {
    if (playing.current) return;
    playing.current = true;
    const mine = run.current;
    const change = (part: Partial<AgentCursor>) => setCursor((now) => now && { ...now, ...part });
    for (let command = queue.current.shift(); command; command = queue.current.shift()) {
      const type = typeOf(command);
      const size = frame();
      const from = { x: at.current.x * size.width, y: at.current.y * size.height };
      if (points(command)) {
        pointed.current();
        const to = placeOf(command.x, command.y, from, size);
        const first = resting.current;
        resting.current = false;
        at.current = { x: to.x / size.width, y: to.y / size.height };
        const point = css(to);
        const start = css(from);
        setCursor({
          ...point,
          lean: first ? 0 : leanOf(point.x - start.x, point.y - start.y),
          pressed: false,
          dropped: first,
        });
        setShown(true);
        // As the server waits before the click, so the cursor arrives as it lands.
        if (Math.hypot(to.x - from.x, to.y - from.y) >= 1) await later(GLIDE_MS);
        if (run.current !== mine) return;
        change({ lean: 0 });
        if (type === "click") {
          const here = at.current;
          setTimeout(() => {
            if (run.current !== mine) return;
            const id = ++next.current;
            setRipples((shownRipples) => [...shownRipples.slice(-3), { id, ...point }]);
            setTimeout(
              () => setRipples((left) => left.filter((ripple) => ripple.id !== id)),
              RIPPLE_MS,
            );
            // The cursor may be on its way to the next place by now.
            if (at.current !== here) return;
            change({ pressed: true });
            setTimeout(() => change({ pressed: false }), PRESS_MS);
          }, CLICK_MS);
        }
      } else if (type === "label" && typeof command.text === "string") {
        const place = Array.isArray(command.at)
          ? placeOf(command.at[0], command.at[1], from, size)
          : from;
        const id = ++next.current;
        const text = command.text;
        setLabels((shownLabels) => [
          ...shownLabels.slice(-2),
          { id, text, ...css(place), leaving: false },
        ]);
        setTimeout(() => {
          setLabels((shownLabels) =>
            shownLabels.map((label) => (label.id === id ? { ...label, leaving: true } : label)),
          );
        }, LABEL_MS);
        setTimeout(
          () => setLabels((shownLabels) => shownLabels.filter((label) => label.id !== id)),
          LABEL_MS + LABEL_FADE_MS,
        );
      } else if (type === "sleep" && typeof command.ms === "number") {
        await later(Math.min(Math.max(command.ms, 0), 30_000));
        if (run.current !== mine) return;
      }
    }
    playing.current = false;
  }, [css, frame]);

  const take = useCallback(
    (updates: readonly unknown[]) => {
      let pointing = false;
      for (const update of updates) {
        if (typeof update !== "object" || update === null) continue;
        const { op, command } = update as { op?: unknown; command?: unknown };
        if (op !== undefined && op !== "" && op !== "ready") continue;
        if (typeof command === "object" && command !== null) {
          const each = command as Record<string, unknown>;
          queue.current.push(each);
          if (points(each)) pointing = true;
        }
      }
      if (pointing) pointed.current();
      void play();
    },
    [play],
  );

  /**
   * What hasn't played yet won't happen: the request ended, a new one took its place, or the owner
   * held it back, which leaves Skydive's pointer at `to` on the frame.
   */
  const cut = useCallback(
    (to?: Spot) => {
      run.current++;
      playing.current = false;
      queue.current = [];
      if (to === undefined) return;
      const size = frame();
      at.current = { x: to.x / size.width, y: to.y / size.height };
      setCursor((now) => now && { ...now, ...css(to), lean: 0 });
    },
    [css, frame],
  );

  /** A new session: Skydive's pointer starts in the middle, as the server's does. */
  const restart = useCallback(() => {
    cut();
    at.current = { x: 0.5, y: 0.5 };
    resting.current = true;
    setShown(false);
  }, [cut]);

  /** The request is over: the cursor fades where it is, and the next one's first place drops it in. */
  const rest = useCallback(() => {
    resting.current = true;
    setShown(false);
  }, []);

  return { cursor, shown, ripples, labels, take, cut, restart, rest };
}

export function Overlay({
  overlay,
  busy,
}: {
  readonly overlay: ReturnType<typeof useOverlay>;
  /** Skydive is working: a halo breathes around its cursor. */
  readonly busy: boolean;
}) {
  const { cursor, shown, ripples, labels } = overlay;
  /** The cursor jumps instead of gliding. */
  const still = useReducedMotion();
  return (
    <>
      {ripples.map((ripple) => (
        <span
          key={ripple.id}
          aria-hidden="true"
          className="skydive-ripple"
          style={{ left: ripple.x, top: ripple.y }}
        />
      ))}
      {cursor !== null && (
        <div
          aria-hidden="true"
          className="absolute top-0 left-0 will-change-[translate,opacity]"
          style={{
            translate: `${cursor.x}px ${cursor.y}px`,
            opacity: shown ? 1 : 0,
            transition:
              cursor.dropped || still
                ? "opacity 300ms ease-out"
                : `translate ${GLIDE_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease-out`,
          }}
        >
          {busy && shown && <span className="skydive-halo" />}
          <div
            className="skydive-cursor"
            data-dropped={cursor.dropped}
            style={{ rotate: `${cursor.lean}deg`, scale: cursor.pressed ? 0.82 : 1 }}
          >
            <Arrow tone="agent" className="size-7" />
          </div>
        </div>
      )}
      {labels.map((label) => (
        <p
          key={label.id}
          className={cn(
            "skydive-glass absolute max-w-xs rounded-2xl px-3 py-1.5 font-medium text-[13px] leading-snug",
            label.leaving
              ? "scale-95 opacity-0 transition-[opacity,scale] duration-250 ease-out"
              : "fade-in-0 zoom-in-90 animate-in duration-200",
          )}
          style={{
            left: Math.max(16, Math.min(label.x + 16, window.innerWidth - 16 - LABEL_WIDTH)),
            top: Math.max(16, Math.min(label.y + 20, window.innerHeight - 64)),
          }}
        >
          {label.text}
        </p>
      ))}
    </>
  );
}
