// Her follow-ups apart from the chats: the scheduler, on the test's clock and timers; the file it
// keeps them in; her two tools; the block that lists hers; and the nudge her turn answers.
import "../../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activePersona, dataHome, withPersona } from "@eidolon/config";
import type { LlmTool } from "@eidolon/engine";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  CANCEL_FOLLOW_UP,
  FOLLOW_UP_LATE_AFTER_MS,
  FOLLOW_UPS_BLOCK_PREFIX,
  followUpNudge,
  followUpsBlock,
  followUpsProvider,
  followUpTools,
  parseWallTime,
  SCHEDULE_FOLLOW_UP,
  wallTime,
} from "../../src/local/chats/follow-up-tools.ts";
import {
  FOLLOW_UP_CHECK_MS,
  FOLLOW_UP_ID,
  type FollowUp,
  FollowUps,
  type FollowUpTimer,
  type PlanRefusal,
} from "../../src/local/chats/follow-ups.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";

const PERSONA = activePersona().id;
const CHAT = "0190f5c8-0000-7000-8000-00000000c001";
const OTHER_CHAT = "0190f5c8-0000-7000-8000-00000000c002";
const SHANGHAI = "Asia/Shanghai";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 2026-11-29 14:00 in Shanghai, a Sunday. */
const START = Date.UTC(2026, 10, 29, 6, 0);
const TOOL_CONTEXT = { getMessages: () => [], setMessages: () => {}, setHiddenTools: () => {} };
const EFFECTS = { switchVoice: async () => {}, sendServerMessage: async () => {} };

const root = () => join(dataHome(), "chats");
const file = () => join(root(), "follow-ups.json");

/** The test's clock, and the scheduler's timers, which only `advance` runs. */
class Time {
  now = START;
  readonly #timers = new Set<{ readonly at: number; readonly fire: () => void }>();

  readonly timer: FollowUpTimer = (fire, ms) => {
    const entry = { at: this.now + ms, fire };
    this.#timers.add(entry);
    return () => this.#timers.delete(entry);
  };

  /** How long each timer set waits from now. */
  get waits(): number[] {
    return [...this.#timers].map((entry) => entry.at - this.now);
  }

  /** Moves the clock `ms` on, running each timer as it comes due, and what each starts. */
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      const [next] = [...this.#timers]
        .filter((entry) => entry.at <= until)
        .sort((a, b) => a.at - b.at);
      if (next === undefined) break;
      this.#timers.delete(next);
      this.now = Math.max(this.now, next.at);
      next.fire();
      await settled();
    }
    this.now = until;
    await settled();
  }
}

let time: Time;
let logs: CapturedLogs;
let made: FollowUps[];
/** What each claim made as one came due took, by the order they came. */
let fired: FollowUp[][];
/** Each runner's work on one that came due. */
let firing: Set<Promise<unknown>>;

/** Resolves once every one handed over so far is done with. */
async function settled(): Promise<void> {
  await delay(1);
  await Promise.allSettled([...firing]);
}

beforeEach(() => {
  time = new Time();
  logs = captureLogs();
  made = [];
  fired = [];
  firing = new Set();
});

afterEach(async () => {
  for (const followUps of made) {
    followUps.stop();
    await followUps.flush();
  }
  logs.restore();
  rmSync(root(), { recursive: true, force: true });
});

function make(enabled: () => boolean = () => true): FollowUps {
  const followUps = new FollowUps({
    root: root(),
    now: () => time.now,
    timer: time.timer,
    enabled,
  });
  made.push(followUps);
  return followUps;
}

/**
 * `followUps` started, each that comes due claimed as the runner would, with `participants` there,
 * or else what `fire` does.
 */
async function started(
  followUps: FollowUps,
  participants: readonly string[] = [PERSONA, "beta"],
  fire = async (due: FollowUp) => {
    fired.push(await followUps.claim(due, participants));
  },
): Promise<FollowUps> {
  await followUps.start((due) => {
    const work = fire(due);
    firing.add(work);
    return work;
  });
  await settled();
  return followUps;
}

