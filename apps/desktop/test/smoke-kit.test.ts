// What a desktop smoke would pass wrongly by, or reach the owner's own by, without Electron: the
// app's environment and a canary; which installer it runs; the logs' error lines; the process table
// and what it stops; the focus watch's parsing and verdict; and the fakes' record of what reached
// them that shouldn't.
import "../../../packages/config/test/isolated-guard.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { appEnv, DROPPED_NAMES, fakeAccounts, osVariables } from "../scripts/smoke/env.ts";
import { startFakes } from "../scripts/smoke/fakes.ts";
import { parseFind, parseFront, parseType, unproven } from "../scripts/smoke/focus.ts";
import { errorLines, installer } from "../scripts/smoke/kit.ts";
import { descendants, Processes, parseTable } from "../scripts/smoke/processes.ts";

const homes = {
  home: "/runs/a/home",
  realHome: "/runs/a/real-home",
  sharedSkills: "/runs/a/skills",
};
const fakes = { url: "http://127.0.0.1:9/v1", key: "fake-key" };

describe("the app's environment", () => {
  test("keeps a canary key, and every other variable of the smoke's own, from the app", () => {
    const canary = "eidolon-smoke-canary-0123";
    const from: NodeJS.ProcessEnv = {
      HOME: "/Users/owner",
      USER: "owner",
      TMPDIR: "/tmp/owner",
      PATH: "/usr/bin:/bin",
      LANG: "zh_CN.UTF-8",
      SHELL: "/bin/zsh",
      NODE_OPTIONS: `--require ${canary}`,
      ELECTRON_RUN_AS_NODE: "1",
      TTS_VOICE_ID_HAPPY: canary,
      EIDOLON_PERSONA: canary,
      EIDOLON_HOME: "/Users/owner/.laplace/eidolon",
      CI_SECRET: canary,
    };
    for (const name of DROPPED_NAMES) from[name] = canary;
    const env = appEnv({ homes, fakes, background: true, from, platform: "darwin" });
    expect(Object.values(env).filter((value) => value.includes(canary))).toEqual([]);
    expect(env).toEqual({
      HOME: "/Users/owner",
      USER: "owner",
      TMPDIR: "/tmp/owner",
      PATH: "/usr/bin:/bin",
      LANG: "zh_CN.UTF-8",
      ...fakeAccounts(fakes),
      EIDOLON_HOME: homes.home,
      EIDOLON_REAL_HOME: homes.realHome,
      EIDOLON_SHARED_SKILLS: homes.sharedSkills,
      EIDOLON_NO_DOTENV: "1",
      EIDOLON_DESKTOP_LOGIN_SHELL: "0",
      EIDOLON_DESKTOP_BACKGROUND: "1",
    });
  });

  test("on Windows finds the OS's names without case, under the spelling given, once", () => {
    const from: NodeJS.ProcessEnv = {
      Path: "C:\\Windows\\system32",
      PATH: "C:\\other",
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      comspec: "C:\\Windows\\system32\\cmd.exe",
      LOCALAPPDATA: "C:\\Users\\runneradmin\\AppData\\Local",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      OpenAI_Api_Key: "canary",
      RUNNER_TEMP: "D:\\a\\_temp",
    };
    expect(osVariables(from, "win32")).toEqual({
      Path: "C:\\Windows\\system32",
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      comspec: "C:\\Windows\\system32\\cmd.exe",
      LOCALAPPDATA: "C:\\Users\\runneradmin\\AppData\\Local",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
    });
    // POSIX names have case: a lowercase home is someone else's variable.
    expect(osVariables({ home: "/x", HOME: "/Users/owner" }, "darwin")).toEqual({
      HOME: "/Users/owner",
    });
  });
});

