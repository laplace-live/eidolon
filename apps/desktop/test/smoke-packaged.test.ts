// What the packaged smoke would pass wrongly by, or reach the owner's own by, without Electron or
// Windows: the PATH, home and node its launchers get, whose binary and natives a process runs, the
// logs' errors and leaks, the processes and files a run leaves, and which uninstaller it runs.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LAUNCHER_SOURCES, POSIX_LAUNCHERS } from "../scripts/node-shim.ts";
import { namesUninstaller, silentUninstall } from "../scripts/smoke/nsis.ts";
import {
  changedFiles,
  fileHashes,
  inside,
  jpegFacts,
  leaks,
  lsofLibraries,
  nodesIn,
  placeMarker,
  processesNaming,
  ROTATED_PHOTO,
  runAsNodeProbe,
  runsOnBinary,
  strayErrorLines,
  windowsArgs,
  withVariables,
} from "../scripts/smoke/packaged.ts";
import { powershellEnv, runCommandOutput } from "../scripts/smoke/processes.ts";

const MAC_APP = "/Users/runner/work/eidolon/apps/desktop/.out/mac-arm64/LAPLACE Eidolon.app";
const MAC_BINARY = `${MAC_APP}/Contents/MacOS/LAPLACE Eidolon`;
const MAC_PAYLOAD = `${MAC_APP}/Contents/Resources/eidolon`;
const WIN_FOLDER = "C:\\Users\\runneradmin\\AppData\\Local\\Programs\\eidolon";
const WIN_BINARY = `${WIN_FOLDER}\\LAPLACE Eidolon.exe`;
const WIN_PAYLOAD = `${WIN_FOLDER}\\resources\\eidolon`;
const WIN_UNINSTALLER = `${WIN_FOLDER}\\Uninstall LAPLACE Eidolon.exe`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eidolon-smoke-packaged-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("a launcher, run as a terminal would", () => {
  test("its variables replace the environment's, on Windows whatever their case", () => {
    const env = { Path: "C:\\old", HOME: "C:\\home", Keep: "1" };
    expect(withVariables(env, { PATH: "C:\\new", HOME: "C:\\temp" }, "win32")).toEqual({
      Keep: "1",
      PATH: "C:\\new",
      HOME: "C:\\temp",
    });
    expect(withVariables({ Path: "/a", PATH: "/b" }, { PATH: "/new" }, "darwin")).toEqual({
      Path: "/a",
      PATH: "/new",
    });
  });

  test("finds a node in a folder, and none in one without", () => {
    const name = process.platform === "win32" ? "node.exe" : "node";
    mkdirSync(join(dir, "with"));
    mkdirSync(join(dir, "without"));
    writeFileSync(join(dir, "with", name), "");
    writeFileSync(join(dir, "without", "nodejs"), "");
    expect(nodesIn([join(dir, "without"), join(dir, "with")])).toEqual([join(dir, "with", name)]);
  });

  // On Node, which ignores the variable, the launchers' other tests pass without it.
  test.skipIf(process.platform === "win32")(
    "a stand-in for EIDOLON_NODE: each of the shim's launchers sets ELECTRON_RUN_AS_NODE for it, and one without the line doesn't",
    () => {
      const unset = join(dir, "node");
      const text = readFileSync(join(LAUNCHER_SOURCES, "node"), "utf8");
      writeFileSync(unset, text.replace("export ELECTRON_RUN_AS_NODE=1\n", ""));
      const env = { PATH: "/usr/bin:/bin", EIDOLON_NODE: runAsNodeProbe(dir, "darwin") };
      const printed = (command: string, ...args: string[]) =>
        spawnSync(command, [...args, "--version"], { encoding: "utf8", env }).stdout;
      expect(POSIX_LAUNCHERS.map((name) => [name, printed(join(LAUNCHER_SOURCES, name))])).toEqual(
        POSIX_LAUNCHERS.map((name) => [name, "1\n"]),
      );
      expect(printed("/bin/sh", unset)).toBe("\n");
    },
  );
});

