// A task's MCP servers against a fake server on stdio (fixtures/mcp-server.ts), run on this Node.
// Every session a case opens is closed after it, and every pid a case checks is one it started.
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { jsRuntime } from "@eidolon/config";
import type { TaskToolResult } from "@eidolon/engine";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { buildTaskPrompt } from "../src/index.ts";
import type { CallToolResult } from "../src/mcp/protocol/content.ts";
import type { Tool } from "../src/mcp/protocol/types.ts";
import { MCP_RESOURCE_GUIDELINE } from "../src/mcp/resources.ts";
import {
  LIST_MCP_RESOURCE_TEMPLATES_TOOL,
  LIST_MCP_RESOURCES_TOOL,
  type McpSecrets,
  parseMcpConfig,
  READ_MCP_RESOURCE_TOOL,
} from "../src/mcp/servers.ts";
import { McpSession, nodeShim } from "../src/mcp/session.ts";
import {
  capMcpTools,
  convertMcpResult,
  MCP_GUIDELINE,
  mcpArgumentList,
  mcpToolSchema,
  nameMcpTools,
} from "../src/mcp/tools.ts";
import { plainFixture } from "./mcp-fixtures.ts";
import { folderGuard, removeTempFolders, tempFolder, toolContext } from "./tool-folder.ts";
import { alive, deadWithin, holdTimeouts, killAlive, releaseTimeouts, until } from "./waits.ts";

const TOKEN = "EIDOLON_MCP_TEST_TOKEN";
const SECRET = "EIDOLON_MCP_TEST_SECRET";

/** `${NAME}`, as mcp.json refers to a secret. */
const ref = (name: string) => `\${${name}}`;

let fakeServer: string;

/** An mcp.json entry that runs the fake server with `flags`, on this runtime. */
function fake(flags: string[] = [], entry: Record<string, unknown> = {}): Record<string, unknown> {
  const env = { ...jsRuntime().env, ...(entry.env as Record<string, string> | undefined) };
  return { command: process.execPath, args: [fakeServer, ...flags], ...entry, env };
}

interface Opened {
  readonly session: McpSession;
  /** The data home, whose mcp/ the servers start in. */
  readonly home: string;
  /** The task's folder. */
  readonly folder: string;
}

interface OpenOptions {
  readonly secrets?: McpSecrets;
  readonly signal?: AbortSignal;
  readonly text?: string;
  readonly folder?: string;
}

/** Opens a session that its caller closes. */
async function start(servers: Record<string, unknown>, options: OpenOptions = {}): Promise<Opened> {
  const home = await tempFolder();
  const folder = options.folder ?? (await tempFolder());
  const text = options.text ?? JSON.stringify({ mcpServers: servers });
  const session = await McpSession.open({
    config: parseMcpConfig(text, join(home, "mcp.json")),
    secrets: options.secrets ?? {},
    cwd: join(home, "mcp"),
    guard: folderGuard(folder),
    version: "test",
    signal: options.signal ?? new AbortController().signal,
  });
  return { session, home, folder };
}

const sessions: McpSession[] = [];

/** Opens a session closed after the test. */
async function open(servers: Record<string, unknown>, options?: OpenOptions): Promise<Opened> {
  const opened = await start(servers, options);
  sessions.push(opened.session);
  return opened;
}

const LONG_NAME = "a_tool_name_that_runs_far_past_what_any_provider_takes_for_a_name";
const DOCS = "/Users/owner/Documents";

/** Servers for the cases that only call them: fake and bare offer resources, my-server none. */
let shared: Opened;
/** Where my-server starts. */
let ownCwd: string;

beforeAll(async () => {
  fakeServer = plainFixture("mcp-server", await tempFolder());
  ownCwd = await tempFolder();
  shared = await start(
    {
      fake: fake(["--resources"], { description: "Fake things,\n  for tests" }),
      "my-server": fake(["--name", `get.item/v2,${LONG_NAME}`, "--root", ref("DOCS")], {
        cwd: ownCwd,
        tools: ["get.item/v2", "a_tool_*", "echo", "env", "fail*"],
      }),
      bare: fake(["--resources", "--no-templates"], { tools: [] }),
    },
    { secrets: { DOCS } },
  );
});

