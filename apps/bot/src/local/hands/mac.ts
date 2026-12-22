// Skydive's hands on a Mac: a JavaScript for Automation script that osascript runs for the session,
// posting each action's mouse and key events through CoreGraphics, so nothing native is built or
// shipped. macOS posts them only for an app it has given Accessibility: the one that started this
// server (LAPLACE Eidolon, or the terminal running `pnpm app`). As Skydive's own app does by
// default, the owner's pointer is hidden and parked while a request runs, the desktop app drawing
// Skydive's cursor in its place, and comes back where it was when the request ends; the owner
// moving the mouse takes it back at once.
import { errorText, logger, type Subprocess, spawnProcess } from "@eidolon/config";
import type { HandsView } from "../api.ts";
import { STARTED_ENV } from "../environ.ts";
import type { HandsAction, MouseButton, Point } from "./commands.ts";
import type { ActionResult, HandsExecutor } from "./executor.ts";
import { type Key, keyOf, SHIFT_FLAG } from "./keys.ts";
import type { SkydiveRefusal } from "./skydive.ts";

/**
 * One request at a time, a JSON line each way; every event it posts carries TAG. bindFunction
 * gives CGEventKeyboardSetUnicodeString a buffer it can take, and the private
 * CGSSetConnectionProperty lets a process that isn't frontmost hide the pointer, as Skydive does.
 * macOS shows a pointer hidden so again once another app comes to the front, which Skydive's clicks
 * do, so the hide is renewed as the front app changes and every HIDE_RENEW_MS while it is parked:
 * the property set again and one more hide, each shown again as the pointer is given back.
 */
