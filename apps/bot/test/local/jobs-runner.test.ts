// The job runner over a fake CLI: events and stderr in files, snapshots reduced from them, a crash
// told by its missing summary, cancelling, the stop hook, what a restart finds, and retention.
import "../../../../packages/config/test/isolated-guard.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dataHome, killTree, spawnProcess } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { asElectron } from "../../../../packages/config/test/electron.ts";
import type { JobCommand, JobStatus } from "../../src/local/api.ts";
import type { JobSpec } from "../../src/local/jobs/argv.ts";
import { type Job, JobRunner, type JobRunnerOptions } from "../../src/local/jobs/runner.ts";
import { JOB_ID, jobFiles, jobsDir, type StoredJob } from "../../src/local/jobs/store.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";
import { type FakeCli, fakeCli, isAlive, until } from "./jobs-harness.ts";

let logs: CapturedLogs;
let cli: FakeCli;
const runners: JobRunner[] = [];

beforeEach(() => {
  logs = captureLogs();
  cli = fakeCli();
});

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.stop();
  logs.restore();
  remove(dataHome());
});

/** Removes a folder a job ran in or from: Windows holds an ended process's files a moment longer. */
function remove(folder: string): void {
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function runner(options: Omit<JobRunnerOptions, "argv"> = {}): JobRunner {
  const created = new JobRunner({ argv: cli.argv, pollMs: 5, ...options });
  runners.push(created);
  return created;
}

function spec(command: JobCommand = "ingest-facts", persona = "milky-green"): JobSpec {
  const cliCommand = command === "plan" ? "pipeline" : command === "expand" ? "download" : command;
  const args = ["--persona", persona, ...(command === "plan" ? ["--dry-run"] : [])];
  return { command, persona, options: {}, cli: cliCommand, args };
}

function start(jobs: JobRunner, scenario: string, command: JobCommand = "ingest-facts"): Job {
  cli.scenario = scenario;
  return jobs.start(spec(command));
}

/** The message of the job's first event, where the fake CLI reports what it saw. */
function firstMessage(job: Job): string {
  const [line] = readFileSync(jobFiles(job.record.id).events, "utf8").split("\n");
  return (JSON.parse(line as string) as { message: string }).message;
}

let left = 0;

/** A record as an earlier server left it, with events and a log; started since this boot. */
function leave(fields: Partial<StoredJob>, events: object[] = []): StoredJob {
  left++;
  const record: StoredJob = {
    id: `20261105T1200${String(left).padStart(2, "0")}-ABCDEF`,
    command: "ingest-facts",
    persona: "milky-green",
    options: {},
    status: "running",
    startedAt: new Date(Date.now() - 1000 + left).toISOString(),
    endedAt: null,
    exitCode: null,
    ephemeral: false,
    resumedFrom: null,
    resumedBy: null,
    pid: null,
    stopReason: null,
    ...fields,
  };
  const files = jobFiles(record.id);
  mkdirSync(jobsDir(), { recursive: true });
  writeFileSync(files.record, JSON.stringify(record));
  writeFileSync(files.events, events.map((event) => `${JSON.stringify(event)}\n`).join(""));
  writeFileSync(files.log, "earlier log\n");
  return record;
}

const ENDED = { status: "failed", endedAt: "2026-11-05T12:30:00.000Z", exitCode: 1 } as const;

describe("a job's run", () => {
  test("writes its events and stderr to its own private files, and ends by its summary", async () => {
    const jobs = runner();
    const job = start(jobs, "ok");
    expect(job.record.id).toMatch(JOB_ID);
    await job.ended;
    const files = jobFiles(job.record.id);
    // Windows reports 0o666 for every file this user can write: its access lists aren't modes.
    if (process.platform !== "win32") {
      for (const path of [files.events, files.log]) expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(jobsDir()).mode & 0o777).toBe(0o700);
    }
    const snapshot = jobs.snapshot(job);
    expect(snapshot).toMatchObject({
      command: "ingest-facts",
      persona: "milky-green",
      status: "succeeded",
      exitCode: 0,
      ephemeral: false,
      stopping: false,
      signalable: false,
      summarySeen: true,
      resumedFrom: null,
      resumedBy: null,
      failures: [],
      eventsSize: statSync(files.events).size,
    });
    expect(snapshot.stages).toEqual([
      {
        stage: "ingest-facts",
        status: "done",
        done: 2,
        failed: 0,
        skipped: 0,
        total: 2,
        progress: null,
      },
    ]);
    expect(snapshot.stderrTail).toContain("fake CLI ok ingest-facts");
    expect(["pid" in snapshot, "stopReason" in snapshot]).toEqual([false, false]);
    // The record on disk holds the pid, for a later server to check on.
    const stored = JSON.parse(readFileSync(files.record, "utf8")) as StoredJob;
    expect(stored).toMatchObject({
      status: "succeeded",
      exitCode: 0,
      pid: job.record.pid,
      stopReason: null,
    });
    expect(stored.pid).toBeGreaterThan(1);
  });

  test("runs the CLI's argv in the data home, detached in a process group of its own, in the environment the server started with and nothing it applied since", async () => {
    const jobs = runner();
    process.env.EIDOLON_ENV_PROBE = "applied";
    try {
      const job = start(jobs, "echo", "refine");
      const pid = job.record.pid as number;
      // A group whose id is the child's pid exists only if the child leads one; Windows has none.
      if (process.platform !== "win32") expect(() => process.kill(-pid, 0)).not.toThrow();
      await job.ended;
      expect(JSON.parse(firstMessage(job))).toEqual({
        argv: ["refine", "--json", "--persona", "milky-green"],
        cwd: realpathSync(dataHome()),
        PATH: process.env.PATH,
        // The job's CLI applies the .env itself: what the server applied would outlive a key
        // deleted from the .env since.
        EIDOLON_ENV_PROBE: null,
      });
    } finally {
      delete process.env.EIDOLON_ENV_PROBE;
    }
    expect(cli.calls).toEqual([["refine", "--persona", "milky-green"]]);
  });

  test("a snapshot counts items once, adds the cost so far, and lists what still failed", () => {
    const [download, transcribe] = [{ stage: "download" }, { stage: "transcribe" }];
    const broke = { status: "failed", code: "insufficient-credits", provider: "soniox" };
    const { id } = leave({ ...ENDED, command: "pipeline" }, [
      { type: "stage", ...download, status: "start", total: 1 },
      { type: "item", ...download, item: "u1", status: "failed", message: "HTTP 412" },
      { type: "item", ...download, item: "u1", status: "start" },
      { type: "progress", ...download, item: "u1", done: 10, total: 20, unit: "bytes" },
      { type: "item", ...download, item: "u1", status: "done", outputs: ["v1"] },
      { type: "stage", ...download, status: "done" },
      { type: "summary", ...download, ok: true, counts: {}, durationSec: 1, costUsd: 0.1 },
      { type: "stage", ...transcribe, status: "start", total: 3 },
      { type: "item", ...transcribe, item: "v1.m4a", video: "v1", status: "done", costUsd: 0.25 },
      { type: "item", ...transcribe, item: "v2.m4a", video: "v2", status: "skipped" },
      {
        type: "item",
        ...transcribe,
        item: "v3.m4a",
        video: "v3",
        ...broke,
        message: "402 Payment Required",
        costUsd: 0.05,
      },
      { type: "stage", ...transcribe, ...broke },
      { type: "stage", stage: "ingest-streams", status: "start" },
      { type: "progress", stage: "ingest-streams", done: 3, total: 9, unit: "chunks" },
    ]);
    const jobs = runner();
    const snapshot = jobs.snapshot(jobs.find(id) as Job);
    expect(snapshot.stages).toEqual([
      {
        stage: "download",
        status: "done",
        done: 1,
        failed: 0,
        skipped: 0,
        total: 1,
        progress: null,
      },
      {
        stage: "transcribe",
        status: "failed",
        done: 1,
        failed: 1,
        skipped: 1,
        total: 3,
        progress: null,
      },
      {
        stage: "ingest-streams",
        status: "start",
        done: 0,
        failed: 0,
        skipped: 0,
        total: null,
        progress: { done: 3, total: 9, unit: "chunks" },
      },
    ]);
    // The download's retried URL succeeded, so only the transcription and its stage are listed.
    expect(snapshot.failures).toEqual([
      {
        stage: "transcribe",
        item: "v3.m4a",
        video: "v3",
        code: "insufficient-credits",
        provider: "soniox",
        message: "402 Payment Required",
      },
      {
        stage: "transcribe",
        item: null,
        video: null,
        code: "insufficient-credits",
        provider: "soniox",
        message: null,
      },
    ]);
    expect(snapshot.costUsd).toBeCloseTo(0.4, 10);
  });

  test("lists the first 100 failures, while the stage counts every one", () => {
    const failed = { stage: "ingest-facts", status: "failed" };
    const { id } = leave(ENDED, [
      ...Array.from({ length: 101 }, (_, i) => ({
        type: "item",
        ...failed,
        item: `f${i}`,
        message: `bad ${i}`,
      })),
      { type: "stage", ...failed },
    ]);
    const jobs = runner();
    const snapshot = jobs.snapshot(jobs.find(id) as Job);
    expect(snapshot.failures).toHaveLength(100);
    expect(snapshot.failures[0]).toMatchObject({ item: "f0", message: "bad 0" });
    expect(snapshot.stages[0]).toMatchObject({ failed: 101, status: "failed" });
  });

  test("a run that dies without its summary failed, and its stderr's tail says why", async () => {
    const jobs = runner();
    const job = start(jobs, "crash");
    await job.ended;
    const snapshot = jobs.snapshot(job);
    expect(snapshot).toMatchObject({ status: "failed", exitCode: 1, summarySeen: false });
    const tail = snapshot.stderrTail.split("\n");
    expect(tail).toHaveLength(40);
    expect(tail[0]).toBe("trace line 22");
    expect(tail.at(-1)).toBe("TypeError: boom");
  });

  test("runs the dist/cli.js EIDOLON_APP_ROOT names, inside Electron with the runtime's flags before it", async () => {
    const root = mkdtempSync(join(tmpdir(), "eidolon-app-root-"));
    mkdirSync(join(root, "dist"));
    writeFileSync(
      join(root, "dist", "cli.js"),
      `const [command, ...args] = process.argv.slice(2);
const summary = { v: 1, t: Date.now(), type: "summary", stage: command, ok: true, counts: {}, durationSec: 0 };
process.stdout.write(JSON.stringify(summary) + "\\n");
process.stderr.write(JSON.stringify([process.execArgv, process.env.ELECTRON_RUN_AS_NODE, args]));`,
    );
    process.env.EIDOLON_APP_ROOT = root;
    const restore = asElectron();
    try {
      const jobs = new JobRunner();
      runners.push(jobs);
      const job = jobs.start(spec());
      restore();
      await job.ended;
      const { status, stderrTail } = jobs.snapshot(job);
      expect([status, JSON.parse(stderrTail)]).toEqual([
        "succeeded",
        [["--disable-sigusr1", "--use-system-ca"], "1", ["--json", "--persona", "milky-green"]],
      ]);
    } finally {
      restore();
      delete process.env.EIDOLON_APP_ROOT;
      remove(root);
    }
  });
});

