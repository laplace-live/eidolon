// Skydive's commands, as actions run on this computer. Coordinates are pixels of the video frame
// Skydive receives: `{absolute}` (or a bare number) a place on it, `{relative}` a step from the cursor,
// which a click without coordinates lands at. Seen on the wire: move, click, text, hold (a key held
// for the presses after it), press (`key` or `character`), release, and label, a line of text it
// shows the owner; scroll, sleep, wait and stop are skyphone's. Anything else is answered as
// unsupported, so Skydive tries another way.
import { isPlainObject } from "@eidolon/config";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type MouseButton = "left" | "right" | "middle";

export type HandsAction =
  | { readonly kind: "move"; readonly to: Point }
  | { readonly kind: "click"; readonly at: Point; readonly button: MouseButton }
  /** A key held down, or a button at a place: what the presses and moves after it are made with. */
  | { readonly kind: "hold"; readonly key: string | null; readonly button: null }
  | {
      readonly kind: "hold";
      readonly key: null;
      readonly button: MouseButton;
      readonly at: Point;
    }
  /** Everything held is let go. */
  | { readonly kind: "release" }
  | { readonly kind: "scroll"; readonly at: Point; readonly dx: number; readonly dy: number }
  /** A named key (`enter`, `backspace`) or one character, with whatever is held. */
  | { readonly kind: "press"; readonly key: string }
  | { readonly kind: "text"; readonly text: string }
  /** One of the system's own shortcuts Skydive's session names (`symbolic_hotkeys`): Spotlight. */
  | { readonly kind: "hotkey"; readonly name: string }
  | { readonly kind: "sleep"; readonly ms: number }
  /** Words it shows the owner, as on its own overlay. */
  | { readonly kind: "label"; readonly text: string }
  /** A drawing on its overlay (a box, a line): nothing here shows one. */
  | { readonly kind: "draw" }
  | { readonly kind: "wait" }
  | { readonly kind: "stop" }
  | { readonly kind: "unknown" };

/** The longest sleep a command gets: Skydive's own cap. */
const MAX_SLEEP_MS = 30_000;
const DRAWINGS = new Set(["box", "clear", "fill", "line", "rect"]);

/** Where Skydive's pointer is, in the frame's pixels: it starts in the middle. */
export class Cursor {
  #at: Point;
  #frame: { readonly width: number; readonly height: number };

  constructor(frame: { readonly width: number; readonly height: number }) {
    this.#frame = frame;
    this.#at = { x: frame.width / 2, y: frame.height / 2 };
  }

  get at(): Point {
    return this.#at;
  }

  /** A new frame size keeps the pointer where it was on the screen. */
  resize(frame: { readonly width: number; readonly height: number }): void {
    if (frame.width === this.#frame.width && frame.height === this.#frame.height) return;
    this.#at = {
      x: (this.#at.x * frame.width) / this.#frame.width,
      y: (this.#at.y * frame.height) / this.#frame.height,
    };
    this.#frame = frame;
  }

  /** Goes to `x` and `y` as Skydive gives them, from where it is; either left out stays put. */
  moveTo(x: unknown, y: unknown): Point {
    this.#at = {
      x: Math.min(Math.max(axis(x, this.#at.x), 0), this.#frame.width - 1),
      y: Math.min(Math.max(axis(y, this.#at.y), 0), this.#frame.height - 1),
    };
    return this.#at;
  }
}

function axis(value: unknown, at: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!isPlainObject(value)) return at;
  if (typeof value.absolute === "number" && Number.isFinite(value.absolute)) return value.absolute;
  if (typeof value.relative === "number" && Number.isFinite(value.relative)) {
    return at + value.relative;
  }
  return at;
}

function buttonOf(value: unknown): MouseButton | null {
  return value === "left" || value === "right" || value === "middle" ? value : null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** One ready command as an action, moving `cursor` as Skydive's own pointer moves. */
export function actionOf(command: Record<string, unknown>, cursor: Cursor): HandsAction {
  const type = typeof command.type === "string" ? command.type : "";
  const name = type.startsWith("computer.") ? type.slice("computer.".length) : type;
  switch (name) {
    case "move":
      return { kind: "move", to: cursor.moveTo(command.x, command.y) };
    case "click": {
      const at = cursor.moveTo(command.x, command.y);
      return { kind: "click", at, button: buttonOf(command.button) ?? "left" };
    }
    case "hold": {
      const button = buttonOf(command.button);
      if (button !== null) {
        return { kind: "hold", key: null, button, at: cursor.moveTo(command.x, command.y) };
      }
      return { kind: "hold", key: textOf(command.key) ?? textOf(command.character), button };
    }
    case "release":
      return { kind: "release" };
    case "scroll": {
      const at = cursor.moveTo(command.x, command.y);
      return { kind: "scroll", at, dx: axis(command.dx, 0), dy: axis(command.dy, 0) };
    }
    case "press": {
      const key = textOf(command.key) ?? textOf(command.character);
      return key === null ? { kind: "unknown" } : { kind: "press", key };
    }
    case "hotkey": {
      const name = textOf(command.name) ?? textOf(command.hotkey) ?? textOf(command.key);
      return name === null ? { kind: "unknown" } : { kind: "hotkey", name };
    }
    case "text":
      return { kind: "text", text: textOf(command.text) ?? "" };
    case "sleep": {
      const ms = typeof command.ms === "number" && Number.isFinite(command.ms) ? command.ms : 0;
      return { kind: "sleep", ms: Math.min(Math.max(ms, 0), MAX_SLEEP_MS) };
    }
    case "label": {
      const text = typeof command.text === "string" ? command.text.trim() : "";
      return text === "" ? { kind: "draw" } : { kind: "label", text };
    }
    case "wait":
      return { kind: "wait" };
    case "stop":
      return { kind: "stop" };
    default:
      return DRAWINGS.has(name) ? { kind: "draw" } : { kind: "unknown" };
  }
}
