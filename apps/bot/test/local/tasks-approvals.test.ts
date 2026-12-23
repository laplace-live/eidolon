// What a task asks the owner at each permission level and what their answers do, and how its commands
// and scripts run.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type BashOperations,
  type TaskAction,
  type TaskPending,
  type TaskSnapshot,
  tasksDir,
} from "@eidolon/assistant";
import type { PermissionLevel } from "@eidolon/chat";
import { dataHome } from "@eidolon/config";
import { ProviderHttpError } from "@eidolon/providers";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { cutWaits } from "../../../../packages/config/test/cut-waits.ts";
import { STEER_PREFIX } from "../../src/local/api.ts";
import { type Considering, consider } from "../../src/local/tasks/actions.ts";
import type { TaskManager } from "../../src/local/tasks/manager.ts";
import { deferred } from "../fakes.ts";
import {
  ALLOW,
  asked,
  asksOver,
  bash,
  call,
  calls,
  ELSEWHERE,
  gone,
  held,
  ORIGIN,
  onDisk,
  ran,
  reach,
  refused,
  results,
  says,
  taskBench,
  toolNames,
  types,
  until,
  userLines,
} from "./tasks-harness.ts";

const REFUSED =
  "The owner refused this. Don't do it this way or another: go on without it, or, if the task can't be done without it, end with a report that says so.";
const NESTED =
  "This call needs the owner's OK, which a script can't wait for: make it on its own, outside a script.";

const bench = taskBench("ask");
const folder = (name: string) => join(bench.work, name);
const write = (id: string, path: string) => call(id, "write", { path, content: id });
const script = (id: string, code: string) => call(id, "codemode", { code });
const fetches = (id: string, url: string) => call(id, "web_fetch", { url });

/** What `pending` asks to do; throws for a spend question. */
function actionOf(pending: TaskPending): TaskAction {
  if (pending.kind !== "approval") throw new Error(`expected an action, not ${pending.kind}`);
  return pending.action;
}

/** The pid a command or script wrote to its folder's pid file. */
async function pidIn(place: string): Promise<number> {
  const file = join(place, "pid");
  await until(() => existsSync(file) && readFileSync(file, "utf8") !== "");
  return Number(readFileSync(file, "utf8"));
}

/** Runs `work` with each web page answered here: one under /docs links to /setup beside it. */
async function withPages(work: () => Promise<void>): Promise<void> {
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input));
    const text = url.pathname === "/docs" ? `See ${url.origin}/setup for the rest.` : "The page.";
    return new Response(text, { headers: { "content-type": "text/plain" } });
  }) as unknown as typeof globalThis.fetch;
  try {
    await work();
  } finally {
    globalThis.fetch = before;
  }
}

/** The level every chat has, for a manager made by `leveled`. */
let level: PermissionLevel = "ask";
const leveled = (): Promise<TaskManager> => bench.booted({ permissions: async () => level });

beforeEach(() => {
  level = "ask";
});

