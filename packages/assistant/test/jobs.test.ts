// A task's commands past their calls: the move to the background, the notices of how each ended,
// bash_output and bash_kill, the background limit, and what a stop or a crash leaves for the next
// run. Real processes, on POSIX; PowerShell's on fake operations, anywhere.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createBashKillTool,
  createBashOutputTool,
  createLocalBashOperations,
  YIELD_MS,
} from "../src/tools/bash.ts";
import { type BackgroundCommand, BashJobs, type BashJobsOptions } from "../src/tools/jobs.ts";
import { bashOffered } from "../src/tools/shell.ts";
import type { PathGuard } from "../src/types.ts";
import { folderGuard, removeTempFolders, tempFolder, toolContext } from "./tool-folder.ts";
import { deadWithin, holdTimeouts, killLeft, pidsIn, until } from "./waits.ts";

// A command's yield and its timeout come when a test moves the clock.
beforeEach(holdTimeouts);
afterEach(() => vi.useRealTimers());

afterAll(async () => {
  killLeft();
  await removeTempFolders();
});

/** Runs until `file` is in the task's folder, or for 20 s after a test that failed before then. */
const untilThere = (file: string) =>
  `until [ -e ${file} ] || ((SECONDS > 20)); do sleep 0.01; done`;
const UNTIL_GO = untilThere("go");

function touch({ guard }: Setup, file: string): void {
  writeFileSync(join(guard.folder, file), "");
}

interface Setup {
  /** The task's records: the registry keeps its files in bash/ there. */
  readonly records: string;
  readonly dir: string;
  readonly guard: PathGuard;
  readonly jobs: BashJobs;
}

async function setup(options: BashJobsOptions = {}): Promise<Setup> {
  const records = await tempFolder();
  return {
    records,
    dir: join(records, "bash"),
    guard: folderGuard(await tempFolder()),
    jobs: await BashJobs.open(records, options),
  };
}

function start(
  { jobs, guard }: Setup,
  command: string,
  more: { timeoutMs?: number; wait?: boolean; signal?: AbortSignal; steered?: () => boolean } = {},
) {
  return jobs.run(command, {
    shell: "bash",
    guard,
    timeoutMs: more.timeoutMs ?? 120_000,
    wait: more.wait ?? false,
    signal: more.signal ?? new AbortController().signal,
    ...(more.steered === undefined ? {} : { steered: more.steered }),
  });
}

/** `start`, with the yield passing once the command has printed `output`. */
async function startPastYield(
  setup_: Setup,
  command: string,
  { output = "", ...more }: { output?: string; timeoutMs?: number } = {},
) {
  const printed = () => {
    const logs = readdirSync(setup_.dir).filter((name) => name.endsWith(".log"));
    return readFileSync(join(setup_.dir, `${logs.length}.log`), "utf8");
  };
  const set = vi.getTimerCount();
  const call = start(setup_, command, more);
  await until(() => vi.getTimerCount() === set + 2 && printed() === output);
  vi.advanceTimersByTime(YIELD_MS);
  return call;
}