const HELPER = String.raw`
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("ApplicationServices");
ObjC.bindFunction("CGEventKeyboardSetUnicodeString", ["void", ["void *", "unsigned long", "void *"]]);
ObjC.bindFunction("_CGSDefaultConnection", ["int", []]);
ObjC.bindFunction("CGSSetConnectionProperty", ["int", ["int", "int", "id", "id"]]);
const TAG = 1701408111;
const input = $.NSFileHandle.fileHandleWithStandardInput;
const output = $.NSFileHandle.fileHandleWithStandardOutput;
const BUTTONS = {
  left: [$.kCGEventLeftMouseDown, $.kCGEventLeftMouseUp, $.kCGEventLeftMouseDragged, $.kCGMouseButtonLeft],
  right: [$.kCGEventRightMouseDown, $.kCGEventRightMouseUp, $.kCGEventRightMouseDragged, $.kCGMouseButtonRight],
  middle: [$.kCGEventOtherMouseDown, $.kCGEventOtherMouseUp, $.kCGEventOtherMouseDragged, $.kCGMouseButtonCenter],
};
const HIDE_RENEW_MS = 400;
const session = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
let parked = null;
let hides = 0;
let hiddenFront = null;
let hiddenAt = 0;
const keysDown = new Set();
let buttonDown = null;
function send(value) {
  output.writeData($(JSON.stringify(value) + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
}
function post(event, flags) {
  $.CGEventSetFlags(event, flags);
  $.CGEventSetIntegerValueField(event, $.kCGEventSourceUserData, TAG);
  $.CGEventPost($.kCGHIDEventTap, event);
}
function mouse(type, at, button, clicks) {
  const event = $.CGEventCreateMouseEvent(null, type, { x: at.x, y: at.y }, button);
  if (clicks !== undefined) $.CGEventSetIntegerValueField(event, $.kCGMouseEventClickState, clicks);
  return event;
}
function where() {
  const at = $.CGEventGetLocation($.CGEventCreate(null));
  return { x: at.x, y: at.y };
}
function clicks() {
  const count = (type) => Number($.CGEventSourceCounterForEventType($.kCGEventSourceStateHIDSystemState, type));
  return count($.kCGEventLeftMouseDown) + count($.kCGEventRightMouseDown) + count($.kCGEventOtherMouseDown);
}
function type(text) {
  const data = $(text).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
  const units = data.length / 2;
  // At most 20 UTF-16 units an event, which macOS keeps; a gap between them, as Skydive's 0.25 ms.
  for (let at = 0, count = 0; at < units; at += count) {
    count = Math.min(20, units - at);
    // Never half an emoji: an app takes each event's text on its own.
    if (at + count < units && (text.charCodeAt(at + count - 1) & 0xfc00) === 0xd800) count--;
    const chunk = data.subdataWithRange($.NSMakeRange(at * 2, count * 2));
    for (const down of [true, false]) {
      const event = $.CGEventCreateKeyboardEvent(null, 0, down);
      $.CGEventKeyboardSetUnicodeString(event, count, chunk.bytes);
      post(event, 0);
    }
    $.NSThread.sleepForTimeInterval(0.00025);
  }
}
function front() {
  // NSWorkspace learns of a change only as the run loop runs, which waiting on stdin never does.
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.001));
  return $.NSWorkspace.sharedWorkspace.frontmostApplication;
}
function frontmost() {
  const app = front();
  return app.isNil() ? null : Number(app.processIdentifier);
}
function hide() {
  try {
    const connection = $._CGSDefaultConnection();
    $.CGSSetConnectionProperty(connection, connection, $("SetsCursorInBackground"), $.NSNumber.numberWithBool(true));
  } catch (error) {}
  if ($.CGDisplayHideCursor(0) === 0) hides++;
  hiddenFront = frontmost();
  hiddenAt = Date.now();
}
function keepHidden() {
  if (parked !== null && (frontmost() !== hiddenFront || Date.now() - hiddenAt >= HIDE_RENEW_MS)) hide();
}
function park() {
  if (parked === null) {
    parked = where();
    hide();
  }
  return { hidden: hides > 0 };
}
function unpark(warp) {
  if (parked !== null && warp) {
    // As Skydive does, without the pause macOS otherwise puts on the owner's own mouse after a warp.
    const pause = $.CGEventSourceGetLocalEventsSuppressionInterval(session);
    $.CGEventSourceSetLocalEventsSuppressionInterval(session, 0);
    $.CGWarpMouseCursorPosition(parked);
    $.CGEventSourceSetLocalEventsSuppressionInterval(session, pause);
    $.CGAssociateMouseAndMouseCursorPosition(1);
  }
  for (; hides > 0; hides--) $.CGDisplayShowCursor(0);
  parked = null;
}
function handle(m) {
  switch (m.op) {
    case "check":
      return { trusted: $.AXIsProcessTrusted() };
    case "where":
      return Object.assign({ clicks: clicks() }, where());
    case "front": {
      const app = front();
      return { bundle: ObjC.unwrap(app.bundleIdentifier) || null };
    }
    case "park":
      return park();
    case "unpark":
      unpark(m.warp);
      return {};
    case "move": {
      const held = m.button ? BUTTONS[m.button] : null;
      post(held ? mouse(held[2], m, held[3]) : mouse($.kCGEventMouseMoved, m, 0), m.flags);
      return {};
    }
    case "down":
    case "up": {
      const b = BUTTONS[m.button];
      post(mouse(m.op === "down" ? b[0] : b[1], m, b[3], m.clicks), m.flags);
      buttonDown = m.op === "down" ? b : null;
      return {};
    }
    case "scroll":
      post($.CGEventCreateScrollWheelEvent2(null, $.kCGScrollEventUnitPixel, 2, m.dy, m.dx, 0), m.flags);
      return {};
    case "key":
      post($.CGEventCreateKeyboardEvent(null, m.code, m.down), m.flags);
      if (m.down) keysDown.add(m.code);
      else keysDown.delete(m.code);
      return {};
    case "type":
      type(m.text);
      return {};
  }
  throw new Error("Unknown op " + m.op);
}
let buffer = "";
for (;;) {
  const data = input.availableData;
  // JXA gives an NSUInteger as a string: compared bare, stdin's end goes unseen and this spins.
  if (Number(data.length) === 0) break;
  buffer += $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js;
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    let m = null;
    try {
      m = JSON.parse(line);
      const reply = handle(m);
      keepHidden();
      send(Object.assign({ id: m.id, ok: true }, reply));
    } catch (error) {
      send({ id: m === null ? null : m.id, ok: false, error: String(error) });
    }
  }
}
// The server went without letting go of what it held: nothing else would.
if (buttonDown !== null) post(mouse(buttonDown[1], where(), buttonDown[3], 1), 0);
for (const code of keysDown) post($.CGEventCreateKeyboardEvent(null, code, false), 0);
unpark(true);
`;

