// Skydive's hands as the Mac helper runs them (apps/desktop/native/skydive-hands.m), over a pointer
// in memory, while the owner uses the same mouse and keys: whose the pointer is, where each one's
// events land, and what holds Skydive off. Nothing on this Mac moves.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { buildSkydiveHands } from "../../../desktop/scripts/build-skydive-hands.ts";
import type { HandsView } from "../../src/local/api.ts";
import type { HandsAction } from "../../src/local/hands/commands.ts";
import { MacHands, MacHelper } from "../../src/local/hands/mac.ts";

const VIEW: HandsView = {
  frame: { width: 1280, height: 800 },
  display: { x: 0, y: 0, width: 1280, height: 800 },
};
/** The middle of the display, 640,400 on the screen; the owner's arrow starts at 100,100. */
const THERE = { x: 639.5, y: 399.5 };
const move: HandsAction = { kind: "move", to: THERE };
const click: HandsAction = { kind: "click", at: THERE, button: "left" };
const drag: HandsAction = { kind: "hold", key: null, button: "left", at: THERE };
const hold = (key: string): HandsAction => ({ kind: "hold", key, button: null });
const text = (typed: string): HandsAction => ({ kind: "text", text: typed });

const DONE = { ok: true };
const STALE = { ok: false, code: "stale" };
const INTERRUPTED = { ok: false, code: "interrupted" };

/** A picture from after everything so far. */
const fresh = () => Date.now() + 1;

let dir: string;
let program: string;
let desks = 0;
const open: { readonly hands: MacHands; readonly last: string }[] = [];

/** Waits for the last look a helper leaves at `last` as it exits. */
const lastLook = (last: string) =>
  vi.waitUntil(() => existsSync(last), { interval: 5, timeout: 5000 });

/** A request of Skydive's under way on a desk, and its owner's hand beside it. */
async function desk(...options: string[]) {
  const last = join(dir, `${++desks}.json`);
  const helper = new MacHelper([program, last, ...options]);
  const hands = new MacHands(helper);
  open.push({ hands, last });
  let stops = 0;
  hands.onStop(() => {
    stops++;
  });
  await hands.begin();
  return {
    hands,
    owner: (act: string, how: Record<string, unknown> = {}) =>
      helper.request("hand", { act, ...how }),
    /** How it all stands, and what the apps got since the last look. */
    look: () => helper.request("look"),
    /** Where the helper leaves a last look as it exits. */
    last,
    stops: () => stops,
  };
}