describe("command lines", () => {
  test("Windows' split as the C runtime splits them: quotes, spaces, backslashes", () => {
    expect(windowsArgs('"C:\\Program Files\\x.exe" --a  b\t"c d"')).toEqual([
      "C:\\Program Files\\x.exe",
      "--a",
      "b",
      "c d",
    ]);
    expect(windowsArgs('"C:\\dir\\\\" next')).toEqual(["C:\\dir\\", "next"]);
    expect(windowsArgs('say \\"hi\\" a\\\\b ""')).toEqual(["say", '"hi"', "a\\\\b", ""]);
    expect(windowsArgs("  ")).toEqual([]);
  });

  test("the backend on macOS as ps shows it: the binary, main's runtime arguments, the script", () => {
    const server = `${MAC_PAYLOAD}/dist/server.js`;
    const command = `${MAC_BINARY} --disable-sigusr1 --use-system-ca ${server} --host 127.0.0.1 --port 0 --no-open`;
    expect(runsOnBinary(command, MAC_BINARY, server, "darwin")).toBe(true);
    expect(
      runsOnBinary(`${MAC_BINARY} --disable-sigusr1 ${server}`, MAC_BINARY, server, "darwin"),
    ).toBe(false);
    expect(runsOnBinary(command, MAC_BINARY, `${MAC_PAYLOAD}/dist/cli.js`, "darwin")).toBe(false);
    expect(
      runsOnBinary(
        command.replace(MAC_APP, "/Applications/LAPLACE Eidolon.app"),
        MAC_BINARY,
        server,
        "darwin",
      ),
    ).toBe(false);
  });

  test("a job on Windows, quoted or not, whatever the case Windows reports", () => {
    const cli = `${WIN_PAYLOAD}\\dist\\cli.js`;
    const plain = `"${WIN_BINARY}" --disable-sigusr1 --use-system-ca ${cli} ingest-facts --json`;
    expect(runsOnBinary(plain, WIN_BINARY, cli, "win32")).toBe(true);
    expect(runsOnBinary(plain.toLowerCase(), WIN_BINARY, cli, "win32")).toBe(true);
    expect(runsOnBinary(plain.replace(cli, `"${cli}"`), WIN_BINARY, cli, "win32")).toBe(true);
    expect(runsOnBinary(plain, WIN_BINARY, `${WIN_PAYLOAD}\\dist\\server.js`, "win32")).toBe(false);
  });
});

describe("where a library was mapped from", () => {
  test("inside the payload by whole path segments, not beside it, above it or the system's", () => {
    expect(inside(`${MAC_PAYLOAD}/node_modules/x.node`, MAC_PAYLOAD, "darwin")).toBe(true);
    expect(inside(`${MAC_PAYLOAD}/..cache/x.node`, MAC_PAYLOAD, "darwin")).toBe(true);
    for (const path of [
      `${MAC_PAYLOAD}2/node_modules/x.node`,
      `${MAC_PAYLOAD}/../x.node`,
      `${MAC_PAYLOAD}/..`,
      MAC_PAYLOAD,
      "/usr/lib/libc++.dylib",
    ]) {
      expect([path, inside(path, MAC_PAYLOAD, "darwin")]).toEqual([path, false]);
    }
  });

  test("on Windows without case, and without process.report's \\\\?\\ prefix", () => {
    const dll = `\\\\?\\${WIN_PAYLOAD.toUpperCase()}\\node_modules\\onnxruntime-node\\bin\\napi-v6\\win32\\x64\\vcruntime140.dll`;
    expect(inside(dll, WIN_PAYLOAD, "win32")).toBe(true);
    for (const path of [
      "C:\\Windows\\System32\\vcruntime140.dll",
      `${WIN_PAYLOAD}\\..\\x.dll`,
      "D:\\eidolon\\x.dll",
    ]) {
      expect([path, inside(path, WIN_PAYLOAD, "win32")]).toEqual([path, false]);
    }
  });

  test("lsof's mapped .node and .dylib files, spaces in their paths kept", () => {
    const text = [
      "COMMAND   PID      USER   FD   TYPE DEVICE  SIZE/OFF     NODE NAME",
      "Eidolon 67738 runner     cwd    DIR   1,17       640        2 /",
      `Eidolon 67738 runner     txt    REG   1,17  1234567 12345678 ${MAC_PAYLOAD}/node_modules/@zvec/bindings-darwin-arm64/zvec_node_binding.node`,
      "Eidolon 67738 runner     txt    REG   1,17    23456 23456789 /Users/x/My Apps/libvips-cpp.8.18.7.dylib",
      "Eidolon 67738 runner     txt    REG   1,17    34567 34567890 /usr/lib/dyld",
      "Eidolon 67738 runner      12u  IPv4 0x1234      0t0      TCP 127.0.0.1:51054 (LISTEN)",
    ].join("\n");
    expect(lsofLibraries(text)).toEqual([
      `${MAC_PAYLOAD}/node_modules/@zvec/bindings-darwin-arm64/zvec_node_binding.node`,
      "/Users/x/My Apps/libvips-cpp.8.18.7.dylib",
    ]);
  });
});

