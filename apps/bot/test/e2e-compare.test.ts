// e2e-compare.ts run on made-up reports: its pass bar, as the JSON it writes.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnProcess } from "@eidolon/config";
import { beforeAll, expect, test } from "vitest";

const SCRIPT = join(import.meta.dirname, "../scripts/e2e-compare.ts");

type Report = ReturnType<typeof report>;

/** Her greeting and her reply, each as `spans`, stopped `stoppedAfter` ms after the last. */
function report(spans: [number, number][][], stoppedAfter = 50) {
  const timeline: unknown[] = [
    { t: 0, source: "rtvi", event: "transportStateChanged", data: "connected" },
  ];
  const turn = (start: number, own: [number, number][]) => {
    const end = own.at(-1)?.[1] ?? start + 500;
    timeline.push(
      { t: start, source: "rtvi", event: "botTtsStarted" },
      { t: start + 200, source: "rtvi", event: "botStartedSpeaking" },
      { t: start + 300, source: "rtvi", event: "botTtsStopped" },
      { t: end + stoppedAfter, source: "rtvi", event: "botStoppedSpeaking" },
    );
  };
  const [greeting = [], reply = []] = spans;
  turn(100, greeting);
  timeline.push({ t: 5_000, source: "harness", event: "askText" });
  turn(5_100, reply);
  return callReport([...greeting, ...reply], timeline);
}

function callReport(bot: [number, number][], timeline: unknown[]) {
  return {
    harness: { engine: null, baseUrl: "http://x", startedAt: "2026-11-10T00:00:00Z" },
    checks: [],
    latencyMs: { questionEndToReplyAudio: 1_000 },
    stagesMs: {},
    invariants: [],
    audibleSpans: { bot, mic: [] },
    timeline,
  };
}

/**
 * A barge-in: her reply cut off once the server hears the caller, after the browser starts
 * talking, its stop as given; then her answer to the barge-in.
 */
function bargeIn(cutOff: readonly string[]): Report {
  const rtvi = (t: number, event: string) => ({ t, source: "rtvi", event });
  const timeline: unknown[] = [
    { t: 0, source: "rtvi", event: "transportStateChanged", data: "connected" },
    rtvi(100, "botTtsStarted"),
    rtvi(300, "botStartedSpeaking"),
    rtvi(400, "botTtsStopped"),
    rtvi(2_050, "botStoppedSpeaking"),
    { t: 5_000, source: "harness", event: "askText" },
    rtvi(5_100, "botTtsStarted"),
    rtvi(5_300, "botStartedSpeaking"),
    { t: 6_000, source: "harness", event: "bargeIn" },
    rtvi(6_300, "userStartedSpeaking"),
    rtvi(6_300, "botInterrupted"),
    ...cutOff.map((event) => rtvi(6_310, event)),
    rtvi(7_000, "userStoppedSpeaking"),
    rtvi(7_400, "botTtsStarted"),
    rtvi(7_600, "botStartedSpeaking"),
    rtvi(7_700, "botTtsStopped"),
    rtvi(9_050, "botStoppedSpeaking"),
  ];
  return callReport(
    [
      [300, 2_000],
      [5_300, 6_300],
      [7_600, 9_000],
    ],
    timeline,
  );
}

const TURNS: [number, number][][] = [[[300, 2_000]], [[5_300, 7_000]]];
const SMOOTH = report(TURNS);
const GAPPED = report([
  [
    [300, 1_000],
    [1_200, 2_000],
  ],
  [[5_300, 7_000]],
]);

/** The candidates, by the mode each is compared in, against SMOOTH unless a baseline follows. */
const CANDIDATES: Readonly<Record<string, readonly [Report, Report?]>> = {
  smooth: [SMOOTH],
  "smooth against gaps": [SMOOTH, GAPPED],
  silent: [report([])],
  "500 ms late": [report(TURNS, 500)],
  "501 ms late": [report(TURNS, 501)],
  "100 ms early": [report(TURNS, -100)],
  "101 ms early": [report(TURNS, -101)],
  "cut off": [bargeIn(["botLlmStopped", "botTtsStopped", "botStoppedSpeaking"])],
  "cut off, tts never stopped": [bargeIn(["botStoppedSpeaking"])],
};

let modes: Record<string, { bar: { name: string; pass: boolean }[] }>;

const passed = (mode: string, check: string) =>
  modes[mode]?.bar.find(({ name }) => name === check)?.pass;

// One run scores every mode.
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "e2e-compare-"));
  try {
    const files: [baseline: string, candidate: string][] = [];
    for (const [mode, [candidate, baseline = SMOOTH]] of Object.entries(CANDIDATES)) {
      const save = async (side: string, { harness, ...rest }: Report) => {
        const file = join(dir, `${files.length}-${side}.json`);
        await writeFile(file, JSON.stringify({ harness: { mode, ...harness }, ...rest }));
        return file;
      };
      files.push([await save("baseline", baseline), await save("candidate", candidate)]);
    }
    // In a folder it makes.
    const out = join(dir, "reports", "out.json");
    const run = spawnProcess(
      [
        process.execPath,
        SCRIPT,
        ...files.map(([baseline]) => baseline),
        "--vs",
        ...files.map(([, candidate]) => candidate),
        "--json",
        out,
      ],
      { stdout: "ignore", stderr: "inherit" },
    );
    expect(await run.exited).toBe(1);
    modes = JSON.parse(await readFile(out, "utf8")).modes;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a call with no gaps between her sentences has gaps of none; one with no audio fails", () => {
  expect(passed("smooth", "gap between sentences")).toBe(true);
  expect(passed("smooth against gaps", "gap between sentences")).toBe(true);
  expect(passed("silent", "gap between sentences")).toBe(false);
});

test("bot-stopped-speaking may come early only by the recorder's sampling interval", () => {
  const onTime = (mode: string) => passed(mode, "stopped speaking on time");
  expect([onTime("500 ms late"), onTime("501 ms late")]).toEqual([true, false]);
  expect([onTime("100 ms early"), onTime("101 ms early")]).toEqual([true, false]);
});

test("an interrupted reply's bot-tts-stopped counts once the server hears the barge-in", () => {
  expect(passed("cut off", "bot-tts-stopped")).toBe(true);
  // Her answer to the barge-in stops its own speech, not the reply it cut off.
  expect(passed("cut off, tts never stopped", "bot-tts-stopped")).toBe(false);
});