const plan = (
  followUps: FollowUps,
  at: number,
  note = "问问考试",
  chat = CHAT,
  persona = PERSONA,
): Promise<FollowUp | PlanRefusal> => followUps.schedule({ chat, persona, at, note });

/** `plan`, which must be planned. */
async function planned(...args: Parameters<typeof plan>): Promise<FollowUp> {
  const made = await plan(...args);
  if (!("id" in made)) throw new Error(`refused: ${made.refused}`);
  return made;
}

const notes = async (followUps: FollowUps, chat = CHAT) =>
  (await followUps.pending(chat)).map((each) => each.note);

/** What follow-ups.json holds: each one's id or note, and its status. */
function stored(by: "id" | "note" = "note"): [string, string][] {
  const { followUps } = JSON.parse(readFileSync(file(), "utf8")) as { followUps: FollowUp[] };
  return followUps.map((each) => [each[by], each.status]);
}

function record(id: string, at: number, note: string, status = "pending") {
  return { id, chat: CHAT, persona: PERSONA, at, note, createdAt: at - DAY, status };
}

describe("the scheduler", () => {
  test("plans one 5 minutes to 30 days ahead, and no more than 3 of hers a chat holds", async () => {
    const followUps = make();
    expect(await plan(followUps, START + 4 * MINUTE)).toEqual({ refused: "soon" });
    expect(await plan(followUps, START + 30 * DAY + MINUTE)).toEqual({ refused: "far" });
    const first = await planned(followUps, START + 5 * MINUTE);
    expect(first).toEqual({
      id: expect.stringMatching(FOLLOW_UP_ID),
      chat: CHAT,
      persona: PERSONA,
      at: START + 5 * MINUTE,
      note: "问问考试",
      createdAt: START,
      status: "pending",
    });
    await planned(followUps, START + 30 * DAY);
    // Two in one round, with room for one: one finds none.
    const both = await Promise.all([
      plan(followUps, START + 2 * HOUR),
      plan(followUps, START + 3 * HOUR),
    ]);
    expect(both.map((each) => ("id" in each ? "planned" : each.refused))).toEqual([
      "planned",
      "full",
    ]);
    const full = both[1] as Extract<PlanRefusal, { refused: "full" }>;
    expect(full.pending.map((each) => each.at)).toEqual([
      START + 5 * MINUTE,
      START + 2 * HOUR,
      START + 30 * DAY,
    ]);
    // Another persona's, and hers in another chat, are counted apart.
    await planned(followUps, START + DAY, "beta's", CHAT, "beta");
    await planned(followUps, START + DAY, "elsewhere", OTHER_CHAT);
    expect((await followUps.pending(CHAT)).map((each) => each.persona)).toEqual([
      PERSONA,
      PERSONA,
      "beta",
      PERSONA,
    ]);
  });

  test("hands each one over once it is due, looking at the clock a minute apart at most", async () => {
    const followUps = await started(make());
    expect(time.waits).toEqual([]);
    const due = await planned(followUps, START + 2 * HOUR);
    expect(time.waits).toEqual([FOLLOW_UP_CHECK_MS]);
    await time.advance(2 * HOUR - MINUTE);
    expect(fired).toEqual([]);
    expect(time.waits).toEqual([MINUTE]);
    await time.advance(MINUTE);
    expect(fired).toEqual([[{ ...due, status: "fired", endedAt: START + 2 * HOUR }]]);
    expect(time.waits).toEqual([]);
    await time.advance(DAY);
    expect(fired).toHaveLength(1);
  });

  test("takes every one of hers due in the chat in one claim, soonest first, and not another's", async () => {
    const followUps = make();
    const first = await planned(followUps, START + 10 * MINUTE, "a");
    const second = await planned(followUps, START + 20 * MINUTE, "b");
    await planned(followUps, START + 2 * HOUR, "c");
    await planned(followUps, START + 10 * MINUTE, "beta's", CHAT, "beta");
    time.now = START + 30 * MINUTE;
    const claimed = await followUps.claim(second, [PERSONA, "beta"]);
    expect(claimed.map((each) => [each.note, each.status])).toEqual([
      ["a", "fired"],
      ["b", "fired"],
    ]);
    expect(await followUps.claim(first, [PERSONA, "beta"])).toEqual([]);
    expect(await notes(followUps)).toEqual(["beta's", "c"]);
  });

  test("a claim takes none once she has left the chat, forgetting hers there, nor while they're off", async () => {
    let on = true;
    const followUps = make(() => on);
    const hers = await planned(followUps, START + 10 * MINUTE, "hers");
    await planned(followUps, START + DAY, "later");
    const theirs = await planned(followUps, START + 10 * MINUTE, "beta's", CHAT, "beta");
    time.now += HOUR;
    expect(await followUps.claim(hers, ["beta"])).toEqual([]);
    expect(await notes(followUps)).toEqual(["beta's"]);
    on = false;
    expect(await followUps.claim(theirs, ["beta"])).toEqual([]);
    expect(await notes(followUps)).toEqual([]);
    await followUps.flush();
    expect(stored()).toEqual([["beta's", "missed"]]);
  });

  test("on start, hands over the ones due while it was closed, within 12 hours, and marks older ones missed", async () => {
    mkdirSync(root(), { recursive: true });
    writeFileSync(
      file(),
      JSON.stringify({
        v: 1,
        followUps: [
          record("00000001", START - 13 * HOUR, "too late"),
          record("00000002", START - 11 * HOUR, "late"),
          record("00000003", START + HOUR, "ahead"),
          record("00000004", START - 2 * HOUR, "told", "fired"),
        ],
      }),
    );
    const followUps = await started(make());
    expect(fired.map((claim) => claim.map((each) => each.note))).toEqual([["late"]]);
    await followUps.flush();
    expect(stored()).toEqual([
      ["too late", "missed"],
      ["late", "fired"],
      ["ahead", "pending"],
      ["told", "fired"],
    ]);
    expect(logs.lines()).toContain(`INFO Chat ${CHAT}: ${PERSONA}'s follow-up 00000001 was missed`);
  });

  test("while they're off, one that comes due is missed; one still ahead goes once they're on", async () => {
    let on = true;
    const followUps = await started(make(() => on));
    await planned(followUps, START + HOUR, "soon");
    await planned(followUps, START + 3 * HOUR, "later");
    on = false;
    await time.advance(2 * HOUR);
    on = true;
    await time.advance(2 * HOUR);
    expect(fired.flat().map((each) => each.note)).toEqual(["later"]);
    await followUps.flush();
    expect(stored()).toEqual([
      ["soon", "missed"],
      ["later", "fired"],
    ]);
  });

  test("a cancelled one never comes due; a cancel of it again, another's or one gone says so", async () => {
    const followUps = await started(make());
    const hers = await planned(followUps, START + HOUR);
    expect(await followUps.cancel(CHAT, hers.id, "beta")).toBeNull();
    expect(await followUps.cancel(OTHER_CHAT, hers.id)).toBeNull();
    expect(await followUps.cancel(CHAT, hers.id, PERSONA)).toEqual({
      followUp: { ...hers, status: "cancelled", endedAt: START },
      cancelled: true,
    });
    expect(time.waits).toEqual([]);
    await time.advance(2 * HOUR);
    expect(fired).toEqual([]);
    expect(await followUps.cancel(CHAT, hers.id)).toMatchObject({ cancelled: false });
  });

  test("forgets a deleted chat's, and those of a persona who left a chat", async () => {
    const followUps = make();
    await planned(followUps, START + HOUR, "hers");
    await planned(followUps, START + HOUR, "beta's", CHAT, "beta");
    await planned(followUps, START + HOUR, "elsewhere", OTHER_CHAT);
    await followUps.dropPersonas(CHAT, ["beta"]);
    expect(await notes(followUps)).toEqual(["hers"]);
    await followUps.dropChat(CHAT);
    expect(await notes(followUps)).toEqual([]);
    expect(await notes(followUps, OTHER_CHAT)).toEqual(["elsewhere"]);
    await followUps.flush();
    expect(stored()).toEqual([["elsewhere", "pending"]]);
  });

  test("once stopped, a claim takes none, and one taken as it stopped can be put back", async () => {
    const followUps = make();
    const first = await planned(followUps, START + 10 * MINUTE, "第一件");
    await planned(followUps, START + 20 * MINUTE, "第二件");
    const third = await planned(followUps, START + 40 * MINUTE, "第三件");
    time.now = START + 30 * MINUTE;
    const taken = await followUps.claim(first, [PERSONA]);
    expect(taken.map((each) => each.note)).toEqual(["第一件", "第二件"]);
    followUps.stop();
    time.now = START + 50 * MINUTE;
    expect(await followUps.claim(third, [PERSONA])).toEqual([]);
    await followUps.release(taken);
    await followUps.flush();
    expect(stored()).toEqual([
      ["第一件", "pending"],
      ["第二件", "pending"],
      ["第三件", "pending"],
    ]);
  });

  test("a runner that fails one has it missed, and the rest go on", async () => {
    const followUps = make();
    await started(followUps, [PERSONA], async (due) => {
      if (due.note === "breaks") throw new Error("the chat's log can't be read");
      fired.push(await followUps.claim(due, [PERSONA]));
    });
    await planned(followUps, START + HOUR, "breaks");
    await planned(followUps, START + 2 * HOUR, "fine", OTHER_CHAT);
    await time.advance(3 * HOUR);
    expect(fired.flat().map((each) => each.note)).toEqual(["fine"]);
    await followUps.flush();
    expect(stored()).toEqual([
      ["breaks", "missed"],
      ["fine", "fired"],
    ]);
  });
});

