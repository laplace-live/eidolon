import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LogRecord, PROJECT_ROOT } from "@eidolon/config";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  buildGreetingKickoff,
  buildPersonaPrefix,
  buildSystemInstruction,
  FALLBACK_PERSONA,
  GREETING_KICKOFF,
  getRecentStreamDates,
  humanizeDaysAgo,
  loadPersona,
  REALTIME_DELIVERY_LINE,
  STREAM_DATES_TTL_SEC,
  type Viewer,
} from "../src/index.ts";
import { captureLogs, deferred, resetEnv, setEnv } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "eidolon-persona-"));
  dirs.push(dir);
  return dir;
}

const TEMPLATE_PROMPT = readFileSync(
  join(PROJECT_ROOT, "personas", "milky-green", "prompt.md"),
  "utf8",
).trim();

interface PrefixCase {
  name: string;
  now: string;
  timeZone: string;
  viewer: Viewer;
  recent: string[];
  voiceHint: string;
  selfieHint: string;
  output: string;
}

// buildPersonaPrefix at a fixed clock (the zone's wall time in `now`), fixed stream dates and
// placeholder tool hints; and humanizeDaysAgo per day count.
const goldens = JSON.parse(
  readFileSync(new URL("./fixtures/goldens.json", import.meta.url), "utf8"),
) as { personaPrefix: PrefixCase[]; humanize: Record<string, string> };

let logs: { records: LogRecord[]; restore: () => void };
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
  resetEnv();
});

/** The instant whose wall clock in `timeZone` reads `local` (no DST in these zones). */
function instant(local: string, timeZone: string): Date {
  const offsetHours = timeZone === "Asia/Shanghai" ? 8 : 0;
  return new Date(Date.parse(`${local}Z`) - offsetHours * 3_600_000);
}

const ANONYMOUS: Viewer = { isLoggedIn: false, uname: null, mid: null };

describe("buildPersonaPrefix", () => {
  for (const c of goldens.personaPrefix) {
    test(`matches bot.py: ${c.name}`, () => {
      expect(
        buildPersonaPrefix({
          viewer: c.viewer,
          timeZone: c.timeZone,
          now: instant(c.now, c.timeZone),
          recentStreamDates: c.recent,
          voiceHint: c.voiceHint,
          selfieHint: c.selfieHint,
        }),
      ).toBe(c.output);
    });
  }

  test("a group chat names the others alone after the viewer line; a chat of one stays as it was", () => {
    const input = {
      viewer: { isLoggedIn: true, uname: "小明", mid: 0 },
      timeZone: "Asia/Shanghai",
      now: new Date("2026-09-08T23:05:00Z"),
      recentStreamDates: ["2026-09-08"],
      selfieHint: "SELFIE",
    };
    const single =
      "现在是 2026年9月9日 周三 07:05。如果用户问到时间或日期，根据这里的事实回答；不要主动念时间，除非话题相关。\n" +
      "今天来花店的奶糖花叫「小明」。聊天里可以自然地叫她/他的名字，但不要每句都重复，也不要主动念UID。\n" +
      "你最近几次直播：9月8日（昨天）。如果用户问最近 / 上次 / 上一次 / 好久没播 / 这周播了吗 之类的，根据这里的日期自然回答；不要凭空编日期。\n" +
      "SELFIE\n\n";
    expect(buildPersonaPrefix(input)).toBe(single);
    expect(buildPersonaPrefix({ ...input, participants: [] })).toBe(single);
    expect(
      buildPersonaPrefix({
        ...input,
        participants: ["露比", "Ken"],
      }),
    ).toBe(
      single.replace(
        "UID。\n",
        "UID。\n这是群聊，群里还有：露比、Ken；只用你自己的身份说话，不要替别人说话。\n",
      ),
    );
  });

  test("the assistant's hint follows the selfie's, ahead of the realtime line, and is left out when empty", () => {
    const input = {
      viewer: ANONYMOUS,
      timeZone: "UTC",
      now: new Date("2026-09-08T23:05:00Z"),
      recentStreamDates: [],
      voiceHint: "VOICE",
      selfieHint: "SELFIE",
    };
    const clock =
      "现在是 2026年9月8日 周二 23:05。如果用户问到时间或日期，根据这里的事实回答；不要主动念时间，除非话题相关。\n";
    expect(buildPersonaPrefix({ ...input, assistantHint: "ASSISTANT", realtime: true })).toBe(
      `${clock}VOICE\nSELFIE\nASSISTANT\n${REALTIME_DELIVERY_LINE}\n\n`,
    );
    expect(buildPersonaPrefix({ ...input, assistantHint: "" })).toBe(`${clock}VOICE\nSELFIE\n\n`);
  });
});