describe("a command that reads the machine", () => {
  test("strips PSModulePath regardless of case so PowerShell 5.1 never scans PowerShell 7 modules", () => {
    expect(
      powershellEnv({
        SystemRoot: "C:\\Windows",
        PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
        psmodulepath: "C:\\other",
      }),
    ).toEqual({ SystemRoot: "C:\\Windows" });
  });

  test("reads no stdin, and one that fails or never starts says why at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Ends only at its stdin's end.
    const failing =
      'process.stdin.resume().on("end", () => { console.error("bad flag"); process.exitCode = 2; });';
    await expect(runCommandOutput(process.execPath, ["-e", failing])).rejects.toThrow(
      /exited 2: bad flag$/,
    );
    await expect(runCommandOutput(join(dir, "missing"), [])).rejects.toThrow(/ENOENT/);
  });

  test("is killed at its deadline, and a detached child still holding its pipes isn't waited for", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const gone = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    const file = join(dir, "pids");
    const hung = `const { pid } = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "inherit" });
require("node:fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify([process.pid, pid]));
setTimeout(() => {}, 30000);`;
    const ended = expect(
      runCommandOutput(process.execPath, ["-e", hung], { timeoutMs: 60_000 }),
    ).rejects.toThrow(/timed out after 60\.0 s/);
    const soon = { interval: 5, timeout: 10_000 };
    const pids = await vi.waitFor(() => JSON.parse(readFileSync(file, "utf8")) as number[], soon);
    const [parent, child] = pids as [number, number];
    try {
      expect(gone(parent)).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(gone(parent)).toBe(true), soon);
      // What's left to wait for is its pipes, for half a second.
      await vi.advanceTimersByTimeAsync(500);
      await ended;
      // taskkill's /T ends a detached child too.
      expect(gone(child)).toBe(process.platform === "win32");
    } finally {
      for (const pid of pids) if (!gone(pid)) process.kill(pid, "SIGKILL");
    }
  });
});

test("the photo is a 4×2 JPEG with EXIF; a bare one reads without", () => {
  expect(jpegFacts(Buffer.from(ROTATED_PHOTO, "base64"))).toEqual({
    width: 4,
    height: 2,
    exif: true,
  });
  // SOI, SOF0 for 2×4, SOS, EOI.
  const bare = Buffer.from(
    "ffd8ffc0001108000400020301220002110103110100ffda0008010100003f00ffd9",
    "hex",
  );
  expect(jpegFacts(bare)).toEqual({ width: 2, height: 4, exif: false });
  expect(jpegFacts(Buffer.from("89504e470d0a1a0a", "hex"))).toBeNull();
});

describe("the logs", () => {
  const stamp = "[2026-11-21 12:35:21.804]";
  const logged = `${stamp} 2026-11-21T20:35:21.800Z |`;

  test("backend.log's JavaScript errors outside its logger's lines, not its warnings", () => {
    const opened = [
      `${stamp} Error: Could not load the "sharp" module using the darwin-arm64 runtime`,
      `${stamp} TypeError: Cannot read properties of undefined (reading 'id')`,
      `${stamp} Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x'`,
      `${stamp} [Error: no stack]`,
      `${stamp} Uncaught Error: thrown`,
      `${stamp} node:internal/process/promises:394`,
      `${stamp} [UnhandledPromiseRejection: This error originated either by throwing inside of an async function]`,
    ];
    const text = [
      `${logged} INFO     | Bot server listening on http://127.0.0.1:62688/`,
      `${logged} ERROR    | POST /api/local/chats/x/files failed (error 98cd3ba3)`,
      ...opened,
      `${stamp}     at ModuleJob.run (node:internal/modules/esm/module_job:561:25)`,
      `${stamp} (node:4242) ExperimentalWarning: SQLite is an experimental feature`,
      `${stamp} Errors: 0`,
      "",
    ].join("\r\n");
    expect(strayErrorLines(text)).toEqual(opened);
  });

  test("where a log gives away a link code's line or the token, never what it gave", () => {
    const token = "s3cr3t-token-43-characters-of-base64url-xyz";
    const text = [
      `${stamp} [info]  Eidolon: the backend listens on http://127.0.0.1:62688`,
      `${stamp} Eidolon is ready: http://127.0.0.1:62688/#link`,
      `${stamp} the token is ${token}`,
    ].join("\n");
    expect(leaks(text, token)).toEqual([
      "line 2 holds a link code's line",
      "line 3 holds the token",
    ]);
    expect(leaks(text.split("\n")[0] as string, token)).toEqual([]);
  });
});

