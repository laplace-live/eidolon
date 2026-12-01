// The `eidolon` a task's commands find first on their PATH, in the data home's bin folder beside
// the managed yt-dlp: a shell script that runs this install's CLI on the app's own runtime, with its
// data home, whatever the command's cut environment holds, and on Windows a .cmd that does the same
// for PowerShell. The app writes them again at each start.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { binDir, cliEntry, jsRuntime } from "@eidolon/config";
import { replaceFile } from "./transcript.ts";

/** The npm package's own files and its no-.env rule, which its launcher sets for the app. */
const CARRIED = ["EIDOLON_APP_ROOT", "EIDOLON_NO_DOTENV"] as const;

export interface EidolonScript {
  /** What runs the CLI: the app's own runtime (jsRuntime). */
  readonly runtime: ReturnType<typeof jsRuntime>;
  /** The CLI's entry (cliEntry). */
  readonly entry: string;
  readonly dataHome: string;
  /** The app's environment, whose CARRIED variables the CLI gets too. */
  readonly env: NodeJS.ProcessEnv;
  /** This process's when omitted. */
  readonly platform?: NodeJS.Platform;
}

/** What the CLI gets set, in order: its data home, the runtime's, then CARRIED's from `env`. */
function variables(options: Omit<EidolonScript, "platform">): [string, string][] {
  return [
    ["EIDOLON_HOME", options.dataHome],
    ...Object.entries(options.runtime.env),
    ...CARRIED.flatMap((name): [string, string][] => {
      const value = options.env[name];
      return value ? [[name, value]] : [];
    }),
  ];
}

function quoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The script, in POSIX sh; on Windows, for Git Bash, its paths with forward slashes. */
export function eidolonScript(options: EidolonScript): string {
  const { runtime } = options;
  const windows = (options.platform ?? process.platform) === "win32";
  const sh = (value: string) => quoted(windows ? value.replaceAll("\\", "/") : value);
  return [
    "#!/bin/sh",
    "# Eidolon's CLI for a task's commands. Eidolon writes this file again each time it starts.",
    ...variables(options).map(([name, value]) => `${name}=${sh(value)}; export ${name}`),
    `exec ${[runtime.command, ...runtime.args, options.entry].map(sh).join(" ")} "$@"`,
    "",
  ].join("\n");
}

/**
 * The script as a .cmd, which PowerShell finds through PATHEXT: CRLF lines, delayed expansion off
 * so a `!` stays, and each `%` doubled, as cmd.exe expands `%…%` even between quotes.
 */
export function eidolonBatch(options: Omit<EidolonScript, "platform">): string {
  const { runtime } = options;
  const escaped = (value: string) => value.replaceAll("%", "%%");
  const words = [runtime.command, ...runtime.args, options.entry].map(
    (word) => `"${escaped(word)}"`,
  );
  return [
    "@echo off",
    "rem Eidolon's CLI for a task's commands in PowerShell. Eidolon writes this file again each time it starts.",
    "setlocal DisableDelayedExpansion",
    ...variables(options).map(([name, value]) => `set "${name}=${escaped(value)}"`),
    `${words.join(" ")} %*`,
    "exit /b %errorlevel%",
    "",
  ].join("\r\n");
}

/**
 * Writes `<dataHome>/bin/eidolon` whole, and on Windows `eidolon.cmd` beside it, each readable and
 * runnable by this user only, for this process's runtime, CLI and environment; resolves to their
 * paths, the sh script's first.
 */
export async function writeEidolonCommand(dataHome: string): Promise<string[]> {
  const bin = binDir(dataHome);
  await mkdir(bin, { recursive: true, mode: 0o700 });
  const options = { runtime: jsRuntime(), entry: cliEntry(), dataHome, env: process.env };
  const files: [path: string, text: string][] = [[join(bin, "eidolon"), eidolonScript(options)]];
  if (process.platform === "win32") files.push([join(bin, "eidolon.cmd"), eidolonBatch(options)]);
  await Promise.all(files.map(([path, text]) => replaceFile(path, text, 0o700)));
  return files.map(([path]) => path);
}