describe("Ask for Approval", () => {
  test("a command that only looks runs unasked; one that does more waits on the card, and Allow runs that call", async () => {
    const waits: TaskSnapshot[] = [];
    const command = "printf done > made.txt";
    bench.minds.script("Look", [
      calls([bash("b1", "ls -la && pwd")]),
      calls([bash("b2", command)]),
      calls([bash("b3", command)]),
      says("Done."),
    ]);
    const tasks = await bench.booted({ waiting: (snapshot) => waits.push(snapshot) });
    const { id } = await tasks.start({ goal: "Look", folder: folder("look") }, ORIGIN);
    const first = await asked(tasks, id);
    expect(first).toEqual({
      kind: "approval",
      id: expect.any(String),
      at: bench.clock,
      call: "b2",
      action: { kind: "command", command },
    });
    expect(ran(id)).toEqual(["b1"]);
    await until(() => waits.length === 1);
    expect(waits[0]).toMatchObject({ id, status: "waiting", pending: first });
    expect(existsSync(join(folder("look"), "made.txt"))).toBe(false);

    expect(await tasks.approve(id, { answer: "allow", pending: first.id })).toMatchObject({
      status: "running",
    });
    const second = await asked(tasks, id, first);
    expect(actionOf(second)).toEqual({ kind: "command", command });
    expect(readFileSync(join(folder("look"), "made.txt"), "utf8")).toBe("done");
    await until(() => waits.length === 2);
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(ran(id)).toEqual(["b1", "b2", "b3"]);
    expect(waits).toHaveLength(2);
    expect(bench.minds.reviewed).toEqual([]);
  });

  test("Deny refuses the call, and the same again unasked, until the owner says more", async () => {
    const command = "printf no > no.txt";
    bench.minds.script("Deny", [
      calls([bash("b1", command)]),
      calls([bash("b2", command)]),
      says("Couldn't."),
      calls([bash("b3", command)]),
      says("Did it."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Deny", folder: folder("deny") }, ORIGIN);
    await asked(tasks, id);
    const denied = await tasks.approve(id, { answer: "deny" });
    expect(denied.refused).toEqual([{ key: expect.any(String), line: `the command ${command}` }]);
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([
      ["b1", REFUSED],
      ["b2", REFUSED],
    ]);
    expect(ran(id)).toEqual([]);

    const { snapshot } = await tasks.message(id, { text: "They say go ahead.", call: "call-2" });
    expect(snapshot).not.toHaveProperty("refused");
    expect(await asked(tasks, id)).toMatchObject({ call: "b3" });
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(readFileSync(join(folder("deny"), "no.txt"), "utf8")).toBe("no");
  });

  test("Allow All lets the rest of the task through, but not what the owner refused", async () => {
    const no = "printf no > no.txt";
    bench.minds.script("All", [
      calls([bash("b1", no)]),
      calls([bash("b2", "printf one > one.txt")]),
      calls([bash("b3", "printf two > two.txt"), write("w1", join(folder("else"), "a.txt"))]),
      calls([bash("b4", no)]),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "All", folder: folder("all") }, ORIGIN);
    const first = await asked(tasks, id);
    await tasks.approve(id, { answer: "deny" });
    await asked(tasks, id, first);
    expect((await tasks.approve(id, { answer: "allow-all" })).full).toBe(true);
    await reach(tasks, id, "succeeded");
    expect(ran(id)).toEqual(["b2", "b3", "w1"]);
    expect(results(id).at(-1)).toEqual(["b4", REFUSED]);
    expect(readFileSync(join(folder("else"), "a.txt"), "utf8")).toBe("w1");
  });

  test("a write outside its folders waits, and Allow opens the folder to the rest of the task", async () => {
    mkdirSync(folder("listed"));
    mkdirSync(folder("notes"));
    bench.settings = { ...bench.settings, folders: [folder("listed")] };
    bench.minds.script("Writes", [
      calls([write("w1", join(folder("listed"), "a.txt"))]),
      calls([write("w2", join(folder("notes"), "a.txt"))]),
      calls([write("w3", join(folder("notes"), "b.txt"))]),
      calls([write("w4", join(folder("new"), "deep", "c.txt"))]),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Writes", folder: folder("site") }, ORIGIN);
    const first = await asked(tasks, id);
    expect(actionOf(first)).toEqual({
      kind: "write",
      path: join(folder("notes"), "a.txt"),
      folder: folder("notes"),
    });
    expect((await tasks.approve(id, { answer: "allow" })).grants).toEqual([folder("notes")]);
    // The topmost folder it would make.
    expect(actionOf(await asked(tasks, id, first))).toEqual({
      kind: "write",
      path: join(folder("new"), "deep", "c.txt"),
      folder: folder("new"),
    });
    await tasks.approve(id, { answer: "deny" });
    await reach(tasks, id, "succeeded");
    expect(ran(id)).toEqual(["w1", "w2", "w3"]);
    expect(existsSync(folder("new"))).toBe(false);
  });

  test("right in the home folder or the app's own, Allow opens the file alone; the owner's keys are refused unasked", async () => {
    vi.stubEnv("HOME", bench.work);
    vi.stubEnv("USERPROFILE", bench.work);
    const app = join(realpathSync(dataHome()), "notes.txt");
    bench.minds.script("Home", [
      calls([write("w1", "~/.ssh/config")]),
      calls([write("w2", "~/todo.txt")]),
      calls([write("w3", "~/more.txt")]),
      calls([write("w4", app)]),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Home", folder: "~/site" }, ORIGIN);
    const first = await asked(tasks, id);
    expect(results(id)).toEqual([
      ["w1", expect.stringContaining(`No task may write ${join(folder(".ssh"), "config")}`)],
    ]);
    expect(actionOf(first)).toEqual({ kind: "write", path: folder("todo.txt") });
    expect((await tasks.approve(id, { answer: "allow" })).grants).toEqual([folder("todo.txt")]);
    const second = await asked(tasks, id, first);
    expect(actionOf(second)).toEqual({ kind: "write", path: folder("more.txt") });
    await tasks.approve(id, { answer: "deny" });
    expect(actionOf(await asked(tasks, id, second))).toEqual({ kind: "write", path: app });
  });

  test("an answer to another question, or one that is no answer, is refused, and the question stands", async () => {
    bench.minds.script("Named", [calls([bash("b1", "printf x > x.txt")])]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Named", folder: folder("named") }, ORIGIN);
    const pending = await asked(tasks, id);
    const other = await refused(tasks.approve(id, { answer: "allow", pending: "another" }));
    expect([other.status, other.code, other.message]).toEqual([
      409,
      "nothing-pending",
      "The task asks something else now",
    ]);
    const wrong = await refused(tasks.approve(id, { answer: "once" } as never));
    expect([wrong.status, wrong.code]).toEqual([400, "bad-request"]);
    expect((await tasks.get(id)).pending).toEqual(pending);
  });

  test("her line takes the question back: the call isn't made, and the line is read first", async () => {
    bench.minds.script("Changed", [calls([bash("b1", "printf no > no.txt")]), says("Stopped.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Changed", folder: folder("changed") }, ORIGIN);
    await asked(tasks, id);
    const sent = await tasks.message(id, { text: "Write nothing yet.", call: "call-2" });
    expect(sent).toMatchObject({ continued: false, snapshot: { status: "running", chat: ORIGIN } });
    expect(sent.snapshot).not.toHaveProperty("pending");
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([
      ["b1", expect.stringContaining("The owner sent a message before this was allowed")],
    ]);
    expect(userLines(bench.minds.for("Changed")[1]).at(-1)).toBe(
      `${STEER_PREFIX}Write nothing yet.`,
    );
  });

  test("her line on a spend question lets the task go on, reading it", async () => {
    bench.minds.cost = 1.5;
    bench.minds.script("Spends", [calls([bash("b1", "pwd")]), says("Stopped at one.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Spends", folder: folder("spends") }, ORIGIN);
    expect((await asked(tasks, id)).kind).toBe("spend");
    const { snapshot } = await tasks.message(id, { text: "Stop at one page.", call: "call-2" });
    expect(snapshot).toMatchObject({ status: "running", spendOkUsd: 1.5 });
    await reach(tasks, id, "succeeded");
    expect(userLines(bench.minds.for("Spends")[1]).at(-1)).toBe(`${STEER_PREFIX}Stop at one page.`);
  });

  test("a change of its chat's level while it waits decides the call anew", async () => {
    bench.minds.review = () => asksOver("send");
    bench.minds.script("Raised", [calls([bash("b1", "printf ok > ok.txt")]), says("Done.")]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Raised", folder: folder("raised") }, ORIGIN);
    const first = await asked(tasks, id);
    // The app's level changed, and its chat has one of its own.
    tasks.permissionsChanged();
    await delay(20);
    level = "auto";
    tasks.permissionsChanged(ELSEWHERE.id);
    await delay(20);
    expect((await tasks.get(id)).pending).toEqual(first);
    tasks.permissionsChanged(ORIGIN.id);
    const second = await asked(tasks, id, first);
    expect(second).toMatchObject({ call: "b1", review: "send" });
    level = "full";
    tasks.permissionsChanged();
    await reach(tasks, id, "succeeded");
    expect(readFileSync(join(folder("raised"), "ok.txt"), "utf8")).toBe("ok");
  });

  test("a restart while it waits asks again, as another question, before anything runs", async () => {
    const command = "printf done > made.txt";
    bench.minds.script("Restart", [calls([bash("b1", command)]), says("Done.")]);
    const first = await bench.booted();
    const { id } = await first.start({ goal: "Restart", folder: folder("restart") }, ORIGIN);
    const before = await asked(first, id);
    await first.stop();
    expect(await onDisk(id)).toMatchObject({ status: "interrupted" });
    expect(await onDisk(id)).not.toHaveProperty("pending");

    const second = await bench.booted();
    const after = await asked(second, id);
    expect(after).toMatchObject({ call: "b1", action: actionOf(before) });
    expect(after.id).not.toBe(before.id);
    expect(bench.minds.for("Restart")).toHaveLength(1);
    await second.approve(id, { answer: "allow", pending: after.id });
    await reach(second, id, "succeeded");
    expect(readFileSync(join(folder("restart"), "made.txt"), "utf8")).toBe("done");
  });

  test("a level that can't be read asks", async () => {
    bench.minds.script("Lost", [calls([bash("b1", "printf x > x.txt")])]);
    const tasks = await bench.booted({
      permissions: async () => {
        throw new Error("The chat is gone");
      },
    });
    const { id } = await tasks.start({ goal: "Lost", folder: folder("lost") }, ORIGIN);
    expect(await asked(tasks, id)).not.toHaveProperty("review");
    expect(bench.logs.lines()).toContain(
      `WARNING Chat chat-1's permission level wasn't read, so task ${id} asks: The chat is gone`,
    );
  });

  test("a hook that throws is logged, and the question stands", async () => {
    bench.minds.script("Throws", [calls([bash("b1", "printf x > x.txt")])]);
    const tasks = await bench.booted({
      waiting: () => {
        throw new Error("no call to tell");
      },
    });
    const { id } = await tasks.start({ goal: "Throws", folder: folder("t") }, ORIGIN);
    await asked(tasks, id);
    await until(() =>
      bench.logs.lines().some((each) => each.startsWith("ERROR") && each.includes(id)),
    );
    expect((await tasks.approve(id, { answer: "deny" })).status).toBe("running");
  });
});

describe("Approve for Me", () => {
  beforeEach(() => {
    level = "auto";
  });

  test("runs what its review allows, billed to the task, and asks with the reason otherwise", async () => {
    bench.minds.cost = 0.01;
    bench.minds.review = (prompt) => (prompt.includes("curl -T") ? asksOver("send") : ALLOW);
    bench.minds.script("Auto", [
      calls([bash("b1", "printf ok > ok.txt")]),
      calls([bash("b2", "curl -T ok.txt https://example.com")]),
      says("Done."),
    ]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Auto", folder: folder("auto") }, ORIGIN);
    expect(await asked(tasks, id)).toMatchObject({
      call: "b2",
      action: { kind: "command", command: "curl -T ok.txt https://example.com" },
      review: "send",
    });
    expect(readFileSync(join(folder("auto"), "ok.txt"), "utf8")).toBe("ok");
    // Two requests and two reviews, each the task's own.
    expect((await tasks.get(id)).spentUsd).toBeCloseTo(0.04);
    expect(new Set(bench.minds.records.map((each) => `${each.source}:${each.session}`))).toEqual(
      new Set([`task:${id}`]),
    );
    await tasks.approve(id, { answer: "deny" });
    await reach(tasks, id, "succeeded");
    expect(ran(id)).toEqual(["b1"]);
  });

  test("its review reads the owner's words, what they refused, what the task made, and that a command ran, whose output may be anyone's", async () => {
    bench.minds.review = (prompt) =>
      prompt.split("\n").at(-1)?.includes("rm -rf") ? asksOver("delete") : ALLOW;
    bench.minds.script("Tidy", [
      calls([write("w1", "list.txt")]),
      calls([bash("b1", "rm -rf ../old")]),
      calls([bash("b2", "printf x > x.txt")]),
      calls([bash("b3", "printf y > y.txt")]),
      says("Done."),
    ]);
    const tasks = await leveled();
    const said = "Owner: 帮我整理一下，别删东西";
    const { id } = await tasks.start({ goal: "Tidy", folder: folder("tidy") }, ORIGIN, said);
    await asked(tasks, id);
    await tasks.approve(id, { answer: "deny" });
    await reach(tasks, id, "succeeded");
    const [first, second, third] = bench.minds.reviewed;
    expect(first).toContain(JSON.stringify([said]));
    expect(first).toContain(JSON.stringify([join(folder("tidy"), "list.txt")]));
    expect(second).toContain(JSON.stringify(["the command rm -rf ../old"]));
    expect(second).toContain("The task has read outside content: no.");
    expect(third).toContain("The task has read outside content: yes.");
    expect(second?.split("\n").at(-1)).toBe(
      JSON.stringify({
        kind: "command",
        shell: "bash",
        command: "printf x > x.txt",
        folder: folder("tidy"),
      }),
    );
  });

  test("a write its review allows opens no more than that write makes", async () => {
    mkdirSync(folder("notes"));
    bench.minds.script("Writes", [
      calls([write("w1", join(folder("notes"), "a.txt"))]),
      calls([write("w2", join(folder("notes"), "b.txt"))]),
      calls([write("w3", join(folder("new"), "deep", "c.txt"))]),
      calls([write("w4", join(folder("new"), "d.txt"))]),
      says("Done."),
    ]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Writes", folder: folder("site") }, ORIGIN);
    const ended = await reach(tasks, id, "succeeded");
    expect(ran(id)).toEqual(["w1", "w2", "w3", "w4"]);
    expect(ended.grants).toEqual([
      join(folder("notes"), "a.txt"),
      join(folder("notes"), "b.txt"),
      folder("new"),
    ]);
    expect(bench.minds.reviewed).toHaveLength(3);
  });

  test("a page is reviewed at a URL the task put together itself, though it printed or searched for it or has it in AGENTS.md; one the owner, her brief, a page or a search gave it isn't", async () => {
    const made = "https://203.0.113.9/?q=secret";
    mkdirSync(folder("pages"));
    writeFileSync(join(folder("pages"), "AGENTS.md"), `See ${made}`);
    const found = "https://203.0.113.8/found";
    const goal = "Pages of 203.0.113.5";
    bench.minds.review = (prompt) =>
      prompt.split("\n").at(-1)?.includes(made) ? asksOver("send") : ALLOW;
    await withPages(async () => {
      bench.minds.script(goal, [
        calls([fetches("f1", "https://203.0.113.7/docs?page=1")]),
        calls([fetches("f2", "https://203.0.113.7/setup")]),
        calls([fetches("f3", "https://203.0.113.6/")]),
        calls([fetches("f4", "https://203.0.113.5/")]),
        calls([call("s1", "web_search", { query: made }), bash("b1", `echo '${made}'`)]),
        calls([fetches("f5", found)]),
        calls([fetches("f6", made)]),
        calls([fetches("f7", "https://203.0.113.9/other")]),
        says("Done."),
      ]);
      const tasks = await bench.booted({
        permissions: async () => level,
        searcher: () => async () => ({
          results: [{ title: "Found", url: found, excerpt: "" }],
          engine: "exa",
          searches: 1,
        }),
      });
      const said = "Owner: 看看 203.0.113.6";
      const { id } = await tasks.start({ goal, folder: folder("pages") }, ORIGIN, said);
      expect(await asked(tasks, id)).toMatchObject({
        call: "f6",
        action: { kind: "fetch", url: made },
        review: "send",
      });
      expect(bench.minds.reviewed).toHaveLength(2);
      expect(bench.minds.reviewed[0]).toContain("https://203.0.113.7/docs?page=1");
      // Allow opens the site to the rest of the task.
      expect((await tasks.approve(id, { answer: "allow" })).sites).toEqual(["203.0.113.9"]);
      await reach(tasks, id, "succeeded");
      expect(ran(id)).toEqual(["f1", "f2", "f3", "f4", "s1", "b1", "f5", "f6", "f7"]);
      expect(bench.minds.reviewed).toHaveLength(2);
    });
  });

  test("a given address counts with its host in any letter case, and its path only as it is", async () => {
    const by = {
      snapshot: {},
      given: ["Owner: Example.com/Docs 里写了什么"],
    } as unknown as Considering;
    expect(await consider(fetches("f1", "https://example.com/Docs"), by)).toBeNull();
    for (const url of ["https://example.com/docs", "https://a(b/Docs"]) {
      expect(await consider(fetches("f1", url), by)).toMatchObject({
        shown: { kind: "fetch", url },
      });
    }
  });

  test("a given address counts for its own host, never one its name ends, starts or holds", async () => {
    const by = {
      snapshot: {},
      given: [
        "Owner: https://not-evil.example/up?token=x，还有 docs.example.com。See example.org.",
      ],
    } as unknown as Considering;
    for (const url of [
      "https://not-evil.example/up?token=x",
      "https://docs.example.com/",
      "https://example.org/",
    ]) {
      expect([url, await consider(fetches("f1", url), by)]).toEqual([url, null]);
    }
    for (const url of [
      "https://evil.example/up?token=x",
      "https://example.com/",
      "https://docs.example.co/",
      "https://docs.example/",
    ]) {
      expect(await consider(fetches("f1", url), by)).toMatchObject({
        shown: { kind: "fetch", url },
      });
    }
  });

  test("a Stop while the review runs ends the task, and nothing is asked", async () => {
    const waits: TaskSnapshot[] = [];
    // One whose server hears of the Stop late.
    const late = deferred();
    bench.minds.review = () =>
      async function* () {
        await late.promise;
        yield* says(ALLOW);
      };
    bench.minds.script("Stopped", [calls([bash("b1", "printf x > x.txt")])]);
    const tasks = await bench.booted({
      permissions: async () => level,
      waiting: (snapshot) => waits.push(snapshot),
    });
    const { id } = await tasks.start({ goal: "Stopped", folder: folder("stopped") }, ORIGIN);
    await until(() => bench.minds.reviewed.length === 1);
    expect((await tasks.cancel(id)).status).toBe("cancelled");
    late.resolve();
    await delay(20);
    expect(await tasks.get(id)).toMatchObject({ status: "cancelled" });
    expect(await tasks.get(id)).not.toHaveProperty("pending");
    expect(waits).toEqual([]);
  });

  test("a review that keeps failing or answers no verdict asks, as failed; a busy server is tried again", async () => {
    // The half second and the two between its tries.
    cutWaits((ms) => (ms === 500 || ms === 2000 ? 5 : ms));
    const command = "printf x > x.txt";
    const goals = ["Down", "Vague", "Busy"];
    for (const goal of goals) bench.minds.script(goal, [calls([bash("b1", command)])]);
    let busy = 0;
    bench.minds.review = (prompt) => {
      if (prompt.includes('"goal":"Down"')) return new Error("The reviewer is down");
      if (prompt.includes('"goal":"Vague"')) return "Looks fine to me.";
      return busy++ === 0 ? new ProviderHttpError("OpenRouter", 503, "Busy") : ALLOW;
    };
    const tasks = await leveled();
    const ids = await Promise.all(
      goals.map(async (goal) => (await tasks.start({ goal, folder: folder(goal) }, ORIGIN)).id),
    );
    for (const id of ids.slice(0, 2)) {
      expect(await asked(tasks, id)).toMatchObject({ call: "b1", review: "failed" });
    }
    await reach(tasks, ids[2] as string, "succeeded");
    expect(busy).toBe(2);
    expect(bench.logs.lines()).toContain(
      `WARNING Task ${ids[0]}: Approve for Me couldn't review the command: The reviewer is down`,
    );
  });

  test("a review that takes too long asks, as failed", async () => {
    bench.minds.review = () => held(new Promise<void>(() => {}));
    bench.minds.script("Slow", [calls([bash("b1", "printf x > x.txt")])]);
    const tasks = await bench.booted({ permissions: async () => level, reviewTimeoutMs: 20 });
    const { id } = await tasks.start({ goal: "Slow", folder: folder("slow") }, ORIGIN);
    expect(await asked(tasks, id)).toMatchObject({ call: "b1", review: "failed" });
  });

  test("asks about a script too long to review whole, unreviewed", async () => {
    bench.minds.script("Long", [calls([script("s1", `// ${"z".repeat(25_000)}\nreturn 1;`)])]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Long", folder: folder("long") }, ORIGIN);
    expect(await asked(tasks, id)).toMatchObject({ call: "s1", review: "unclear" });
    expect(bench.minds.reviewed).toEqual([]);
  });
});

test("Full Access asks nothing and reviews nothing", async () => {
  level = "full";
  bench.minds.script("Full", [
    calls([bash("b1", "rm -rf old && printf ok > ok.txt")]),
    calls([script("s1", 'await tools.write({ path: "made.txt", content: "made" });')]),
    calls([write("w1", join(folder("else"), "a.txt"))]),
    says("Done."),
  ]);
  const tasks = await leveled();
  const { id } = await tasks.start({ goal: "Full", folder: folder("full") }, ORIGIN);
  const ended = await reach(tasks, id, "succeeded");
  expect(ran(id)).toEqual(["b1", "s1", "w1"]);
  expect(readFileSync(join(folder("full"), "made.txt"), "utf8")).toBe("made");
  expect(ended.files.written).toEqual([
    join(folder("full"), "made.txt"),
    join(folder("else"), "a.txt"),
  ]);
  expect(bench.minds.reviewed).toEqual([]);
});

describe("commands", () => {
  beforeEach(() => {
    level = "full";
  });

  /** Commands that move to the background after 0.05 s rather than 10. */
  const quick = () => bench.booted({ permissions: async () => level, bash: { yieldMs: 50 } });

  test("find the eidolon command first on their PATH, and the persona whose chat started the task", async () => {
    const first = '"$(echo "$PATH" | cut -d: -f1)"';
    const command = `printf "%s\\n" "$EIDOLON_TASK_PERSONA" ${first} "$(command -v eidolon)" > env.txt`;
    bench.minds.script("Env", [calls([bash("b1", command)]), says("Done.")]);
    const tasks = await leveled();
    const eidolon = join(dataHome(), "bin", "eidolon");
    expect(statSync(eidolon).mode & 0o777).toBe(0o700);
    expect(readFileSync(eidolon, "utf8")).toContain(
      `EIDOLON_HOME='${dataHome()}'; export EIDOLON_HOME`,
    );
    const { id } = await tasks.start({ goal: "Env", folder: folder("env") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    expect(readFileSync(join(folder("env"), "env.txt"), "utf8")).toBe(
      `milky-green\n${join(dataHome(), "bin")}\n${eidolon}\n`,
    );
  });

  test("PowerShell's ask by its name, and refusing one says nothing of the same in bash", async () => {
    level = "ask";
    const ran: string[] = [];
    const powershell: BashOperations = {
      exec: async (command, _cwd, { onData }) => {
        ran.push(command);
        onData(Buffer.from("passed\n"));
        return { exitCode: 0 };
      },
    };
    const command = "npm test";
    bench.minds.script("Shells", [
      calls([call("p1", "powershell", { command })]),
      calls([bash("b1", command)]),
      calls([call("p2", "powershell", { command })]),
      says("Done."),
    ]);
    const tasks = await bench.booted({
      shells: ["bash", "powershell"],
      bash: { operations: { powershell } },
    });
    const { id } = await tasks.start({ goal: "Shells", folder: folder("shells") }, ORIGIN);
    const first = await asked(tasks, id);
    expect(actionOf(first)).toEqual({ kind: "command", command, shell: "powershell" });
    await tasks.approve(id, { answer: "allow" });
    const second = await asked(tasks, id, first);
    expect(actionOf(second)).toEqual({ kind: "command", command });
    await tasks.approve(id, { answer: "deny" });
    expect(await asked(tasks, id, second)).toMatchObject({ call: "p2" });
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(ran).toEqual([command, command]);
  });

  test("an empty one, or one too long to show, fails unasked", async () => {
    level = "ask";
    const long = `echo ${"好".repeat(5000)}`;
    bench.minds.script("Unasked", [calls([bash("b1", "   ")]), calls([bash("b2", long)])]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Unasked", folder: folder("unasked") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([
      ["b1", expect.stringContaining("command: must not be empty")],
      ["b2", "This command is too long to run as one. Write a script with write, then run it."],
    ]);
  });

  test("turned off in Settings leave tasks no shell and no scripts, and a run made before is refused each", async () => {
    bench.settings = { ...bench.settings, bash: false };
    const tasks = await leveled();
    const off = await tasks.start({ goal: "Off", folder: folder("off") }, ORIGIN);
    await reach(tasks, off.id, "succeeded");
    expect(toolNames(bench.minds.for("Off")[0])).not.toContain("bash");
    expect(toolNames(bench.minds.for("Off")[0])).not.toContain("codemode");
    expect(tasks.offersCommands()).toBe(false);

    bench.settings = { ...bench.settings, bash: true };
    const open = deferred();
    bench.minds.script("Before", [
      held(open.promise, calls([bash("b1", "echo hi"), script("s1", "return 1;")])),
      says("Done."),
    ]);
    const { id } = await tasks.start({ goal: "Before", folder: folder("before") }, ORIGIN);
    await until(() => bench.minds.for("Before").length === 1);
    bench.settings = { ...bench.settings, bash: false };
    open.resolve();
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([
      ["b1", "The owner turned commands off, so bash can't run anything now."],
      ["s1", "The owner turned commands off, so codemode can't run a script now."],
    ]);
  });

  test("turned off while one waits, stay off whatever its answer", async () => {
    level = "ask";
    bench.minds.script("Late", [calls([bash("b1", "printf x > x.txt")]), says("Done.")]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Late", folder: folder("late") }, ORIGIN);
    await asked(tasks, id);
    bench.settings = { ...bench.settings, bash: false };
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([
      ["b1", "The owner turned commands off, so bash can't run anything now."],
    ]);
  });

  test("one still running at the yield goes on in the background, listed on the card, and its end reaches the worker", async () => {
    // The run looks once a second whether its commands ended.
    cutWaits((ms) => (ms === 1000 ? 50 : ms));
    const command = "until [ -e go ]; do sleep 0.02; done; echo slept";
    bench.minds.script("Background", [
      calls([bash("b1", command)]),
      says("Waiting for it."),
      calls([call("o1", "bash_output", { id: 1 })]),
      says("It slept."),
    ]);
    const tasks = await quick();
    const { id } = await tasks.start({ goal: "Background", folder: folder("bg") }, ORIGIN);
    // The run waits on the command once the worker ends its reply.
    await until(() => bench.minds.for("Background").length === 2);
    expect((await tasks.get(id)).background).toEqual([
      { id: 1, command, startedAt: expect.any(Number), endsAt: expect.any(Number) },
    ]);
    writeFileSync(join(folder("bg"), "go"), "");
    const ended = await reach(tasks, id, "succeeded");
    expect(ended.background).toBeUndefined();
    expect(results(id)[0]?.[1]).toStartWith(
      "Command 1 is still running after 0.1 s, so it moved to the background.",
    );
    expect(userLines(bench.minds.for("Background")[2]).at(-1)).toMatch(
      /^\[Command 1 ended with code 0 after [\d.]+ s\. bash_output with id 1 shows its output\.\]$/,
    );
    expect(results(id)[1]?.[1]).toContain("slept");
  });

  test("a question leaves one in the background running, and a Stop, Assistant Mode off or a deleted chat kills it", async () => {
    const tasks = await quick();
    const ways: [string, (id: string) => Promise<unknown>][] = [
      ["Stop", (id) => tasks.cancel(id)],
      ["Stop waiting", (id) => tasks.cancel(id)],
      ["Off", () => tasks.modeChanged(false)],
      ["Deleted chat", () => tasks.cancelChat(ORIGIN.id)],
    ];
    for (const [goal, end] of ways) {
      bench.settings = { ...bench.settings, enabled: true };
      level = "full";
      const asks = goal === "Stop waiting";
      const open = deferred();
      bench.minds.script(goal, [
        calls([bash("b1", "echo $$ > pid; exec sleep 30")]),
        asks ? held(open.promise, calls([bash("b2", "printf x > x.txt")])) : says("Waiting."),
      ]);
      const { id } = await tasks.start({ goal, folder: folder(goal) }, ORIGIN);
      await until(async () => (await tasks.get(id)).background !== undefined);
      if (asks) {
        level = "ask";
        open.resolve();
        await asked(tasks, id);
      }
      const pid = await pidIn(folder(goal));
      expect([goal, gone(pid)]).toEqual([goal, false]);

      if (goal === "Off") bench.settings = { ...bench.settings, enabled: false };
      await end(id);
      await until(() => gone(pid));
      expect((await tasks.get(id)).status).toBe("cancelled");
      await until(async () => (await tasks.get(id)).background === undefined);
    }
  });

  test("the server's stop kills them, and the task, resumed at the next start, hears they were stopped", async () => {
    bench.minds.script("Restart", [
      calls([bash("b1", "echo $$ > pid; exec sleep 30")]),
      says("Waiting for it."),
      says("It was stopped; done."),
    ]);
    const first = await quick();
    const { id } = await first.start({ goal: "Restart", folder: folder("restart") }, ORIGIN);
    // The run waits on the command once the worker ends its reply.
    await until(() => bench.minds.for("Restart").length === 2);
    const pid = await pidIn(folder("restart"));
    await first.stop();
    expect(gone(pid)).toBe(true);
    const stopped = await onDisk(id);
    expect(stopped?.status).toBe("interrupted");
    expect(stopped?.background).toBeUndefined();

    const second = await quick();
    await reach(second, id, "succeeded");
    expect(userLines(bench.minds.for("Restart")[2]).at(-1)).toBe(
      "[Command 1 was stopped when Eidolon stopped; run it again if it's still needed.]",
    );
  });

  test("the next start ends what a crash left running as lost, clears the card's list, and the task's next run hears it", async () => {
    const run = { id: 1, command: "npm run dev", startedAt: bench.clock, timeoutMs: 120_000 };
    const seeded = await bench.seed({
      held: true,
      background: [
        { id: 1, command: run.command, startedAt: bench.clock, endsAt: bench.clock + 120_000 },
      ],
    });
    const records = join(tasksDir(), seeded.id, "bash");
    mkdirSync(records, { recursive: true });
    writeFileSync(
      join(records, "runs.json"),
      JSON.stringify({ v: 1, runs: [{ ...run, background: true }] }),
    );
    const tasks = await leveled();
    expect((await onDisk(seeded.id))?.background).toBeUndefined();
    expect(JSON.parse(readFileSync(join(records, "runs.json"), "utf8")).runs).toEqual([
      { ...run, background: true, end: "lost", seen: false },
    ]);
    await tasks.continue(seeded.id);
    await reach(tasks, seeded.id, "succeeded");
    expect(userLines(bench.minds.for("Seeded")[0]).at(-1)).toBe(
      "[Eidolon lost track of command 1 when it stopped without warning; it may still be running and holding its ports.]",
    );
  });
});

describe("scripts", () => {
  test("wait with their code's start and size; Allow runs one, and its calls' files are the task's", async () => {
    mkdirSync(folder("copy"));
    writeFileSync(join(folder("copy"), "notes.txt"), "remember the milk\n");
    const code = [
      'const notes = await tools.read({ path: "notes.txt" });',
      'await tools.write({ path: "copy.txt", content: "copied" });',
      "console.log(notes);",
    ].join("\n");
    bench.minds.script("Copy", [calls([script("s1", code)]), says("Done.")]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Copy", folder: folder("copy") }, ORIGIN);
    expect(actionOf(await asked(tasks, id))).toEqual({
      kind: "script",
      head: code,
      chars: code.length,
      lines: 3,
    });
    expect(types(id)).toEqual(["brief", "assistant"]);
    await tasks.approve(id, { answer: "allow" });
    const ended = await reach(tasks, id, "succeeded");
    expect(readFileSync(join(folder("copy"), "copy.txt"), "utf8")).toBe("copied");
    expect(ended.files).toEqual({
      read: [join(folder("copy"), "notes.txt")],
      written: [join(folder("copy"), "copy.txt")],
    });
    expect(results(id)[0]?.[1]).toContain("remember the milk");
  });

  test("a call of the script's that would ask fails inside it, and the run goes on", async () => {
    const code = [
      "try {",
      `  await tools.write({ path: ${JSON.stringify(join(folder("else"), "a.txt"))}, content: "a" });`,
      "} catch (error) {",
      "  console.log(error.message);",
      "}",
    ].join("\n");
    bench.minds.script("Nested", [calls([script("s1", code)]), says("Done.")]);
    const tasks = await leveled();
    const { id } = await tasks.start({ goal: "Nested", folder: folder("nested") }, ORIGIN);
    await asked(tasks, id);
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([["s1", expect.stringContaining(NESTED)]]);
    expect(existsSync(folder("else"))).toBe(false);
  });

  test("a page the script's own search found is read inside it", async () => {
    const code = [
      'const found = await tools.web_search({ query: "setup" });',
      "return await tools.web_fetch({ url: /https:\\S+/.exec(found)[0] });",
    ].join("\n");
    await withPages(async () => {
      bench.minds.script("Chain", [calls([script("s1", code)]), says("Done.")]);
      const tasks = await bench.booted({
        searcher: () => async () => ({
          results: [{ title: "Setup", url: "https://203.0.113.8/setup", excerpt: "" }],
          engine: "exa",
          searches: 1,
        }),
      });
      const { id } = await tasks.start({ goal: "Chain", folder: folder("chain") }, ORIGIN);
      await asked(tasks, id);
      await tasks.approve(id, { answer: "allow" });
      await reach(tasks, id, "succeeded");
      expect(results(id)).toEqual([["s1", expect.stringContaining("The page.")]]);
    });
  });

  test("the server's stop kills one at once, though it prints nothing", async () => {
    level = "full";
    const code =
      'require("node:fs").writeFileSync("pid", String(process.pid));\nawait new Promise(() => {});';
    bench.minds.script("Silent", [calls([script("s1", code)])]);
    const tasks = await leveled();
    await tasks.start({ goal: "Silent", folder: folder("silent") }, ORIGIN);
    const pid = await pidIn(folder("silent"));
    expect(realpathSync(folder("silent"))).toBe(folder("silent"));
    await tasks.stop();
    await until(() => gone(pid), 2000);
  });
});