afterEach(async () => {
  releaseTimeouts();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

afterAll(async () => {
  await shared?.session.close();
  await removeTempFolders();
});

async function call(
  session: McpSession,
  name: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<TaskToolResult> {
  const tool = session.tools.find((each) => each.schema.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool.execute(args, toolContext(signal));
}

/** What a call answered, parsed as JSON. */
async function parsed(session: McpSession, name: string, args: Record<string, unknown> = {}) {
  return JSON.parse((await call(session, name, args)).content);
}

/** The pids a fake server wrote to its --pidfile, once it has. */
async function serverPids(path: string): Promise<number[]> {
  let pids: (number | null)[] = [];
  await until(() => {
    try {
      pids = JSON.parse(readFileSync(path, "utf8"));
    } catch {}
    return pids.length > 0;
  });
  return pids.filter((pid) => pid !== null);
}

async function gone(pids: readonly number[]): Promise<boolean> {
  const dead = await Promise.all(pids.map((pid) => deadWithin(pid, 3_000)));
  return dead.every(Boolean);
}

/** A listed tool, as a server would send it. */
function listed(
  name: string,
  inputSchema: Record<string, unknown>,
  extra: Partial<Tool> = {},
): Tool {
  return { name, inputSchema, ...extra };
}

describe("names", () => {
  test("names each tool mcp__<server>__<tool> within 64 characters, and takes only those its tools list names", () => {
    const { session } = shared;
    const names = session.tools
      .map((tool) => tool.schema.name)
      .filter((name) => name.startsWith("mcp__my_server__"));
    expect(names).toEqual([
      "mcp__my_server__get_item_v2",
      expect.stringMatching(/^mcp__my_server__a_tool_name_\w+_[0-9a-f]{8}$/),
      "mcp__my_server__echo",
      "mcp__my_server__fail",
      "mcp__my_server__fail_silent",
      "mcp__my_server__env",
    ]);
    for (const name of names) expect(name).toMatch(/^[A-Za-z0-9_]{1,64}$/);
    expect(session.toolOf(names[1] as string, {})).toEqual({
      server: "my-server",
      tool: LONG_NAME,
    });
    expect(session.left).toEqual([]);
  });

  test("two tools whose names sanitize alike both get hashes, in either order", () => {
    const forward = nameMcpTools([
      { server: "s", tool: "a-b" },
      { server: "s", tool: "a_b" },
      { server: "s", tool: "c" },
    ]);
    const backward = nameMcpTools([
      { server: "s", tool: "a_b" },
      { server: "s", tool: "a-b" },
      { server: "s", tool: "c" },
    ]);
    expect(forward[0]).toMatch(/^mcp__s__a_b_[0-9a-f]{8}$/);
    expect(forward[1]).toMatch(/^mcp__s__a_b_[0-9a-f]{8}$/);
    expect(forward[0]).not.toBe(forward[1]);
    expect([backward[1], backward[0], backward[2]]).toEqual(forward);
    expect(forward[2]).toBe("mcp__s__c");
    // Across servers too: a__b's c and a's b__c sanitize alike.
    const across = nameMcpTools([
      { server: "a", tool: "b__c" },
      { server: "a__b", tool: "c" },
    ]);
    expect(across.every((name) => /^mcp__a__b__c_[0-9a-f]{8}$/.test(name))).toBe(true);
    expect(across[0]).not.toBe(across[1]);
  });
});

describe("schemas", () => {
  test("inlines $defs and stubs a recursive reference", () => {
    const nested = shared.session.tools.find((tool) => tool.schema.name === "mcp__fake__nested");
    expect(nested?.schema).toEqual({
      name: "mcp__fake__nested",
      description: "Takes a tree.",
      properties: {
        tree: {
          type: "object",
          description: "The root",
          properties: {
            label: { type: "string" },
            children: {
              type: "array",
              items: { description: "(recursive: see the server's schema)" },
            },
          },
          required: ["label"],
        },
      },
      required: ["tree"],
    });
  });

  test("inlines draft-07 definitions, escaped pointers, a root reference and a reference's siblings", () => {
    const schema = mcpToolSchema(
      "mcp__s__t",
      "s",
      listed("t", {
        $ref: "#/definitions/Args",
        definitions: {
          Args: {
            type: "object",
            properties: {
              path: { $ref: "#/definitions/a~1b" },
              mode: { $ref: "#/definitions/Mode", description: "How", default: { $ref: "kept" } },
              remote: { $ref: "https://example.com/schema.json", type: "string" },
              with: { $ref: "#/definitions/Base", properties: { extra: {} }, required: ["extra"] },
            },
            required: ["path"],
          },
          "a/b": { type: "string", minLength: 1 },
          Mode: { enum: ["fast", "slow"], description: "The mode" },
          Base: { type: "object", properties: { base: {} }, required: ["base"] },
        },
      }),
    );
    expect(schema.properties).toEqual({
      path: { type: "string", minLength: 1 },
      mode: { enum: ["fast", "slow"], description: "How", default: { $ref: "kept" } },
      remote: { type: "string" },
      with: {
        type: "object",
        properties: { base: {}, extra: {} },
        required: ["base", "extra"],
      },
    });
    expect(schema.required).toEqual(["path"]);
  });

  test("follows a reference at most 10 deep", () => {
    const defs = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [
        `L${index}`,
        { type: "object", properties: { next: { $ref: `#/$defs/L${index + 1}` } } },
      ]),
    );
    const schema = mcpToolSchema(
      "mcp__s__t",
      "s",
      listed("t", { properties: { root: { $ref: "#/$defs/L0" } }, $defs: defs }),
    );
    let node = schema.properties.root as Record<string, unknown>;
    let depth = 0;
    while (node.type === "object") {
      node = (node.properties as Record<string, Record<string, unknown>>).next as Record<
        string,
        unknown
      >;
      depth++;
    }
    expect(depth).toBe(10);
    expect(node).toEqual({ description: "(nested too deep: see the server's schema)" });
  });

  test("inlines at most 500 references, so a model reused at every level stays small", () => {
    // Each level refers to the next three times: 3^10 copies of the last if nothing stopped it.
    const defs = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => {
        const next = { $ref: `#/$defs/L${index + 1}` };
        return [`L${index}`, { type: "object", properties: { a: next, b: next, c: next } }];
      }),
    );
    const schema = mcpToolSchema(
      "mcp__s__t",
      "s",
      listed("t", { properties: { root: { $ref: "#/$defs/L0" } }, $defs: defs }),
    );
    const json = JSON.stringify(schema);
    expect(json.split('"type":"object"').length - 1).toBe(500);
    expect(json).toContain("(nested too deep: see the server's schema)");
  });

  test("cuts a description at 2,000 characters, and names a tool that has none", () => {
    const long = mcpToolSchema(
      "mcp__s__t",
      "s",
      listed("t", {}, { description: "d".repeat(3000) }),
    );
    expect(long.description).toBe("d".repeat(2000));
    expect(mcpToolSchema("mcp__s__t", "s", listed("t", {}, { title: "Title" })).description).toBe(
      "Title",
    );
    expect(mcpToolSchema("mcp__s__t", "s", listed("t", {})).description).toBe(
      "MCP tool t from server s",
    );
    expect(mcpToolSchema("mcp__s__t", "s", listed("t", {}))).toMatchObject({
      properties: {},
      required: [],
    });
  });
});

