import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  parseRegistryOutput,
  type RegistryOptions,
  readRegistry,
  registryScript,
} from "../src/main/registry-environment.ts";
import { powershell as standInPowershell } from "./stand-in.ts";

const KEYS = ["HKCU:\\Software\\Eidolon Test\\System", "HKCU:\\Software\\Eidolon Test\\User"];
const SOON = { interval: 5, timeout: 10_000 };
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "eidolon-registry-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A stand-in powershell.exe that runs `body`, named by the options and in their environment's PATH too. */
function powershell(body: string): {
  readonly options: RegistryOptions & { readonly env: NodeJS.ProcessEnv };
  readonly script: () => string;
} {
  const { path, script } = standInPowershell(join(directory, "powershell.exe"), body);
  return {
    options: { env: { PATH: `${directory}:/usr/bin:/bin` }, powershell: path },
    script,
  };
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("registryScript", () => {
  test("takes each key as a literal, and prints its values unexpanded with their kinds, as UTF-8", () => {
    const script = registryScript(["HKCU:\\Software\\it's", "HKCU:\\Environment"]);
    expect(script).toContain("$keys = @('HKCU:\\Software\\it''s', 'HKCU:\\Environment')");
    expect(script).toContain("$key.GetValue($name, $null, 'DoNotExpandEnvironmentNames')");
    expect(script).toContain("[string]$key.GetValueKind($name)");
    expect(script).toContain("[Console]::OutputEncoding = [Text.Encoding]::UTF8");
  });
});

describe("parseRegistryOutput", () => {
  test("puts each value under its key, in order, ended at its first NUL", () => {
    const output = JSON.stringify([
      { Key: 0, Name: "Path", Kind: "ExpandString", Value: "%SystemRoot%\\system32" },
      { Key: 2, Name: "USERNAME", Kind: "String", Value: "owner" },
      { Key: 0, Name: "OS", Kind: "String", Value: "Windows_NT\u0000" },
    ]);
    expect(parseRegistryOutput(`${output}\r\n`, 3)).toEqual([
      [
        { name: "Path", kind: "ExpandString", value: "%SystemRoot%\\system32" },
        { name: "OS", kind: "String", value: "Windows_NT" },
      ],
      [],
      [{ name: "USERNAME", kind: "String", value: "owner" }],
    ]);
    expect(parseRegistryOutput("[]", 2)).toEqual([[], []]);
  });

  test("refuses any other output", () => {
    const record = { Key: 0, Name: "A", Kind: "String", Value: "a" };
    for (const output of [
      "",
      "Get-Item : Access is denied.",
      JSON.stringify(record),
      JSON.stringify([1]),
      JSON.stringify([null]),
      JSON.stringify([{ ...record, Key: 2 }]),
      JSON.stringify([{ ...record, Key: 0.5 }]),
      JSON.stringify([{ ...record, Key: "0" }]),
      JSON.stringify([{ ...record, Value: 1 }]),
      JSON.stringify([{ Key: 0, Name: "A", Kind: "String" }]),
    ]) {
      expect(parseRegistryOutput(output, 2), output).toBeUndefined();
    }
  });
});

// The stand-in powershell.exe is a POSIX script.
describe.skipIf(process.platform === "win32")("readRegistry", () => {
  test("runs the script encoded, on the environment given but PSModulePath, and returns each key's values", async () => {
    const records = join(directory, "registry.json");
    const seen = join(directory, "env");
    writeFileSync(
      records,
      JSON.stringify([{ Key: 1, Name: "Path", Kind: "ExpandString", Value: "C:\\工具;%TOOLS%" }]),
    );
    const stand = powershell(`env > '${seen}'\ncat '${records}'`);
    const env = {
      ...stand.options.env,
      PSModulePath: "C:\\pwsh\\Modules",
      psmodulepath: "x",
      KEPT: "1",
    };
    await expect(readRegistry(KEYS, { ...stand.options, env })).resolves.toEqual({
      values: [[], [{ name: "Path", kind: "ExpandString", value: "C:\\工具;%TOOLS%" }]],
    });
    expect(stand.script()).toBe(registryScript(KEYS));
    const given = readFileSync(seen, "utf8");
    expect(given).toMatch(/^KEPT=1$/m);
    expect(given).not.toMatch(/^psmodulepath=/im);
  });

  test("runs the system's PowerShell by its full path, never a powershell.exe that PATH holds", async () => {
    const marker = join(directory, "ran");
    const { env } = powershell(`touch '${marker}'`).options;
    await expect(readRegistry(KEYS, { env })).resolves.toEqual({
      failure: "spawn C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe ENOENT",
    });
    await expect(
      readRegistry(KEYS, { env: { ...env, SystemRoot: "D:\\Windows" } }),
    ).resolves.toEqual({
      failure: "spawn D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe ENOENT",
    });
    expect(existsSync(marker)).toBe(false);
  });

  test("reports PowerShell's exit with the first line it printed on stderr, output it can't read, and a spawn that fails", async () => {
    const said = powershell("printf 'Access is denied.\\r\\nAt line:1 char:1\\n' >&2; exit 1");
    await expect(readRegistry(KEYS, said.options)).resolves.toEqual({
      failure: "exit 1: Access is denied.",
    });
    const quiet = powershell("exit 3");
    await expect(readRegistry(KEYS, quiet.options)).resolves.toEqual({ failure: "exit 3" });
    const garbled = powershell("echo 'not JSON'");
    await expect(readRegistry(KEYS, garbled.options)).resolves.toEqual({ failure: "unparsed" });
    const missing = join(directory, "missing.exe");
    await expect(readRegistry(KEYS, { powershell: missing })).resolves.toEqual({
      failure: `spawn ${missing} ENOENT`,
    });
  });

  test("kills PowerShell past its deadline", async () => {
    // execFile answers once the process has ended, which this one does in 30 s unless killed.
    const { options } = powershell("exec sleep 30");
    await expect(readRegistry(KEYS, { ...options, timeoutMs: 20 })).resolves.toEqual({
      failure: "timeout",
    });
  });

  test("kills PowerShell on abort, and starts none when already aborted", async () => {
    const pid = join(directory, "pid");
    const stand = powershell(`echo $$ > '${pid}'\nexec sleep 30`);
    const controller = new AbortController();
    const read = readRegistry(KEYS, { ...stand.options, signal: controller.signal });
    const child = await vi.waitFor(() => {
      const value = Number(readFileSync(pid, "utf8"));
      expect(value).toBeGreaterThan(0);
      return value;
    }, SOON);
    controller.abort();
    await expect(read).resolves.toEqual({ failure: "aborted" });
    await vi.waitFor(() => expect(running(child)).toBe(false), SOON);
    rmSync(pid);
    await expect(
      readRegistry(KEYS, { ...stand.options, signal: AbortSignal.abort() }),
    ).resolves.toEqual({ failure: "aborted" });
    expect(existsSync(pid)).toBe(false);
  });
});