test("an outputs folder's installer: its one NSIS setup or DMG, or an error naming the count", () => {
  const out = mkdtempSync(join(tmpdir(), "eidolon-kit-out-"));
  try {
    writeFileSync(join(out, "LAPLACE Eidolon-0.0.1-arm64.dmg"), "");
    writeFileSync(join(out, "LAPLACE Eidolon-0.0.1-arm64-mac.zip"), "");
    writeFileSync(join(out, "LAPLACE Eidolon Setup 0.0.1.exe"), "");
    writeFileSync(join(out, "LAPLACE Eidolon Setup 0.0.1.exe.blockmap"), "");
    expect(installer("darwin", out)).toBe(join(out, "LAPLACE Eidolon-0.0.1-arm64.dmg"));
    expect(installer("win32", out)).toBe(join(out, "LAPLACE Eidolon Setup 0.0.1.exe"));
    writeFileSync(join(out, "LAPLACE Eidolon Setup 0.0.2.exe"), "");
    expect(() => installer("win32", out)).toThrow(`${out} holds 2 .exe files, not one`);
    expect(() => installer("darwin", join(out, "missing"))).toThrow("holds 0 .dmg files");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the logs' error lines: main's at electron-log's error level, the backend's at ERROR", () => {
  const main = [
    "[2026-11-21 10:29:58.601] [info]  LAPLACE Eidolon 0.0.0-dev · Electron 45.4.1",
    "[2026-11-21 10:29:59.000] [warn]  Eidolon: couldn't check what quitting stops: timeout",
    "[2026-11-21 10:30:00.000] [error] Eidolon: a renderer is gone (crashed, exit code 11)",
  ].join("\n");
  const backend = [
    "[2026-11-21 10:29:59.525] 2026-11-21T18:29:59.503Z | WARNING  | Persona facts: no table",
    "[2026-11-21 10:29:59.526] 2026-11-21T18:29:59.503Z | ERROR    | boom",
    "[2026-11-21 10:29:59.527] 2026-11-21T18:29:59.503Z | CRITICAL | worse",
    "[2026-11-21 10:29:59.528] 2026-11-21T18:29:59.503Z | INFO     | ERROR in a message",
  ].join("\n");
  expect(errorLines(main, "main")).toEqual([main.split("\n")[2]]);
  expect(errorLines(backend, "backend")).toEqual(backend.split("\n").slice(1, 3));
});

describe("the process table", () => {
  test("reads ps's lines and PowerShell's, skipping any without two numbers first", () => {
    const ps =
      "  PID  PPID COMMAND\n  101     1 /sbin/launchd\n 4242   101 /Applications/Eidolon.app/Contents/MacOS/Eidolon --user-data-dir=/t/p\n";
    expect(parseTable(ps, "darwin")).toEqual([
      { pid: 101, ppid: 1, command: "/sbin/launchd" },
      {
        pid: 4242,
        ppid: 101,
        command: "/Applications/Eidolon.app/Contents/MacOS/Eidolon --user-data-dir=/t/p",
      },
    ]);
    const windows =
      '0\t0\t\tSystem Idle Process\r\n5120\t880\t134405803131234560\t"C:\\Program Files\\Eidolon\\Eidolon.exe" --quit\r\n\r\n';
    expect(parseTable(windows, "win32")).toEqual([
      { pid: 0, ppid: 0, command: "System Idle Process" },
      {
        pid: 5120,
        ppid: 880,
        command: '"C:\\Program Files\\Eidolon\\Eidolon.exe" --quit',
        started: 134405803131234560,
      },
    ]);
  });

  test("finds what runs under the roots, at any depth, roots left out", () => {
    const table = [
      { pid: 1, ppid: 0, command: "launchd" },
      { pid: 10, ppid: 1, command: "main" },
      { pid: 11, ppid: 10, command: "backend" },
      { pid: 12, ppid: 11, command: "job" },
      { pid: 20, ppid: 1, command: "other" },
    ];
    expect(descendants(table, [10]).map((row) => row.pid)).toEqual([11, 12]);
    expect(descendants(table, [20])).toEqual([]);
  });

  test("on Windows, skips an older process that names the pid main holds now", () => {
    // winlogon.exe still names the boot's smss.exe, long gone, whose pid main was given.
    const table = [
      { pid: 560, ppid: 404, command: "winlogon.exe", started: 1000 },
      { pid: 404, ppid: 6100, command: "LAPLACE Eidolon.exe", started: 9000 },
      { pid: 408, ppid: 404, command: "LAPLACE Eidolon.exe --type=gpu-process", started: 9000 },
    ];
    expect(descendants(table, [404]).map((row) => row.pid)).toEqual([408]);
  });

  test.skipIf(process.platform === "win32")(
    "stops a tracked process and what it started, and then nothing runs",
    async () => {
      const processes = new Processes();
      // A parent that starts a child of its own, which outlives it unless killed by pid.
      const script = `const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
console.log(child.pid);
setTimeout(() => {}, 30000);`;
      const parent = processes.spawn("parent", process.execPath, ["-e", script], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      const childPid = await new Promise<number>((done) => {
        parent.child.stdout?.once("data", (data: Buffer) => done(Number(String(data).trim())));
      });
      const table = await processes.snapshot();
      expect(table.some((row) => row.pid === childPid)).toBe(true);
      expect(await processes.ours(childPid)).toBe(true);
      expect((await processes.running()).length).toBe(2);
      await processes.stopAll();
      expect(await processes.settle(5000)).toEqual([]);
      await parent.exited;
    },
  );
});

test("the focus watch reads lsappinfo's front app and an application's type", () => {
  // macOS 27: the whole record, whatever -only asks for.
  const front = `"Google Chrome" ASN:0x0-0x5859854: (in front) \n    bundleID=[ NULL ] \n    pid = 92667 !cgsConnection !signalled type=[ NULL ]  flavor=[ NULL ]\n`;
  expect(parseFront(front)).toEqual({ name: "Google Chrome", pid: 92667 });
  expect(parseFront("[ NULL ]  [ NULL ]  \n")).toEqual({ name: "(none)", pid: null });
  const type = ` !cgsConnection !signalled type="UIElement" flavor=[ NULL ]  Version=[ NULL ]`;
  expect(parseType(type)).toBe("UIElement");
  expect(parseType("type=[ NULL ]")).toBeNull();
  // macOS 26: a "key"=value pair for each key -only asks for, on lines of their own or on one.
  expect(parseFront('"LSDisplayName"="Finder"\n"pid"=612\n')).toEqual({ name: "Finder", pid: 612 });
  expect(parseFront('"LSDisplayName"="Google Chrome" "pid"=92667')).toEqual({
    name: "Google Chrome",
    pid: 92667,
  });
  expect(parseType('"ApplicationType"="UIElement"\n')).toBe("UIElement");
  expect(parseType('"ApplicationType"=[ NULL ]\n')).toBeNull();
  expect(parseFind('ASN:0x0-0x4e04e-"Finder":\n')).toBe("ASN:0x0-0x4e04e");
  expect(parseFind('ASN:0x0-0x4E04E-"Finder":\n')).toBe("ASN:0x0-0x4E04E");
  expect(parseFind("")).toBeNull();
});

test("the focus watch fails what it can't vouch for: no sample, or a main never an accessory", () => {
  const main = { pid: 4242, since: 0, accessory: false, reported: false, last: null };
  expect(unproven(120, [{ ...main, accessory: true, last: "UIElement" }])).toEqual([]);
  expect(unproven(0, [])).toEqual(["lsappinfo named no front app in any sample"]);
  expect(unproven(120, [main])).toEqual([
    "the app's main (pid 4242) was never seen as an accessory (UIElement): LaunchServices never knew it",
  ]);
  // A regular app for less than the time it has to become an accessory.
  expect(unproven(120, [{ ...main, last: "Foreground" }])).toEqual([
    "the app's main (pid 4242) was never seen as an accessory (UIElement), only as Foreground",
  ]);
  expect(unproven(120, [{ ...main, reported: true, last: "Foreground" }])).toEqual([]);
});

test("the fakes answer their key only, count by route, and record what they don't serve", async () => {
  const fakes = await startFakes();
  const ask = (path: string, init: RequestInit = {}, key = fakes.key) =>
    fetch(`${fakes.url}${path}`, { ...init, headers: { authorization: `Bearer ${key}` } });
  try {
    expect(fakes.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect((await ask("/embeddings", { method: "POST" }, "wrong")).status).toBe(401);
    expect((await ask("/rerank", { method: "POST" })).status).toBe(404);
    const models = await (await ask("/models")).json();
    expect(models.data.map((model: { id: string }) => model.id)).toContain("fake-chat");
    const images = await (await ask("/models?output_modalities=image")).json();
    expect(images.data).toEqual([{ id: "fake-image", object: "model", owned_by: "desktop-smoke" }]);
    expect(fakes.refused).toEqual(["POST /v1/embeddings"]);
    expect(fakes.unknown).toEqual(["POST /v1/rerank"]);
    expect(fakes.counts()).toEqual({ "GET /v1/models": 2 });
  } finally {
    await fakes.stop();
  }
});