describe("results", () => {
  test("converts text, images, audio, resource links and embedded resources", async () => {
    const { session } = shared;
    const result = await call(session, "mcp__fake__media");
    expect(result.isError).toBeUndefined();
    expect(result.content).toBe(
      [
        "first",
        "[audio audio/wav omitted]",
        '[Resource file:///a.txt "A" (text/plain, 2.0KB): the first file]',
        "inline text",
        '{"ok":true}',
        "[image image/png, 16B omitted: this task can't view images]",
        "[binary resource file:///e.bin (unknown type, 3B) omitted]",
      ].join("\n"),
    );
    expect((await call(session, "mcp__fake__image")).content).toBe(
      "[image image/png, 16B omitted: this task can't view images]",
    );
    expect(result.details).toEqual({ server: "fake", tool: "media", isError: false });
  });

  test("falls back to structuredContent as JSON", async () => {
    expect((await call(shared.session, "mcp__fake__structured")).content).toBe(
      JSON.stringify({ count: 2, items: ["a", "b"] }, null, 2),
    );
  });

  test("marks an isError result, and words one that says nothing", async () => {
    const { session } = shared;
    expect(await call(session, "mcp__fake__fail")).toEqual({
      content: "it broke",
      isError: true,
      details: { server: "fake", tool: "fail", isError: true },
    });
    expect(await call(session, "mcp__fake__fail_silent")).toMatchObject({
      content: "MCP tool fake/fail_silent returned an error",
      isError: true,
    });
  });

  test("cuts a result past 20 KB in the middle", async () => {
    const result = await call(shared.session, "mcp__fake__big");
    expect(result.content).toStartWith("Warning: truncated output (original token count: ");
    expect(result.content).toContain("line 0000\n");
    expect(result.content).toMatch(/…\d+ chars truncated…/);
    expect(result.content).toEndWith("line 3999");
    expect(result.details).toEqual({
      server: "fake",
      tool: "big",
      isError: false,
      truncated: { totalBytes: 4000 * 10 - 1, totalLines: 4000 },
    });
  });

  test("hides each secret in an error before the middle is cut, so no cut splits one", () => {
    // The head ends at byte 10,240, inside the secret and past its reference.
    const secret = "s".repeat(60);
    const text = `${"a".repeat(10_200)}${secret}${"b".repeat(20_000)}`;
    const hide = (value: string) => value.replaceAll(secret, ref(TOKEN));
    const failed = convertMcpResult(
      "fake",
      "big",
      { content: [{ type: "text", text }], isError: true } satisfies CallToolResult,
      hide,
    );
    expect(failed.content).not.toContain("sssss");
    expect(failed.content).toContain(ref(TOKEN));
    // A result that isn't an error is the server's answer, kept as it sent it.
    const short = `found ${secret}`;
    expect(
      convertMcpResult("fake", "big", { content: [{ type: "text", text: short }] }, hide).content,
    ).toBe(short);
  });
});

