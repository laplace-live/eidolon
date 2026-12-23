// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/test/tools.test.ts@ac78a60
//
// pi's grep cases without context lines, which this grep doesn't have, or those that test rg itself,
// and with whole-number limits; then the search's own: regexes and case, binary files, the ignore
// rules, globs, refusals, aborts and arguments.
import childProcess, { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { spawnProcess } from "@eidolon/config";
import type { TaskToolResult } from "@eidolon/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asElectron } from "../../config/test/electron.ts";
import { createGrepTool, type GrepDetails } from "../src/tools/grep.ts";
import { GREP_MAX_LINE_LENGTH } from "../src/tools/truncate.ts";
import type { AssistantTool, PathGuard } from "../src/types.ts";
import { folderGuard, removeTempFolders, tempFolder, toolContext } from "./tool-folder.ts";
import { deadWithin, holdTimeouts, until } from "./waits.ts";

let testDir: string;
let grepTool: AssistantTool;

function grep(args: Record<string, unknown>, signal?: AbortSignal): Promise<TaskToolResult> {
  return grepTool.execute(args, toolContext(signal));
}

function write(path: string, content: string | Buffer = ""): void {
  mkdirSync(join(testDir, path, ".."), { recursive: true });
  writeFileSync(join(testDir, path), content);
}

/** The rows a search returns, sorted, without notices. */
async function rows(args: Record<string, unknown>): Promise<string[]> {
  const result = await grep(args);
  if (result.content === "No matches found") return [];
  return (result.content.split("\n\n")[0] as string).split("\n").sort();
}

beforeEach(async () => {
  testDir = await tempFolder();
  grepTool = createGrepTool(folderGuard(testDir));
  // A search's two seconds for a batch run while its matcher starts, which can take longer on a
  // busy computer: they pass when a test moves the clock.
  holdTimeouts();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await removeTempFolders();
});

describe("grep tool", () => {
  // https://github.com/earendil-works/pi/issues/9276
  it("should keep counting matches past the byte cap", async () => {
    const testFile = join(testDir, "byte-cap.txt");
    const line = `match ${"x".repeat(400)}`;
    writeFileSync(testFile, Array.from({ length: 200 }, () => line).join("\n"));

    const result = await grep({ pattern: "match", path: testFile, limit: 150 });

    expect(result.content).toContain("150 matches limit reached");
    expect(result.content).toContain("50.0KB limit reached");
    const details = result.details as GrepDetails;
    expect(details.matchLimitReached).toBe(150);
    expect(details.truncation?.totalLines).toBe(150);
  });

  // https://github.com/earendil-works/pi/issues/9276
  it("should report truncation when stored output ends exactly at the byte cap", async () => {
    const testFile = join(testDir, "x");
    // The first 104 rows, with newlines between them, join to exactly 50KB; one more match follows.
    writeFileSync(
      testFile,
      [...Array(103).fill("x".repeat(490)), "x".repeat(7), "extra x"].join("\n"),
    );

    const result = await grep({ pattern: "x", path: testFile, limit: 1000 });

    expect(result.content).toContain("[50.0KB limit reached]");
    expect((result.details as GrepDetails).truncation?.totalLines).toBe(105);
  });

  it("reads each file's text as read does, and only a CRLF's CR as a line ending", async () => {
    // https://github.com/earendil-works/pi/issues/11423
    write("utf16.txt", Buffer.from("\ufeffbefore\nneedle 中文\nafter\n", "utf16le"));
    // needle 你好，世界 as GBK.
    write(
      "gb18030.txt",
      Buffer.concat([
        Buffer.from("needle "),
        Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xca, 0xc0, 0xbd, 0xe7]),
      ]),
    );
    // A Windows-1252 apostrophe pasted into UTF-8 notes, and a Windows-1252 CSV.
    write(
      "notes.md",
      Buffer.concat([
        Buffer.from("# 直播笔记\n今天的歌单：晴天、稻香\nIt"),
        Buffer.from([0x92]),
        Buffer.from("s done\n明天直播唱歌\n"),
      ]),
    );
    write("kunden.csv", Buffer.from("Name;Stadt\nM\xfcller;M\xfcnchen\n", "latin1"));
    write("mixed-cr.txt", "one\rtwo needle\r\nnext\r\n");

    expect(await rows({ pattern: "needle|直播|nchen$" })).toEqual([
      "gb18030.txt:1: needle 你好，世界",
      "kunden.csv:2: M\ufffdller;M\ufffdnchen",
      "mixed-cr.txt:1: one\rtwo needle",
      "notes.md:1: # 直播笔记",
      "notes.md:4: 明天直播唱歌",
      "utf16.txt:2: needle 中文",
    ]);
  });

  it("should not report the match limit when exactly limit matches exist", async () => {
    const testFile = join(testDir, "exact-limit.txt");
    writeFileSync(testFile, ["match one", "x", "match two", "y"].join("\n"));

    const exact = await grep({ pattern: "match", path: testFile, limit: 2 });
    expect(exact.content).not.toContain("limit reached");
    expect(exact.details).toBeUndefined();

    const over = await grep({ pattern: "match", path: testFile, limit: 1 });
    expect(over.content).toBe(
      "exact-limit.txt:1: match one\n\n" +
        "[1 matches limit reached. Use limit=2 for more, or refine pattern]",
    );
    expect((over.details as GrepDetails).matchLimitReached).toBe(1);
  });

  // https://github.com/earendil-works/pi/issues/11807
  it("should resolve folder globs relative to path", async () => {
    const repo = join(testDir, "repo");
    mkdirSync(join(repo, "migrations", "main"), { recursive: true });
    mkdirSync(join(repo, "nested", "migrations", "main"), { recursive: true });
    writeFileSync(join(repo, "migrations", "main", "a.js"), "hello\n");
    writeFileSync(join(repo, "nested", "migrations", "main", "b.js"), "hello\n");
    const link = join(testDir, "repo-link");
    symlinkSync(repo, link);
    const inMain = ["migrations/main/a.js:1: hello"];
    const inNested = ["nested/migrations/main/b.js:1: hello"];

    // The decoy under nested/ stays out: the glob is anchored at path. rg matches nothing for a
    // leading "./", so the tool drops it.
    const cases: [string, string, string[]][] = [
      [repo, "migrations/main/*.js", inMain],
      [link, "./migrations/main/*.js", inMain],
      [repo, "**/migrations/main/*.js", [...inMain, ...inNested]],
      [link, "!./migrations/**", inNested],
    ];
    await Promise.all(
      cases.map(async ([path, glob, found]) =>
        expect([glob, await rows({ pattern: "hello", path, glob })]).toEqual([glob, found]),
      ),
    );
  });

  it("should treat flag-like patterns as search text", async () => {
    writeFileSync(join(testDir, "target.txt"), "target\n");

    const result = await grep({ pattern: "--pre=payload.sh", path: testDir });

    expect(result.content).toContain("No matches found");
  });
});