const REQUEST_TIMEOUT_MS = 5000;
/** The owner's pointer this far from where Skydive left it means they took it back. */
const TAKEOVER_POINTS = 6;
/** How often a parked pointer is looked at for the owner moving the mouse. */
const WATCH_MS = 60;
/** A second click this soon, this near, makes a double click, as the system would count it. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_POINTS = 4;

interface Pending {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** The osascript helper: started on first use, and again after it dies. */
class MacHelper {
  #child: Subprocess | null = null;
  #next = 1;
  readonly #pending = new Map<number, Pending>();

  request(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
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

  /** Its stdin closing puts a parked pointer back before it exits. */
  close(): void {
    const child = this.#child;
    this.#child = null;
    child?.stdin?.end();
    this.#fail(new Error("The hands helper was closed"));
  }

  #start(): Subprocess {
    if (this.#child !== null && this.#child.exitCode === null) return this.#child;
    // Without the variable that makes Electron's binary act as Node, which this server may run as.
    const { ELECTRON_RUN_AS_NODE: _, ...env } = STARTED_ENV;
    const child = spawnProcess(["/usr/bin/osascript", "-l", "JavaScript", "-e", HELPER], {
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
    const pending = typeof reply.id === "number" ? this.#pending.get(reply.id) : undefined;
    if (pending === undefined) return;
    this.#pending.delete(reply.id as number);
    clearTimeout(pending.timer);
    if (reply.ok === true) pending.resolve(reply);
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
  readonly #helper: Pick<MacHelper, "request" | "close">;
  /** Keys held down, in order; a modifier's flag rides on every event while it is. */
  readonly #keys: (Key & { readonly name: string })[] = [];
  #button: MouseButton | null = null;
  /** Where Skydive last put the pointer; null before it has. */
  #placed: Point | null = null;
  #lastClick: { readonly at: Point; readonly time: number; readonly count: number } | null = null;
  /** The owner's pointer is parked: hidden, and put back when the request ends. */
  #parked = false;
  /** How often the owner had clicked as Skydive's keys began, while the pointer is theirs. */
  #clicked: number | null = null;
  #watch: ReturnType<typeof setInterval> | undefined;
  #takeover: (() => void) | null = null;
  /** The owner took the pointer back: nothing parks or moves it again until the request ends. */
  #tookBack = false;
  /** The app the owner was in before they typed into the composer, to give the keyboard back to. */
  #front: string | null = null;
  /** What the helper was last asked to do: an action, or giving the pointer back. One at a time. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(helper: Pick<MacHelper, "request" | "close"> = new MacHelper()) {
    this.#helper = helper;
  }

  get held(): readonly string[] {
    return this.#keys.map((key) => key.name);
  }

  async prepare(): Promise<SkydiveRefusal | null> {
    const checked = await this.#helper.request("check");
    return checked.trusted === true ? null : "accessibility";
  }

  onTakeover(listener: () => void): void {
    this.#takeover = listener;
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

  run(action: HandsAction, view: HandsView): Promise<ActionResult> {
    return this.#next(() => this.#act(action, view));
  }

  /**
   * `step` once the one before it is done: a click's last event goes out before the pointer is
   * given back, and a new request's keys go down after the last one's are up.
   */
  #next<T>(step: () => Promise<T>): Promise<T> {
    const done = this.#last.then(step);
    this.#last = done.catch(() => {});
    return done;
  }

  async #act(action: HandsAction, view: HandsView): Promise<ActionResult> {
    if (this.#tookBack) return { ok: false, code: "takeover" };
    const flags = this.#flags();
    try {
      switch (action.kind) {
        case "move":
          await this.#move(action.to, view, flags);
          return { ok: true };
        case "click": {
          const at = await this.#move(action.at, view, flags);
          const clicks = this.#clicks(at);
          await this.#helper.request("down", { ...at, button: action.button, clicks, flags });
          await this.#helper.request("up", { ...at, button: action.button, clicks, flags });
          return { ok: true };
        }
        case "hold":
          return await this.#hold(action, view, flags);
        case "release":
          await this.#letGo();
          return { ok: true };
        case "scroll": {
          await this.#move(action.at, view, flags);
          // Skydive's dy goes down the page; a wheel's positive delta goes up it.
          const dy = Math.round(-action.dy);
          const dx = Math.round(-action.dx);
          await this.#helper.request("scroll", { dx, dy, flags });
          return { ok: true };
        }
        case "press":
          await this.#watchClicks();
          return await this.#press(action.key, flags);
        case "hotkey":
          if (action.name !== "spotlight" || this.#keys.length > 0) {
            return { ok: false, code: "unsupported" };
          }
          await this.#watchClicks();
          // Spotlight's own shortcut, Command-Space.
          await this.#helper.request("key", { code: 55, down: true, flags: 0x100000 });
          await this.#helper.request("key", { code: 49, down: true, flags: 0x100000 });
          await this.#helper.request("key", { code: 49, down: false, flags: 0x100000 });
          await this.#helper.request("key", { code: 55, down: false, flags: 0 });
          return { ok: true };
        case "text":
          // A held modifier would make the text shortcuts; Skydive itself refuses it so.
          if (this.#keys.length > 0) return { ok: false, code: "keys_held" };
          await this.#watchClicks();
          if (action.text !== "") await this.#helper.request("type", { text: action.text });
          return { ok: true };
        default:
          return { ok: false, code: "unsupported" };
      }
    } catch (error) {
      logger.warning(`[skydive] ${action.kind} failed: ${errorText(error)}`);
      return { ok: false, code: "failed" };
    }
  }

  release(): Promise<void> {
    return this.#next(async () => {
      try {
        await this.#giveBack();
      } finally {
        this.#tookBack = false;
      }
    });
  }

  /** Lets go of what is held, and gives the pointer back even if that fails. */
  async #giveBack(): Promise<void> {
    try {
      await this.#letGo();
    } finally {
      await this.#unpark();
    }
  }

  close(): void {
    this.#stopWatching();
    void this.release()
      .catch(() => {})
      .finally(() => this.#helper.close());
  }

  async #letGo(): Promise<void> {
    const button = this.#button;
    this.#button = null;
    if (button !== null && this.#placed !== null) {
      await this.#helper.request("up", { ...this.#placed, button, clicks: 1, flags: 0 });
    }
    for (let key = this.#keys.pop(); key !== undefined; key = this.#keys.pop()) {
      await this.#helper.request("key", { code: key.code, down: false, flags: this.#flags() });
    }
  }

  #flags(): number {
    return this.#keys.reduce((flags, key) => flags | key.flag, 0);
  }

