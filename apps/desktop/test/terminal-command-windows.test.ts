// The terminal command on Windows, for real: commandState and changeCommand running the PATH script
// on a scratch key under HKCU, never the real Environment, and the .cmd launcher against a stand-in
// install whose Eidolon.exe is this Node. Windows only.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BACKEND_RUNTIME_ARGS } from "../src/main/controller.ts";
import { STRINGS } from "../src/main/strings.ts";
import { type CommandHost, changeCommand, commandState } from "../src/main/terminal-command.ts";
import { powershellArgs } from "../src/main/update-signature.ts";
import { ended } from "./ended.ts";

const WINDOWS = process.platform === "win32";
const LAUNCHER = join(import.meta.dirname, "..", "launchers", "win", "eidolon.cmd");
const TEST_KEY = "Software\\Eidolon Test";
/** Characters cmd.exe and PowerShell treat specially, and some that aren't ASCII. */
const AWKWARD = "Eidolon Test (x) & 中文 O’Neil";

function literal(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
}

/** Runs `script` on Windows PowerShell as the app does, without PowerShell 7's module path. */
async function powershell(script: string): Promise<string> {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^psmodulepath$/i.test(name)) delete env[name];
  const { stdout } = await promisify(execFile)("powershell.exe", powershellArgs(script), {
    env,
    windowsHide: true,
  });
  return stdout;
}

type Values = Record<string, { kind: string; value: string }>;

/** The values of HKCU's `key` as the registry holds them, or null when there's no such key. */
async function readKey(key: string): Promise<Values | null> {
  const out = await powershell(
    [
      "$ProgressPreference = 'SilentlyContinue'",
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
      `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(${literal(key)})`,
      "if ($null -eq $k) { [Console]::Out.Write('null'); exit 0 }",
      "$values = @{}",
      "foreach ($n in $k.GetValueNames()) {",
      "  $values[$n] = @{ kind = [string]$k.GetValueKind($n); value = [string]$k.GetValue($n, '', 'DoNotExpandEnvironmentNames') }",
      "}",
      "[Console]::Out.Write((ConvertTo-Json -InputObject $values -Compress -Depth 3))",
    ].join("\n"),
  );
  return JSON.parse(out.trim());
}

/** Sets HKCU's `key` values, each as its kind, or deletes the ones given null. */
async function writeKey(
  key: string,
  values: Record<string, { kind: string; value: string } | null>,
): Promise<void> {
  await powershell(
    [
      `$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey(${literal(key)})`,
      ...Object.entries(values).map(([name, entry]) =>
        entry === null
          ? `$k.DeleteValue(${literal(name)}, $false)`
          : `$k.SetValue(${literal(name)}, ${literal(entry.value)}, ${literal(entry.kind)})`,
      ),
    ].join("\n"),
  );
}

/** Deletes `key`, then the test keys' parent when nothing else is in it. */
async function deleteKey(key: string): Promise<void> {
  await powershell(
    [
      `[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree(${literal(key)}, $false)`,
      `$parent = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(${literal(TEST_KEY)})`,
      "if ($null -ne $parent) {",
      "  $empty = $parent.SubKeyCount -eq 0 -and $parent.ValueCount -eq 0",
      "  $parent.Dispose()",
      `  if ($empty) { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey(${literal(TEST_KEY)}, $false) }`,
      "}",
    ].join("\n"),
  );
}

/** A path as Windows compares it: its long form, without case. */
function same(path: string): string {
  return realpathSync.native(path).toLowerCase();
}

/**
 * Copies this Node to `to` marked a GUI program in its PE header, as Eidolon.exe is, so `start`
 * opens no console window for it.
 */
function guiCopy(to: string): void {
  const exe = readFileSync(process.execPath);
  const pe = exe.readUInt32LE(0x3c);
  // The optional header's Subsystem, at the same offset in PE32 and PE32+: 3 console, 2 GUI.
  const subsystem = pe + 24 + 68;
  if (exe.readUInt32LE(pe) !== 0x4550 || exe.readUInt16LE(subsystem) !== 3) {
    throw new Error(`${process.execPath} isn't a console program's PE`);
  }
  exe.writeUInt16LE(2, subsystem);
  writeFileSync(to, exe);
}

