// Skydive's hands on a Mac, through the program the desktop app ships for it
// (apps/desktop/native/skydive-hands.m), which posts each action's events. macOS lets it only for an
// app it has given Accessibility: the one that started this server (LAPLACE Eidolon, or the terminal
// running `pnpm app`).
import { errorText, logger, type Subprocess, shippedPath, spawnProcess } from "@eidolon/config";
import type { HandsRect, HandsView } from "../api.ts";
import { STARTED_ENV } from "../environ.ts";
import type { HandsAction, Point } from "./commands.ts";
import type { ActionResult, HandsExecutor } from "./executor.ts";
import { type Key, keyOf, SHIFT_FLAG } from "./keys.ts";
import type { SkydiveRefusal } from "./skydive.ts";

const REQUEST_TIMEOUT_MS = 5000;
/** A second click this soon, this near, makes a double click, as the system would count it. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_POINTS = 4;

interface Pending {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** The helper's process, a JSON line each way: started on first use, and again after it dies. */
export class MacHelper {
  readonly #command: readonly [string, ...string[]];
  #child: Subprocess | null = null;
  #closed = false;
  #next = 1;
  #stopped: (() => void) | null = null;
  readonly #pending = new Map<number, Pending>();

  constructor(
    // Beside the server in the desktop app, which alone ships it.
    command: readonly [string, ...string[]] = [
      shippedPath("../native/skydive-hands", "apps/desktop/dist/native/skydive-hands"),
    ],
  ) {
    this.#command = command;
  }

  async request(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const child = this.#start();
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`The hands helper didn't answer ${op}`));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      child.stdin?.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  }

  /** `listener` hears the owner stop Skydive, which the helper sees first. */
  onStop(listener: () => void): void {
    this.#stopped = listener;
  }

  /**
   * It answers what it was asked already, and its stdin closing has it let go of what is held and
   * give the pointer back before it exits. What is asked after that, as by a poll already on its way,
   * would start one nobody closes.
   */
  close(): void {
    this.#closed = true;
    this.#child?.stdin?.end();
  }

  #start(): Subprocess {
    if (this.#closed) throw new Error("The hands helper was closed");
    if (this.#child !== null && this.#child.exitCode === null) return this.#child;
    // Without the variable that makes Electron's binary act as Node, which this server may run as.
    const { ELECTRON_RUN_AS_NODE: _, ...env } = STARTED_ENV;
    const child = spawnProcess(this.#command, {
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.#child = child;
    // A write to one that just died errors on the stream, which with no listener would end the
    // server; its exit rejects what waits on it.
    child.stdin?.on("error", () => {});
    void this.#read(child);
    void child.exited.then((code) => {
      if (this.#child === child) this.#child = null;
      this.#fail(new Error(`The hands helper exited (${code})`));
    });
    return child;
  }

  async #read(child: Subprocess): Promise<void> {
    if (child.stderr !== null) void this.#log(child.stderr);
    if (child.stdout === null) return;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        this.#answer(line);
      }
    }
  }

  async #log(stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true }).trim();
      if (text !== "") logger.debug(`[skydive] helper: ${text}`);
    }
  }

  #answer(line: string): void {
    let reply: Record<string, unknown>;
    try {
      reply = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (reply.event === "stop") this.#stopped?.();
    const pending = typeof reply.id === "number" ? this.#pending.get(reply.id) : undefined;
    if (pending === undefined) return;
    this.#pending.delete(reply.id as number);
    clearTimeout(pending.timer);
    if (reply.error === undefined) pending.resolve(reply);
    else pending.reject(new Error(String(reply.error)));
  }

  #fail(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

/** A frame pixel as the global point under it, on the display the desktop app captured. */
export function screenPoint(point: Point, view: HandsView): Point {
  const { display, frame } = view;
  return {
    x: display.x + ((point.x + 0.5) * display.width) / frame.width,
    y: display.y + ((point.y + 0.5) * display.height) / frame.height,
  };
}

export class MacHands implements HandsExecutor {
  readonly #helper: Pick<MacHelper, "request" | "onStop" | "close">;
  /** Keys held down, in order; a modifier's flag rides on every event while it is. */
  readonly #keys: (Key & { readonly name: string })[] = [];
  #lastClick: { readonly at: Point; readonly time: number; readonly count: number } | null = null;
  /** The app the owner was in before they typed into the composer, to give the keyboard back to. */
  #front: string | null = null;

  constructor(helper: Pick<MacHelper, "request" | "onStop" | "close"> = new MacHelper()) {
    this.#helper = helper;
  }

  get held(): readonly string[] {
    return this.#keys.map((key) => key.name);
  }

  async prepare(): Promise<SkydiveRefusal | null> {
    try {
      const checked = await this.#helper.request("check");
      return checked.trusted === true ? null : "accessibility";
    } catch (error) {
      // A server the desktop app found running may have come without the helper.
      if ((error as { code?: unknown }).code === "ENOENT") return "unavailable";
      throw error;
    }
  }

  onStop(listener: () => void): void {
    this.#helper.onStop(listener);
  }

  stopButton(at: HandsRect): void {
    void this.#helper.request("stop-button", { ...at }).catch(() => {});
  }