  /** Hides the owner's pointer where it is, and watches for them moving the mouse. */
  async #park(): Promise<void> {
    if (this.#parked) return;
    this.#parked = true;
    this.#placed = null;
    const parked = await this.#helper.request("park");
    if (parked.hidden !== true) logger.warning("[skydive] macOS didn't hide the owner's pointer");
    // Its polls are also when the helper renews the hide.
    this.#startWatching();
  }

  /**
   * While Skydive only types, the pointer is the owner's, and a click of theirs would take the keys
   * where they clicked: it ends the request, as moving a parked pointer does.
   */
  async #watchClicks(): Promise<void> {
    if (this.#parked || this.#clicked !== null) return;
    this.#clicked = Number((await this.#helper.request("where")).clicks);
    this.#startWatching();
  }

  #startWatching(): void {
    this.#stopWatching();
    this.#watch = setInterval(() => void this.#look(), WATCH_MS);
    this.#watch.unref?.();
  }

  /** Gives the owner's pointer back: where it was, or where they have it once they took it back. */
  async #unpark(): Promise<void> {
    this.#stopWatching();
    this.#clicked = null;
    if (!this.#parked) return;
    this.#parked = false;
    this.#placed = null;
    await this.#helper.request("unpark", { warp: !this.#tookBack });
  }

  #stopWatching(): void {
    clearInterval(this.#watch);
  }

  /**
   * The owner moved the mouse since Skydive last put the pointer somewhere, or clicked while
   * Skydive typed: it is theirs again.
   */
  async #look(): Promise<void> {
    const parked = this.#parked;
    const placed = this.#placed;
    const clicked = this.#clicked;
    if (parked ? placed === null : clicked === null) return;
    const now = await this.#helper.request("where").catch(() => null);
    if (now === null || this.#tookBack) return;
    if (this.#parked !== parked || this.#placed !== placed || this.#clicked !== clicked) return;
    if (placed !== null) {
      const moved = Math.hypot(Number(now.x) - placed.x, Number(now.y) - placed.y);
      if (moved <= TAKEOVER_POINTS) return;
      logger.info(
        `[skydive] The owner moved the pointer ${Math.round(moved)} points: it is theirs`,
      );
    } else {
      if (now.clicks === clicked) return;
      logger.info("[skydive] The owner clicked while Skydive typed: the keyboard is theirs");
    }
    this.#tookBack = true;
    await this.#next(() => this.#giveBack()).catch(() => {});
    this.#takeover?.();
  }

  /** Skydive's pointer goes to a frame pixel, the owner's parked first; answers the point there. */
  async #move(to: Point, view: HandsView, flags: number): Promise<Point> {
    await this.#park();
    const at = screenPoint(to, view);
    await this.#helper.request("move", { ...at, button: this.#button, flags });
    this.#placed = at;
    return at;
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
    flags: number,
  ): Promise<ActionResult> {
    if (action.button !== null) {
      const at = await this.#move(action.at, view, flags);
      await this.#helper.request("down", { ...at, button: action.button, clicks: 1, flags });
      this.#button = action.button;
      return { ok: true };
    }
    const name = action.key?.toLowerCase() ?? "";
    const key = keyOf(name);
    if (key === null) return { ok: false, code: "unsupported" };
    if (this.held.includes(name)) return { ok: true };
    await this.#watchClicks();
    this.#keys.push({ ...key, name });
    await this.#helper.request("key", { code: key.code, down: true, flags: this.#flags() });
    return { ok: true };
  }

  async #press(name: string, flags: number): Promise<ActionResult> {
    const key = keyOf(name);
    if (key === null) {
      // A character with no key here goes as text, which a held modifier would make a shortcut.
      if ([...name].length !== 1 || flags !== 0) return { ok: false, code: "unsupported" };
      await this.#helper.request("type", { text: name });
      return { ok: true };
    }
    const held = key.shift ? flags | SHIFT_FLAG : flags;
    await this.#helper.request("key", { code: key.code, down: true, flags: held | key.flag });
    await this.#helper.request("key", { code: key.code, down: false, flags: held });
    return { ok: true };
  }
}