// A skipped suite's body still runs to collect its tests: what touches the disk waits for beforeAll.
describe.runIf(WINDOWS)("the PATH script on a scratch key", { concurrent: true }, () => {
  const scratch = `${TEST_KEY}\\${randomUUID()}`;
  let root = "";
  let install = "";
  let folder = "";
  const path = (value: string, kind: string) => ({ kind, value });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "eidolon-path-"));
    install = join(root, AWKWARD);
    folder = join(install, "resources", "bin");
    mkdirSync(folder, { recursive: true });
    process.env.EIDOLON_TEST_ROOT = install;
  });

  afterAll(async () => {
    delete process.env.EIDOLON_TEST_ROOT;
    await deleteKey(scratch);
    rmSync(root, { recursive: true, force: true });
    expect(await readKey(scratch)).toBeNull();
  }, 60_000);

  /** The app's command on a key of its own under `scratch`, and the warnings it logged. */
  function hostOn(name: string) {
    const key = `${scratch}\\${name}`;
    const warn: string[] = [];
    const host: CommandHost = {
      platform: "win32",
      resourcesPath: join(install, "resources"),
      unavailable: null,
      strings: () => STRINGS.en,
      log: { info: () => {}, warn: (line) => warn.push(line) },
      userKey: key,
    };
    return { key, warn, host };
  }

  test("adds the folder once, keeping the value's kind and every other entry, then removes it", async () => {
    const { key, warn, host } = hostOn("others");
    const others = "C:\\Other;%SystemRoot%\\Tools";
    await writeKey(key, { Path: path(others, "String"), Kept: path("yes", "String") });
    expect(await commandState(host)).toEqual({ state: "absent", path: folder });
    for (let i = 0; i < 2; i++) {
      expect(await changeCommand(host, "install")).toEqual({
        command: { state: "installed", path: folder },
      });
      expect(await readKey(key)).toEqual({
        Path: path(`${others};${folder}`, "String"),
        Kept: path("yes", "String"),
      });
    }
    expect(await commandState(host)).toEqual({ state: "installed", path: folder });
    expect(await changeCommand(host, "remove")).toEqual({
      command: { state: "absent", path: folder },
    });
    expect(await readKey(key)).toEqual({
      Path: path(others, "String"),
      Kept: path("yes", "String"),
    });
    expect(warn).toEqual([]);
  }, 180_000);

  test("knows the folder spelled otherwise: a variable, another case, a trailing backslash", async () => {
    const { key, warn, host } = hostOn("spelled");
    const spelled = "%EIDOLON_TEST_ROOT%\\RESOURCES\\BIN\\;C:\\Other";
    await writeKey(key, { Path: path(spelled, "ExpandString") });
    expect(await commandState(host)).toEqual({ state: "installed", path: folder });
    expect(await changeCommand(host, "install")).toEqual({
      command: { state: "installed", path: folder },
    });
    expect((await readKey(key))?.Path).toEqual(path(spelled, "ExpandString"));
    expect(await changeCommand(host, "remove")).toEqual({
      command: { state: "absent", path: folder },
    });
    expect((await readKey(key))?.Path).toEqual(path("C:\\Other", "ExpandString"));
    expect(warn).toEqual([]);
  }, 180_000);

  test("with no Path, adds one as REG_EXPAND_SZ", async () => {
    const { key, warn, host } = hostOn("none");
    await writeKey(key, { Path: null });
    expect(await commandState(host)).toEqual({ state: "absent", path: folder });
    expect(await changeCommand(host, "install")).toEqual({
      command: { state: "installed", path: folder },
    });
    expect((await readKey(key))?.Path).toEqual(path(folder, "ExpandString"));
    expect(await changeCommand(host, "remove")).toEqual({
      command: { state: "absent", path: folder },
    });
    expect((await readKey(key))?.Path).toEqual(path("", "ExpandString"));
    expect(warn).toEqual([]);
  }, 180_000);
});

