// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/mcp/test/stdio.test.ts@ac78a60
//
// The fixtures run on this Node, as pi's do; every process a case starts is killed before it ends.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jsRuntime } from "@eidolon/config";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { McpClient } from "../src/mcp/client.ts";
import { StdioTransport } from "../src/mcp/transports/stdio.ts";
import { plainFixture } from "./mcp-fixtures.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";
import { alive, deadWithin, holdTimeouts, killAlive, releaseTimeouts, until } from "./waits.ts";

const STDIO = join(import.meta.dirname, "../src/mcp/transports/stdio.ts");

/** Where the fixtures are written. */
let folder: string;

beforeAll(async () => {
  folder = await tempFolder();
});

afterEach(releaseTimeouts);

afterAll(removeTempFolders);

/** A transport to the server fixtures/<name>.ts. */
function transportTo(name: string): StdioTransport {
  return new StdioTransport({
    command: process.execPath,
    env: jsRuntime().env,
    args: [plainFixture(name, folder)],
    closeTimeoutMs: 100,
  });
}

/** The pid that `transport`'s server prints after `word`. */
async function pidOf(word: string, transport: StdioTransport): Promise<number> {
  const printed = () => new RegExp(`^${word} (\\d+)\n`, "m").exec(transport.stderr)?.[1];
  await until(() => printed() !== undefined);
  return Number(printed());
}

/**
 * The pids `body` returns, run in a process of its own with StdioTransport imported, once that
 * process has ended by process.exit, as the app's shutdown ends it.
 */
function pidsAfterExit(body: string): number[] {
  const host = spawnSync(
    process.execPath,
    [
      "-e",
      `const { StdioTransport } = await import(${JSON.stringify(pathToFileURL(STDIO).href)});
      const pids = await (async () => { ${body} })();
      process.stdout.write(JSON.stringify(pids), () => process.exit(0));`,
    ],
    // While spawnSync waits, no test limit can fire.
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", timeout: 8_000 },
  );
  return JSON.parse(host.stdout) as number[];
}

/** Whether every one of `pids` ends within two seconds. */
async function gone(pids: readonly number[]): Promise<boolean> {
  return (await Promise.all(pids.map((pid) => deadWithin(pid, 2_000)))).every(Boolean);
}