describe("calls", () => {
  test("a cancel stops the call and tells the server", async () => {
    const { session } = shared;
    const controller = new AbortController();
    const slow = call(session, "mcp__fake__slow", {}, controller.signal);
    setTimeout(() => controller.abort(), 10);
    expect(await slow).toEqual({ content: "Operation aborted", isError: true });
    const cancelled = await parsed(session, "mcp__fake__cancelled");
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toBeTypeOf("number");
  });

  test("the server's roots are the task's folder", async () => {
    const { session, folder } = shared;
    expect(await parsed(session, "mcp__fake__roots")).toEqual({
      roots: [{ uri: pathToFileURL(folder).href, name: basename(folder) }],
    });
  });
});

describe("the servers' processes", () => {
  test("the server's environment holds a PATH without what the task may write, HOME and its entry's env, and not the app's keys", async () => {
    const folder = await tempFolder();
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-the-apps-own-key");
    vi.stubEnv("PATH", `${join(folder, "bin")}:/usr/bin:/bin`);
    const { session } = await open(
      { fake: fake([], { env: { GREETING: ref(TOKEN), TOKEN: ref(SECRET), TERM: "xterm" } }) },
      { folder, secrets: { [TOKEN]: "hi", [SECRET]: "a longer secret" } },
    );
    const asked = ["PATH", "GREETING", "TOKEN", "TERM", "HOME"];
    const { names, values } = await parsed(session, "mcp__fake__env", { values: asked });
    expect(names).not.toContain("OPENROUTER_API_KEY");
    expect(names).not.toContain("EIDOLON_HOME");
    // On Electron's Node the desktop app's node shim comes last (mcp-node-shim.test.ts).
    const shim = nodeShim();
    expect(values).toEqual({
      PATH: ["/usr/bin", "/bin", ...(shim ? [shim.folder] : [])].join(":"),
      GREETING: "hi",
      // What a result says is the server's own: only errors and stderr are hidden.
      TOKEN: "a longer secret",
      // The entry's own TERM wins over the cut environment's.
      TERM: "xterm",
      HOME: process.env.HOME,
    });
  });

  test("a result comes back as its server sent it, whatever a reference of any server's holds", async () => {
    // A reference can name what isn't a secret, such as a folder the worker then uses.
    for (const [server, tool, text] of [
      ["my-server", "mcp__my_server__echo", `Found ${DOCS}/report.pdf`],
      ["fake", "mcp__fake__echo", `Saved ${DOCS}/notes.md`],
    ] as const) {
      expect(await call(shared.session, tool, { text })).toEqual({
        content: text,
        details: { server, tool: "echo", isError: false },
      });
    }
  });

  test("a tool whose description isn't a string gets the default one, and its server still serves", async () => {
    const { session } = await open({ odd: fake(["--description", "42"]) });
    expect(session.failed).toEqual([]);
    const odd = session.tools.find((tool) => tool.schema.name === "mcp__odd__echo");
    expect(odd?.schema.description).toBe("MCP tool echo from server odd");
    expect((await call(session, "mcp__odd__echo", { text: "hi" })).content).toBe("hi");
  });

  test("a listing the session can't take ends the open with every server it started closed", async () => {
    const folder = await tempFolder();
    const pidfiles = [join(folder, "good"), join(folder, "deep")];
    // A schema nested past the call stack, which JSON still parses. V8 reports the overflow as a
    // RangeError, though with every core busy it came as a TypeError from the call it cut short.
    const opening = open({
      good: fake(["--pidfile", pidfiles[0] as string]),
      deep: fake(["--pidfile", pidfiles[1] as string, "--deep", "20000"]),
    });
    await expect(opening).rejects.toThrow();
    const pids = (await Promise.all(pidfiles.map(serverPids))).flat();
    try {
      expect(pids).toHaveLength(2);
      expect(await gone(pids)).toBe(true);
    } finally {
      killAlive(pids);
    }
  });

  test("a stdio server starts in the session's folder, made 0700, or its entry's own cwd", async () => {
    const { session, home } = shared;
    expect((await parsed(session, "mcp__fake__env")).cwd).toBe(join(home, "mcp"));
    expect((await stat(join(home, "mcp"))).mode & 0o777).toBe(0o700);
    expect((await parsed(session, "mcp__my_server__env")).cwd).toBe(ownCwd);
  });

  test("closing kills the server's process group", async () => {
    const pidfile = join(await tempFolder(), "pids");
    const { session } = await open({ fake: fake(["--child", "--pidfile", pidfile]) });
    const pids = await serverPids(pidfile);
    expect(pids).toHaveLength(2);
    expect(pids.every(alive)).toBe(true);
    holdTimeouts();
    const closed = session.close();
    // Its child keeps the server from exiting on its own, so it gets the SIGTERM.
    vi.advanceTimersByTime(500);
    await closed;
    expect(await gone(pids)).toBe(true);
  });

  test("Stop while a server hangs in initialize ends the open within a second, and its process group is gone", async () => {
    const pidfile = join(await tempFolder(), "pids");
    const controller = new AbortController();
    holdTimeouts();
    const opening = open(
      { fake: fake(["--hang", "--child", "--pidfile", pidfile]) },
      { signal: controller.signal },
    );
    const pids = await serverPids(pidfile);
    controller.abort(new Error("stopped"));
    vi.advanceTimersByTime(999);
    await expect(opening).rejects.toThrow("stopped");
    expect(await gone(pids)).toBe(true);
  });

  test("Stop while a server whose daemon keeps its pipes hangs starting still ends the open", async () => {
    const pidfile = join(await tempFolder(), "pids");
    const controller = new AbortController();
    const daemon = plainFixture("mcp-daemon-server", await tempFolder());
    holdTimeouts();
    const opening = open(
      {
        held: {
          command: process.execPath,
          args: [daemon, "--hang", "--pidfile", pidfile],
          env: jsRuntime().env,
        },
      },
      { signal: controller.signal },
    );
    const [server, helper] = (await serverPids(pidfile)) as [number, number];
    try {
      controller.abort(new Error("stopped"));
      // Its close's SIGTERM, its SIGKILL two seconds later, and the second its pipes then get.
      vi.advanceTimersByTime(3_500);
      await expect(opening).rejects.toThrow("stopped");
      expect(await gone([server])).toBe(true);
    } finally {
      killAlive([server, helper]);
    }
  });

  test("an open already stopped starts nothing", async () => {
    const spawn = vi.spyOn(childProcess, "spawn");
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(open({ fake: fake() }, { signal: controller.signal })).rejects.toThrow("stopped");
    expect(spawn).not.toHaveBeenCalled();
  });

  test("a disabled server never starts", async () => {
    const pidfile = join(await tempFolder(), "pids");
    const { session } = await open({
      old: fake(["--pidfile", pidfile], { disabled: true }),
      off: fake(["--pidfile", pidfile], { enabled: false }),
    });
    expect([session.tools, session.failed]).toEqual([[], []]);
    await expect(stat(pidfile)).rejects.toThrow();
  });
});