describe("follow-ups.json", () => {
  test("a write that fails undoes a cancel or a plan and says so, but a claim still fires", async () => {
    const followUps = make();
    const hers = await planned(followUps, START + HOUR);
    await followUps.flush();
    // The folder taken by a file: neither mkdir nor the write can make follow-ups.json there.
    rmSync(root(), { recursive: true, force: true });
    writeFileSync(root(), "");
    await expect(followUps.cancel(CHAT, hers.id)).rejects.toThrow("still planned");
    expect(await followUps.pending(CHAT)).toEqual([hers]);
    // Two at once: the second waits for the first to be undone, and isn't told it ended.
    const both = await Promise.allSettled([
      followUps.cancel(CHAT, hers.id),
      followUps.cancel(CHAT, hers.id),
    ]);
    expect(both.map((each) => each.status)).toEqual(["rejected", "rejected"]);
    await expect(plan(followUps, START + 2 * HOUR, "另一件")).rejects.toThrow(
      "nothing was planned",
    );
    expect(await notes(followUps)).toEqual(["问问考试"]);
    time.now = START + HOUR;
    expect(await followUps.claim(hers, [PERSONA])).toEqual([
      { ...hers, status: "fired", endedAt: START + HOUR },
    ]);
    // The disk back, the next flush writes what the failed ones left.
    rmSync(root());
    await followUps.flush();
    expect(stored("id")).toEqual([[hers.id, "fired"]]);
  });

  test("is replaced whole, 0600 in a 0700 folder, and read back by the next start", async () => {
    const followUps = make();
    const hers = await planned(followUps, START + HOUR);
    await followUps.flush();
    expect(statSync(root()).mode & 0o777).toBe(0o700);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(root())).toEqual(["follow-ups.json"]);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ v: 1, followUps: [hers] });
    expect(await make().pending(CHAT)).toEqual([hers]);
  });

  test("keeps an ended one a week, so a cancel of it can say how it ended", async () => {
    const followUps = make();
    const hers = await planned(followUps, START + HOUR, "cancelled");
    await followUps.cancel(CHAT, hers.id);
    time.now += 6 * DAY;
    await planned(followUps, time.now + HOUR, "next");
    await followUps.flush();
    expect(stored()).toEqual([
      ["cancelled", "cancelled"],
      ["next", "pending"],
    ]);
    time.now += 2 * DAY;
    await planned(followUps, time.now + HOUR, "after");
    await followUps.flush();
    expect(stored()).toEqual([
      ["next", "pending"],
      ["after", "pending"],
    ]);
  });

  test("one it can't read is left as it is, and those planned live in memory", async () => {
    mkdirSync(root(), { recursive: true });
    writeFileSync(file(), "{ not json");
    const followUps = make();
    expect(await planned(followUps, START + HOUR)).toHaveProperty("id");
    await followUps.flush();
    expect(readFileSync(file(), "utf8")).toBe("{ not json");
    expect(await notes(followUps)).toEqual(["问问考试"]);
    expect(logs.lines().join("\n")).toContain(`Follow-ups aren't kept: ${file()} can't be read`);
  });

  test("a follow-up in it that isn't one is left out, with a warning", async () => {
    mkdirSync(root(), { recursive: true });
    writeFileSync(
      file(),
      JSON.stringify({
        v: 1,
        followUps: [
          record("00000001", START + HOUR, "kept"),
          { ...record("00000002", START + HOUR, "no such status"), status: "snoozed" },
          { ...record("NOT-AN-ID", START + HOUR, "bad id") },
          { ...record("00000003", START + HOUR, "bad chat"), chat: "../../etc" },
        ],
      }),
    );
    expect(await notes(make())).toEqual(["kept"]);
    expect(logs.lines()).toContain(`WARNING ${file()}: 3 follow-ups left out, unread`);
  });
});

