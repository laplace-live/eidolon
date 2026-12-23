// How a task she starts runs, ends and is reported to its chat, and goes on when she writes to it
// again; what a restart, a Stop, the lock and Assistant Mode's switch do to it; and that
// laplace-task's tasks are never touched.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  newTaskId,
  type TaskSnapshot,
  type TaskStatus,
  type TodoStatus,
  tasksDir,
} from "@eidolon/assistant";
import { acquireLock } from "@eidolon/config/lock";
import { ProviderHttpError, type UsageRecord } from "@eidolon/providers";
import { describe, expect, test, vi } from "vitest";
import { cutWaits } from "../../../../packages/config/test/cut-waits.ts";
import { STEER_PREFIX } from "../../src/local/api.ts";
import type { TaskManager } from "../../src/local/tasks/manager.ts";
import { deferred } from "../fakes.ts";
import {
  asked,
  bash,
  call,
  calls,
  ELSEWHERE,
  held,
  ORIGIN,
  onDisk,
  reach,
  refused,
  says,
  taskBench,
  toolNames,
  transcript,
  types,
  until,
  userLines,
} from "./tasks-harness.ts";

const bench = taskBench("auto");
const folder = (name: string) => join(bench.work, name);
const never = () => new Promise<void>(() => {});
const ls = (id: string) => call(id, "ls", { path: "." });

describe("a task she starts", () => {
  test("runs at once in its folder, which it makes, is billed as its own and is reported to its chat", async () => {
    bench.minds.cost = 0.25;
    bench.minds.script("Write hi", [
      calls([call("c1", "write", { path: "hi.txt", content: "hi\n" })], "Writing."),
      says("Wrote hi.txt."),
    ]);
    const tasks = await bench.booted();
    const started = await tasks.start(
      { goal: " Write hi ", folder: `${folder("site")}/` },
      ORIGIN,
      "Owner: 写个 hi 给我",
    );
    expect(started).toEqual({
      v: 1,
      id: expect.any(String),
      createdAt: bench.clock,
      status: "running",
      chat: ORIGIN,
      brief: { goal: "Write hi", folder: folder("site") },
      model: { account: "openrouter", model: "test/model" },
      grants: [],
      spendPauseUsd: 1,
      spentUsd: 0,
      files: { read: [], written: [] },
      asked: ["Owner: 写个 hi 给我"],
    });

    bench.clock += 5000;
    const ended = await reach(tasks, started.id, "succeeded");
    const file = join(folder("site"), "hi.txt");
    expect(readFileSync(file, "utf8")).toBe("hi\n");
    expect(ended).toMatchObject({
      outcome: { status: "succeeded", report: "Wrote hi.txt." },
      endedAt: bench.clock,
      spentUsd: 0.5,
      files: { read: [], written: [file] },
    });
    expect(types(started.id)).toEqual([
      "brief",
      "assistant",
      "tool-start",
      "tool-result",
      "assistant",
      "end",
    ]);
    expect(bench.minds.for("Write hi")[0]?.system).toContain("Owner: 写个 hi 给我");
    expect(bench.minds.records.map(({ source, session }) => ({ source, session }))).toEqual([
      { source: "task", session: started.id },
      { source: "task", session: started.id },
    ]);
    // A write in its own folder is nothing to review.
    expect(bench.minds.reviewed).toEqual([]);

    await until(async () => (await onDisk(started.id))?.reported === true);
    expect(await onDisk(started.id)).toEqual({ ...ended, reported: true });
    expect(bench.reports.map(({ id, status }) => [id, status])).toEqual([
      [started.id, "succeeded"],
    ]);
    expect(tasks.running()).toBe(0);
  });

  test("works in the home folder when she names none", async () => {
    vi.stubEnv("HOME", bench.work);
    vi.stubEnv("USERPROFILE", bench.work);
    const tasks = await bench.booted();
    const { id, brief } = await tasks.start({ goal: "Look around", folder: "  " }, ORIGIN);
    expect(brief).toEqual({ goal: "Look around", folder: bench.work });
    await reach(tasks, id, "succeeded");
  });

  test("shares a folder with other live tasks", async () => {
    bench.minds.script("One", [held(never())]);
    bench.minds.script("Two", [held(never())]);
    const tasks = await bench.booted();
    await tasks.start({ goal: "One", folder: folder("same") }, ORIGIN);
    await tasks.start({ goal: "Two", folder: folder("same") }, ELSEWHERE);
    await until(() => bench.minds.requests.length === 2);
    expect(tasks.running()).toBe(2);
  });

  test("is refused while Assistant Mode is off or not ready, without a goal, and in a folder no task may work in", async () => {
    vi.stubEnv("HOME", bench.work);
    vi.stubEnv("USERPROFILE", bench.work);
    writeFileSync(folder("notes.txt"), "notes\n");
    const tasks = await bench.booted();
    const start = async (goal: string, place: string) => {
      const { status, code, message } = await refused(tasks.start({ goal, folder: place }, ORIGIN));
      return [status, code, message];
    };

    bench.settings = { ...bench.settings, enabled: false };
    expect(tasks.ready()).toBe(false);
    expect(await start("Anything", folder("x"))).toEqual([
      409,
      "assistant-off",
      "Assistant Mode is off",
    ]);
    bench.settings = { ...bench.settings, enabled: true };
    bench.problem = "No provider fills ASSISTANT_PROVIDER";
    expect(tasks.ready()).toBe(false);
    expect(await start("Anything", folder("x"))).toEqual([
      409,
      "assistant-not-ready",
      "No provider fills ASSISTANT_PROVIDER",
    ]);
    bench.problem = null;
    expect(tasks.ready()).toBe(true);

    expect(await start("  ", folder("x"))).toEqual([400, "bad-request", "A task needs a goal"]);
    expect((await start("Tidy", "projects/x")).slice(0, 2)).toEqual([400, "invalid-path"]);
    expect(await start("Keys", "~/.ssh")).toEqual([
      400,
      "invalid-path",
      `No task may read ${folder(".ssh")}`,
    ]);
    expect(await start("In a file", folder("notes.txt"))).toEqual([
      400,
      "invalid-path",
      `${folder("notes.txt")} can't be a task's folder: it is a file`,
    ]);
    expect((await start("Under a file", join(folder("notes.txt"), "sub"))).slice(0, 2)).toEqual([
      400,
      "invalid-path",
    ]);

    expect(await tasks.list()).toEqual([]);
    expect(existsSync(tasksDir()) ? readdirSync(tasksDir()) : []).toEqual([]);
    expect(bench.minds.requests).toEqual([]);
  });

  test("runs on its kind's own model, or on Assistant Mode's when that one can't run, with a warning", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("ASSISTANT_CODING_MODEL", "test/coder");
    vi.stubEnv("ASSISTANT_RESEARCH_PROVIDER", "anthropic");
    const tasks = await bench.booted();
    const modelOf = async (goal: string, profile?: "coding" | "research") => {
      const { id } = await tasks.start(
        { goal, folder: folder(goal), ...(profile === undefined ? {} : { profile }) },
        ORIGIN,
      );
      const { profile: kept, model } = await reach(tasks, id, "succeeded");
      return [kept, model.model];
    };
    expect(await modelOf("Code", "coding")).toEqual(["coding", "test/coder"]);
    expect(await modelOf("Look up", "research")).toEqual(["research", "test/model"]);
    expect(await modelOf("Plain")).toEqual([undefined, "test/model"]);
    expect(bench.minds.requests.map((each) => each.model)).toEqual([
      "test/coder",
      "test/model",
      "test/model",
    ]);
    expect(bench.logs.lines()).toContain(
      "WARNING A research task runs on the assistant's model: Anthropic needs an API key: set ANTHROPIC_API_KEY in credentials.json or the environment",
    );
  });
});