describe("humanizeDaysAgo", () => {
  test("matches bot.py across every boundary", () => {
    for (const [days, phrase] of Object.entries(goldens.humanize)) {
      expect(humanizeDaysAgo(Number(days))).toBe(phrase);
    }
  });
});

describe("loadPersona", () => {
  const dir = tempDir();

  function warningsOf(): string[] {
    return logs.records.filter((r) => r.level === "WARNING").map((r) => r.message);
  }

  test("a missing file falls back with a warning", async () => {
    expect(await loadPersona({ root: dir, file: "missing.md" })).toBe(FALLBACK_PERSONA);
    expect(warningsOf()).toEqual([
      `Persona file ${join(dir, "missing.md")} not found; using fallback prompt`,
    ]);
  });

  test("a whitespace-only file falls back too", async () => {
    writeFileSync(join(dir, "blank.md"), " \n\t\n");
    expect(await loadPersona({ root: dir, file: "blank.md" })).toBe(FALLBACK_PERSONA);
    expect(warningsOf()).toHaveLength(1);
  });

  test("returns the stripped text and logs the path under the root", async () => {
    writeFileSync(join(dir, "prompt.md"), "\n  # 奶绿\n\n设定  \n");
    expect(await loadPersona({ root: dir, file: "prompt.md" })).toBe("# 奶绿\n\n设定");
    expect(logs.records.at(-1)?.message).toBe("Loaded persona from prompt.md");
  });

  test("PERSONA_FILE picks the file; blank means the persona's prompt.md", async () => {
    writeFileSync(join(dir, "fork.md"), "fork persona");
    setEnv("PERSONA_FILE", "fork.md");
    expect(await loadPersona({ root: dir })).toBe("fork persona");
    setEnv("PERSONA_FILE", "");
    expect(await loadPersona({ root: dir })).toBe(TEMPLATE_PROMPT);
  });

  test("an absolute path outside the root loads and logs in full", async () => {
    const outside = tempDir();
    const path = join(outside, "persona.md");
    writeFileSync(path, "elsewhere");
    setEnv("PERSONA_FILE", path);
    expect(await loadPersona({ root: dir })).toBe("elsewhere");
    expect(logs.records.at(-1)?.message).toBe(`Loaded persona from ${path}`);
  });
});

describe("getRecentStreamDates", () => {
  let n = 0;
  const db = (): string => `/virtual/db-${n++}`;

  test("dedupes, sorts newest first and slices", async () => {
    const dates = await getRecentStreamDates({
      dbPath: db(),
      scan: async () => ["2026-09-01", "2026-09-08", "2026-09-01", "2025-12-31", "2026-09-06"],
      n: 3,
    });
    expect(dates).toEqual(["2026-09-08", "2026-09-06", "2026-09-01"]);
  });

  test("holds the value until the TTL passes", async () => {
    const dbPath = db();
    let clock = 1_000_000;
    let scans = 0;
    const read = () =>
      getRecentStreamDates({
        dbPath,
        now: () => clock,
        scan: async () => {
          scans++;
          return [`2026-09-0${scans}`];
        },
      });
    expect(await read()).toEqual(["2026-09-01"]);
    clock += STREAM_DATES_TTL_SEC * 1000 - 1;
    expect(await read()).toEqual(["2026-09-01"]);
    clock += 1;
    expect(await read()).toEqual(["2026-09-02"]);
    expect(scans).toBe(2);
  });

  test("a missing table caches no dates for the TTL", async () => {
    const dbPath = db();
    let clock = 0;
    let scans = 0;
    const read = () =>
      getRecentStreamDates({
        dbPath,
        now: () => clock,
        scan: async () => {
          scans++;
          return null;
        },
      });
    expect(await read()).toEqual([]);
    clock += 599_000;
    expect(await read()).toEqual([]);
    expect(scans).toBe(1);
  });

  test("a failed refresh returns the stale list and retries next time", async () => {
    const dbPath = db();
    let clock = 0;
    let fail = false;
    let scans = 0;
    const read = () =>
      getRecentStreamDates({
        dbPath,
        now: () => clock,
        scan: async () => {
          scans++;
          if (fail) throw new Error("lance gone");
          return ["2026-09-08"];
        },
      });
    expect(await read()).toEqual(["2026-09-08"]);
    fail = true;
    clock += 600_000;
    expect(await read()).toEqual(["2026-09-08"]);
    expect(logs.records.at(-1)).toMatchObject({
      level: "WARNING",
      message: "Could not refresh recent stream dates: lance gone; returning cached=True",
    });
    expect(await read()).toEqual(["2026-09-08"]);
    expect(scans).toBe(3);
  });

  test("a failure with nothing cached returns no dates", async () => {
    const dates = await getRecentStreamDates({
      dbPath: db(),
      scan: async () => {
        throw new Error("no lancedb");
      },
    });
    expect(dates).toEqual([]);
    expect(logs.records.at(-1)?.message).toBe(
      "Could not refresh recent stream dates: no lancedb; returning cached=False",
    );
  });

  test("concurrent callers share one scan", async () => {
    const dbPath = db();
    const gate = deferred<string[]>();
    let scans = 0;
    const read = () =>
      getRecentStreamDates({
        dbPath,
        scan: () => {
          scans++;
          return gate.promise;
        },
      });
    const both = Promise.all([read(), read()]);
    gate.resolve(["2026-09-08"]);
    expect(await both).toEqual([["2026-09-08"], ["2026-09-08"]]);
    expect(scans).toBe(1);
  });
});