describe("cancelling", () => {
  test("sends one stop message, which the CLI answers as SIGTERM, by cancelling its run", async () => {
    const jobs = runner();
    const job = start(jobs, "slow");
    await until(() => jobs.snapshot(job).stages.length > 0);
    expect(jobs.snapshot(job)).toMatchObject({ stopping: false, signalable: true });
    // Force asks first: a job not yet stopping gets the stop message alone.
    expect(jobs.cancel(job, true)).toBe("stopping");
    expect(jobs.snapshot(job)).toMatchObject({
      status: "running",
      stopping: true,
      signalable: true,
    });
    // A second request must not send a second stop, which makes the CLI quit at once.
    expect(jobs.cancel(job)).toBe("stopping");
    await job.ended;
    const snapshot = jobs.snapshot(job);
    expect(snapshot).toMatchObject({
      status: "cancelled",
      exitCode: 143,
      stopping: false,
      signalable: false,
    });
    // Over the job's IPC channel.
    expect(snapshot.stderrTail).toContain('message {"kind":"stop"}\nSIGTERM 1');
    expect(snapshot.stderrTail).not.toContain("SIGTERM 2");
    expect(jobs.cancel(job)).toBe("ended");
    const stored = JSON.parse(readFileSync(jobFiles(job.record.id).record, "utf8")) as StoredJob;
    expect(stored).toMatchObject({ status: "cancelled", stopReason: "cancel" });
  });

  test("never kills on a timer; a forced repeat kills the job and what it started", async () => {
    const jobs = runner();
    const job = start(jobs, "stubborn");
    await until(() => jobs.snapshot(job).stages.length > 0);
    const grandchild = Number(firstMessage(job));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      expect(jobs.cancel(job)).toBe("stopping");
      await until(() => jobs.snapshot(job).stderrTail.includes("ignoring SIGTERM"));
      vi.advanceTimersByTime(10 * 60_000);
    } finally {
      vi.useRealTimers();
    }
    // As long as a kill would take to show.
    await delay(30);
    expect(jobs.snapshot(job)).toMatchObject({ status: "running", stopping: true });
    expect(isAlive(grandchild)).toBe(true);
    expect(jobs.cancel(job, true)).toBe("stopping");
    await job.ended;
    expect(jobs.snapshot(job)).toMatchObject({
      status: "cancelled",
      // taskkill's exit code, on Windows.
      exitCode: process.platform === "win32" ? 1 : 137,
      stopping: false,
      summarySeen: false,
    });
    await until(() => !isAlive(grandchild));
  });

  test("an events stream stops reading once its client goes away", async () => {
    const running = leave({ pid: process.pid }, [{ type: "stage", stage: "x", status: "start" }]);
    const jobs = runner();
    const reader = jobs.eventsStream(jobs.find(running.id) as Job, 0).getReader();
    await reader.read();
    expect(jobs.streaming).toBe(1);
    await reader.cancel();
    expect(jobs.streaming).toBe(0);
  });

  test("the stop hook asks every running job to stop and ends open streams", async () => {
    const jobs = runner();
    const job = start(jobs, "slow");
    await until(() => jobs.snapshot(job).stages.length > 0);
    const reader = jobs.eventsStream(job, 0).getReader();
    await reader.read();
    expect(jobs.streaming).toBe(1);
    await jobs.stop();
    expect(jobs.streaming).toBe(0);
    // Stopped by the server, not by the viewer: it resumes.
    expect(jobs.snapshot(job)).toMatchObject({ status: "interrupted", exitCode: 143 });
    for (;;) if ((await reader.read()).done) break;
  });

  test("a stop kills nothing: a job still busy runs on, and the next server ends it interrupted", async () => {
    const jobs = runner();
    const job = start(jobs, "stubborn");
    await until(() => jobs.snapshot(job).stages.length > 0);
    const pid = job.record.pid as number;
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const stopped = jobs.stop();
      vi.advanceTimersByTime(2000);
      vi.useRealTimers();
      await stopped;
      await until(() =>
        readFileSync(jobFiles(job.record.id).log, "utf8").includes("ignoring SIGTERM"),
      );
      expect(isAlive(pid)).toBe(true);
      const stored = JSON.parse(readFileSync(jobFiles(job.record.id).record, "utf8")) as StoredJob;
      expect(stored).toMatchObject({ status: "running", stopReason: "shutdown" });
      const next = runner();
      const watched = next.find(job.record.id) as Job;
      // Still stopping, but the next server never signals what it didn't spawn, forced or not.
      expect(next.snapshot(watched)).toMatchObject({
        status: "running",
        stopping: true,
        signalable: false,
      });
      expect(next.cancel(watched, true)).toBe("not-ours");
      await delay(30);
      expect(isAlive(pid)).toBe(true);
      killTree(pid);
      await until(() => next.snapshot(watched).status !== "running");
      expect(next.snapshot(watched).status).toBe("interrupted");
    } finally {
      // Only while it runs: Windows may already have given a dead process's pid to another.
      if (isAlive(pid)) killTree(pid);
    }
  });
});