describe("grep's search", () => {
  it("reads the pattern as a regex unless it is literal, and ignores case when asked", async () => {
    write("fixture.txt", "aXb\na.b\nA.B\n");

    expect(await rows({ pattern: "a.b" })).toEqual(["fixture.txt:1: aXb", "fixture.txt:2: a.b"]);
    expect(await rows({ pattern: "a.b", literal: true, ignoreCase: true })).toEqual([
      "fixture.txt:2: a.b",
      "fixture.txt:3: A.B",
    ]);
  });

  it("skips binary files, and stops in a file where binary data starts", async () => {
    write("image.bin", Buffer.concat([Buffer.from("needle\n"), Buffer.from([0, 1, 2])]));
    write("late.txt", `needle one\n${"x\n".repeat(40_000)}\0needle two\n`);
    write("text.txt", "needle\n");

    expect(await rows({ pattern: "needle" })).toEqual([
      "late.txt:1: needle one",
      "text.txt:1: needle",
    ]);
    expect(await grep({ pattern: "needle", path: "image.bin" })).toEqual({
      content: "No matches found: image.bin is a binary file",
    });
  });

  it("reads a line that runs across chunks whole, and a last line with no newline", async () => {
    write("long.txt", `start ${"y".repeat(200_000)} needle\nnext\nneedle at the end`);

    const result = await grep({ pattern: "needle" });

    expect(result.content.split("\n\n")[0]?.split("\n")).toEqual([
      `long.txt:1: [truncated] ...${"y".repeat(GREP_MAX_LINE_LENGTH - " needle".length)} needle`,
      "long.txt:3: needle at the end",
    ]);
    expect(result.content).toContain(
      "[Some lines truncated to 500 chars. Use read tool to see full lines of up to 50.0KB; to see more of a longer one, grep a pattern further along it]",
    );
    expect(result.details).toEqual({ linesTruncated: true });
  });

  it("sends a truncated line to read when read shows it whole", async () => {
    write("head.txt", `needle ${"z".repeat(2000)}\n`);
    write("tail.txt", `${"a".repeat(2000)} needle\n`);

    const kept = GREP_MAX_LINE_LENGTH - "needle ".length;
    expect((await grep({ pattern: "needle" })).content).toBe(
      `head.txt:1: needle ${"z".repeat(kept)}... [truncated]\n` +
        `tail.txt:1: [truncated] ...${"a".repeat(kept)} needle\n\n` +
        "[Some lines truncated to 500 chars. Use read tool to see full lines]",
    );
  });

  it("shows a long line around its match, so a one-line file can be read where it matters", async () => {
    const viewers = Array.from(
      { length: 3000 },
      (_, i) => `{"uid":${10_000 + i},"name":"viewer${i}"}`,
    );
    write("danmaku.json", `[${viewers.join(",")}]\n`);

    const deep = await grep({ pattern: "viewer1499\\b", path: "danmaku.json" });
    const row = deep.content.split("\n")[0] as string;

    expect(row).toStartWith("danmaku.json:1: [truncated] ...");
    expect(row).toContain('{"uid":11499,"name":"viewer1499"}');
    expect(row).toEndWith("... [truncated]");
    expect(row.length).toBeLessThan(GREP_MAX_LINE_LENGTH + 60);
  });

  it("follows .gitignore files, and never searches .git or node_modules", async () => {
    write(".gitignore", "*.log\n");
    write("sub/.gitignore", "local.txt\n");
    write("app.log", "needle");
    write("sub/local.txt", "needle");
    write("sub/kept.txt", "needle");
    write(".git/config", "needle");
    write("node_modules/pkg/index.js", "needle");
    write("main.ts", "needle");

    expect(await rows({ pattern: "needle" })).toEqual([
      "main.ts:1: needle",
      "sub/kept.txt:1: needle",
    ]);
  });

  it("filters by glob: names at any depth, and exclusions", async () => {
    write("a.ts", "needle");
    write("src/b.ts", "needle");
    write("src/c.md", "needle");
    write("vendor/d.ts", "needle");
    write("src/vendor/e.ts", "needle");

    const cases: [string, string[]][] = [
      ["*.ts", ["a.ts", "src/b.ts", "src/vendor/e.ts", "vendor/d.ts"]],
      ["!*.md", ["a.ts", "src/b.ts", "src/vendor/e.ts", "vendor/d.ts"]],
      // An excluded folder takes what is under it along, at any depth.
      ["!vendor", ["a.ts", "src/b.ts", "src/c.md"]],
    ];
    await Promise.all(
      cases.map(async ([glob, files]) =>
        expect([glob, await rows({ pattern: "needle", glob })]).toEqual([
          glob,
          files.map((file) => `${file}:1: needle`),
        ]),
      ),
    );
  });

  it("searches a single file whatever the glob and the ignore rules say", async () => {
    write(".gitignore", "*.log\n");
    write("app.log", "needle");

    expect(await rows({ pattern: "needle", path: "app.log", glob: "*.ts" })).toEqual([
      "app.log:1: needle",
    ]);
  });

  it("never reads through a symbolic link, into a denied folder, or a denied file in an allowed one", async () => {
    const outside = await tempFolder();
    writeFileSync(join(outside, "secret.txt"), "needle");
    symlinkSync(join(outside, "secret.txt"), join(testDir, "link.txt"));
    symlinkSync(outside, join(testDir, "link-dir"));
    write("private/key.txt", "needle");
    write(".netrc", "needle");
    write("notes.txt", "needle");
    const denied = [join(testDir, "private"), join(testDir, ".netrc")];
    const tool = createGrepTool(folderGuard(testDir, denied));

    expect(await tool.execute({ pattern: "needle" }, toolContext())).toEqual({
      content: "notes.txt:1: needle",
    });
  });

  it("refuses a path the guard denies", async () => {
    write(".netrc", "needle");
    const netrc = join(testDir, ".netrc");
    const tool = createGrepTool(folderGuard(testDir, [netrc]));

    const result = await tool.execute({ pattern: "needle", path: ".netrc" }, toolContext());

    expect(result.isError).toBe(true);
    expect(result.content).toContain(netrc);
  });

  it("fails on a missing path", async () => {
    expect(await grep({ pattern: "x", path: "missing" })).toEqual({
      content: `Path not found: ${join(testDir, "missing")}`,
      isError: true,
    });
  });

  it("answers bad arguments as pi's validation does, and reads null as left out", async () => {
    write("a.txt", "needle");

    for (const [args, problem] of [
      [{}, "  - pattern: missing"],
      [{ pattern: "" }, "  - pattern: must not be empty"],
      [{ pattern: "x", path: 1 }, "  - path: expected string, got integer"],
      [{ pattern: "x", glob: ["*.ts"] }, "  - glob: expected string, got array"],
      [{ pattern: "x", ignoreCase: "yes" }, "  - ignoreCase: expected boolean, got string"],
      [{ pattern: "x", literal: 1 }, "  - literal: expected boolean, got integer"],
      [{ pattern: "x", limit: "ten" }, "  - limit: expected integer, got string"],
      [{ pattern: "x", limit: 1.5 }, "  - limit: expected integer, got number"],
    ] as const) {
      const result = await grep(args);
      expect(result.isError).toBe(true);
      expect(result.content).toStartWith(`Validation failed for tool "grep":\n${problem}\n`);
    }
    expect(
      await grep({
        pattern: "needle",
        path: null,
        glob: null,
        ignoreCase: null,
        literal: null,
        limit: null,
      }),
    ).toEqual({ content: "a.txt:1: needle" });
  });

  it("stops at once when the task is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const guard = folderGuard(testDir);

    const result = await createGrepTool(guard).execute(
      { pattern: "x" },
      toolContext(controller.signal),
    );

    expect(result).toEqual({ content: "Operation aborted", isError: true });
    expect(guard.resolved).toEqual([]);
  });

  it("reads no file after a cancel during the search", async () => {
    write("a.txt", "needle");
    write("b.txt", "needle");
    const controller = new AbortController();
    const guard = folderGuard(testDir);
    const aborting: PathGuard = {
      folder: testDir,
      resolve(path, access) {
        if (path === join(testDir, "a.txt")) controller.abort();
        return guard.resolve(path, access);
      },
    };

    const result = await createGrepTool(aborting).execute(
      { pattern: "needle" },
      toolContext(controller.signal),
    );

    expect(result).toEqual({ content: "Operation aborted", isError: true });
    expect(guard.resolved).toContain(join(testDir, "a.txt"));
    expect(guard.resolved).not.toContain(join(testDir, "b.txt"));
  });

  it("reads patterns as Unicode-mode regexes, but takes rg's escapes, and a ] or } that closes nothing, as rg does", async () => {
    // Each line but the last is matched by one alternative alone.
    write("main.ts", "a[12] = 1;\n} else {\nrow[i]\n今天直播唱歌\nfoo-bar: baz\nrun the app\n");
    const alternatives = [
      "\\[[0-9]{2}]",
      "^}",
      "[}\\]]$",
      "\\p{Script=Han}+",
      // Punctuation rg takes escaped stands for itself, a class's \- included.
      "foo\\-bar\\:\\ [\\w\\-]+",
    ];

    expect(await rows({ pattern: alternatives.join("|") })).toEqual([
      "main.ts:1: a[12] = 1;",
      "main.ts:2: } else {",
      "main.ts:3: row[i]",
      "main.ts:4: 今天直播唱歌",
      "main.ts:5: foo-bar: baz",
    ]);
  });

  it("refuses rg's own syntax rather than misread it", async () => {
    write("notes.md", "# Plan\nrun the app\nhappy path\n");

    // As with rg, a { that opens no count is an error too.
    for (const pattern of ["(", "\\p{Han}+", "\\pL", "\\Arun", "\\x{4eca}", "{ a: 1 }"]) {
      const result = await grep({ pattern });
      expect([pattern, result.isError]).toEqual([pattern, true]);
      expect(result.content).toStartWith("Invalid regular expression");
      expect(result.content).toEndWith(
        "grep takes JavaScript regexes in Unicode mode: write \\p{Script=Han} for \\p{Han}, \\p{L} for \\pL, \\u{...} for \\x{...}, and ^ and $ for \\A and \\z.",
      );
    }
  });

  it("a cancel lands while a pattern backtracks", async () => {
    // \w+bar rescans the line from every start.
    write("long.txt", `${"x".repeat(64 * 1024)}\n`);
    const controller = new AbortController();
    void delay(100).then(() => controller.abort());
    const started = performance.now();
    const result = await grep({ pattern: "\\w+bar", path: "long.txt" }, controller.signal);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result).toEqual({ content: "Operation aborted", isError: true });
  });

  it("names the lines the pattern fails on slowly, searches on past them, and stops once they have taken five seconds", async () => {
    // (a+)+b tries every split of the a's before it fails: about 125 ms for 24 of them once V8 has
    // compiled it, which its test of the first line does, and five times that before.
    const slow = `${"a".repeat(24)}!\n`;
    write("log.txt", `# build\n${slow}short ab\n${slow}late ab\n`);
    write("z.txt", "ab\n");
    // Each slow line counts as 2.5 s: its search reads the clock twice.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 2500));

    const result = await grep({ pattern: "(a+)+b" });

    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith(
      "log.txt:3: short ab\n\n[Not searched, the pattern was too slow there: log.txt:2, log.txt:4. grep stopped after 5 s on such lines, and searched nothing after them. JavaScript regexes backtrack: avoid nested quantifiers such as (a+)+, and \\w+x or .* after a common word, which rescan a long line from every start",
    );
    expect(result.details).toEqual({ unsearched: ["log.txt:2", "log.txt:4"] });
  });

  it("returns what it found past a long minified line the pattern is merely slow on", async () => {
    // .* after a common word scans on to the line's end from each one: right, but slowly.
    write("public/vendor/app.min.js", `${"return a&&b(c,d);".padEnd(100, "x=1;").repeat(1500)}\n`);
    write(
      "src/user.ts",
      "export function load(id) {\n  return isLoading ? null : fetchUser(id);\n}\n",
    );

    const result = await grep({ pattern: "return.*isLoading" });

    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith("src/user.ts:2:   return isLoading ? null : fetchUser(id);");
    expect(result.details).toEqual({ unsearched: ["public/vendor/app.min.js:1"] });
  });

  it("leaves a line the pattern still runs on after two seconds, names ten such lines, and searches on", async () => {
    const files = Array.from({ length: 11 }, (_, i) => `${10 + i}.min.js`);
    for (const file of files) write(file, `${"x".repeat(256 * 1024)}\n`);
    write("src/a.ts", "foobar\n");
    const guard = folderGuard(testDir);
    const search = createGrepTool(guard).execute({ pattern: "\\w+bar" }, toolContext());

    for (const [i, file] of files.entries()) {
      await until(() => vi.getTimerCount() === 1);
      expect(guard.resolved.at(-1)).toBe(join(testDir, file));
      vi.advanceTimersByTime(1999);
      if (i === 0) await delay(20);
      expect(guard.resolved.at(-1)).toBe(join(testDir, file));
      vi.advanceTimersByTime(1);
    }

    const lines = files.slice(0, 10).map((file) => `${file}:1`);
    expect((await search).content).toStartWith(
      `src/a.ts:1: foobar\n\n[Not searched, the pattern was too slow there: ${lines.join(", ")} and 1 more. JavaScript regexes backtrack: `,
    );
  });

  it("ends its matcher with the process that started it, even one killed outright", async () => {
    write("long.txt", `${"x".repeat(1024 * 1024)}\n`);
    const module = (name: string) => JSON.stringify(join(import.meta.dirname, name));
    const task = spawnProcess(
      [
        process.execPath,
        "-e",
        `const { createGrepTool } = await import(${module("../src/tools/grep.ts")});
         const { folderGuard, toolContext } = await import(${module("tool-folder.ts")});
         await createGrepTool(folderGuard(${JSON.stringify(testDir)}))
           .execute({ pattern: "\\\\w+bar" }, toolContext());`,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "inherit" },
    );
    const children = () =>
      spawnSync("pgrep", ["-P", String(task.pid)], { encoding: "utf8" })
        .stdout.split("\n")
        .filter(Boolean)
        .map(Number);
    await until(() => children().length > 0);
    const [matcher] = children() as [number];
    // Busy in its test of the line, so it can't hear its channel close.
    await delay(300);
    task.kill("SIGKILL");
    await task.exited;
    const gone = await deadWithin(matcher, 2000);
    if (!gone) process.kill(matcher, "SIGKILL");
    expect(gone).toBe(true);
  }, 10_000);

  it("runs its matcher, inside Electron, with the runtime's flags and variable", async () => {
    write("a.txt", "hello needle\n");
    const spawn = vi.spyOn(childProcess, "spawn");
    syncBuiltinESMExports();
    const restore = asElectron();
    try {
      expect(await grep({ pattern: "needle" })).toEqual({ content: "a.txt:1: hello needle" });
      const [command, args, options] = spawn.mock.calls[0] ?? [];
      expect([command, ...(args ?? []).slice(0, 3)]).toEqual([
        process.execPath,
        "--disable-sigusr1",
        "--use-system-ca",
        "-e",
      ]);
      expect(options?.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    } finally {
      restore();
      spawn.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("matches from a process whose working folder has been removed", async () => {
    write("a.txt", "hello needle\n");
    const gone = await tempFolder();
    const before = process.cwd();
    process.chdir(gone);
    rmSync(gone, { recursive: true });
    try {
      expect(await grep({ pattern: "needle" })).toEqual({ content: "a.txt:1: hello needle" });
    } finally {
      process.chdir(before);
    }
  });

  it("fails when its matcher can't start, rather than finding nothing", async () => {
    write("a.txt", "hello needle\n");
    const node = process.execPath;
    // As when the Node running the task is reinstalled under it.
    process.execPath = join(testDir, "node");
    try {
      for (const path of [".", "a.txt"]) {
        const result = await grep({ pattern: "needle", path });
        expect([path, result.isError, result.content]).toEqual([
          path,
          true,
          expect.stringContaining("ENOENT"),
        ]);
      }
    } finally {
      process.execPath = node;
    }
  });
});