describe("buildSystemInstruction", () => {
  test("is persona.md followed by the session's facts", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "persona.md"), "  人设正文  \n");
    setEnv("PERSONA_FILE", join(dir, "persona.md"));
    const instruction = await buildSystemInstruction({
      viewer: { isLoggedIn: true, uname: "小明", mid: 123 },
      voiceHint: "VOICE",
      selfieHint: "SELFIE",
      assistantHint: "ASSISTANT",
      participants: ["露比"],
      timeZone: "Asia/Shanghai",
      now: new Date("2026-09-08T23:05:00Z"),
      dbPath: join(dir, "no-lancedb"),
    });
    expect(instruction).toBe(
      "人设正文\n\n" +
        "现在是 2026年9月9日 周三 07:05。如果用户问到时间或日期，根据这里的事实回答；不要主动念时间，除非话题相关。\n" +
        "今天来花店的奶糖花叫「小明」（B站UID:123）。聊天里可以自然地叫她/他的名字，但不要每句都重复，也不要主动念UID。\n" +
        "这是群聊，群里还有：露比；只用你自己的身份说话，不要替别人说话。\n" +
        "VOICE\nSELFIE\nASSISTANT",
    );
  });

  test("defaults the zone to PERSONA_TIMEZONE", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "persona.md"), "p");
    setEnv("PERSONA_FILE", join(dir, "persona.md"));
    setEnv("PERSONA_TIMEZONE", "UTC");
    const instruction = await buildSystemInstruction({
      viewer: { isLoggedIn: false, uname: null, mid: null },
      voiceHint: "",
      selfieHint: "",
      now: new Date("2026-09-08T23:05:00Z"),
      dbPath: join(dir, "no-lancedb"),
    });
    expect(instruction.startsWith("p\n\n现在是 2026年9月8日 周二 23:05。")).toBe(true);
  });
});

describe("buildGreetingKickoff", () => {
  test("mentions up to three non-empty memories", () => {
    expect(buildGreetingKickoff(null)).toBe(GREETING_KICKOFF);
    expect(buildGreetingKickoff([])).toBe(GREETING_KICKOFF);
    expect(buildGreetingKickoff([{ memory: "" }, {}, { memory: null }])).toBe(GREETING_KICKOFF);
    expect(
      buildGreetingKickoff([
        { memory: "喜欢猫" },
        { memory: "" },
        { memory: "在上海" },
        { memory: "养了仓鼠" },
        { memory: "第四件" },
      ]),
    ).toBe(
      "用一两句话简短自然地打个招呼。你之前跟ta聊过这些事：喜欢猫; 在上海; 养了仓鼠。如果合适的话自然地提一两件，不要全念出来。",
    );
  });
});
