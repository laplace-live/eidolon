// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/src/core/tools/powershell.ts@ac78a60
//
// The powershell tool, Windows' commands on bash's machinery: in PowerShell 7 where it is
// installed, else in Windows PowerShell 5.1.
import { win32 } from "node:path";
import type { AssistantTool, PathGuard } from "../types.ts";
import {
  type BashOperations,
  COMMAND_GUIDELINES,
  COMMAND_LIMITS,
  createLocalShellOperations,
  createShellTool,
  SECONDS,
  type ShellToolConfig,
} from "./bash.ts";
import type { BashJobs } from "./jobs.ts";
import { getPowerShellConfig, shellEnv } from "./shell.ts";

export const POWERSHELL = "powershell";

const UTF8_OUTPUT_PREFIX =
  "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";

// Windows PowerShell 5.1 turns redirected native stderr into error records and sets $? to false, so
// `git push 2>&1 | Select-Object -Last 3` exits 1 although git exited 0 (pi #8842). PowerShell 7
// does not. Exit 0 when the last failure is only such a record and the native command exited 0;
// otherwise keep the -Command rule: 0 when the last statement succeeded, 1 when it failed. The lone
// `;` keeps an unfinished last statement, such as `Get-ChildItem |`, a parse error instead of
// continuing into the suffix and running.
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
  '\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

const USING = /^using\s+(?:namespace|module|assembly)\b/i;

/**
 * Where `command`'s leading `using` statements end, with the comments and blank lines among them:
 * PowerShell takes them only ahead of every other statement, and the prefix must also come before
 * the first other one, as its status is what the command's own last statement left.
 */
function usingEnd(command: string): number {
  let end = 0;
  for (let at = 0; at < command.length; ) {
    const next = command.indexOf("\n", at);
    const lineEnd = next === -1 ? command.length : next + 1;
    const line = command.slice(at, lineEnd);
    if (!line.trim().startsWith("#")) {
      let from = at;
      for (const statement of line.split(";")) {
        if (statement.trim() !== "" && !USING.test(statement.trim())) return end;
        from += statement.length + 1;
        end = Math.min(from, lineEnd);
      }
    }
    at = lineEnd;
  }
  return end;
}

/** Commands on this computer in the PowerShell getPowerShellConfig finds for a command's PATH. */
export function createLocalPowerShellOperations(): BashOperations {
  return {
    async exec(command, cwd, options) {
      const env = options.env ?? (await shellEnv());
      const config = getPowerShellConfig(env.PATH ?? "");
      // A final backtick would continue the command's last line into the suffix: it runs as written.
      const suffix =
        win32.basename(config.shell).toLowerCase() === "powershell.exe" && !command.endsWith("`")
          ? WINDOWS_POWERSHELL_EXIT_SUFFIX
          : "";
      const end = usingEnd(command);
      // A statement after the last `using` on its line starts the next line, after the prefix.
      const using =
        end > 0 && command[end - 1] !== "\n" ? `${command.slice(0, end)}\n` : command.slice(0, end);
      return createLocalShellOperations("PowerShell", () => config).exec(
        `${using}${UTF8_OUTPUT_PREFIX}${command.slice(end)}${suffix}`,
        cwd,
        { ...options, env },
      );
    },
  };
}

const POWERSHELL_TOOL: ShellToolConfig = {
  name: POWERSHELL,
  shell: "powershell",
  label: "PowerShell command",
  description:
    "Run a command with PowerShell in the task's folder and return what it printed, all of its " +
    "output together. Each command can wait for the owner's OK before it runs; one they refuse " +
    "returns an error saying so. It runs in a fresh, non-interactive PowerShell, PowerShell 7 " +
    "where it is installed and Windows PowerShell 5.1 otherwise, with no profile, no input and " +
    "no terminal: a command that asks a question or for confirmation fails, so pass flags such " +
    `as -Force or -Confirm:$false. ${COMMAND_LIMITS}`,
  commandDescription: "The PowerShell command line to run",
  snippet: "Run commands with PowerShell: tests, builds, git, package managers",
  guidelines: [
    "Use read, ls, find and grep to look at files, and write and edit to change them: a PowerShell command may have to wait for the owner's OK. Use powershell to run programs.",
    "Each PowerShell command starts in the task's folder in a fresh session with no profile: a Set-Location or an $env: change lasts only for that command.",
    `Don't start a program with Start-Process to leave it running: on Windows what a command leaves running when it exits isn't stopped, and outlives the task. A command still running after ${SECONDS} moves to the background on its own.`,
    ...COMMAND_GUIDELINES,
    "Where PowerShell 7 isn't installed this is Windows PowerShell 5.1, in which && and || don't parse and > writes UTF-16: run a step that needs the program before it to have worked as its own command, or after it inside if ($LASTEXITCODE -eq 0) { … }, since ; runs it either way, and write files with write, or with | Set-Content -Encoding utf8, rather than >.",
  ],
};

/** The powershell tool: `command` in the task's folder, on `jobs`. */
export function createPowerShellTool(guard: PathGuard, jobs: BashJobs): AssistantTool {
  return createShellTool(guard, jobs, POWERSHELL_TOOL);
}