test.skipIf(process.platform !== "darwin")(
  "on macOS, the processes naming the run's folder, by their environment as well as their command line",
  async () => {
    const idle = ["-e", "setTimeout(() => {}, 30000)"];
    // Node, not /bin/sleep: macOS shows no other process the environment of Apple's own binaries.
    const named = spawn(process.execPath, idle, { env: { ...process.env, MARKED: dir } });
    const other = spawn(process.execPath, idle);
    try {
      await Promise.all([once(named, "spawn"), once(other, "spawn")]);
      const found = await processesNaming(dir);
      expect(found.map((row) => row.pid)).toEqual([named.pid]);
      expect(found[0]?.command).toBe(`${process.execPath} -e setTimeout(() => {}, 30000)`);
    } finally {
      named.kill("SIGKILL");
      other.kill("SIGKILL");
    }
  },
);

test("a folder's files by hash tell what changed, came or went, and a folder that came or went", () => {
  mkdirSync(join(dir, "in"));
  writeFileSync(join(dir, "in", "a"), "1");
  writeFileSync(join(dir, "b"), "2");
  const before = fileHashes(dir);
  expect(Object.keys(before ?? {}).sort()).toEqual(["b", "in/a"]);
  expect(changedFiles(before, fileHashes(dir))).toEqual([]);
  writeFileSync(join(dir, "in", "a"), "3");
  unlinkSync(join(dir, "b"));
  writeFileSync(join(dir, "c"), "4");
  expect(changedFiles(before, fileHashes(dir))).toEqual(["b", "c", "in/a"]);
  expect(changedFiles(before, fileHashes(join(dir, "missing")))).toEqual(["the folder is gone"]);
  expect(changedFiles(null, before)).toEqual(["the folder appeared"]);
});

describe("a marker in a data home", () => {
  test("is made with the folders it needs, and goes with them, leaving what was there", () => {
    const home = join(dir, ".laplace", "eidolon");
    const marker = placeMarker(home, "smoke-marker.txt");
    expect(marker.folder).toBe(home);
    // The uninstall check hashes the home around the uninstall: an uninstaller that removed it
    // would leave nothing to hash.
    expect(Object.keys(fileHashes(home) ?? {})).toEqual(["smoke-marker.txt"]);
    marker.remove();
    expect(readdirSync(dir)).toEqual([]);
  });

  test("in a home that was there, goes alone", () => {
    const home = join(dir, "eidolon");
    mkdirSync(home);
    writeFileSync(join(home, "local-token"), "secret\n");
    placeMarker(home, "smoke-marker.txt").remove();
    expect(readdirSync(home)).toEqual(["local-token"]);
  });

  test("leaves a folder it made that something else wrote in since", () => {
    const home = join(dir, ".laplace", "eidolon");
    const marker = placeMarker(home, "smoke-marker.txt");
    writeFileSync(join(home, "settings.yaml"), "{}\n");
    marker.remove();
    expect(readdirSync(home)).toEqual(["settings.yaml"]);
    expect(existsSync(join(dir, ".laplace"))).toBe(true);
  });
});

describe("the NSIS setup's uninstall", () => {
  const entry = {
    DisplayName: "LAPLACE Eidolon 0.0.0-dev",
    DisplayVersion: "0.0.0-dev",
    UninstallString: `"${WIN_UNINSTALLER}" /currentuser`,
  };

  test("an entry names the install folder's uninstaller, for this user", () => {
    expect(namesUninstaller(entry, WIN_FOLDER)).toBe(true);
    expect(namesUninstaller(entry, WIN_FOLDER.toUpperCase())).toBe(true);
    expect(
      namesUninstaller({ ...entry, UninstallString: `"${WIN_UNINSTALLER}"` }, WIN_FOLDER),
    ).toBe(false);
    expect(namesUninstaller(entry, "C:\\Program Files\\LAPLACE Eidolon")).toBe(false);
    expect(namesUninstaller({}, WIN_FOLDER)).toBe(false);
  });

  test("runs silently only the entry naming the folder's uninstaller, with /S; else nothing", () => {
    const other = {
      DisplayName: "LAPLACE Eidolon Notes 2.1.0",
      UninstallString: `"C:\\Users\\runneradmin\\AppData\\Local\\Programs\\eidolon-notes\\Uninstall LAPLACE Eidolon Notes.exe" /currentuser`,
    };
    expect(silentUninstall([other, entry], WIN_FOLDER)).toEqual({
      command: WIN_UNINSTALLER,
      args: ["/currentuser", "/S"],
    });
    expect(silentUninstall([other], WIN_FOLDER)).toBeNull();
    expect(silentUninstall([], WIN_FOLDER)).toBeNull();
  });
});