const run = (tool: LlmTool, args: Record<string, unknown>, persona = PERSONA) =>
  withPersona(persona, () =>
    tool.run(
      { arguments: args, context: TOOL_CONTEXT, signal: new AbortController().signal },
      EFFECTS,
    ),
  );

describe("her tools", () => {
  test("are schedule_follow_up and cancel_follow_up, described in her words, and run on past an interruption", () => {
    const tools = followUpTools(make(), CHAT);
    expect(tools.map((tool) => tool.schema.name)).toEqual([SCHEDULE_FOLLOW_UP, CANCEL_FOLLOW_UP]);
    expect(tools.map((tool) => [tool.schema.required, tool.cancelOnInterruption])).toEqual([
      [["when", "note"], false],
      [["id"], false],
    ]);
    const [schedule] = tools;
    expect(schedule?.schema.description).toContain("对方说到之后要发生、值得到时候关心一下的事");
    expect(schedule?.schema.description).toContain("平常闲聊、没说到以后的事就别用");
    expect(schedule?.schema.description).toContain("最多同时约 3 件");
  });

  test("schedule_follow_up plans hers at her clock's time, and answers its id, when and status", async () => {
    const followUps = make();
    const [schedule] = followUpTools(followUps, CHAT) as [LlmTool, LlmTool];
    const note = "  对方 11 月 30 日上午考高数，\n问问考得怎么样  ";
    expect(await run(schedule, { when: "2026-11-30 09:30", note })).toEqual({
      id: expect.stringMatching(FOLLOW_UP_ID),
      when: "2026-11-30 09:30",
      status: "scheduled",
    });
    expect(await run(schedule, { when: "2026-12-01T20:00:00", note: "问问旅行" }, "beta")).toEqual(
      expect.objectContaining({ when: "2026-12-01 20:00", status: "scheduled" }),
    );
    expect(
      (await followUps.pending(CHAT)).map(({ persona, at, note }) => [persona, at, note]),
    ).toEqual([
      [PERSONA, Date.UTC(2026, 10, 30, 1, 30), "对方 11 月 30 日上午考高数， 问问考得怎么样"],
      ["beta", Date.UTC(2026, 11, 1, 12, 0), "问问旅行"],
    ]);
  });

  test("schedule_follow_up refuses what she can fix, in words she can act on", async () => {
    const [schedule] = followUpTools(make(), CHAT) as [LlmTool, LlmTool];
    const error = async (args: Record<string, unknown>) =>
      ((await run(schedule, args)) as { error?: string }).error;
    const there = "in your time zone (Asia/Shanghai), where it is 2026-11-29 14:00 now";
    const unread = `\`when\` is a local date and time as YYYY-MM-DD HH:MM, ${there}.`;
    expect(await error({ when: "明天上午", note: "x" })).toBe(unread);
    expect(await error({ when: "2026-02-30 09:00", note: "x" })).toBe(unread);
    expect(await error({ when: 1764460800000, note: "x" })).toBe(unread);
    expect(await error({ when: "2026-11-30 09:30" })).toBe(
      "`note` says what you mean to bring up, as text.",
    );
    expect(await error({ when: "2026-11-30 09:30", note: " \n " })).toBe(
      "`note` says what you mean to bring up, as text.",
    );
    expect(await error({ when: "2026-11-30 09:30", note: "长".repeat(201) })).toBe(
      "The note is 201 characters: keep it to 200.",
    );
    expect(await error({ when: "2026-11-29 14:04", note: "x" })).toBe(
      `2026-11-29 14:04 is less than 5 minutes ahead, ${there}: plan it later.`,
    );
    expect(await error({ when: "2026-12-29 14:01", note: "x" })).toBe(
      `2026-12-29 14:01 is more than 30 days ahead, ${there}: plan it sooner.`,
    );
    const ids: string[] = [];
    for (const when of ["2026-11-30 09:00", "2026-11-30 10:00", "2026-11-30 11:00"]) {
      ids.push(((await run(schedule, { when, note: "x" })) as { id: string }).id);
    }
    expect(await error({ when: "2026-11-30 12:00", note: "x" })).toBe(
      `You already have 3 follow-ups planned in this chat (${ids.join(", ")}), the most there ` +
        "can be: cancel one with cancel_follow_up before planning another.",
    );
  });

  test("cancel_follow_up cancels hers by its id, and says when there is none to cancel", async () => {
    const followUps = make();
    const [, cancel] = followUpTools(followUps, CHAT) as [LlmTool, LlmTool];
    const hers = await planned(followUps, START + HOUR);
    const theirs = await planned(followUps, START + HOUR, "beta's", CHAT, "beta");
    expect(await run(cancel, { id: theirs.id })).toEqual({
      error: `You have no follow-up ${theirs.id} planned in this chat.`,
    });
    expect(await run(cancel, { id: ` ${hers.id.toUpperCase()} ` })).toEqual({
      id: hers.id,
      status: "cancelled",
    });
    expect(await run(cancel, { id: hers.id })).toEqual({
      error: `Follow-up ${hers.id} was already cancelled: there is nothing to cancel.`,
    });
    expect(await run(cancel, {})).toEqual({
      error: "`id` names a follow-up of yours in this chat, as text.",
    });
    expect(await notes(followUps)).toEqual(["beta's"]);
  });
});