describe("what a restart finds", () => {
  async function deadPid(): Promise<number> {
    const child = spawnProcess(["true"]);
    await child.exited;
    return child.pid;
  }

  const SUMMARY = { type: "summary", stage: "ingest-facts", counts: {}, durationSec: 1 };

  function statusOf(jobs: JobRunner, id: string): JobStatus | undefined {
    const job = jobs.find(id);
    return job === undefined ? undefined : jobs.snapshot(job).status;
  }

  test("a running job whose process is gone ends as its summary and stop reason say", async () => {
    const pid = await deadPid();
    const CANCELLED = { ...SUMMARY, ok: false, cancelled: true };
    const finished = leave({ pid }, [{ ...SUMMARY, ok: true }]);
    const cancelled = leave({ pid, stopReason: "cancel" }, [CANCELLED]);
    const restarted = leave({ pid, stopReason: "shutdown" }, [CANCELLED]);
    const signalled = leave({ pid }, [CANCELLED]);
    const failed = leave({ pid }, [{ ...SUMMARY, ok: false }]);
    const cut = leave({ pid }, [{ type: "stage", stage: "ingest-facts", status: "start" }]);
    const unknown = leave({ pid: null });
    const init = leave({ pid: 1 });
    const ended = leave({ ...ENDED, pid });
    const when = new Date("2026-11-05T13:00:00.000Z");
    utimesSync(jobFiles(cut.id).events, when, when);
    utimesSync(jobFiles(cut.id).log, when, when);

    const jobs = runner();
    expect(statusOf(jobs, finished.id)).toBe("succeeded");
    expect(statusOf(jobs, cancelled.id)).toBe("cancelled");
    expect(statusOf(jobs, restarted.id)).toBe("interrupted");
    expect(statusOf(jobs, signalled.id)).toBe("interrupted");
    expect(statusOf(jobs, failed.id)).toBe("failed");
    expect(statusOf(jobs, cut.id)).toBe("interrupted");
    expect(statusOf(jobs, unknown.id)).toBe("interrupted");
    expect(statusOf(jobs, init.id)).toBe("interrupted");
    expect(statusOf(jobs, ended.id)).toBe("failed");
    const record = JSON.parse(readFileSync(jobFiles(cut.id).record, "utf8")) as StoredJob;
    expect(record).toMatchObject({
      status: "interrupted",
      exitCode: null,
      endedAt: when.toISOString(),
    });
    expect(jobs.snapshot(jobs.find(ended.id) as Job).endedAt).toBe(ENDED.endedAt);
  });

  test("a stale record naming a live, unrelated process: watched, never signalled", async () => {
    const stranger = spawnProcess(["sleep", "30"]);
    try {
      const record = leave({ pid: stranger.pid });
      const jobs = runner();
      const job = jobs.find(record.id) as Job;
      expect(jobs.snapshot(job)).toMatchObject({
        status: "running",
        stopping: false,
        signalable: false,
      });
      expect(jobs.cancel(job)).toBe("not-ours");
      expect(jobs.cancel(job, true)).toBe("not-ours");
      await delay(30);
      expect(isAlive(stranger.pid)).toBe(true);
      stranger.kill();
      await stranger.exited;
      await until(() => jobs.snapshot(job).status !== "running");
      expect(jobs.snapshot(job).status).toBe("interrupted");
    } finally {
      stranger.kill();
    }
  });

  test("a running record from before this machine booted is gone, whatever its pid names now", async () => {
    const stranger = spawnProcess(["sleep", "30"]);
    try {
      const beforeBoot = new Date(Date.now() - uptime() * 1000 - 3_600_000).toISOString();
      const record = leave({ pid: stranger.pid, startedAt: beforeBoot });
      const jobs = runner();
      const job = jobs.find(record.id) as Job;
      expect(jobs.snapshot(job).status).toBe("interrupted");
      expect(jobs.cancel(job)).toBe("ended");
      expect(isAlive(stranger.pid)).toBe(true);
    } finally {
      stranger.kill();
    }
  });

  test("a job still running whose summary arrives ends by it", async () => {
    const stranger = spawnProcess(["sleep", "30"]);
    try {
      const record = leave({ pid: stranger.pid });
      const jobs = runner();
      const job = jobs.find(record.id) as Job;
      writeFileSync(jobFiles(record.id).events, `${JSON.stringify({ ...SUMMARY, ok: true })}\n`);
      await until(() => jobs.snapshot(job).status !== "running");
      expect(jobs.snapshot(job).status).toBe("succeeded");
    } finally {
      stranger.kill();
    }
  });

  test("plans and previews are dropped, and files that aren't records are left alone", () => {
    const plan = leave({ command: "plan", ephemeral: true, status: "succeeded" });
    mkdirSync(jobsDir(), { recursive: true });
    writeFileSync(join(jobsDir(), "20261105T120000-ZZZZZZ.json"), "{ not json");
    writeFileSync(join(jobsDir(), "notes.json"), "{}");
    writeFileSync(join(jobsDir(), "20261105T120001-ABCDEF.json"), JSON.stringify({ id: "other" }));
    const jobs = runner();
    expect(jobs.list()).toEqual([]);
    for (const path of Object.values(jobFiles(plan.id))) expect(existsSync(path)).toBe(false);
    expect(readdirSync(jobsDir()).toSorted()).toEqual([
      "20261105T120000-ZZZZZZ.json",
      "20261105T120001-ABCDEF.json",
      "notes.json",
    ]);
    expect(logs.lines().filter((line) => line.startsWith("WARNING Skipping job"))).toHaveLength(2);
  });
});