describe("its run", () => {
  test("asks at each multiple of its spend pause: Allow goes on to the next, and Allow All ends the asking", async () => {
    bench.minds.cost = 0.6;
    bench.minds.script("Spend", [
      ...["l1", "l2", "l3", "l4", "l5", "l6"].map((id) => calls([ls(id)])),
      says("Spent it."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Spend", folder: folder("spend") }, ORIGIN);

    const first = await asked(tasks, id);
    expect(first).toMatchObject({ kind: "spend", at: bench.clock, spentUsd: 1.2 });
    await until(async () => (await onDisk(id))?.status === "waiting");
    expect((await onDisk(id))?.pending).toEqual(first);
    expect(tasks.running()).toBe(0);
    const on = await tasks.approve(id, { answer: "allow", pending: first.id });
    expect(on).toMatchObject({ status: "running", spendPauseUsd: 1, spendOkUsd: 1.2 });
    expect(on).not.toHaveProperty("pending");

    const second = await asked(tasks, id, first);
    if (second.kind !== "spend") throw new Error("expected a spend question");
    expect(second.spentUsd).toBeCloseTo(2.4);
    expect(await tasks.approve(id, { answer: "allow-all" })).toMatchObject({ spendPauseUsd: 0 });
    expect((await reach(tasks, id, "succeeded")).spentUsd).toBeCloseTo(4.2);
  });

  test("ends when the owner won't let it spend more", async () => {
    bench.minds.cost = 1.5;
    bench.minds.script("Dear", [calls([ls("l1")]), says("Never sent.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Dear", folder: folder("dear") }, ORIGIN);
    await asked(tasks, id);
    expect((await tasks.approve(id, { answer: "deny" })).status).toBe("cancelled");
    expect(bench.minds.for("Dear")).toHaveLength(1);
    expect(types(id).at(-1)).toBe("end");
  });

  test("goes on when a request can't be priced, its card saying why", async () => {
    bench.minds.cost = null;
    bench.minds.script("Unpriced", [calls([ls("l1")]), says("Done anyway.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Unpriced", folder: folder("u") }, ORIGIN);
    const ended = await reach(tasks, id, "succeeded");
    expect(ended.spentUsd).toBe(0);
    expect(ended.unpriced).toContain("test/model");
  });

  test("counts a search's cost toward its spend pause", async () => {
    bench.minds.cost = 0.25;
    bench.minds.script("Costly", [calls([call("s1", "web_search", { query: "node 24" })])]);
    const tasks = await bench.booted({
      searcher: (charge) => async () => {
        charge({
          role: "search",
          provider: "openrouter",
          model: "exa",
          units: { searches: 1 },
          costUsd: 0.8,
        } as UsageRecord);
        return { results: [], engine: "exa", searches: 1 };
      },
    });
    const { id } = await tasks.start({ goal: "Costly", folder: folder("costly") }, ORIGIN);
    // Before its second request: the first, then the search.
    expect(await asked(tasks, id)).toMatchObject({ kind: "spend", spentUsd: 1.05 });
    expect((await tasks.get(id)).external).toBe(true);
  });

  test("has web_search while the search role has an account with a key", async () => {
    const tasks = await bench.booted();
    const offered = async (goal: string) => {
      const { id } = await tasks.start({ goal, folder: folder(goal) }, ORIGIN);
      await reach(tasks, id, "succeeded");
      return toolNames(bench.minds.for(goal)[0]).filter((name) => name.startsWith("web_"));
    };
    expect(await offered("No account")).toEqual(["web_fetch"]);
    vi.stubEnv("ASSISTANT_SEARCH_PROVIDER", "openrouter");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(await offered("No key")).toEqual(["web_fetch"]);
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    expect(await offered("Keyed")).toEqual(["web_fetch", "web_search"]);
  });

  test("fails on a request that can't succeed, storing how it ended", async () => {
    bench.minds.script("Fail", [new ProviderHttpError("OpenRouter", 400, "No such model")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Fail", folder: folder("f") }, ORIGIN);
    const failed = await reach(tasks, id, "failed");
    expect(failed).toMatchObject({
      outcome: { status: "failed", error: "OpenRouter answered 400: No such model" },
      endedAt: bench.clock,
    });
    expect(types(id)).toEqual(["brief", "end"]);
    await until(() => bench.reports.length === 1);
    expect(bench.reports[0]?.status).toBe("failed");
  });

  test("that can't be set up fails its task rather than leaving it running", async () => {
    const tasks = await bench.booted({
      searcher: () => {
        throw new Error("The search role broke");
      },
    });
    const { id } = await tasks.start({ goal: "Broken", folder: folder("b") }, ORIGIN);
    expect((await reach(tasks, id, "failed")).outcome).toEqual({
      status: "failed",
      error: "The search role broke",
    });
    expect(types(id)).toEqual(["brief", "end"]);
  });

  test("keeps task.json in step: within a second while it streams, at once when it ends", async () => {
    const second = cutWaits((ms) => (ms > 500 && ms <= 1000 ? ms / 50 : ms));
    const open = deferred();
    bench.minds.script("Steps", [
      calls([
        call("c1", "write", { path: "a.txt", content: "a" }),
        call("t1", "todo", { items: [{ text: "Write a.txt", status: "done" }] }),
      ]),
      held(open.promise, says("Wrote a.txt.")),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Steps", folder: folder("steps") }, ORIGIN);
    await until(async () => (await onDisk(id))?.todo !== undefined, 3000);
    expect(await onDisk(id)).toMatchObject({
      status: "running",
      files: { written: [join(folder("steps"), "a.txt")] },
      todo: [{ text: "Write a.txt", status: "done" }],
    });
    // Whole again, so an end that waited for its second would come too late.
    second.mockRestore();
    open.resolve();
    await reach(tasks, id, "succeeded");
    await until(async () => (await onDisk(id))?.status === "succeeded", 500);
  });

  test("names its latest step: the tool a call started, and its path, url or pattern, else its JSON", async () => {
    const first = deferred();
    const second = deferred();
    const items = [{ text: "x".repeat(150), status: "done" }];
    bench.minds.script("Steps", [
      calls([call("w1", "write", { path: "a.txt", content: "a" })]),
      held(first.promise, calls([call("f1", "find", { pattern: "*.txt" })])),
      held(second.promise, calls([call("t1", "todo", { items })])),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Steps", folder: folder("steps") }, ORIGIN);
    await until(async () => (await tasks.get(id)).step !== undefined);
    expect((await tasks.get(id)).step).toEqual({ tool: "write", head: "a.txt" });
    first.resolve();
    await until(async () => (await tasks.get(id)).step?.tool === "find");
    expect((await tasks.get(id)).step).toEqual({ tool: "find", head: "*.txt" });
    second.resolve();
    const ended = await reach(tasks, id, "succeeded");
    expect(ended.step).toEqual({
      tool: "todo",
      head: `${JSON.stringify({ items }).slice(0, 120)}…`,
    });
  });
});

describe("her message", () => {
  const line = (text: string) => `${STEER_PREFIX}${text}`;
  const message = (text: string, call = "call-2") => ({ text, call });

  test("reaches a running task before its next step, kept in task.json until it has read it", async () => {
    const open = deferred();
    bench.minds.script("Steered", [held(open.promise, calls([ls("l1")])), says("Used tabs.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Steered", folder: folder("s") }, ORIGIN);
    await until(() => bench.minds.for("Steered").length === 1);

    const { snapshot, continued } = await tasks.message(id, {
      ...message("  Use tabs.  "),
      asked: "Owner: 用 tab",
    });
    expect(continued).toBe(false);
    expect(snapshot).toMatchObject({
      status: "running",
      chat: ORIGIN,
      inbox: [line("Use tabs.")],
      asked: ["Owner: 用 tab"],
    });
    expect((await onDisk(id))?.inbox).toEqual([line("Use tabs.")]);

    open.resolve();
    await reach(tasks, id, "succeeded");
    expect(userLines(bench.minds.for("Steered")[1]).at(-1)).toBe(line("Use tabs."));
    expect(types(id)).toEqual([
      "brief",
      "assistant",
      "tool-start",
      "tool-result",
      "steer",
      "assistant",
      "end",
    ]);
    await until(async () => (await onDisk(id))?.status === "succeeded");
    expect(await onDisk(id)).not.toHaveProperty("inbox");
  });

  test("takes an ended task up again where it was, on the model Settings has now, its next end reported as this call's", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    bench.minds.cost = 0.1;
    bench.minds.script("Page", [
      calls([call("w1", "write", { path: "index.html", content: "<p>Blue</p>" })]),
      says("Made a blue page. Red or green next?"),
      calls([call("w2", "write", { path: "index.html", content: "<p>Red</p>" })]),
      says("It's red now."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start(
      { goal: "Page", folder: folder("page") },
      ORIGIN,
      "Owner: 做个网页",
    );
    await until(async () => (await onDisk(id))?.reported === true);

    vi.stubEnv("ASSISTANT_MODEL", "test/newer");
    bench.clock += 60_000;
    const { snapshot, continued } = await tasks.message(id, {
      ...message("Red."),
      asked: "Assistant: 红的还是绿的？\nOwner: 红的",
    });
    expect(continued).toBe(true);
    expect(snapshot).toMatchObject({
      status: "running",
      chat: { ...ORIGIN, call: "call-2" },
      model: { model: "test/newer" },
      asked: ["Owner: 做个网页", "Assistant: 红的还是绿的？\nOwner: 红的"],
    });
    for (const gone of ["outcome", "endedAt", "reported"])
      expect(snapshot).not.toHaveProperty(gone);

    const ended = await reach(tasks, id, "succeeded");
    expect(ended.outcome).toEqual({ status: "succeeded", report: "It's red now." });
    expect(ended.spentUsd).toBeCloseTo(0.4);
    expect(readFileSync(join(folder("page"), "index.html"), "utf8")).toBe("<p>Red</p>");
    const [, , again] = bench.minds.for("Page");
    expect(JSON.stringify(again?.messages)).toContain("Made a blue page. Red or green next?");
    expect(userLines(again).at(-1)).toBe(line("Red."));
    expect(bench.minds.requests.map((each) => each.model)).toEqual([
      "test/model",
      "test/model",
      "test/newer",
      "test/newer",
    ]);
    await until(() => bench.reports.length === 2);
    expect(bench.reports.map((each) => each.chat?.call)).toEqual(["call-1", "call-2"]);
  });

  test("takes up a stopped task, and one that failed", async () => {
    bench.minds.script("Stopped", [held(never()), says("Went on.")]);
    bench.minds.script("Failed", [
      new ProviderHttpError("OpenRouter", 400, "No"),
      says("Went on."),
    ]);
    const tasks = await bench.booted();
    const stopped = await tasks.start({ goal: "Stopped", folder: folder("s") }, ORIGIN);
    await until(() => bench.minds.for("Stopped").length === 1);
    await tasks.cancel(stopped.id);
    const failed = await tasks.start({ goal: "Failed", folder: folder("f") }, ORIGIN);
    await reach(tasks, failed.id, "failed");
    for (const { id } of [stopped, failed]) {
      expect((await tasks.message(id, message("Go on."))).continued).toBe(true);
      expect((await reach(tasks, id, "succeeded")).outcome).toMatchObject({ report: "Went on." });
    }
  });

  test("resumes an interrupted task, which reads it first", async () => {
    const seeded = await bench.seed({ status: "interrupted" });
    bench.problem = "No key";
    const tasks = await bench.booted();
    const off = await refused(tasks.message(seeded.id, message("Use the old logo.")));
    expect(off.code).toBe("assistant-not-ready");
    expect(await tasks.get(seeded.id)).toEqual(seeded);

    bench.problem = null;
    const { continued } = await tasks.message(seeded.id, message("Use the old logo."));
    expect(continued).toBe(false);
    await reach(tasks, seeded.id, "succeeded");
    expect(userLines(bench.minds.for("Seeded")[0]).at(-1)).toBe(line("Use the old logo."));
    expect((await tasks.get(seeded.id)).chat).toEqual(ORIGIN);
  });

  test("that comes as a run ends takes the task up at once, under the call it had", async () => {
    const tasks = await bench.booted({
      changed: (snapshot) => {
        // As the run stores its report, before the manager hears it ended.
        if (told || snapshot.step === undefined || types(snapshot.id).at(-1) !== "end") return;
        told = true;
        sent.push(tasks.message(snapshot.id, message("One more thing.")));
      },
    });
    let told = false;
    const sent: ReturnType<TaskManager["message"]>[] = [];
    bench.minds.script("Late", [calls([ls("l1")]), says("Done."), says("Did that too.")]);
    const { id } = await tasks.start({ goal: "Late", folder: folder("late") }, ORIGIN);
    await until(() => bench.minds.for("Late").length === 3);
    expect((await sent[0])?.continued).toBe(false);
    const ended = await reach(tasks, id, "succeeded");
    expect(ended).toMatchObject({ chat: ORIGIN, outcome: { report: "Did that too." } });
    await until(() => bench.reports.length > 0);
    await delay(20);
    expect(bench.reports.map((each) => each.outcome)).toEqual([ended.outcome]);
  });

  test("that comes before a run's end is on disk takes the task up, and that end is still reported", async () => {
    bench.minds.script("Twice", [says("First."), says("Second.")]);
    const tasks = await bench.booted({
      changed: ({ id, status, chat }) => {
        if (status !== "succeeded" || chat?.call !== ORIGIN.call) return;
        queueMicrotask(() => void tasks.message(id, { text: "再改改", call: "c2" }));
      },
    });
    await tasks.start({ goal: "Twice", folder: folder("twice") }, ORIGIN);
    await until(() => bench.reports.length === 2);
    expect(bench.reports.map(({ chat, outcome }) => [chat?.call, outcome])).toEqual([
      [ORIGIN.call, { status: "succeeded", report: "First." }],
      ["c2", { status: "succeeded", report: "Second." }],
    ]);
  });

  test("is kept until its transcript holds it, so a stop between loses none", async () => {
    const lines = [line("Make it blue."), line("Use tabs.")];
    const seeded = await bench.seed({ status: "interrupted", held: true, inbox: lines });
    const first = await bench.booted();
    await first.continue(seeded.id);
    // The run takes both, then stores them one at a time: the server stops before the second.
    const queued = () =>
      first.snapshotsOf(ORIGIN.id).find((each) => each.id === seeded.id)?.inbox?.length;
    while (queued() === 2) await new Promise((resolve) => setImmediate(resolve));
    await first.stop();
    const kept = async () => [
      ...transcript(seeded.id).flatMap((entry) => (entry.type === "steer" ? [entry.text] : [])),
      ...((await onDisk(seeded.id))?.inbox ?? []),
    ];
    // An append the stop caught under way still lands, and drops its line from the inbox.
    await until(async () => JSON.stringify(await kept()) === JSON.stringify(lines), 2000);

    const second = await bench.booted();
    await reach(second, seeded.id, "succeeded");
    expect(userLines(bench.minds.for("Seeded").at(-1)).slice(1)).toEqual(lines);
  });

  test("is refused when it is empty or over 8,000 characters", async () => {
    bench.minds.script("Texts", [held(never())]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Texts", folder: folder("t") }, ORIGIN);
    expect(await refused(tasks.message(id, message(" \n ")))).toMatchObject({
      status: 400,
      code: "bad-request",
    });
    expect(await refused(tasks.message(id, message("x".repeat(8001))))).toMatchObject({
      status: 400,
      message: "The text to pass on is over 8,000 characters.",
    });
    expect(await tasks.get(id)).not.toHaveProperty("inbox");
    // Characters, not UTF-16 units or bytes.
    const wide = "😀".repeat(8000);
    expect((await tasks.message(id, message(wide))).snapshot.inbox).toEqual([line(wide)]);
    expect((await refused(tasks.message(newTaskId(), message("Anyone?")))).code).toBe(
      "unknown-task",
    );
  });
});

describe("a restart", () => {
  test("stopping interrupts a run, storing nothing more; the next start resumes it", async () => {
    const open = deferred();
    bench.minds.script("Long", [
      calls([call("c1", "write", { path: "part1.txt", content: "1" })]),
      held(open.promise, says("Never heard.")),
      says("Finished."),
    ]);
    const first = await bench.booted();
    const { id } = await first.start({ goal: "Long", folder: folder("long") }, ORIGIN);
    await until(() => bench.minds.for("Long").length === 2);

    await first.stop();
    expect(bench.minds.for("Long")[1]?.signal.aborted).toBe(true);
    expect((await onDisk(id))?.status).toBe("interrupted");
    const before = types(id);
    expect(before).toEqual(["brief", "assistant", "tool-start", "tool-result"]);
    open.resolve();
    await delay(20);
    expect(types(id)).toEqual(before);

    const second = await bench.booted();
    expect((await reach(second, id, "succeeded")).outcome).toEqual({
      status: "succeeded",
      report: "Finished.",
    });
    expect(types(id)).toEqual([...before, "resume", "assistant", "end"]);
    await until(() => bench.reports.length === 1);
  });

  test("a tasks folder that can't be read is logged, not taken for an empty one in silence", async () => {
    rmSync(tasksDir(), { recursive: true, force: true });
    writeFileSync(tasksDir(), "");
    const tasks = await bench.booted();
    expect(await tasks.list()).toEqual([]);
    const warned = `WARNING Tasks weren't read from ${tasksDir()}: ENOTDIR`;
    expect(bench.logs.lines().some((each) => each.startsWith(warned))).toBe(true);
  });

  test("a task a crash left running is interrupted, and waits for Continue while not ready", async () => {
    const seeded = await bench.seed({ status: "running" });
    bench.problem = "No key";
    const tasks = await bench.booted();
    expect((await tasks.get(seeded.id)).status).toBe("interrupted");
    expect((await onDisk(seeded.id))?.status).toBe("interrupted");
    expect(bench.minds.requests).toEqual([]);

    expect((await refused(tasks.continue(seeded.id))).code).toBe("assistant-not-ready");
    bench.problem = null;
    expect((await tasks.continue(seeded.id)).status).toBe("running");
    await reach(tasks, seeded.id, "succeeded");
    expect((await refused(tasks.continue(seeded.id))).code).toBe("not-interrupted");
  });

  test("a task a crash left running after its end was stored settles as it ended, never resumed", async () => {
    // The owner's Stop reached the transcript; the crash came before task.json caught up.
    const seeded = await bench.seed({ status: "running" }, [
      { type: "assistant", text: "", calls: [{ id: "c1", name: "write", arguments: {} }] },
      { type: "tool-start", callId: "c1", name: "write" },
      { type: "end", outcome: { status: "cancelled" } },
    ]);
    const tasks = await bench.booted();
    expect((await onDisk(seeded.id))?.outcome).toEqual({ status: "cancelled" });
    expect((await tasks.get(seeded.id)).status).toBe("cancelled");
    expect(bench.minds.requests).toEqual([]);
  });

  test("an ended task a crash caught being taken up again goes on with the line it was given", async () => {
    // Its MCP servers were still starting, so the new run had stored nothing after the old end.
    const seeded = await bench.seed(
      { status: "running", inbox: [`${STEER_PREFIX}Make it blue.`] },
      [
        { type: "assistant", text: "Done.", calls: [], finishReason: "stop" },
        { type: "end", outcome: { status: "succeeded", report: "Done." } },
      ],
    );
    bench.minds.script("Seeded", [says("It's blue now.")]);
    const tasks = await bench.booted();
    const ended = await reach(tasks, seeded.id, "succeeded");
    expect(ended.outcome).toEqual({ status: "succeeded", report: "It's blue now." });
    expect(userLines(bench.minds.for("Seeded")[0]).at(-1)).toBe(`${STEER_PREFIX}Make it blue.`);
  });

  test("a task an earlier version paused goes on once the owner continues it, past the spend it stopped at", async () => {
    // Written before a pause waited inside the run.
    const seeded = await bench.seed({ status: "running", spentUsd: 1.02 }, [
      { type: "assistant", text: "", calls: [ls("l1")] },
      { type: "tool-start", callId: "l1", name: "ls" },
      { type: "tool-result", callId: "l1", name: "ls", content: "", isError: false },
      { type: "pause", reason: "spend", detail: "Spent $1.02; it pauses at every $1.00." },
    ]);
    const tasks = await bench.booted();
    expect(await tasks.get(seeded.id)).toMatchObject({ status: "interrupted", held: true });
    expect(bench.minds.requests).toEqual([]);
    const on = await tasks.continue(seeded.id);
    expect(on).toMatchObject({ status: "running", spendOkUsd: 1.02 });
    expect(on).not.toHaveProperty("held");
    await reach(tasks, seeded.id, "succeeded");
  });

  test("a task another holder's lock holds is neither resumed nor stopped", async () => {
    const seeded = await bench.seed({ status: "interrupted" });
    const running = await bench.seed({ status: "running" });
    const release = acquireLock(`task:${seeded.id}`, "laplace-task");
    const releaseRunning = acquireLock(`task:${running.id}`, "laplace-task");
    try {
      const tasks = await bench.booted();
      expect((await tasks.get(seeded.id)).status).toBe("interrupted");
      // laplace-task runs it: no crash left it.
      expect((await onDisk(running.id))?.status).toBe("running");

      const locked = await refused(tasks.continue(seeded.id));
      expect([locked.status, locked.code]).toEqual([409, "task-locked"]);
      expect(locked.message).toContain("laplace-task");
      expect((await refused(tasks.cancel(running.id))).code).toBe("task-locked");

      release();
      await tasks.continue(seeded.id);
      await reach(tasks, seeded.id, "succeeded");
    } finally {
      release();
      releaseRunning();
    }
  });

  test("what a crash kept out of task.json is read back from the transcript: its files, and that it read outside content", async () => {
    // What a server killed within a second of its results leaves.
    const page = join(folder("seeded"), "index.html");
    const seeded = await bench.seed({ status: "running" }, [
      { type: "assistant", text: "", calls: [call("s1", "web_search", { query: "a page" })] },
      { type: "tool-start", callId: "s1", name: "web_search" },
      {
        type: "tool-result",
        callId: "s1",
        name: "web_search",
        content: "1. A page\nhttps://example.com/",
        isError: false,
      },
      {
        type: "assistant",
        text: "",
        calls: [call("w1", "write", { path: "index.html", content: "<p>Hi</p>" })],
      },
      { type: "tool-start", callId: "w1", name: "write" },
      {
        type: "tool-result",
        callId: "w1",
        name: "write",
        content: "Wrote index.html",
        isError: false,
        files: { written: [page] },
      },
    ]);
    const tasks = await bench.booted();
    const ended = await reach(tasks, seeded.id, "succeeded");
    expect(ended.files).toEqual({ read: [], written: [page] });
    expect(ended.external).toBe(true);
    await until(() => bench.reports.length === 1);
    expect(bench.reports[0]?.files.written).toEqual([page]);
  });
});

describe("stopping", () => {
  test("ends a running task, which stores its end; an ended task comes back as it is", async () => {
    bench.minds.script("Stop me", [held(never())]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Stop me", folder: folder("s") }, ORIGIN);
    await until(() => bench.minds.for("Stop me").length === 1);

    const stopped = await tasks.cancel(id);
    expect(stopped).toMatchObject({ status: "cancelled", outcome: { status: "cancelled" } });
    expect(bench.minds.for("Stop me")[0]?.signal.aborted).toBe(true);
    expect(types(id)).toEqual(["brief", "end"]);
    await until(async () => (await onDisk(id))?.reported === true);

    expect(await tasks.cancel(id)).toEqual({ ...stopped, reported: true });
    expect(types(id)).toEqual(["brief", "end"]);
    expect((await refused(tasks.continue(id))).code).toBe("not-interrupted");
    expect((await refused(tasks.approve(id, { answer: "allow" }))).code).toBe("nothing-pending");
    await delay(20);
    expect(bench.reports.map(({ status }) => status)).toEqual(["cancelled"]);
  });

  test("drops a line the task hadn't read, before the task has ended", async () => {
    bench.minds.script("Stop me", [held(never()), says("Went on.")]);
    const seen: TaskSnapshot[] = [];
    const tasks = await bench.booted({ changed: (snapshot) => seen.push(snapshot) });
    const { id } = await tasks.start({ goal: "Stop me", folder: folder("s") }, ORIGIN);
    await until(() => bench.minds.for("Stop me").length === 1);
    await tasks.message(id, { text: "Make it blue.", call: "call-2" });
    const stopped = await tasks.cancel(id);
    expect(stopped.status).toBe("cancelled");
    expect(stopped).not.toHaveProperty("inbox");
    expect(seen.findLast(({ status }) => status === "running")).not.toHaveProperty("inbox");
    expect(bench.minds.for("Stop me")).toHaveLength(1);
  });

  test("ends a task that waits for the owner, as a deleted chat and Assistant Mode off do", async () => {
    bench.minds.cost = 2;
    const tasks = await bench.booted();
    const ways: Record<string, (id: string) => Promise<unknown>> = {
      Stop: (id) => tasks.cancel(id),
      "A deleted chat": () => tasks.cancelChat(ORIGIN.id),
      "Assistant Mode off": async () => {
        bench.settings = { ...bench.settings, enabled: false };
        await tasks.modeChanged(false);
      },
    };
    const ended: Record<string, [TaskStatus, string | undefined]> = {};
    for (const [way, stop] of Object.entries(ways)) {
      bench.minds.script(way, [calls([ls("l1")]), says("Never asked.")]);
      const { id } = await tasks.start({ goal: way, folder: folder(way) }, ORIGIN);
      await asked(tasks, id);
      await stop(id);
      const { status, pending } = await tasks.get(id);
      expect(pending).toBeUndefined();
      ended[way] = [status, types(id).at(-1)];
    }
    expect(ended).toEqual({
      Stop: ["cancelled", "end"],
      "A deleted chat": ["cancelled", "end"],
      "Assistant Mode off": ["cancelled", "end"],
    });
    await until(() => bench.reports.length === 3);
  });

  test("a chat's tasks leaves every other chat's going", async () => {
    for (const goal of ["One", "Two", "Other"]) bench.minds.script(goal, [held(never())]);
    const tasks = await bench.booted();
    const one = await tasks.start({ goal: "One", folder: folder("1") }, ORIGIN);
    const two = await tasks.start({ goal: "Two", folder: folder("2") }, ORIGIN);
    const other = await tasks.start({ goal: "Other", folder: folder("3") }, ELSEWHERE);
    await tasks.cancelChat(ORIGIN.id);
    expect((await tasks.get(one.id)).status).toBe("cancelled");
    expect((await tasks.get(two.id)).status).toBe("cancelled");
    expect((await tasks.get(other.id)).status).toBe("running");
  });

  test("ends a task whose transcript is damaged: task.json says it is over", async () => {
    const seeded = await bench.seed({ held: true });
    const path = join(tasksDir(), seeded.id, "transcript.jsonl");
    writeFileSync(path, `not json\n${readFileSync(path, "utf8")}`);
    const tasks = await bench.booted();
    expect((await tasks.cancel(seeded.id)).status).toBe("cancelled");
    expect((await onDisk(seeded.id))?.status).toBe("cancelled");
    const warned = `WARNING Task ${seeded.id}'s end wasn't stored`;
    expect(bench.logs.lines().some((each) => each.startsWith(warned))).toBe(true);
  });

  test("by turning Assistant Mode off ends every live task, one being made included", async () => {
    bench.minds.script("A", [held(never())]);
    bench.minds.script("B", [held(never())]);
    const tasks = await bench.booted();
    const a = await tasks.start({ goal: "A", folder: folder("a") }, ORIGIN);
    const b = await tasks.start({ goal: "B", folder: folder("b") }, ELSEWHERE);
    await until(() => bench.minds.requests.length === 2);
    expect(tasks.running()).toBe(2);

    const making = tasks.start({ goal: "Late", folder: folder("late") }, ORIGIN);
    // Past its check of the mode, making its files.
    await delay(0);
    bench.settings = { ...bench.settings, enabled: false };
    await tasks.modeChanged(false);
    for (const { id } of [a, b, await making]) {
      expect((await tasks.get(id)).status).toBe("cancelled");
      expect((await onDisk(id))?.status).toBe("cancelled");
    }
    expect(tasks.running()).toBe(0);
    expect(bench.minds.for("Late")).toEqual([]);
    await until(() => bench.reports.length === 3);
  });
});

describe("reports", () => {
  test("a report that throws is tried again at the next start, and only until it lands", async () => {
    bench.reportError = new Error("the chat is busy");
    const first = await bench.booted();
    const { id } = await first.start({ goal: "Quick", folder: folder("q") }, ORIGIN);
    await until(() => bench.reports.length === 1);
    await first.stop();
    expect(await onDisk(id)).not.toHaveProperty("reported");
    expect(bench.logs.lines().some((each) => each.startsWith("ERROR") && each.includes(id))).toBe(
      true,
    );

    bench.reportError = null;
    const second = await bench.booted();
    await until(async () => (await onDisk(id))?.reported === true);
    expect(bench.reports.map((each) => each.id)).toEqual([id, id]);
    await second.stop();

    await bench.booted();
    await delay(30);
    expect(bench.reports).toHaveLength(2);
  });

  test("a start still reports an end whose task a line took up again before its turn came", async () => {
    const over = (report: string): Partial<TaskSnapshot> => ({
      status: "succeeded",
      outcome: { status: "succeeded", report },
      endedAt: bench.clock,
    });
    await bench.seed(over("One."));
    bench.clock++;
    const second = await bench.seed(over("Two."));
    bench.clock++;
    const busy = deferred();
    const reports: TaskSnapshot[] = [];
    bench.minds.script("Seeded", [held(never(), says("Never."))]);
    const tasks = await bench.booted({
      report: async (snapshot) => {
        reports.push(snapshot);
        if (reports.length === 1) await busy.promise;
      },
    });
    await tasks.message(second.id, { text: "再改改", call: "c2" });
    busy.resolve();
    await until(() => reports.length === 2);
    await delay(20);
    expect(reports[1]).toEqual(second);
    expect(await tasks.get(second.id)).not.toHaveProperty("reported");
  });

  test("laplace-task's tasks are never listed, marked, resumed or reported", async () => {
    const ended = await bench.seed({
      status: "succeeded",
      outcome: { status: "succeeded", report: "Done." },
      endedAt: bench.clock,
      chat: undefined,
    });
    const running = await bench.seed({ status: "running", chat: undefined });
    const interrupted = await bench.seed({ status: "interrupted", chat: undefined });
    const tasks = await bench.booted();
    await delay(30);

    expect(await tasks.list()).toEqual([]);
    for (const { id } of [ended, running, interrupted]) {
      expect((await refused(tasks.get(id))).code).toBe("unknown-task");
      expect((await refused(tasks.cancel(id))).code).toBe("unknown-task");
      expect((await refused(tasks.continue(id))).code).toBe("unknown-task");
    }
    await tasks.modeChanged(false);
    expect((await onDisk(running.id))?.status).toBe("running");
    expect((await onDisk(interrupted.id))?.status).toBe("interrupted");
    expect(await onDisk(ended.id)).not.toHaveProperty("reported");
    expect(bench.reports).toEqual([]);
    expect(bench.minds.requests).toEqual([]);
  });
});

describe("reading tasks", () => {
  test("lists the app's tasks newest first, or one chat's, and gives a chat's as they stand", async () => {
    for (const goal of ["First", "Second", "Third"]) bench.minds.script(goal, [held(never())]);
    const tasks = bench.manager();
    expect(tasks.snapshotsOf(ORIGIN.id)).toEqual([]);
    await tasks.boot();
    const first = await tasks.start({ goal: "First", folder: folder("1") }, ORIGIN);
    bench.clock += 1000;
    const second = await tasks.start({ goal: "Second", folder: folder("2") }, ELSEWHERE);
    bench.clock += 1000;
    const third = await tasks.start({ goal: "Third", folder: folder("3") }, ORIGIN);
    const ids = (list: readonly TaskSnapshot[]) => list.map((each) => each.id);
    expect(ids(await tasks.list())).toEqual([third.id, second.id, first.id]);
    expect(ids(await tasks.list({ chat: ORIGIN.id }))).toEqual([third.id, first.id]);
    expect(await tasks.list({ chat: "nope" })).toEqual([]);

    expect(ids(tasks.snapshotsOf(ORIGIN.id))).toEqual([first.id, third.id]);
    await tasks.cancel(first.id);
    expect(tasks.snapshotsOf(ORIGIN.id)[0]?.status).toBe("cancelled");
  });

  test("events: the transcript from an offset, then each line as it is stored, until the run stops", async () => {
    const first = deferred();
    const second = deferred();
    bench.minds.script("Watch", [
      held(first.promise, calls([call("c1", "write", { path: "w.txt", content: "w" })])),
      held(second.promise, says("Watched.")),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Watch", folder: folder("w") }, ORIGIN);
    await until(() => bench.minds.for("Watch").length === 1);

    const reader = (await tasks.events(id, 0)).getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readLines = async (count: number): Promise<void> => {
      while (text.split("\n").length - 1 < count) {
        const { value, done } = await reader.read();
        if (done) throw new Error("ended early");
        text += decoder.decode(value);
      }
    };
    await readLines(1);
    first.resolve();
    // Its first turn's lines, while the second request holds the run.
    await readLines(4);
    expect((await tasks.get(id)).status).toBe("running");
    second.resolve();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(text).toBe(readFileSync(join(tasksDir(), id, "transcript.jsonl"), "utf8"));
    expect(types(id).at(-1)).toBe("end");

    // From the middle: the lines after the offset, then the end, since it no longer runs.
    const firstLine = Buffer.byteLength(`${text.split("\n")[0]}\n`);
    expect(await new Response(await tasks.events(id, firstLine)).text()).toBe(
      text.slice(text.indexOf("\n") + 1),
    );
    const past = await refused(tasks.events(id, Buffer.byteLength(text) + 1));
    expect([past.status, past.code]).toEqual([416, "range-not-satisfiable"]);
    expect((await refused(tasks.events(newTaskId(), 0))).code).toBe("unknown-task");
  });

  test("events: a stream ends where the task waits for the owner, and one opened then has nothing to wait for", async () => {
    const first = deferred();
    bench.minds.script("Ask", [
      held(first.promise, calls([bash("b1", "printf x > x.txt")])),
      says("Done."),
    ]);
    const tasks = await bench.booted({ permissions: async () => "ask" });
    const { id } = await tasks.start({ goal: "Ask", folder: folder("a") }, ORIGIN);
    const before = new Response(await tasks.events(id, 0)).text();
    first.resolve();
    await asked(tasks, id);
    const text = await before;
    expect(text).toBe(readFileSync(join(tasksDir(), id, "transcript.jsonl"), "utf8"));
    const from = Buffer.byteLength(text);
    expect(await new Response(await tasks.events(id, from)).text()).toBe("");
    await tasks.approve(id, { answer: "allow" });
    const rest = await new Response(await tasks.events(id, from)).text();
    expect(text + rest).toBe(readFileSync(join(tasksDir(), id, "transcript.jsonl"), "utf8"));
    expect(types(id).at(-1)).toBe("end");
  });
});

describe("progress", () => {
  /** todo's arguments: a plan whose steps are in `statuses`. */
  const plan = (...statuses: TodoStatus[]) => ({
    items: statuses.map((status, n) => ({ text: `Step ${n + 1}`, status })),
  });
  const todo = (id: string, args: Record<string, unknown>) => calls([call(id, "todo", args)]);

  test("is told each time a todo result raises the plan's done count, and never for what a resume reads back", async () => {
    const items = plan("done", "in_progress", "pending").items;
    const seeded = await bench.seed({ todo: items }, [
      { type: "assistant", text: "", calls: [call("t1", "todo", { items })] },
      { type: "tool-start", callId: "t1", name: "todo" },
      {
        type: "tool-result",
        callId: "t1",
        name: "todo",
        content: "Todo list (1/3 done)",
        isError: false,
        details: { items },
      },
    ]);
    bench.minds.script("Seeded", [
      todo("t2", plan("done", "in_progress", "pending")),
      todo("t3", plan("in_progress", "pending", "pending")),
      todo("t4", { items: "not a list" }),
      todo("t5", plan("done", "done", "in_progress")),
      todo("t6", plan("done", "done", "done")),
      says("Done."),
    ]);
    const told: TaskSnapshot[] = [];
    const tasks = await bench.booted({ progress: (snapshot) => told.push(snapshot) });
    await reach(tasks, seeded.id, "succeeded");
    expect(told.map((each) => each.todo?.filter((item) => item.status === "done").length)).toEqual([
      2, 3,
    ]);
    expect(told[0]).toMatchObject({ id: seeded.id, status: "running" });
  });

  test("a hook that throws is logged, and the run goes on", async () => {
    bench.minds.script("Throws", [todo("t1", plan("done")), says("Done.")]);
    const tasks = await bench.booted({
      progress: () => {
        throw new Error("no call to tell");
      },
    });
    const { id } = await tasks.start({ goal: "Throws", folder: folder("t") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    expect(
      bench.logs
        .lines()
        .some((each) => each.startsWith("ERROR") && each.includes(`${id}'s progress wasn't told`)),
    ).toBe(true);
  });
});
