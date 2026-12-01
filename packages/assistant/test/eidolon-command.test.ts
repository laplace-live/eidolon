// The eidolon command a task's commands run: the sh script and the .cmd, and that each runs this
// checkout's CLI from nothing but a command's cut environment, the .cmd in PowerShell on Windows.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cliEntry } from "@eidolon/config";
import { afterEach, describe, expect, test } from "vitest";
import { asElectron } from "../../config/test/electron.ts";
import { eidolonBatch, eidolonScript, writeEidolonCommand } from "../src/eidolon-command.ts";
import { createLocalPowerShellOperations } from "../src/tools/powershell.ts";
import { bashOffered, shellEnv } from "../src/tools/shell.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";

afterEach(removeTempFolders);

const PLACES = {
  runtime: { command: "/opt/node/bin/node", args: [], env: {} },
  entry: "/opt/eidolon/dist/cli.js",
  dataHome: "/home/o'neil/.laplace/eidolon",
};

describe("eidolonScript", () => {
  test("the npm package's: its launcher's variables, then the CLI on its Node", () => {
    const env = {
      EIDOLON_APP_ROOT: "/opt/eidolon",
      EIDOLON_NO_DOTENV: "1",
      OPENROUTER_API_KEY: "sk-or-SECRET",
    };
    expect(eidolonScript({ ...PLACES, env })).toBe(
      [
        "#!/bin/sh",
        "# Eidolon's CLI for a task's commands. Eidolon writes this file again each time it starts.",
        "EIDOLON_HOME='/home/o'\\''neil/.laplace/eidolon'; export EIDOLON_HOME",
        "EIDOLON_APP_ROOT='/opt/eidolon'; export EIDOLON_APP_ROOT",
        "EIDOLON_NO_DOTENV='1'; export EIDOLON_NO_DOTENV",
        `exec '/opt/node/bin/node' '/opt/eidolon/dist/cli.js' "$@"`,
        "",
      ].join("\n"),
    );
  });

  test("a checkout's: no launcher variables", () => {
    const script = eidolonScript({ ...PLACES, env: {} });
    expect(script).not.toContain("EIDOLON_APP_ROOT");
    expect(script).not.toContain("EIDOLON_NO_DOTENV");
  });

  test("Electron's: its binary runs the CLI as Node, with its flags before the CLI", () => {
    const runtime = {
      command: "/Applications/Eidolon.app/Eidolon",
      args: ["--disable-sigusr1", "--use-system-ca"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
    const script = eidolonScript({ ...PLACES, runtime, env: {} });
    expect(script).toContain("ELECTRON_RUN_AS_NODE='1'; export ELECTRON_RUN_AS_NODE\n");
    expect(script).toContain(
      `exec '/Applications/Eidolon.app/Eidolon' '--disable-sigusr1' '--use-system-ca' '/opt/eidolon/dist/cli.js' "$@"`,
    );
  });

  test("on Windows its paths take forward slashes, which Git Bash and Node both read", () => {
    const script = eidolonScript({
      runtime: { command: "C:\\Program Files\\nodejs\\node.exe", args: [], env: {} },
      entry: "C:\\npx\\node_modules\\@laplace.live\\eidolon\\dist\\cli.js",
      dataHome: "C:\\Users\\o'neil\\.laplace\\eidolon",
      env: { EIDOLON_APP_ROOT: "C:\\npx\\node_modules\\@laplace.live\\eidolon" },
      platform: "win32",
    });
    expect(script).toContain(
      "EIDOLON_HOME='C:/Users/o'\\''neil/.laplace/eidolon'; export EIDOLON_HOME\n",
    );
    expect(script).toContain(
      "EIDOLON_APP_ROOT='C:/npx/node_modules/@laplace.live/eidolon'; export EIDOLON_APP_ROOT\n",
    );
    expect(script).toContain(
      `exec 'C:/Program Files/nodejs/node.exe' 'C:/npx/node_modules/@laplace.live/eidolon/dist/cli.js' "$@"`,
    );
  });
});

describe("eidolonBatch", () => {
  test("the desktop app's, in CRLF lines: its variables, then the CLI after Electron's flags, each % doubled", () => {
    const batch = eidolonBatch({
      runtime: {
        command: "C:\\Users\\o%neil\\Eidolon\\LAPLACE Eidolon.exe",
        args: ["--disable-sigusr1", "--use-system-ca"],
        env: { ELECTRON_RUN_AS_NODE: "1" },
      },
      entry: "C:\\Users\\o%neil\\Eidolon\\resources\\eidolon\\dist\\cli.js",
      dataHome: "C:\\Users\\o%neil\\.laplace\\eidolon",
      env: {
        EIDOLON_APP_ROOT: "C:\\Users\\o%neil\\Eidolon\\resources\\eidolon",
        EIDOLON_NO_DOTENV: "1",
        OPENROUTER_API_KEY: "sk-or-SECRET",
      },
    });
    expect(batch).toBe(
      [
        "@echo off",
        "rem Eidolon's CLI for a task's commands in PowerShell. Eidolon writes this file again each time it starts.",
        "setlocal DisableDelayedExpansion",
        'set "EIDOLON_HOME=C:\\Users\\o%%neil\\.laplace\\eidolon"',
        'set "ELECTRON_RUN_AS_NODE=1"',
        'set "EIDOLON_APP_ROOT=C:\\Users\\o%%neil\\Eidolon\\resources\\eidolon"',
        'set "EIDOLON_NO_DOTENV=1"',
        '"C:\\Users\\o%%neil\\Eidolon\\LAPLACE Eidolon.exe" "--disable-sigusr1" "--use-system-ca" "C:\\Users\\o%%neil\\Eidolon\\resources\\eidolon\\dist\\cli.js" %*',
        "exit /b %errorlevel%",
        "",
      ].join("\r\n"),
    );
  });
});

describe.skipIf(!bashOffered())("writeEidolonCommand", () => {
  test("writes bin/eidolon for this user alone, and it runs the CLI on a bare PATH", async () => {
    const dataHome = await tempFolder();
    const path = join(dataHome, "bin", "eidolon");
    expect(await writeEidolonCommand(dataHome)).toEqual([path]);
    expect(statSync(path).mode & 0o777).toBe(0o700);
    expect(readFileSync(path, "utf8")).toContain(`EIDOLON_HOME='${dataHome}'; export EIDOLON_HOME`);
    const run = spawnSync(path, ["prepare-batch", "--help"], {
      cwd: dataHome,
      env: { PATH: "/usr/bin:/bin", HOME: dataHome },
      encoding: "utf8",
    });
    expect([run.status, run.stdout.split("\n")[0]]).toEqual([
      0,
      "usage: laplace-prepare-batch [-h] --expected-count EXPECTED_COUNT",
    ]);
    // Written again over the last.
    expect(await writeEidolonCommand(dataHome)).toEqual([path]);
  });

  test("inside Electron, it runs the CLI with the runtime's flags before it", async () => {
    const dataHome = await tempFolder();
    const restore = asElectron();
    let path: string;
    try {
      [path] = await writeEidolonCommand(dataHome);
    } finally {
      restore();
    }
    expect(readFileSync(path, "utf8")).toContain(
      `'--disable-sigusr1' '--use-system-ca' '${cliEntry()}' "$@"\n`,
    );
    const run = spawnSync(path, ["prepare-batch", "--help"], {
      cwd: dataHome,
      env: { PATH: "/usr/bin:/bin", HOME: dataHome },
      encoding: "utf8",
    });
    expect([run.status, run.stderr]).toEqual([0, ""]);
  });
});

describe.runIf(process.platform === "win32")("eidolon.cmd on Windows", () => {
  test("PowerShell finds it through PATHEXT, and the CLI it runs writes in a data home whose path isn't ASCII", async () => {
    const folder = await tempFolder();
    const dataHome = join(folder, "数据 home");
    const bin = join(dataHome, "bin");
    expect(await writeEidolonCommand(dataHome)).toEqual([
      join(bin, "eidolon"),
      join(bin, "eidolon.cmd"),
    ]);
    const env = await shellEnv(undefined, {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    });
    let output = "";
    const { exitCode } = await createLocalPowerShellOperations().exec(
      "eidolon theme set radius=0.5rem",
      folder,
      {
        onData: (data) => {
          output += data.toString();
        },
        env,
      },
    );
    expect(exitCode, output).toBe(0);
    expect(existsSync(join(dataHome, "ui", "theme.json")), output).toBe(true);
  }, 60_000);
});