describe("retention", () => {
  function ended(count: number): StoredJob[] {
    mkdirSync(jobsDir(), { recursive: true });
    return Array.from({ length: count }, (_, i) => {
      const at = new Date(Date.UTC(2026, 9, 1, 0, i));
      const record: StoredJob = {
        id: `${at.toISOString().replace(/[-:]/g, "").slice(0, 15)}-ABCDEF`,
        command: "refine",
        persona: "milky-green",
        options: {},
        status: "succeeded",
        startedAt: at.toISOString(),
        endedAt: at.toISOString(),
        exitCode: 0,
        ephemeral: false,
        resumedFrom: null,
        resumedBy: null,
        pid: null,
        stopReason: null,
      };
      const files = jobFiles(record.id);
      writeFileSync(files.record, JSON.stringify(record));
      writeFileSync(files.events, "");
      writeFileSync(files.log, "");
      return record;
    });
  }

  test("keeps the newest 50 jobs, and drops each older one's files", async () => {
    const records = ended(52);
    const jobs = runner();
    expect(jobs.list().map((job) => job.id)).toEqual(
      records
        .slice(2)
        .map((record) => record.id)
        .toReversed(),
    );
    for (const record of records.slice(0, 2)) {
      for (const path of Object.values(jobFiles(record.id))) expect(existsSync(path)).toBe(false);
    }
    const job = start(jobs, "ends", "refine");
    await job.ended;
    const ids = jobs.list().map((snapshot) => snapshot.id);
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe(job.record.id);
    expect(ids).not.toContain(records[2]?.id);
    expect(existsSync(jobFiles(records[2]?.id as string).record)).toBe(false);
  });

  test("plans and previews don't count, and only each persona's newest stays", async () => {
    const jobs = runner({ keep: 1 });
    const first = start(jobs, "ends", "plan");
    const other = jobs.start(spec("plan", "alice"));
    const durable = start(jobs, "ends", "refine");
    await Promise.all([first.ended, other.ended, durable.ended]);
    const second = start(jobs, "ok", "plan");
    await second.ended;
    expect(jobs.snapshot(second)).toMatchObject({ ephemeral: true, status: "succeeded" });
    expect(new Set(jobs.list().map((job) => job.id))).toEqual(
      new Set([second, durable, other].map((job) => job.record.id)),
    );
    expect(existsSync(jobFiles(first.record.id).events)).toBe(false);
  });

  test("a running job is never dropped", async () => {
    const running = leave({ pid: process.pid });
    const first = leave(ENDED);
    const jobs = runner({ keep: 1 });
    const second = start(jobs, "ends");
    expect(jobs.find(first.id)).toBeUndefined();
    expect(jobs.find(running.id)).toBeDefined();
    expect(jobs.find(second.record.id)).toBe(second);
    await second.ended;
  });
});