describe.skipIf(!bashOffered())("BashJobs", () => {
  test("past the yield the call returns, the run waits, and the end comes once, without output", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    const result = await startPastYield(setup_, `echo kept-out; ${UNTIL_GO}`, {
      output: "kept-out\n",
    });
    expect(result).toEqual({
      content:
        "Command 1 is still running after 10 s, so it moved to the background. Its output so " +
        "far:\n\nkept-out\n\n\nYou're told when it ends, and the task doesn't end before it does. " +
        "It is killed if it still runs 120 s after it started. bash_output with id 1 shows what " +
        "it prints, and bash_kill stops it.",
      details: { id: 1, background: true },
    });
    expect(jobs.running()).toBe(true);
    expect(jobs.takeEnded()).toEqual([]);
    touch(setup_, "go");
    await until(() => !jobs.running());
    const notices = jobs.takeEnded();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /^\[Command 1 ended with code 0 after [\d.]+ s\. bash_output with id 1 shows its output\.\]$/,
    );
    expect(notices[0]).not.toContain("kept-out");
    expect(jobs.takeEnded()).toEqual([]);
  });

  test("its bin folder leads each command's PATH, unless the task may write it, and its variables are set", async () => {
    const bin = await tempFolder();
    writeFileSync(join(bin, "eidolon"), "#!/bin/sh\necho ran eidolon\n", { mode: 0o700 });
    const ran = await setup({ bin, variables: { EIDOLON_TASK_PERSONA: "milky-green" } });
    const command = 'eidolon; echo "$EIDOLON_TASK_PERSONA" "$(echo "$PATH" | cut -d: -f1)"';
    const result = await start(ran, command, { wait: true });
    expect(result.content).toBe(`ran eidolon\nmilky-green ${bin}\n`);
    // One in the task's folder is dropped, as any PATH folder the task may write is.
    const folder = await tempFolder();
    const writable = await setup({ bin: join(folder, "bin") });
    const path = await start({ ...writable, guard: folderGuard(folder) }, 'echo "$PATH"', {
      wait: true,
    });
    expect(path.content).not.toContain(join(folder, "bin"));
  });

  test("bash_output shows the latest output, pages it, and marks an end seen", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    const output = createBashOutputTool(jobs);
    await startPastYield(
      setup_,
      `for i in 1 2 3 4 5; do echo line-$i; done; ${UNTIL_GO}; echo last`,
      { output: "line-1\nline-2\nline-3\nline-4\nline-5\n" },
    );
    const running = await output.execute({ id: 1 }, toolContext());
    expect(running.content).toMatch(
      /^Command 1 is running in the background, for [\d.]+ s so far; it is killed at 120 s\.\n\nline-1\nline-2\nline-3\nline-4\nline-5\n$/,
    );
    touch(setup_, "go");
    await until(() => !jobs.running());
    const page = await output.execute({ id: 1, offset: 2, limit: 2 }, toolContext());
    expect(page.content).toMatch(
      /^Command 1 ended with code 0 after [\d.]+ s\.\n\nline-2\nline-3\n\n\[/,
    );
    expect(page.content).toContain("Use offset=4 to continue.]");
    const last = await output.execute({ id: 1, limit: 2 }, toolContext());
    expect(last.content).toEndWith(
      "\n\nline-5\nlast\n\n[Showing lines 5-6 of 6. An offset reads the rest.]",
    );
    expect(jobs.takeEnded()).toEqual([]);
  });

  test("bash_kill kills a command's whole group and marks its end seen", async () => {
    const setup_ = await setup();
    const { jobs, dir } = setup_;
    const moved = start(setup_, "echo $$; sleep 300 & echo $!; wait");
    const [shell, sleep] = (await pidsIn(join(dir, "1.log"), 2)) as [number, number];
    vi.advanceTimersByTime(YIELD_MS);
    await moved;
    const killed = await createBashKillTool(jobs).execute({ id: 1 }, toolContext());
    expect(killed.content).toMatch(
      /^Command 1 was stopped with bash_kill after [\d.]+ s\.\n\n\d+\n\d+\n$/,
    );
    expect(await deadWithin(shell, 1000)).toBe(true);
    expect(await deadWithin(sleep, 1000)).toBe(true);
    expect(jobs.running()).toBe(false);
    expect(jobs.takeEnded()).toEqual([]);
    const again = await createBashKillTool(jobs).execute({ id: 1 }, toolContext());
    expect(again.content).toStartWith("Command 1 was stopped with bash_kill");
  });

  test("with 4 in the background another command runs, but one past the yield is stopped", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    for (let i = 0; i < 4; i++) await startPastYield(setup_, "sleep 30");
    expect(jobs.background().map((command) => command.id)).toEqual([1, 2, 3, 4]);
    const quick = await start(setup_, "echo hi");
    expect(quick.content).toBe("hi\n");
    const stopped = await startPastYield(setup_, "echo slow; sleep 30", { output: "slow\n" });
    expect(stopped.isError).toBe(true);
    expect(stopped.content).toBe(
      "slow\n\n\nCommand 6 was stopped rather than moved to the background, where 4 commands " +
        "already run (ids 1, 2, 3 and 4). Stop one with bash_kill, or wait for one to end, before " +
        "you run it again.",
    );
    expect(jobs.background()).toHaveLength(4);
    expect(jobs.takeEnded()).toEqual([]);
    await jobs.killAll("stopped");
  });

  test("with 4 in the background, a steering line waits for a command's end or the yield", async () => {
    const setup_ = await setup({ pollMs: 5 });
    const { jobs } = setup_;
    for (let i = 0; i < 4; i++) await start(setup_, "sleep 30", { steered: () => true });
    expect(jobs.background().map((command) => command.id)).toEqual([1, 2, 3, 4]);
    /** Starts `command`, and answers once a line has come for it. */
    const steer = async (command: string, wait: boolean) => {
      let steered = false;
      const call = start(setup_, command, {
        wait,
        steered: () => {
          steered = true;
          return true;
        },
      });
      await until(() => steered);
      return { call };
    };
    // A test run the owner allowed, which ends before the yield: the line costs it nothing.
    const tests = await steer(`${untilThere("tested")}; echo tests-passed`, false);
    touch(setup_, "tested");
    expect(await tests.call).toMatchObject({
      content: "tests-passed\n",
      details: { id: 5, end: "exit" },
    });
    // A waited one still running at the yield runs to its end, as it would without the line.
    const build = await steer(`${UNTIL_GO}; echo built`, true);
    vi.advanceTimersByTime(YIELD_MS);
    touch(setup_, "go");
    expect(await build.call).toMatchObject({
      content: "built\n",
      details: { id: 6, end: "exit" },
    });
    // One not waited on is stopped at the yield, as without a steering line.
    const slow = await steer("sleep 30", false);
    vi.advanceTimersByTime(YIELD_MS);
    expect((await slow.call).content).toBe(
      "Command 7 was stopped rather than moved to the background, where 4 commands already run " +
        "(ids 1, 2, 3 and 4). Stop one with bash_kill, or wait for one to end, before you run it " +
        "again.",
    );
    expect(jobs.background()).toHaveLength(4);
    await jobs.killAll("stopped");
  });

  test("the server's stop while a command's shell starts kills it, moving nothing to the background", async () => {
    const local = createLocalBashOperations();
    let stopping: Promise<void> | undefined;
    // The stop lands while exec checks the folder, before the shell is spawned: where it lands
    // when the folder's stat is slow, as on a network share.
    const setup_ = await setup({
      operations: {
        bash: {
          exec(command, cwd, options) {
            const running = local.exec(command, cwd, options);
            stopping = setup_.jobs.killAll("shutdown");
            return running;
          },
        },
      },
    });
    const started = Date.now();
    const result = await start(setup_, "sleep 2.5");
    await stopping;
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.content).toBe("Command stopped: Eidolon is stopping");
    expect(setup_.jobs.background()).toEqual([]);
  });

  test("a command stopped as it would move to the background ends in its call", async () => {
    // A kill that takes a while, as a sandbox's can: the yield comes before the command is gone.
    let die!: () => void;
    const setup_ = await setup({
      operations: {
        bash: {
          exec: () =>
            new Promise((_resolve, reject) => {
              die = () => reject(new Error("aborted"));
            }),
        },
      },
    });
    const result = start(setup_, "sleep 30");
    await until(() => vi.getTimerCount() === 2);
    const stopping = setup_.jobs.killAll("shutdown");
    vi.advanceTimersByTime(YIELD_MS);
    await new Promise(setImmediate);
    die();
    expect(await result).toMatchObject({
      content: "Command stopped: Eidolon is stopping",
      isError: true,
      details: { id: 1, background: false, end: "shutdown" },
    });
    expect(setup_.jobs.background()).toEqual([]);
    await stopping;
  });

  test("a timeout past the yield kills the command, and its notice says so", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    await startPastYield(setup_, "sleep 30", { timeoutMs: YIELD_MS + 5000 });
    vi.advanceTimersByTime(4999);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1);
    await until(() => !jobs.running());
    expect(jobs.takeEnded()).toEqual([
      "[Command 1 was killed at its timeout of 15 s. bash_output with id 1 shows its output.]",
    ]);
  });

  test("a stop ends every command, and the next start hears of those in the background only", async () => {
    const setup_ = await setup();
    const { jobs, records, guard } = setup_;
    await startPastYield(setup_, "sleep 30");
    // Running, not just recorded: a stop between the two answers that commands can't start.
    const foreground = start(setup_, "touch started && sleep 30", { wait: true });
    await until(() => existsSync(join(guard.folder, "started")));
    await jobs.killAll("shutdown");
    expect((await foreground).content).toBe("Command stopped: Eidolon is stopping");
    expect(await start(setup_, "echo late")).toEqual({
      content: "Commands can't start now: the task is stopping.",
      isError: true,
    });

    const next = await BashJobs.open(records);
    expect(next.takeEnded()).toEqual([
      "[Command 1 was stopped when Eidolon stopped; run it again if it's still needed.]",
    ]);
    expect(next.takeEnded()).toEqual([]);
    await next.flush();
    expect((await BashJobs.open(records)).takeEnded()).toEqual([]);
  });

  test("a command a dead server left running is lost, told only if it was in the background", async () => {
    const records = await tempFolder();
    const dir = join(records, "bash");
    const run = (id: number, background: boolean) => ({
      id,
      command: "npm run dev",
      startedAt: 1,
      timeoutMs: 120_000,
      background,
    });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "runs.json"),
      JSON.stringify({ v: 1, runs: [run(1, true), run(2, false)] }),
    );
    const jobs = await BashJobs.open(records);
    expect(jobs.running()).toBe(false);
    expect(jobs.background()).toEqual([]);
    expect(jobs.takeEnded()).toEqual([
      "[Eidolon lost track of command 1 when it stopped without warning; it may still be running and holding its ports.]",
    ]);
    const state = await createBashOutputTool(jobs).execute({ id: 1 }, toolContext());
    expect(state.content).toBe(
      "Eidolon lost track of command 1 when it stopped without warning; it may still be " +
        "running.\n\n(no output)",
    );
  });

  test("ids go on across opens, from the logs when runs.json is damaged", async () => {
    const setup_ = await setup();
    const { dir, records } = setup_;
    await start(setup_, "true");
    await start(setup_, "true");
    await setup_.jobs.flush();
    const reopened = { ...setup_, jobs: await BashJobs.open(records) };
    expect((await start(reopened, "echo three")).details).toMatchObject({ id: 3 });
    await reopened.jobs.flush();
    writeFileSync(join(dir, "runs.json"), "not json");
    const damaged = { ...setup_, jobs: await BashJobs.open(records) };
    expect((await start(damaged, "echo four")).details).toMatchObject({ id: 4 });
  });

  test("onChange lists the background commands each time they change", async () => {
    const lists: (readonly BackgroundCommand[])[] = [];
    const setup_ = await setup({ onChange: (list) => lists.push(list) });
    await startPastYield(setup_, UNTIL_GO, { timeoutMs: 60_000 });
    touch(setup_, "go");
    await until(() => lists.length === 2);
    expect(lists[0]).toEqual([
      {
        id: 1,
        command: UNTIL_GO,
        startedAt: expect.any(Number),
        endsAt: (lists[0]?.[0]?.startedAt ?? 0) + 60_000,
      },
    ]);
    expect(lists[1]).toEqual([]);
  });

  test("a run that was left sees nothing running and takes no ends, which wait for the next", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    const left = new AbortController();
    const run = jobs.forRun(left.signal);
    await startPastYield(setup_, UNTIL_GO);
    expect(run.running()).toBe(true);
    left.abort();
    expect(run.running()).toBe(false);
    touch(setup_, "go");
    await until(() => !jobs.running());
    expect(run.takeEnded()).toEqual([]);
    expect(jobs.forRun(new AbortController().signal).takeEnded()).toHaveLength(1);
  });

  test("keeps its folder 0700 and its files 0600", async () => {
    const setup_ = await setup();
    const { dir } = setup_;
    await start(setup_, "echo private");
    await setup_.jobs.flush();
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "runs.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "1.log")).mode & 0o777).toBe(0o600);
  });

  test("bash_output and bash_kill name what they can't find, and check their arguments", async () => {
    const setup_ = await setup();
    const { jobs } = setup_;
    const output = createBashOutputTool(jobs);
    expect((await output.execute({ id: 5 }, toolContext())).content).toBe(
      "This task has run no commands yet.",
    );
    await start(setup_, "true");
    expect(await createBashKillTool(jobs).execute({ id: 5 }, toolContext())).toEqual({
      content: "No command has id 5: this task's ids run from 1 to 1.",
      isError: true,
    });
    expect((await output.execute({}, toolContext())).content).toContain("id: missing");
    expect((await output.execute({ id: 1, offset: 0 }, toolContext())).content).toContain(
      "offset: must be 1 or more",
    );
  });
});