describe.skipIf(process.platform !== "darwin")("the Mac helper", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "skydive-hands-"));
    program = join(dir, "skydive-hands");
    await buildSkydiveHands(join(import.meta.dirname, "skydive-hands.m"), program);
    // clang has taken 13 s on a busy CI runner, and a hook gets 10 by default.
  }, 60_000);
  afterEach(() => {
    for (const { hands } of open) hands.close();
  });
  afterAll(async () => {
    for (const { last } of open) await lastLook(last);
    rmSync(dir, { recursive: true, force: true });
  });

  test("each action goes out as a hand's own events would", async () => {
    const { hands, look } = await desk();
    const actions: HandsAction[] = [
      click,
      click,
      drag,
      hold("option"),
      { kind: "move", to: { x: 699.5, y: 399.5 } },
      { kind: "release" },
      { kind: "scroll", at: THERE, dx: 0, dy: 120 },
      hold("cmd"),
      { kind: "press", key: "s" },
      { kind: "release" },
      { kind: "hotkey", name: "spotlight" },
      // macOS keeps 20 units of text an event, and an emoji is two.
      text("1234567890123456789😀!"),
    ];
    for (const action of actions) {
      expect(await hands.run(action, VIEW, fresh())).toEqual(DONE);
    }
    expect((await look()).got).toEqual([
      "skydive move 640,400",
      "skydive down 640,400",
      "skydive up 640,400",
      "skydive move 640,400",
      "skydive down 640,400 x2",
      "skydive up 640,400",
      "skydive move 640,400",
      "skydive down 640,400",
      "skydive key 58 80000",
      "skydive drag 700,400 80000",
      "skydive up 700,400 80000",
      "skydive key 58 0",
      "skydive move 640,400",
      "skydive scroll 640,400",
      "skydive key 55 100000",
      "skydive key 1 100000",
      "skydive key 1 up 100000",
      "skydive key 55 0",
      "skydive key 55 100000",
      "skydive key 49 100000",
      "skydive key 49 up 100000",
      "skydive key 55 0",
      "skydive 1234567890123456789 0",
      "skydive 1234567890123456789 up 0",
      "skydive 😀! 0",
      "skydive 😀! up 0",
    ]);
  });

  test("the owner's arrow stands where they left it as Skydive works, and is theirs there once they move", async () => {
    const { hands, owner, look } = await desk();
    await hands.run(click, VIEW, fresh());
    expect(await look()).toMatchObject({ pointer: [640, 400], hidden: true, arrow: [100, 100] });
    await owner("move", { dx: 7 });
    expect(await look()).toMatchObject({
      pointer: [100, 100],
      hidden: false,
      arrow: null,
      got: ["owner move 100,100"],
    });
    await owner("move", { dx: 3 });
    expect(await look()).toMatchObject({ pointer: [103, 100], got: ["owner move 103,100"] });
  });

  test("their click lands at their arrow, though they hadn't moved the mouse first", async () => {
    const { hands, owner, look } = await desk();
    await hands.run(move, VIEW, fresh());
    await look();
    await owner("down");
    // One that left the mouse before the pointer was back says Skydive's place.
    await owner("up", { late: [640, 400] });
    expect(await look()).toMatchObject({
      pointer: [100, 100],
      got: ["owner down 100,100", "owner up 100,100"],
    });
  });

  test("a click of Skydive's on its way as they take the pointer leaves it at their arrow", async () => {
    const { hands, owner, look } = await desk();
    await owner("move", { dx: 1, after: 1 });
    expect(await hands.run(click, VIEW, fresh())).toEqual(INTERRUPTED);
    expect(await look()).toMatchObject({
      pointer: [100, 100],
      hidden: false,
      got: [
        "skydive move 640,400",
        "owner move 100,100",
        "skydive down 640,400",
        "skydive up 640,400",
      ],
    });
  });

  test("as they move the mouse Skydive types and points on, and clicks once it has seen the screen since", async () => {
    const { hands, owner, look } = await desk();
    const before = Date.now() - 500;
    await owner("move", { dx: 5 });
    expect(await hands.run(text("Dear Sam"), VIEW, before)).toEqual(DONE);
    expect(await hands.run(move, VIEW, before)).toEqual(DONE);
    expect(await hands.run(hold("shift"), VIEW, before)).toEqual(DONE);
    await look();
    expect(await hands.run(click, VIEW, before)).toEqual(STALE);
    // What it held for that click goes with it.
    expect((await look()).got).toEqual(["skydive key 56 0"]);
    expect(await hands.run(click, VIEW, fresh())).toEqual(DONE);
  });

  test("a key or a click of theirs cuts Skydive short, holding nothing, until it has seen the screen since", async () => {
    const { hands, owner, look } = await desk();
    await owner("key", { code: 36, after: 2 });
    const typed = text("Dear Sam, see you on Monday at ten.");
    expect(await hands.run(typed, VIEW, fresh())).toEqual(INTERRUPTED);
    expect((await look()).got).toEqual([
      "skydive Dear Sam, see you on 0",
      "skydive Dear Sam, see you on up 0",
      "owner key 36 0",
    ]);

    await hands.run(hold("shift"), VIEW, fresh());
    await hands.run(drag, VIEW, fresh());
    await look();
    const before = Date.now() - 500;
    await owner("down");
    await owner("up");
    // What Skydive drags stays where Skydive had it.
    expect((await look()).got).toEqual(["skydive up 640,400 20000", "skydive key 56 0"]);
    await owner("down");
    // While they hold the button, no picture is new enough.
    expect(await hands.run(move, VIEW, fresh())).toEqual(STALE);
    expect(hands.held).toEqual([]);
    await owner("up");
    expect(await hands.run({ kind: "press", key: "s" }, VIEW, before)).toEqual(STALE);
    expect(await hands.run(move, VIEW, fresh())).toEqual(DONE);
  });

  test("a click of theirs just as Skydive clicks holds it off only until it has seen the screen since, though their letting go is no event", async () => {
    const { hands, owner, look } = await desk();
    await owner("down", { after: 1 });
    expect(await hands.run(click, VIEW, fresh())).toEqual(INTERRUPTED);
    await owner("up");
    expect((await look()).got).toEqual([
      "skydive move 640,400",
      "owner down 100,100",
      "skydive down 640,400",
      "skydive up 640,400",
    ]);
    expect(await hands.run(click, VIEW, fresh())).toEqual(DONE);
  });

  test("what they made it let go of between two of its steps, the next one says", async () => {
    const { hands, owner } = await desk();
    for (const held of [drag, hold("shift")]) {
      await hands.run(held, VIEW, fresh());
      await owner("key", { code: 124 });
      await owner("key", { code: 124 });
      expect(await hands.run(move, VIEW, fresh())).toEqual(STALE);
      expect(hands.held).toEqual([]);
      expect(await hands.run(move, VIEW, fresh())).toEqual(DONE);
    }
    // One cut short said so itself, and what Skydive let go of since is nothing to say.
    await owner("move", { dx: 1, after: 1 });
    expect(await hands.run(click, VIEW, fresh())).toEqual(INTERRUPTED);
    expect(await hands.run(drag, VIEW, fresh())).toEqual(DONE);
    await owner("key", { code: 124 });
    expect(await hands.run({ kind: "release" }, VIEW, fresh())).toEqual(DONE);
    expect(await hands.run(click, VIEW, fresh())).toEqual(DONE);
  });

  test("their clicks on Stop reach no app and stop Skydive, as Esc twice does", async () => {
    const { hands, owner, look, stops } = await desk();
    hands.stopButton({ x: 90, y: 90, width: 24, height: 24 });
    await hands.run(move, VIEW, fresh());
    await look();
    await owner("down");
    await owner("up");
    expect(stops()).toBe(1);
    // The second of a double click comes as the request is over.
    await hands.release();
    await owner("down");
    await owner("up");
    expect(stops()).toBe(2);
    expect((await look()).got).toEqual([]);
    // Once a request has ended by itself, what shows there is theirs to click.
    await hands.begin();
    hands.stopButton({ x: 90, y: 90, width: 24, height: 24 });
    await hands.release();
    await owner("down");
    await owner("up");
    expect((await look()).got).toEqual(["owner down 100,100", "owner up 100,100"]);
    await owner("key", { code: 53 });
    expect(stops()).toBe(2);
    await owner("key", { code: 53 });
    expect(stops()).toBe(3);
  });

  test("their click on Stop stops Skydive while it drags, though only their letting go is an event", async () => {
    const { hands, owner, look, stops } = await desk();
    hands.stopButton({ x: 90, y: 90, width: 24, height: 24 });
    await hands.run(drag, VIEW, fresh());
    await look();
    await owner("down");
    await owner("up");
    expect(await look()).toMatchObject({ pointer: [100, 100], got: ["skydive up 640,400"] });
    expect(stops()).toBe(1);
  });

  test("another program's events, fingers resting on the trackpad and ⌃⌥Space hold nothing off", async () => {
    const { hands, owner, look } = await desk();
    const before = Date.now() - 500;
    await hands.run(move, VIEW, before);
    await owner("move", { dx: 5, pid: 77 });
    expect(await look()).toMatchObject({ hidden: true, arrow: [100, 100] });
    await owner("scroll", { dy: 0 });
    await owner("key", { code: 49, flags: 0xc0000 });
    expect(await hands.run(click, VIEW, before)).toEqual(DONE);
  });

  test("the server going gives the pointer back and lets go of everything", async () => {
    const { hands, last } = await desk();
    await hands.run(hold("shift"), VIEW, fresh());
    await hands.run(drag, VIEW, fresh());
    hands.close();
    await lastLook(last);
    expect(JSON.parse(readFileSync(last, "utf8"))).toMatchObject({
      pointer: [100, 100],
      hidden: false,
      arrow: null,
      got: [
        "skydive key 56 20000",
        "skydive move 640,400 20000",
        "skydive down 640,400 20000",
        "skydive up 640,400 20000",
        "skydive key 56 0",
      ],
    });
  });

  test("nothing goes out where macOS refuses it the owner's events", async () => {
    const { hands, look } = await desk("no-tap");
    expect(await hands.run(click, VIEW, fresh())).toEqual({ ok: false, code: "failed" });
    expect((await look()).got).toEqual([]);
  });

  test("its dying fails only what it was asked, and the next one asked starts another", async () => {
    const { look } = await desk();
    const { pid } = await look();
    process.kill(pid as number, "SIGKILL");
    // Long enough for it to be gone, with this process not yet told.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    await expect(look()).rejects.toThrow(/exited/);
    expect((await look()).pid).not.toBe(pid);
  });
});