describe("her time", () => {
  test("a wall time reads on her clock, near a change of the clocks too", () => {
    expect(parseWallTime("2026-11-30 09:30", SHANGHAI)).toBe(Date.UTC(2026, 10, 30, 1, 30));
    expect(parseWallTime(" 2026-11-30T9:30:59 ", SHANGHAI)).toBe(Date.UTC(2026, 10, 30, 1, 30));
    const york = "America/New_York";
    expect(parseWallTime("2026-07-01 09:00", york)).toBe(Date.UTC(2026, 6, 1, 13, 0));
    expect(parseWallTime("2026-12-01 09:00", york)).toBe(Date.UTC(2026, 11, 1, 14, 0));
    // 02:30 never comes that day: the clocks jump from 02:00 to 03:00.
    expect([Date.UTC(2026, 2, 8, 6, 30), Date.UTC(2026, 2, 8, 7, 30)]).toContain(
      parseWallTime("2026-03-08 02:30", york),
    );
    for (const text of [
      "2026-13-01 09:00",
      "2026-02-29 09:00",
      "2026-11-30 24:00",
      "2026-11-30",
      "2026-11-30 09:30+08:00",
      "明天 9 点",
    ]) {
      expect([text, parseWallTime(text, SHANGHAI)]).toEqual([text, null]);
    }
    expect(wallTime(Date.UTC(2026, 10, 30, 1, 30), SHANGHAI)).toBe("2026-11-30 09:30");
    expect(wallTime(Date.UTC(2026, 10, 30, 1, 30), york)).toBe("2026-11-29 20:30");
  });
});

