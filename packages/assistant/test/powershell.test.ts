// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/test/powershell-tool.test.ts@ac78a60
//
// The powershell tool anywhere: its name, place, replay and stub. Then on Windows, real PowerShell:
// UTF-8 output through BashJobs, pi's exit codes in 5.1 and 7, and an abort's tree kill.
import { existsSync } from "node:fs";
import { join, win32 } from "node:path";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { createTaskTools } from "../src/task-tools.ts";
import { BashJobs } from "../src/tools/jobs.ts";
import { createLocalPowerShellOperations } from "../src/tools/powershell.ts";
import { getPowerShellConfig, shellEnv } from "../src/tools/shell.ts";
import { folderGuard, removeTempFolders, tempFolder } from "./tool-folder.ts";

const { shellOverride } = vi.hoisted(() => ({
  shellOverride: { path: undefined as string | undefined },
}));

vi.mock("../src/tools/shell.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/tools/shell.ts")>();
  return {
    ...actual,
    getPowerShellConfig: (path: string, env?: NodeJS.ProcessEnv) =>
      shellOverride.path === undefined
        ? actual.getPowerShellConfig(path, env)
        : { shell: shellOverride.path, args: actual.POWERSHELL_ARGS },
  };
});

afterEach(() => {
  shellOverride.path = undefined;
});

afterAll(removeTempFolders);

test("powershell comes after bash, never runs again on its own, runs one call at a time, and its stub names PowerShell command N", async () => {
  const jobs = await BashJobs.open(await tempFolder());
  const guard = folderGuard(await tempFolder());
  const tools = createTaskTools(guard, { bash: jobs, shells: ["bash", "powershell"] });
  expect(tools.map((tool) => tool.schema.name)).toEqual([
    "read",
    "write",
    "edit",
    "ls",
    "find",
    "grep",
    "bash",
    "powershell",
    "bash_output",
    "bash_kill",
    "todo",
  ]);
  const tool = tools.find((each) => each.schema.name === "powershell");
  expect([tool?.replay, tool?.executionMode]).toEqual(["never", "sequential"]);
  expect(tool?.elided?.({ id: 3, background: false }, 8120)).toBe(
    "[Result elided to save context: PowerShell command 3 returned 8120 characters. bash_output " +
      "with id 3 shows its output; don't run the command again to see it.]",
  );
});