  async noteFront(): Promise<void> {
    const front = await this.#helper.request("front");
    this.#front = typeof front.bundle === "string" ? front.bundle : null;
  }

  async restoreFront(): Promise<void> {
    const bundle = this.#front;
    if (bundle === null) return;
    // LaunchServices brings it forward from a process that isn't frontmost, which
    // NSRunningApplication's activate no longer does.
    await spawnProcess(["/usr/bin/open", "-b", bundle], { stdout: "ignore", stderr: "ignore" })
      .exited;
  }

  async begin(): Promise<void> {
    await this.#helper.request("begin");
  }

  async run(action: HandsAction, view: HandsView, seen: number): Promise<ActionResult> {
    try {
      return await this.#act(action, view, seen);
    } catch (error) {
      logger.warning(`[skydive] ${action.kind} failed: ${errorText(error)}`);
      return { ok: false, code: "failed" };
    }
  }

  async release(): Promise<void> {
    this.#keys.length = 0;
    await this.#helper.request("end");
  }

  close(): void {
    this.#helper.close();
  }

  async #act(action: HandsAction, view: HandsView, seen: number): Promise<ActionResult> {
    const flags = this.#flags();
    switch (action.kind) {
      case "move":
        return this.#ask("move", { ...screenPoint(action.to, view), flags, seen });
      case "click": {
        const at = screenPoint(action.at, view);
        const clicks = this.#clicks(at);
        return this.#ask("click", { ...at, button: action.button, clicks, flags, seen });
      }
      case "hold":
        return this.#hold(action, view, seen);
      case "release":
        this.#keys.length = 0;
        await this.#helper.request("release");
        return { ok: true };
      case "scroll": {
        // Skydive's dy goes down the page; a wheel's positive delta goes up it.
        const dy = Math.round(-action.dy);
        const dx = Math.round(-action.dx);
        return this.#ask("scroll", { ...screenPoint(action.at, view), dx, dy, flags, seen });
      }
      case "press":
        return this.#press(action.key, seen);
      case "hotkey": {
        if (action.name !== "spotlight" || this.#keys.length > 0) {
          return { ok: false, code: "unsupported" };
        }
        // Spotlight's own shortcut, Command-Space.
        const keys = [
          { code: 55, down: true, flags: 0x100000 },
          { code: 49, down: true, flags: 0x100000 },
          { code: 49, down: false, flags: 0x100000 },
          { code: 55, down: false, flags: 0 },
        ];
        return this.#ask("press", { keys, seen });
      }
      case "text":
        // A held modifier would make the text shortcuts; Skydive itself refuses it so.
        if (this.#keys.length > 0) return { ok: false, code: "keys_held" };
        return this.#ask("type", { text: action.text, seen });
      default:
        return { ok: false, code: "unsupported" };
    }
  }

  /** Asks for an action's events; none of them go out, or not all, when the owner did something. */
  async #ask(op: string, args: Record<string, unknown>): Promise<ActionResult> {
    const { code } = await this.#helper.request(op, args);
    if (typeof code !== "string") return { ok: true };
    // The helper let go of everything held, and a click it held back is no half of a double click.
    this.#keys.length = 0;
    this.#lastClick = null;
    return { ok: false, code };
  }

  #flags(): number {
    return this.#keys.reduce((flags, key) => flags | key.flag, 0);
  }

  #clicks(at: Point): number {
    const last = this.#lastClick;
    const now = Date.now();
    const count =
      last !== null &&
      now - last.time < DOUBLE_CLICK_MS &&
      Math.hypot(at.x - last.at.x, at.y - last.at.y) <= DOUBLE_CLICK_POINTS
        ? Math.min(last.count + 1, 3)
        : 1;
    this.#lastClick = { at, time: now, count };
    return count;
  }

  async #hold(
    action: Extract<HandsAction, { kind: "hold" }>,
    view: HandsView,
    seen: number,
  ): Promise<ActionResult> {
    if (action.button !== null) {
      const at = screenPoint(action.at, view);
      const flags = this.#flags();
      return this.#ask("down", { ...at, button: action.button, clicks: 1, flags, seen });
    }
    const name = action.key?.toLowerCase() ?? "";
    const key = keyOf(name);
    if (key === null) return { ok: false, code: "unsupported" };
    if (this.held.includes(name)) return { ok: true };
    this.#keys.push({ ...key, name });
    const keys = [{ code: key.code, down: true, flags: this.#flags() }];
    return this.#ask("press", { keys, seen });
  }

  async #press(name: string, seen: number): Promise<ActionResult> {
    const key = keyOf(name);
    const flags = this.#flags();
    if (key === null) {
      // A character with no key here goes as text, which a held modifier would make a shortcut.
      if ([...name].length !== 1 || flags !== 0) return { ok: false, code: "unsupported" };
      return this.#ask("type", { text: name, seen });
    }
    const held = key.shift ? flags | SHIFT_FLAG : flags;
    const keys = [
      { code: key.code, down: true, flags: held | key.flag },
      { code: key.code, down: false, flags: held },
    ];
    return this.#ask("press", { keys, seen });
  }
}