describe("the block", () => {
  const pending = [
    {
      id: "a1b2c3d4",
      at: Date.UTC(2026, 10, 30, 1, 30),
      note: "对方 11 月 30 日上午考高数，问问考得怎么样",
    },
    { id: "0f0f0f0f", at: Date.UTC(2026, 11, 5, 12, 0), note: "问问旅行准备得怎么样" },
  ];

  test("lists hers soonest first, naming cancel_follow_up only on a turn offered it", () => {
    const lines = [
      FOLLOW_UPS_BLOCK_PREFIX,
      "你在这个聊天里约好了到时候自己先来找对方（以这里为准，比前面聊天记录里的新）：",
      "a1b2c3d4：2026-11-30 周一 09:30，对方 11 月 30 日上午考高数，问问考得怎么样",
      "0f0f0f0f：2026-12-05 周六 20:00，问问旅行准备得怎么样",
    ];
    expect(followUpsBlock(pending, { tools: true, timeZone: SHANGHAI })).toBe(
      [
        ...lines,
        "时间到了你会自己先开口。同一件事别再约第二次；" +
          "对方说不用了，或者这件事已经聊过了，就用 cancel_follow_up 取消。",
      ].join("\n"),
    );
    expect(followUpsBlock(pending, { tools: false, timeZone: SHANGHAI })).toBe(
      [...lines, "时间到了你会自己先开口。"].join("\n"),
    );
    expect(followUpsBlock([], { tools: true, timeZone: SHANGHAI })).toBe("");
  });

  test("goes just before the owner's line, replacing the last one, and out once none is left or they're off", async () => {
    let on = true;
    const followUps = make(() => on);
    let messages: unknown[] = [
      { role: "developer", content: `${FOLLOW_UPS_BLOCK_PREFIX}\nstale` },
      { role: "user", content: "明天考试" },
      { role: "assistant", content: "加油" },
      { role: "user", content: "谢谢" },
    ];
    const context = {
      getMessages: () => [...messages],
      setMessages: (next: unknown[]) => {
        messages = next;
      },
      setHiddenTools: () => {},
    };
    const provide = () =>
      withPersona(PERSONA, () =>
        followUpsProvider(followUps, CHAT, { tools: true }).provider.onContext({
          context,
          metadata: {},
          signal: new AbortController().signal,
          spawn: () => {},
        }),
      );
    const hers = await planned(followUps, START + DAY);
    await planned(followUps, START + DAY, "beta's", CHAT, "beta");
    await provide();
    const block = followUpsBlock([hers], { tools: true, timeZone: SHANGHAI });
    expect(messages).toEqual([
      { role: "user", content: "明天考试" },
      { role: "assistant", content: "加油" },
      { role: "developer", content: block },
      { role: "user", content: "谢谢" },
    ]);
    on = false;
    await provide();
    expect(messages.map((message) => (message as { role: string }).role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    on = true;
    await followUps.cancel(CHAT, hers.id);
    await provide();
    expect(messages).toHaveLength(3);
  });
});

describe("the nudge", () => {
  const due = (at: number, note: string) => ({ at, note });

  test("tells her it's time with her own note, and how late it is when it is", () => {
    const tail = "像平时聊天一样自然地开口，不要说这是提醒或者定时的。";
    expect(followUpNudge([due(START, "问问考试。")], START + 14 * MINUTE, SHANGHAI)).toBe(
      `你之前约好这个时候来找对方：问问考试。${tail}`,
    );
    expect(followUpNudge([due(START, "问问考试")], START + FOLLOW_UP_LATE_AFTER_MS, SHANGHAI)).toBe(
      `你之前约好在 2026-11-29 14:00 来找对方：问问考试。现在已经过了约好的时间，比原来晚了一些。${tail}`,
    );
    expect(
      followUpNudge(
        [due(START, "问问考试！"), due(START + MINUTE, "提醒带伞")],
        START + 2 * MINUTE,
        SHANGHAI,
      ),
    ).toBe(`你之前约好这个时候来找对方，要聊这几件：问问考试；提醒带伞。${tail}`);
  });
});