describe.runIf(WINDOWS)("the .cmd launcher against a stand-in install", () => {
  let root = "";
  /** A stand-in install whose Eidolon.exe is this Node. */
  let install = "";
  /** One whose Eidolon.exe is a GUI copy of it. */
  let gui = "";
  /** Where the stand-in CLI writes what it got. */
  const CLI = [
    "process.stdout.write(JSON.stringify({",
    "  execPath: process.execPath,",
    "  execArgv: process.execArgv,",
    "  argv: process.argv.slice(1),",
    "  env: Object.fromEntries(",
    '    ["ELECTRON_RUN_AS_NODE", "EIDOLON_APP_ROOT", "EIDOLON_NO_DOTENV", "EIDOLON_HOME"].map(',
    "      (name) => [name, process.env[name] ?? null],",
    "    ),",
    "  ),",
    "}));",
    'if (process.argv.at(-1) === "exit-7") process.exitCode = 7;',
    "",
  ].join("\n");

  /** The install at `dir`, its LAPLACE Eidolon.exe written by `binary`. */
  function standIn(dir: string, binary: (to: string) => void): void {
    mkdirSync(join(dir, "resources", "bin"), { recursive: true });
    mkdirSync(join(dir, "resources", "eidolon", "dist"), { recursive: true });
    binary(join(dir, "LAPLACE Eidolon.exe"));
    copyFileSync(LAUNCHER, join(dir, "resources", "bin", "eidolon.cmd"));
    writeFileSync(join(dir, "resources", "eidolon", "dist", "cli.js"), CLI);
  }

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "eidolon-cmd-"));
    install = join(root, AWKWARD);
    gui = join(root, "gui", AWKWARD);
    standIn(install, (to) => copyFileSync(process.execPath, to));
    standIn(gui, guiCopy);
  }, 120_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /** cmd.exe running the launcher of the install at `dir` with `args` as typed, as a terminal does. */
  function cmd(dir: string, args: string, env: NodeJS.ProcessEnv) {
    const launcher = join(dir, "resources", "bin", "eidolon.cmd");
    return ended(
      spawn("cmd.exe", ["/d", "/s", "/c", `""${launcher}"${args}"`], {
        env,
        windowsHide: true,
        windowsVerbatimArguments: true,
      }),
    );
  }

  test("with arguments, runs the CLI on the install's binary as Node, exiting as it does", async () => {
    const env = {
      ...process.env,
      NODE_OPTIONS: undefined,
      ELECTRON_RUN_AS_NODE: undefined,
      EIDOLON_HOME: "C:\\an eidolon home",
    };
    const [run, seven, after] = await Promise.all([
      cmd(install, ' search --help "two words" "a & b"', env),
      cmd(install, " search exit-7", env),
      // The terminal keeps none of the launcher's variables, or its next `code` would run as Node.
      cmd(install, " search & if defined ELECTRON_RUN_AS_NODE (echo leaked) else (echo kept)", env),
    ]);
    expect([run.status, run.stderr]).toEqual([0, ""]);
    const got = JSON.parse(run.stdout);
    expect(same(got.execPath)).toBe(same(join(install, "LAPLACE Eidolon.exe")));
    expect(got.execArgv).toEqual([...BACKEND_RUNTIME_ARGS]);
    expect(same(got.argv[0])).toBe(same(join(install, "resources", "eidolon", "dist", "cli.js")));
    expect(got.argv.slice(1)).toEqual(["search", "--help", "two words", "a & b"]);
    expect(got.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: "1",
      EIDOLON_NO_DOTENV: "1",
      EIDOLON_HOME: "C:\\an eidolon home",
    });
    expect(same(got.env.EIDOLON_APP_ROOT)).toBe(same(join(install, "resources", "eidolon")));
    expect(seven.status).toBe(7);
    expect(after.stdout).toMatch(/\}kept\r\n$/);
  }, 60_000);

  test("with none, starts the install's binary with nothing to run and ELECTRON_RUN_AS_NODE cleared", async () => {
    // The stand-in is Node, so a preload stands in for the app: it records how it started, then
    // exits before Node reads a script. Forward slashes: NODE_OPTIONS takes a backslash as an escape.
    const opened = join(root, "opened.json");
    const preload = join(root, "opened.cjs");
    writeFileSync(
      preload,
      [
        'const { renameSync, writeFileSync } = require("node:fs");',
        "const { argv, env } = process;",
        "const started = { argv, runAsNode: env.ELECTRON_RUN_AS_NODE ?? null };",
        // Renamed into place, so the wait below never reads half of it.
        `writeFileSync(${JSON.stringify(`${opened}.part`)}, JSON.stringify(started));`,
        `renameSync(${JSON.stringify(`${opened}.part`)}, ${JSON.stringify(opened)});`,
        "process.exit(0);",
        "",
      ].join("\n"),
    );
    const run = await cmd(gui, "", {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"`,
    });
    expect([run.status, run.stdout, run.stderr]).toEqual([0, "", ""]);
    const deadline = Date.now() + 30_000;
    while (!existsSync(opened) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const started = JSON.parse(readFileSync(opened, "utf8"));
    expect(started.runAsNode).toBeNull();
    expect(started.argv).toHaveLength(1);
    expect(same(started.argv[0])).toBe(same(join(gui, "LAPLACE Eidolon.exe")));
  }, 60_000);
});
