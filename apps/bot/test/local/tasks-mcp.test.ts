// A task's MCP servers through the manager, on the fake stdio server: each call's card and what
// lets it through, a server's resources, what mcp.json's switches do to a running task, and that
// every way a task ends kills its servers.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskPending } from "@eidolon/assistant";
import { dataHome, jsRuntime } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cutWaits } from "../../../../packages/config/test/cut-waits.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { deferred } from "../fakes.ts";
import {
  ALLOW,
  asked,
  asksOver,
  call,
  calls,
  gone,
  held,
  ORIGIN,
  onDisk,
  ran,
  reach,
  results,
  says,
  taskBench,
  toolNames,
  until,
} from "./tasks-harness.ts";

const FIXTURE = join(
  import.meta.dirname,
  "../../../../packages/assistant/test/fixtures/mcp-server.ts",
);
const ECHO = "mcp__fake__echo";
const FAIL = "mcp__fake__fail";
const READ = "read_mcp_resource";
const NOTES = "file:///notes.txt";
const MCP_JSON = () => join(dataHome(), "mcp.json");

const bench = taskBench("ask");
const folder = (name: string) => join(bench.work, name);
let umask = 0;
/** Every fake server's pid, so a test that fails can't leave one running. */
const spawned = new Set<number>();

beforeEach(() => {
  // So a mode the code asks for shows: a umask of 077 makes every file 0600 whatever it asks.
  umask = process.umask(0o022);
  ensureDataHome();
});

afterEach(() => {
  for (const pid of spawned) if (!gone(pid)) process.kill(pid, "SIGKILL");
  spawned.clear();
  process.umask(umask);
  rmSync(join(dataHome(), "mcp"), { recursive: true, force: true });
  rmSync(MCP_JSON(), { force: true });
  rmSync(join(dataHome(), "credentials.json"), { force: true });
});

/** The fake server's entry, on this runtime: its flags, then mcp.json's own fields. */
function fake(flags: readonly string[] = [], fields: Record<string, unknown> = {}) {
  const env = {
    ...jsRuntime().env,
    // Halves each start after the first, most of which is compiling the fixture.
    NODE_COMPILE_CACHE: join(dataHome(), "compile-cache"),
    ...(fields.env as Record<string, string> | undefined),
  };
  return { command: process.execPath, args: [FIXTURE, ...flags], ...fields, env };
}

/** mcp.json's reference to a secret named `name`. */
const ref = (name: string): string => `\${${name}}`;