describe("BashJobs' PowerShell commands", () => {
  test("keep their shell in runs.json, and what tells of one names it a PowerShell command", async () => {
    let finish!: () => void;
    const setup_ = await setup({
      operations: {
        bash: { exec: async () => ({ exitCode: 0 }) },
        powershell: {
          exec: (_command, _cwd, { onData }) => {
            onData(Buffer.from("started\n"));
            return new Promise((resolve) => {
              finish = () => resolve({ exitCode: 0 });
            });
          },
        },
      },
    });
    const { jobs, guard, dir } = setup_;
    const call = jobs.run("npm run build", {
      shell: "powershell",
      guard,
      timeoutMs: 120_000,
      wait: false,
      signal: new AbortController().signal,
    });
    await until(() => vi.getTimerCount() === 2);
    vi.advanceTimersByTime(YIELD_MS);
    expect((await call).content).toStartWith(
      "PowerShell command 1 is still running after 10 s, so it moved to the background.",
    );
    finish();
    await until(() => !jobs.running());
    const notices = jobs.takeEnded();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /^\[PowerShell command 1 ended with code 0 after [\d.]+ s\. bash_output with id 1 shows its output\.\]$/,
    );
    const output = await createBashOutputTool(jobs, ["powershell"]).execute(
      { id: 1 },
      toolContext(),
    );
    expect(output.content).toMatch(
      /^PowerShell command 1 ended with code 0 after [\d.]+ s\.\n\nstarted\n$/,
    );
    // Ids go on across both shells, and bash's runs carry no shell, as before.
    expect((await start(setup_, "npm test")).details).toMatchObject({ id: 2 });
    await jobs.flush();
    const { runs } = JSON.parse(readFileSync(join(dir, "runs.json"), "utf8"));
    expect(runs.map((run: { shell?: string }) => run.shell)).toEqual(["powershell", undefined]);
  });
});