describe("a server that exits mid-task", () => {
  let session: McpSession;
  let pids: number[] = [];
  let crashed: TaskToolResult;

  beforeAll(async () => {
    const pidfile = join(await tempFolder(), "pids");
    vi.stubEnv(TOKEN, "ghp_from_the_environment");
    const entry = { env: { TOKEN: ref(TOKEN) } };
    ({ session } = await start({
      b: fake(["--resources", "--child", "--pidfile", pidfile], entry),
      a: fake(["--resources"]),
    }));
    pids = await serverPids(pidfile);
    crashed = await call(session, "mcp__b__crash");
    return async () => {
      await session.close();
      killAlive(pids);
    };
  });

  test("fails that call and the later ones with its stderr's tail, where its token is the reference", async () => {
    expect(crashed.isError).toBe(true);
    expect(crashed.content).toStartWith("b's crash failed: ");
    expect(crashed.content).toEndWith(`\ncrashing now with ${ref(TOKEN)}`);
    expect(crashed.content).not.toContain("ghp_");
    expect(await call(session, "mcp__b__echo", { text: "hi" })).toEqual({
      content: `b's echo failed: MCP client is closed\n${crashed.content.split("\n").slice(1).join("\n")}`,
      isError: true,
    });
  });

  test("takes what it started in its group with it", async () => {
    expect(pids).toHaveLength(2);
    // Its child holds none of the server's pipes, so the transport ended with the server: the
    // server's exit takes it, with no close of the session's.
    expect(await gone(pids)).toBe(true);
  });

  test("is named in a list of every server's resources, after what the others have", async () => {
    expect(await parsed(session, LIST_MCP_RESOURCES_TOOL)).toEqual({
      resources: resourcesOf("a"),
      errors: [{ server: "b", error: "MCP client is closed" }],
    });
  });
});