describe("StdioTransport", () => {
  it("connects to a newline-delimited MCP server and captures stderr", async () => {
    const transport = transportTo("mcp-stdio-server");
    const client = new McpClient({ name: "stdio-test", version: "1.0.0" });
    await client.connect(transport);
    expect(await client.listTools()).toEqual([{ name: "echo", inputSchema: { type: "object" } }]);
    expect(await client.callTool("echo", { text: "hello" })).toEqual({
      content: [{ type: "text", text: "hello" }],
    });
    expect(transport.pid).toBeTypeOf("number");
    await until(() => transport.stderr.includes("stdio fixture ready"));
    await client.close();
    expect(client.connectionState).toBe("closed");
  });

  it("kills a server that ignores shutdown, including its children", async () => {
    const transport = transportTo("mcp-stubborn-server");
    const client = new McpClient({ name: "stdio-test", version: "1.0.0" });
    await client.connect(transport);
    const pids = [transport.pid as number, await pidOf("grandchild", transport)];
    try {
      holdTimeouts();
      const closed = client.close();
      // The SIGTERM it ignores, then the SIGKILL.
      vi.advanceTimersByTime(200);
      await closed;
      expect(await gone(pids)).toBe(true);
    } finally {
      killAlive(pids);
    }
  });

  it("kills children still holding the pipes after the server process exited", async () => {
    const transport = transportTo("mcp-exiting-parent-server");
    let closeEvents = 0;
    transport.onClose(() => closeEvents++);
    await transport.start();
    const server = transport.pid as number;
    const helper = await pidOf("helper", transport);
    try {
      expect(await gone([server])).toBe(true);
      expect(alive(helper)).toBe(true);
      holdTimeouts();
      const closed = transport.close();
      vi.advanceTimersByTime(100);
      await closed;
      expect(await gone([helper])).toBe(true);
      expect(closeEvents).toBe(1);
    } finally {
      killAlive([helper]);
    }
  });

  it("lets go of the pipes a process outside the server's group holds, so close() still ends", async () => {
    const transport = transportTo("mcp-daemon-server");
    const client = new McpClient({ name: "stdio-test", version: "1.0.0" });
    await client.connect(transport);
    const server = transport.pid as number;
    const helper = await pidOf("helper", transport);
    try {
      holdTimeouts();
      const closed = client.close();
      expect(await gone([server])).toBe(true);
      // Its SIGTERM and SIGKILL, then the second its pipes get.
      vi.advanceTimersByTime(1_200);
      await closed;
      // It left the group, so no close reaches it.
      expect(alive(helper)).toBe(true);
    } finally {
      killAlive([helper]);
    }
  });

  it("kills what a server that exits on its stdin closing leaves in its group, SIGTERM or not", async () => {
    const transport = transportTo("mcp-leftover-server");
    await transport.start();
    const helper = await pidOf("helper", transport);
    try {
      holdTimeouts();
      await transport.close();
      vi.advanceTimersByTime(100);
      expect(await gone([helper])).toBe(true);
    } finally {
      killAlive([helper]);
    }
  });

  it("kills a server that ignores SIGTERM, and its children, when the host exits without closing it", async () => {
    const pids = pidsAfterExit(`
      const transport = new StdioTransport({
        command: process.execPath,
        env: ${JSON.stringify(jsRuntime().env)},
        args: [${JSON.stringify(plainFixture("mcp-stubborn-server", folder))}],
      });
      await transport.start();
      while (!/grandchild \\d+/.test(transport.stderr)) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return [transport.pid, Number(/grandchild (\\d+)/.exec(transport.stderr)[1])];
    `);
    try {
      expect(pids).toHaveLength(2);
      expect(await gone(pids)).toBe(true);
    } finally {
      killAlive(pids);
    }
  }, 10_000);

  it("kills what an exited server left in its group when the host exits before its SIGKILL is due", async () => {
    const pids = pidsAfterExit(`
      const transport = new StdioTransport({
        command: process.execPath,
        env: ${JSON.stringify(jsRuntime().env)},
        args: [${JSON.stringify(plainFixture("mcp-leftover-server", folder))}, "--exit"],
        closeTimeoutMs: 60_000,
      });
      const closed = new Promise((resolve) => transport.onClose(resolve));
      await transport.start();
      await closed;
      return [Number(/helper (\\d+)/.exec(transport.stderr)[1])];
    `);
    try {
      expect(pids).toHaveLength(1);
      expect(await gone(pids)).toBe(true);
    } finally {
      killAlive(pids);
    }
  }, 10_000);

  it.runIf(process.platform === "win32")(
    "on Windows starts a .cmd server by its bare name, as npx is, and closing kills its tree",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "eidolon-mcp-cmd-"));
      const script = join(dir, "server.mjs");
      writeFileSync(
        script,
        `import { spawn } from "node:child_process";
        const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        console.error(JSON.stringify({ argv: process.argv.slice(2), grandchild: grandchild.pid }));
        setInterval(() => {}, 1000);`,
      );
      writeFileSync(join(dir, "fixture-server.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
      const args = ["a b", "x&y", "(1)", "100%", "^caret", "C:\\Program Files (x86)\\x"];
      const transport = new StdioTransport({
        command: "fixture-server",
        args,
        env: {
          ...jsRuntime().env,
          PATH: `${dir};${process.env.PATH ?? ""}`,
          PATHEXT: ".COM;.EXE;.BAT;.CMD",
        },
        closeTimeoutMs: 100,
      });
      try {
        await transport.start();
        await until(() => transport.stderr.includes("}"), 10_000);
        const said = JSON.parse(transport.stderr) as { argv: string[]; grandchild: number };
        expect(said.argv).toEqual(args);
        await transport.close();
        expect(await deadWithin(said.grandchild, 5_000)).toBe(true);
      } finally {
        await transport.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it("gives the server the environment it is given and nothing of this process's", async () => {
    process.env.EIDOLON_MCP_STDIO_PROBE = "leaked";
    const transport = new StdioTransport({
      command: process.execPath,
      args: [
        "-e",
        "console.error(JSON.stringify(Object.keys(process.env).filter((key) => key.startsWith('EIDOLON_MCP'))))",
      ],
      env: { ...jsRuntime().env, EIDOLON_MCP_GIVEN: "1" },
    });
    try {
      await transport.start();
      await until(() => transport.stderr.includes("]"));
      expect(JSON.parse(transport.stderr)).toEqual(["EIDOLON_MCP_GIVEN"]);
    } finally {
      delete process.env.EIDOLON_MCP_STDIO_PROBE;
      await transport.close();
    }
  });
});