function writeMcp(servers: Record<string, unknown>): void {
  writeFileSync(MCP_JSON(), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
}

/** The fake server's pid, and its child's, once its --pidfile names them. */
async function pidsOf(file: string): Promise<number[]> {
  await until(() => existsSync(file) && readFileSync(file, "utf8") !== "");
  const pids = JSON.parse(readFileSync(file, "utf8")) as number[];
  for (const pid of pids) spawned.add(pid);
  return pids;
}

/** Sends a server still up after its stdin closed SIGTERM within 25 ms rather than half a second. */
const hastenKills = () => cutWaits((ms) => (ms === 500 ? 25 : ms));

const echo = (id: string, text: string) => call(id, ECHO, { text });
const readNotes = (id: string) => call(id, READ, { server: "fake", uri: NOTES });

/** The question about echo saying `text` in call `id`. */
function echoAsked(id: string, text: string): TaskPending {
  return {
    kind: "approval",
    id: expect.any(String),
    at: bench.clock,
    call: id,
    action: {
      kind: "mcp",
      server: "fake",
      tool: "echo",
      args: [{ name: "text", head: text, chars: text.length, lines: 1 }],
      hint: "read-only",
    },
  };
}

describe("a call's card", () => {
  test("waits before the call reaches the server, naming the server, the tool, every argument with its size, and the server's hint", async () => {
    writeMcp({ fake: fake([], { tools: ["echo", "nested"] }) });
    const tree = { label: "root", children: [{ label: "a" }] };
    bench.minds.script("Ask", [calls([call("m1", "mcp__fake__nested", { tree })])]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Ask", folder: folder("ask") }, ORIGIN);
    expect(await asked(tasks, id)).toEqual({
      kind: "approval",
      id: expect.any(String),
      at: bench.clock,
      call: "m1",
      action: {
        kind: "mcp",
        server: "fake",
        tool: "nested",
        args: [
          {
            name: "tree",
            head: JSON.stringify(tree),
            chars: JSON.stringify(tree).length,
            lines: 1,
          },
        ],
        hint: "destructive",
      },
    });
    expect(ran(id)).toEqual([]);
    expect(toolNames(bench.minds.for("Ask")[0]).slice(-4)).toEqual([
      "todo",
      ECHO,
      "mcp__fake__nested",
      "codemode",
    ]);
  });

  test("lists every argument of a call with many long ones, each cut shorter, or refuses a call whose names alone don't fit", async () => {
    writeMcp({ fake: fake([], { tools: ["echo"] }) });
    const crowded: Record<string, unknown> = { text: "hi" };
    for (let n = 0; n < 40; n++) crowded[`${"k".repeat(400)}${n}`] = 1;
    const many: Record<string, unknown> = { text: "hi" };
    for (let n = 0; n < 60; n++) many[`part${n}`] = "奶".repeat(400);
    bench.minds.script("Many", [
      calls([call("m1", ECHO, crowded)]),
      calls([call("m2", ECHO, many)]),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Many", folder: folder("many") }, ORIGIN);
    const pending = await asked(tasks, id);
    expect(results(id)).toEqual([
      [
        "m1",
        "This call has too many arguments, or names too long, to show the owner. Make it with fewer.",
      ],
    ]);
    if (pending.kind !== "approval" || pending.action.kind !== "mcp") throw new Error("not MCP");
    const { args } = pending.action;
    expect(args.map((arg) => arg.name).sort()).toEqual(Object.keys(many).sort());
    expect(args.find((arg) => arg.name === "part0")).toMatchObject({ chars: 400 });
    expect(args.every((arg) => arg.head.length < 300)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(args))).toBeLessThanOrEqual(12 * 1024);
  });

  test("Deny refuses the same arguments from then on; others ask, and no refusal reads as outside content", async () => {
    writeMcp({ fake: fake([], { tools: ["echo"] }) });
    bench.minds.script("Deny", [
      calls([echo("m1", "no")]),
      calls([echo("m2", "no")]),
      calls([echo("m3", "yes")]),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Deny", folder: folder("deny") }, ORIGIN);
    const first = await asked(tasks, id);
    expect(first).toEqual(echoAsked("m1", "no"));
    await tasks.approve(id, { answer: "deny" });
    expect(await asked(tasks, id, first)).toEqual(echoAsked("m3", "yes"));
    expect(ran(id)).toEqual([]);
    expect((await tasks.get(id)).external).toBeUndefined();
    await tasks.approve(id, { answer: "allow" });
    const ended = await reach(tasks, id, "succeeded");
    expect(results(id).at(-1)).toEqual(["m3", "yes"]);
    expect(ended.external).toBe(true);
  });
});

describe("what lets a call through", () => {
  test("a tool in its server's alwaysAllow runs at every level, whatever the task has read; Settings can take it back", async () => {
    writeMcp({ fake: fake([], { tools: ["echo", "fail"], alwaysAllow: ["echo", "fail"] }) });
    const revoked = deferred();
    bench.minds.script("Always", [
      calls([call("m1", FAIL, {})]),
      calls([echo("m2", "hi")]),
      held(revoked.promise, calls([echo("m3", "hi")])),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Always", folder: folder("always") }, ORIGIN);
    await until(() => results(id).length === 2);
    expect(results(id)).toEqual([
      ["m1", "it broke"],
      ["m2", "hi"],
    ]);
    // An MCP server's error is outside content too.
    expect((await tasks.get(id)).external).toBe(true);

    await tasks.changeMcpServer("fake", { revoke: "echo" });
    revoked.resolve();
    expect(await asked(tasks, id)).toEqual(echoAsked("m3", "hi"));
    expect(JSON.parse(readFileSync(MCP_JSON(), "utf8")).mcpServers.fake.alwaysAllow).toEqual([
      "fail",
    ]);
  });

  test("Full Access runs every call unreviewed", async () => {
    writeMcp({ fake: fake([], { tools: ["echo"] }) });
    bench.minds.script("Full", [calls([echo("m1", "hi")]), says("Done.")]);
    const tasks = await bench.booted({ permissions: async () => "full" });
    const { id } = await tasks.start({ goal: "Full", folder: folder("full") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    expect(results(id)).toEqual([["m1", "hi"]]);
    expect(bench.minds.reviewed).toEqual([]);
  });

  test("Approve for Me reviews a call with its arguments, and asks unreviewed about one too long to see whole", async () => {
    writeMcp({ fake: fake([], { tools: ["echo"] }) });
    bench.minds.review = (prompt) => (prompt.includes("secret") ? asksOver("send") : ALLOW);
    bench.minds.script("Auto", [
      calls([echo("m1", "hi")]),
      calls([echo("m2", "secret")]),
      calls([echo("m3", "z".repeat(25_000))]),
    ]);
    const tasks = await bench.booted({ permissions: async () => "auto" });
    const { id } = await tasks.start({ goal: "Auto", folder: folder("auto") }, ORIGIN);
    const first = await asked(tasks, id);
    expect(first).toEqual({ ...echoAsked("m2", "secret"), review: "send" });
    expect(results(id)).toEqual([["m1", "hi"]]);
    expect(bench.minds.reviewed[0]?.split("\n").at(-1)).toBe(
      JSON.stringify({
        kind: "mcp",
        server: "fake",
        tool: "echo",
        arguments: { text: "hi" },
        hint: "read-only",
      }),
    );
    await tasks.approve(id, { answer: "deny" });
    expect(await asked(tasks, id, first)).toMatchObject({ call: "m3", review: "unclear" });
    expect(bench.minds.reviewed).toHaveLength(2);
  });
});

describe("a server's resources", () => {
  test("are read as a call to the server that has them, and listed unasked", async () => {
    writeMcp({ fake: fake(["--resources"], { tools: [] }) });
    bench.minds.script("Read", [
      calls([call("l1", "list_mcp_resources", {})]),
      calls([readNotes("r1")]),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Read", folder: folder("read") }, ORIGIN);
    expect(await asked(tasks, id)).toMatchObject({
      call: "r1",
      action: {
        kind: "mcp",
        server: "fake",
        tool: READ,
        args: [
          { name: "server", head: "fake", chars: 4, lines: 1 },
          { name: "uri", head: NOTES, chars: NOTES.length, lines: 1 },
        ],
      },
    });
    expect(ran(id)).toEqual(["l1"]);
    // What a list returns is outside content.
    expect((await tasks.get(id)).external).toBe(true);
    // mcp.json's tools leaves out every tool of the server's, but not its resources.
    expect(toolNames(bench.minds.for("Read")[0]).slice(-5)).toEqual([
      "todo",
      "list_mcp_resources",
      "list_mcp_resource_templates",
      READ,
      "codemode",
    ]);
    await tasks.approve(id, { answer: "allow" });
    await reach(tasks, id, "succeeded");
    expect(results(id)[1]).toEqual(["r1", "Notes from the fake."]);
  });
});

test("a server turned off in Settings, or taken out of mcp.json, has a running task's next call refused", async () => {
  writeMcp({ fake: fake([], { tools: ["echo"], alwaysAllow: ["echo"] }) });
  const turnedOff = deferred();
  const takenOut = deferred();
  bench.minds.script("Off", [
    calls([echo("m1", "on")]),
    held(turnedOff.promise, calls([echo("m2", "off")])),
    held(takenOut.promise, calls([echo("m3", "gone")])),
    says("Done."),
  ]);
  const tasks = await bench.booted({ permissions: async () => "full" });
  const { id } = await tasks.start({ goal: "Off", folder: folder("off") }, ORIGIN);
  await until(() => results(id).length === 1);
  await tasks.changeMcpServer("fake", { enabled: false });
  turnedOff.resolve();
  await until(() => results(id).length === 2);
  writeMcp({});
  takenOut.resolve();
  await reach(tasks, id, "succeeded");
  const off = "The owner turned off the MCP server fake; don't call its tools again.";
  expect(results(id)).toEqual([
    ["m1", "on"],
    ["m2", off],
    ["m3", off],
  ]);
});

describe("the servers' lives", () => {
  test("start at a run in the data home's mcp folder, live through its questions, die once it ends, and start anew when it goes on", async () => {
    hastenKills();
    const pidfile = folder("fake.pid");
    writeMcp({ fake: fake(["--child", "--pidfile", pidfile], { tools: ["echo", "env"] }) });
    bench.minds.script("Lives", [
      calls([call("m1", "mcp__fake__env", {})]),
      calls([echo("m2", "still here")]),
      says("Done."),
      calls([echo("m3", "back")]),
      says("Done."),
    ]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Lives", folder: folder("lives") }, ORIGIN);
    const first = await asked(tasks, id);
    const [pid = 0, child = 0] = await pidsOf(pidfile);
    await tasks.approve(id, { answer: "allow" });
    await asked(tasks, id, first);
    expect([gone(pid), gone(child)]).toEqual([false, false]);
    const env = JSON.parse(results(id)[0]?.[1] ?? "{}") as { cwd: string; names: string[] };
    expect(env.cwd).toBe(realpathSync(join(dataHome(), "mcp")));
    expect(statSync(join(dataHome(), "mcp")).mode & 0o777).toBe(0o700);
    expect(env.names).not.toContain("ASSISTANT_PROVIDER");

    await tasks.approve(id, { answer: "allow-all" });
    await reach(tasks, id, "succeeded");
    await until(() => gone(pid) && gone(child));
    expect(results(id).at(-1)).toEqual(["m2", "still here"]);

    rmSync(pidfile);
    await tasks.message(id, { text: "Once more.", call: "call-2" });
    expect((await pidsOf(pidfile))[0]).not.toBe(pid);
    await reach(tasks, id, "succeeded");
    expect(results(id).at(-1)).toEqual(["m3", "back"]);
  });

  test("Stop, a deleted chat and Assistant Mode off each kill a waiting task's servers", async () => {
    const tasks = await bench.booted();
    for (const [n, end] of [
      [1, (id: string) => tasks.cancel(id)],
      [2, () => tasks.cancelChat(ORIGIN.id)],
      [3, () => tasks.modeChanged(false)],
    ] as const) {
      bench.settings = { ...bench.settings, enabled: true };
      const pidfile = folder(`fake-${n}.pid`);
      writeMcp({ fake: fake(["--pidfile", pidfile], { tools: ["echo"] }) });
      bench.minds.script(`End ${n}`, [calls([echo("m1", "hi")])]);
      const { id } = await tasks.start({ goal: `End ${n}`, folder: folder(`end${n}`) }, ORIGIN);
      await asked(tasks, id);
      const [pid = 0] = await pidsOf(pidfile);
      expect(gone(pid)).toBe(false);
      if (n === 3) bench.settings = { ...bench.settings, enabled: false };
      await end(id);
      expect((await tasks.get(id)).status).toBe("cancelled");
      await until(() => gone(pid));
    }
  });

  test("the server's stop kills them, and the task, resumed at the next start, starts its servers anew", async () => {
    const pidfile = folder("fake.pid");
    writeMcp({ fake: fake(["--pidfile", pidfile], { tools: ["echo"], alwaysAllow: ["echo"] }) });
    bench.minds.script("Resumed", [
      held(new Promise(() => {})),
      calls([echo("m1", "back")]),
      says("Done."),
    ]);
    const first = await bench.booted();
    const { id } = await first.start({ goal: "Resumed", folder: folder("resumed") }, ORIGIN);
    const [before = 0] = await pidsOf(pidfile);
    await until(() => bench.minds.for("Resumed").length === 1);
    await first.stop();
    expect(gone(before)).toBe(true);
    expect((await onDisk(id))?.status).toBe("interrupted");

    rmSync(pidfile);
    const second = await bench.booted();
    expect((await pidsOf(pidfile))[0]).not.toBe(before);
    await reach(second, id, "succeeded");
    expect(results(id)).toEqual([["m1", "back"]]);
  });

  test("Stop, or Assistant Mode off, while a server hangs starting ends the task within a second, and its processes", async () => {
    hastenKills();
    const tasks = await bench.booted();
    for (const [n, end] of [
      [1, (id: string) => tasks.cancel(id)],
      [2, () => tasks.modeChanged(false)],
    ] as const) {
      const pidfile = folder(`hang-${n}.pid`);
      writeMcp({ slow: fake(["--hang", "--child", "--pidfile", pidfile], { timeout: 30 }) });
      const { id } = await tasks.start({ goal: `Hang ${n}`, folder: folder(`hang${n}`) }, ORIGIN);
      const [pid = 0, child = 0] = await pidsOf(pidfile);
      if (n === 2) bench.settings = { ...bench.settings, enabled: false };
      const at = Date.now();
      await end(id);
      expect(Date.now() - at).toBeLessThan(1000);
      const stopped = await tasks.get(id);
      expect(stopped.status).toBe("cancelled");
      // It was stopped, not a server that failed.
      expect(stopped).not.toHaveProperty("mcp");
      await until(() => gone(pid) && gone(child), 1000);
      expect(bench.minds.for(`Hang ${n}`)).toEqual([]);
    }
  });

  test("a server that can't start, a disabled one and a broken entry leave the task its other servers, the card saying why", async () => {
    writeMcp({
      fake: fake([], { tools: ["echo"] }),
      locked: fake(["--pidfile", folder("never.pid")], { env: { TOKEN: ref("MISSING_TOKEN") } }),
      off: fake(["--pidfile", folder("off.pid")], { enabled: false }),
      broken: { command: "x", cwd: "relative" },
    });
    bench.minds.script("Partial", [calls([echo("m1", "hi")])]);
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Partial", folder: folder("partial") }, ORIGIN);
    expect(await asked(tasks, id)).toEqual(echoAsked("m1", "hi"));
    expect((await tasks.get(id)).mcp).toEqual({
      failed: [
        {
          server: "broken",
          error: 'server "broken": cwd must be an absolute path or start with ~/',
        },
        {
          server: "locked",
          error:
            "locked needs MISSING_TOKEN: set it in credentials.json's mcpSecrets or in the environment",
        },
      ],
    });
    expect(existsSync(folder("never.pid"))).toBe(false);
    expect(existsSync(folder("off.pid"))).toBe(false);
    expect(
      toolNames(bench.minds.for("Partial")[0]).filter((name) => name.startsWith("mcp__")),
    ).toEqual([ECHO]);
  });

  test("an mcp.json that doesn't parse leaves the task without servers, its card saying why; a missing one says nothing", async () => {
    writeFileSync(MCP_JSON(), "{ not json");
    const tasks = await bench.booted();
    const unparsed = await tasks.start({ goal: "Unparsed", folder: folder("unparsed") }, ORIGIN);
    expect((await reach(tasks, unparsed.id, "succeeded")).mcp).toEqual({
      failed: [{ error: `${MCP_JSON()} isn't valid JSON` }],
    });
    rmSync(MCP_JSON());
    const none = await tasks.start({ goal: "None", folder: folder("none") }, ORIGIN);
    expect(await reach(tasks, none.id, "succeeded")).not.toHaveProperty("mcp");
    expect(existsSync(join(dataHome(), "mcp"))).toBe(false);
  });
});