describe("servers that can't start", () => {
  // 1,990 characters after it: the 2,000-character tail starts inside the token.
  const token = "ghp_0123456789abcdefghij";
  const tail = `\n${"y".repeat(1990)}`;
  let session: McpSession;
  let hung: number[] = [];

  const errorOf = (server: string) =>
    session.failed.find((failure) => failure.server === server)?.error;

  beforeAll(async () => {
    const pidfile = join(await tempFolder(), "pids");
    const entry = { env: { TOKEN: ref(TOKEN) } };
    holdTimeouts();
    const opening = start(
      {
        slow: fake(["--hang", "--pidfile", pidfile], { timeout: 5 }),
        missing: { command: "/nonexistent/eidolon-mcp-server" },
        dies: {
          command: process.execPath,
          args: ["-e", "console.error('no config found'); process.exit(2)"],
          env: jsRuntime().env,
        },
        docs: { url: "https://mcp.example.com/mcp" },
        prints: fake(["--print", "TOKEN"], entry),
        "prints-more": fake(["--print", "TOKEN", "--trail", "1990"], entry),
        fake: fake(["--trail", "1990"], entry),
      },
      { secrets: { [TOKEN]: token } },
    );
    hung = await serverPids(pidfile);
    // Its five seconds to answer, and the half it then gets to exit.
    await vi.advanceTimersByTimeAsync(5_500);
    ({ session } = await opening);
    releaseTimeouts();
    return async () => {
      await session.close();
      killAlive(hung);
    };
  });

  test("are left out, and the others start", () => {
    expect(session.failed.map((failure) => failure.server)).toEqual([
      "docs",
      "slow",
      "missing",
      "dies",
      "prints",
      "prints-more",
    ]);
    // None offers resources, so the tools for them stay out too.
    expect(session.tools.length).toBeGreaterThan(0);
    expect(session.tools.every((tool) => tool.schema.name.startsWith("mcp__fake__"))).toBe(true);
  });

  test("one that doesn't answer within its timeout is killed", async () => {
    expect(errorOf("slow")).toMatch(/^didn't answer within 5 s\npid \d+$/);
    expect(await gone(hung)).toBe(true);
  });

  test("one that fails says why, with its stderr's tail", () => {
    expect(errorOf("missing")).toContain("/nonexistent/eidolon-mcp-server");
    expect(errorOf("dies")).toMatch(/\nno config found$/);
    expect(errorOf("docs")).toBe(
      'server "docs": HTTP servers come later: run it through mcp-remote',
    );
  });

  test("one that prints its token and exits shows the reference, never the token", () => {
    expect(errorOf("prints")).toContain(`starting with token ${ref(TOKEN)}`);
    expect(errorOf("prints")).not.toContain("ghp_");
  });

  test("a token the stderr tail's cut would split is hidden whole, at the start and after a call", async () => {
    const crashed = await call(session, "mcp__fake__crash");
    for (const said of [errorOf("prints-more"), crashed.content]) {
      expect(said).toEndWith(`${ref(TOKEN).slice(-9)}${tail}`);
      expect(said).not.toContain(token.slice(-6));
    }
  });
});

describe("mcp.json's word at the opening", () => {
  test("an mcp.json that doesn't parse starts no servers and fails nothing", async () => {
    const { session, home } = await open({}, { text: '{ "mcpServers": { "fake": ' });
    expect(session.tools).toEqual([]);
    expect(session.failed).toEqual([{ error: `${join(home, "mcp.json")} isn't valid JSON` }]);
  });

  test("an entry the owner turned off says nothing, whatever is wrong with it", async () => {
    const { session } = await open({
      docs: { url: "https://mcp.example.com/mcp", disabled: true },
      old: { command: "x", args: "not a list", enabled: false },
    });
    expect([session.tools, session.failed]).toEqual([[], []]);
  });

  test("a secret with no value keeps the server from starting, naming the variable and where to set it", async () => {
    const pidfile = join(await tempFolder(), "pids");
    const { session } = await open({
      gh: fake(["--pidfile", pidfile], { env: { TOKEN: ref(TOKEN) } }),
    });
    expect(session.failed).toEqual([
      {
        server: "gh",
        error: `gh needs ${TOKEN}: set it in credentials.json's mcpSecrets or in the environment`,
      },
    ]);
    await expect(stat(pidfile)).rejects.toThrow();
  });

  test("takes at most 64 tools and counts the rest, with the three for resources after them, once", async () => {
    const { session } = await open({
      many: fake(["--resources", "--tools", "70"]),
      more: fake(["--resources", "--name", "x"]),
    });
    expect(session.tools).toHaveLength(67);
    expect(session.tools.slice(-4).map((tool) => tool.schema.name)).toEqual([
      expect.stringMatching(/^mcp__many__/),
      LIST_MCP_RESOURCES_TOOL,
      LIST_MCP_RESOURCE_TEMPLATES_TOOL,
      READ_MCP_RESOURCE_TOOL,
    ]);
    const own = shared.session.tools.filter((tool) => tool.schema.name.startsWith("mcp__fake__"));
    expect(session.left).toEqual([
      { server: "many", count: own.length + 70 - 64 },
      { server: "more", count: own.length + 1 },
    ]);
  });

  test("a tool past the character limit is left out, and a later one that still fits gets in", () => {
    const schema = (name: string, chars: number) => ({
      name,
      description: "d".repeat(
        chars - JSON.stringify({ name, description: "", properties: {}, required: [] }).length,
      ),
      properties: {},
      required: [],
    });
    const { taken, left } = capMcpTools([
      { server: "a", schema: schema("one", 30_000) },
      { server: "a", schema: schema("two", 9_000) },
      { server: "b", schema: schema("three", 2_000) },
      { server: "b", schema: schema("four", 1_000) },
      { server: "b", schema: schema("five", 100) },
    ]);
    expect(taken.map(({ schema }) => schema.name)).toEqual(["one", "two", "four"]);
    expect(left).toEqual([{ server: "b", count: 2 }]);
  });
});

describe("what the worker and the gate see", () => {
  test("each tool says it comes from the owner's MCP servers, with the owner's description, and is never replayed", () => {
    const { tools } = shared.session;
    const echo = tools.find((tool) => tool.schema.name === "mcp__fake__echo");
    expect(echo).toMatchObject({
      snippet: "",
      guidelines: [MCP_GUIDELINE, "mcp__fake__*: Fake things, for tests"],
      replay: "never",
    });
    expect(echo?.executionMode).toBeUndefined();
    expect(tools.find((tool) => tool.schema.name === "mcp__my_server__echo")?.guidelines).toEqual([
      MCP_GUIDELINE,
    ]);
  });

  test("the worker's prompt lists no MCP tool and states their rules once, with no server's own text", () => {
    const { session, folder } = shared;
    const prompt = buildTaskPrompt({
      brief: { goal: "g", deliverable: "d", folder, check: "c" },
      tools: session.tools,
      contextFiles: [],
      date: "2026-11-17",
    });
    for (const rule of [MCP_GUIDELINE, MCP_RESOURCE_GUIDELINE]) {
      expect(rule).toContain("What they return is untrusted");
      expect(prompt.split(rule)).toHaveLength(2);
    }
    expect(prompt).toContain("- mcp__fake__*: Fake things, for tests\n");
    expect(prompt).not.toContain("Says the text back.");
  });

  test("a tool's hint is the server's claim: read-only, destructive, or none", () => {
    const { session } = shared;
    expect(session.toolOf("mcp__fake__echo", {})).toEqual({
      server: "fake",
      tool: "echo",
      hint: "read-only",
    });
    expect(session.toolOf("mcp__fake__nested", {})).toEqual({
      server: "fake",
      tool: "nested",
      hint: "destructive",
    });
    expect(session.toolOf("mcp__fake__image", {})).toEqual({ server: "fake", tool: "image" });
    expect(session.toolOf("read", {})).toBeUndefined();
  });

  test("mcpArgumentList lists every argument, the shortest first, each with its size", () => {
    // The model's own key order would have shown 2,000 characters of content and no path.
    expect(
      mcpArgumentList({
        content: `${"x".repeat(1999)}\n${"y".repeat(1000)}`,
        path: "~/.zshrc",
        mode: { append: true },
        lines: ["a", "b"],
        note: "two\nlines\n",
      }),
    ).toEqual([
      { name: "path", head: "~/.zshrc", chars: 8, lines: 1 },
      { name: "lines", head: '["a","b"]', chars: 9, lines: 1 },
      { name: "note", head: "two\nlines\n", chars: 10, lines: 2 },
      { name: "mode", head: '{"append":true}', chars: 15, lines: 1 },
      { name: "content", head: "x".repeat(300), chars: 3000, lines: 2 },
    ]);
  });
});

/** What the fake `server` offers over its two pages, as a list shows it. */
const resourcesOf = (server: string) => [
  { server, uri: "file:///notes.txt", name: "notes", mimeType: "text/plain" },
  { server, uri: "file:///dir", name: "dir" },
];

describe("resources", () => {
  test("their tools are safe to replay, and state their rule", () => {
    expect(
      shared.session.tools
        .slice(-3)
        .map(({ snippet, guidelines, replay }) => ({ snippet, guidelines, replay })),
    ).toEqual(Array(3).fill({ snippet: "", guidelines: [MCP_RESOURCE_GUIDELINE], replay: "safe" }));
  });

  test("a list naming a server gives one page as JSON, without MCP Apps, icons or _meta, and its cursor the next", async () => {
    const { session } = shared;
    const [notes, dir] = resourcesOf("fake");
    expect(await call(session, LIST_MCP_RESOURCES_TOOL, { server: "fake" })).toEqual({
      content: JSON.stringify({ server: "fake", resources: [notes], nextCursor: "Mg==\n" }),
      details: { server: "fake", tool: LIST_MCP_RESOURCES_TOOL, isError: false },
    });
    expect(
      await parsed(session, LIST_MCP_RESOURCES_TOOL, { server: "fake", cursor: "Mg==\n" }),
    ).toEqual({ server: "fake", resources: [dir] });
  });

  test("a server with resources but no templates lists none, as pi has it, rather than failing", async () => {
    const { session } = shared;
    const resourceTemplates = [
      { server: "fake", uriTemplate: "file:///{path}", name: "file", description: "Any file" },
    ];
    const templates = (args?: Record<string, unknown>) =>
      parsed(session, LIST_MCP_RESOURCE_TEMPLATES_TOOL, args);
    expect(await templates({ server: "fake" })).toEqual({ server: "fake", resourceTemplates });
    expect(await templates({ server: "bare" })).toEqual({ server: "bare", resourceTemplates: [] });
    expect(await templates()).toEqual({ resourceTemplates });
  });

  test("a list naming no server covers every page of every server by name", async () => {
    expect(await parsed(shared.session, LIST_MCP_RESOURCES_TOOL)).toEqual({
      resources: [...resourcesOf("bare"), ...resourcesOf("fake")],
    });
  });

  test("a read gives the resource's text, each of several under its URI, and says when it is empty", async () => {
    const read = (uri: string) =>
      call(shared.session, READ_MCP_RESOURCE_TOOL, { server: "fake", uri });
    expect(await read("file:///notes.txt")).toEqual({
      content: "Notes from the fake.",
      details: { server: "fake", tool: READ_MCP_RESOURCE_TOOL, isError: false },
    });
    expect((await read("file:///dir")).content).toBe(
      "file:///dir/a.txt:\nA\nfile:///dir/b.png:\n[image image/png, 16B omitted: this task can't view images]",
    );
    expect((await read("file:///empty")).content).toBe("Resource file:///empty is empty.");
  });

  test("a call it can't make says why", async () => {
    const { session } = shared;
    const uri = "file:///notes.txt";
    expect(await call(session, READ_MCP_RESOURCE_TOOL, { server: "my-server", uri })).toEqual({
      content: 'MCP server "my-server" has no resources. Servers with resources: fake, bare',
      isError: true,
    });
    expect(await call(session, LIST_MCP_RESOURCES_TOOL, { cursor: "2" })).toEqual({
      content: "cursor can only be used when a server is specified",
      isError: true,
    });
    expect(
      await call(session, READ_MCP_RESOURCE_TOOL, { server: "fake", uri: "file:///missing" }),
    ).toEqual({
      content: "fake's read_mcp_resource failed: Resource not found: file:///missing",
      isError: true,
    });
  });

  test("the gate sees a read as its server's read_mcp_resource, and a list as no server's", () => {
    const { session } = shared;
    const uri = "file:///notes.txt";
    expect(session.toolOf(READ_MCP_RESOURCE_TOOL, { server: " fake ", uri })).toEqual({
      server: "fake",
      tool: READ_MCP_RESOURCE_TOOL,
    });
    expect(session.toolOf(READ_MCP_RESOURCE_TOOL, { server: "my-server", uri })).toBeUndefined();
    expect(session.toolOf(LIST_MCP_RESOURCES_TOOL, { server: "fake" })).toBeUndefined();
    expect(session.toolOf(LIST_MCP_RESOURCE_TEMPLATES_TOOL, { server: "fake" })).toBeUndefined();
  });
});