/** PowerShell `fileName` where its installer puts it, or where the lookup finds it. */
function findPowerShell(fileName: "powershell.exe" | "pwsh.exe"): string | undefined {
  if (process.platform !== "win32") return undefined;
  const candidates =
    fileName === "powershell.exe"
      ? [
          join(
            process.env.SystemRoot ?? "C:\\Windows",
            "System32",
            "WindowsPowerShell",
            "v1.0",
            fileName,
          ),
        ]
      : [join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", fileName)];
  const configured = getPowerShellConfig(process.env.PATH ?? "").shell;
  if (win32.basename(configured).toLowerCase() === fileName) candidates.unshift(configured);
  return candidates.find((candidate) => existsSync(candidate));
}

/** Runs `command` as the tool does, in a folder of its own. */
async function exec(command: string, env?: Readonly<Record<string, string>>) {
  let output = "";
  const { exitCode } = await createLocalPowerShellOperations().exec(command, await tempFolder(), {
    onData: (data) => {
      output += data.toString();
    },
    ...(env === undefined ? {} : { env }),
  });
  return { exitCode, output };
}

describe.runIf(process.platform === "win32")("powershell on Windows", () => {
  test("prints UTF-8 through BashJobs, under a process-local Bypass", async () => {
    const jobs = await BashJobs.open(await tempFolder());
    const result = await jobs.run("Write-Output 'héllo €'; Get-ExecutionPolicy -Scope Process", {
      shell: "powershell",
      guard: folderGuard(await tempFolder()),
      timeoutMs: 60_000,
      wait: true,
      signal: new AbortController().signal,
    });
    expect(result.content).toBe("héllo €\nBypass\n");
  }, 60_000);

  test("runs a command that starts with using statements, which must come first", async () => {
    const build = "[StringBuilder]::new('pi').Append('-ok').ToString()";
    const results = await Promise.all(
      [
        `using namespace System.Text\n${build}`,
        `using namespace System.Text; ${build}`,
        `# a comment may come first\nusing namespace System.Text\n${build}`,
        // Its status is the command's own, not the prefix's.
        "using namespace System.Text; Get-Item C:\\pi-missing-8842",
      ].map((command) => exec(command)),
    );
    expect(
      results.map(({ exitCode, output }) => [exitCode, output.includes("pi-ok") ? "pi-ok" : ""]),
    ).toEqual([
      [0, "pi-ok"],
      [0, "pi-ok"],
      [0, "pi-ok"],
      [1, ""],
    ]);
  }, 60_000);

  // pi #8842: Windows PowerShell 5.1 turned redirected native stderr into a failed command although
  // the native command exited 0. Both shells must report the exit codes PowerShell 7 reports.
  const stderrExit0 = 'cmd /c "echo progress 1>&2 & exit 0"';
  const stderrExit7 = 'cmd /c "echo progress 1>&2 & exit 7"';
  const cases: [command: string, exitCode: number][] = [
    [`${stderrExit0} 2>&1 | Select-Object -Last 3`, 0],
    [`${stderrExit0} 2>&1`, 0],
    [`${stderrExit0} 2>$null`, 0],
    [`$output = ${stderrExit0} 2>&1`, 0],
    [stderrExit0, 0],
    [`Get-Item C:\\pi-missing-8842; ${stderrExit0} 2>&1`, 0],
    [`${stderrExit7} 2>&1 | Select-Object -Last 3`, 1],
    [stderrExit7, 1],
    ['cmd /c "exit 3"', 1],
    ["Get-Item C:\\pi-missing-8842", 1],
    [`${stderrExit0} 2>&1; Get-Item C:\\pi-missing-8842`, 1],
    ['Write-Error "failed"', 1],
    ['throw "failed"', 1],
    [`${stderrExit7}; Write-Output done`, 0],
    ["Write-Output done # comment", 0],
    [`Set-StrictMode -Version Latest; ${stderrExit0} 2>&1`, 0],
    ["exit 5", 5],
  ];
  // Unfinished commands are parse errors: nothing runs, not even the first statement. One ends in
  // a backtick, which gets no suffix, and one in a pipe, which the suffix's lone `;` keeps unfinished.
  const unfinished = ["Write-Output done `", "Get-ChildItem |"].map(
    (statement) => `Write-Output ("pi-" + "ran"); ${statement}`,
  );
  // GitHub's Windows image has PowerShell keep its module cache where this variable says, and a
  // command's environment leaves the variable out. Without it 5.1 looks through every module of the
  // image at each start, 5 s or more.
  const moduleCache = process.env.PSModuleAnalysisCachePath;

  for (const fileName of ["powershell.exe", "pwsh.exe"] as const) {
    const shell = findPowerShell(fileName);
    test.skipIf(shell === undefined)(
      `reports PowerShell 7's exit codes with ${fileName}`,
      async () => {
        shellOverride.path = shell;
        const env = {
          ...(await shellEnv()),
          ...(moduleCache === undefined ? {} : { PSModuleAnalysisCachePath: moduleCache }),
        };
        const finished = await Promise.all(
          cases.map(async ([command]) => [command, (await exec(command, env)).exitCode]),
        );
        expect(finished).toEqual(cases);
        const refused = await Promise.all(
          unfinished.map(async (command) => {
            const { exitCode, output } = await exec(command, env);
            return [command, exitCode, output.includes("pi-ran")];
          }),
        );
        expect(refused).toEqual(unfinished.map((command) => [command, 1, false]));
      },
      60_000,
    );
  }

  test("an abort kills what a command started", async () => {
    const controller = new AbortController();
    let output = "";
    const running = createLocalPowerShellOperations().exec(
      `node -e "console.log(process.pid); setInterval(() => {}, 1000)"`,
      await tempFolder(),
      {
        onData: (data) => {
          output += data.toString();
        },
        signal: controller.signal,
      },
    );
    try {
      const pid = await vi.waitFor(
        () => {
          const printed = /^(\d+)\r?$/m.exec(output)?.[1];
          if (printed === undefined) throw new Error("no pid printed yet");
          return Number(printed);
        },
        { timeout: 15_000, interval: 50 },
      );
      controller.abort();
      await expect(running).rejects.toThrow("aborted");
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
        timeout: 5_000,
        interval: 50,
      });
    } finally {
      // A failed check still ends the command's endless node.
      controller.abort();
      await running.catch(() => {});
    }
  }, 30_000);
});
