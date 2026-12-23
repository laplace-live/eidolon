// The supervisor against a fake server child, a plain script that follows a plan file and records
// each run's flags: restart on 75, signals passed on, and the child's exit code returned.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { asElectron } from "../../../../packages/config/test/electron.ts";
import { type ForwardedSignal, supervise } from "../../src/local/supervisor.ts";

const FAKE_SERVER = `
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const runs = join(import.meta.dirname, "runs.ndjson");
let index = 0;
try { index = readFileSync(runs, "utf8").trim().split("\\n").filter(Boolean).length; } catch {}
const step = JSON.parse(readFileSync(join(import.meta.dirname, "plan.json"), "utf8"))[index];
if (step.port !== undefined) {
  await new Promise((sent) => process.send({ kind: "listening", port: step.port }, sent));
}
if (step.onSignal !== undefined) {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      appendFileSync(join(import.meta.dirname, "signals.txt"), signal + "\\n");
      process.exit(step.onSignal);
    });
  }
}
appendFileSync(
  join(import.meta.dirname, "probes.ndjson"),
  JSON.stringify(process.env.EIDOLON_ENV_PROBE ?? null) + "\\n",
);
appendFileSync(join(import.meta.dirname, "pids.txt"), process.pid + "\\n");
appendFileSync(join(import.meta.dirname, "flags.ndjson"), JSON.stringify(process.execArgv) + "\\n");
appendFileSync(runs, JSON.stringify(process.argv.slice(2)) + "\\n");
if (step.exit !== undefined) process.exit(step.exit);
process.on("disconnect", () => process.exit(1));
`;

let dir: string;
let fire: ((signal: ForwardedSignal) => void) | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "eidolon-supervisor-"));
  writeFileSync(join(dir, "server.mjs"), FAKE_SERVER);
  fire = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function plan(steps: Record<string, number>[]): void {
  writeFileSync(join(dir, "plan.json"), JSON.stringify(steps));
}

function runs(): string[][] {
  const path = join(dir, "runs.ndjson");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

/** What each run wrote to `file`, a line of JSON each. */
function recorded(file: string): unknown[] {
  const lines = readFileSync(join(dir, file), "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line));
}

const started = () => vi.waitUntil(() => runs().length > 0, { interval: 5, timeout: 5000 });

function run(argv: string[], platform?: NodeJS.Platform): Promise<number> {
  return supervise(argv, {
    entry: join(dir, "server.mjs"),
    ...(platform === undefined ? {} : { platform }),
    signals: (forward) => {
      fire = forward;
      return () => {
        fire = null;
      };
    },
  });
}

describe("supervise", () => {
  test("restarts on 75 on the port the server bound, with no second browser tab, reading the .env afresh", async () => {
    plan([{ port: 41234, exit: 75 }, { port: 41234, exit: 75 }, { exit: 3 }]);
    // As load-env.ts applies the .env: after this process started. A key deleted from the .env
    // must not outlive the restart that follows.
    vi.stubEnv("EIDOLON_ENV_PROBE", "applied");
    expect(await run(["--port", "0", "-v"])).toBe(3);
    expect(runs()).toEqual([
      ["--host=localhost", "--port=0", "-v", "--open"],
      ["--host=localhost", "--port=41234", "-v", "--no-open"],
      ["--host=localhost", "--port=41234", "-v", "--no-open"],
    ]);
    expect(recorded("probes.ndjson")).toEqual([null, null, null]);
    expect(fire).toBeNull();
  });

  test("passes SIGINT on as SIGINT, and a 75 after it is not a restart", async () => {
    plan([{ onSignal: 75 }, { exit: 9 }]);
    const done = run([]);
    await started();
    fire?.("SIGINT");
    expect(await done).toBe(75);
    expect(runs()).toHaveLength(1);
    expect(readFileSync(join(dir, "signals.txt"), "utf8")).toBe("SIGINT\n");
  });

  test("on Windows passes nothing on: the server shares the console and hears Ctrl-C itself", async () => {
    plan([{ onSignal: 75 }, { exit: 9 }]);
    const done = run([], "win32");
    await started();
    fire?.("SIGINT");
    // In the console's place, and another signal: a SIGINT passed on would have come before it.
    process.kill(Number(readFileSync(join(dir, "pids.txt"), "utf8").trim()), "SIGTERM");
    // Still no restart.
    expect(await done).toBe(75);
    expect(runs()).toHaveLength(1);
    expect(readFileSync(join(dir, "signals.txt"), "utf8")).toBe("SIGTERM\n");
  });

  test("runs the npm package's dist/server.js when EIDOLON_APP_ROOT names it", async () => {
    mkdirSync(join(dir, "dist"));
    writeFileSync(
      join(dir, "dist", "server.js"),
      'process.exit(process.argv.includes("--port=41234") ? 7 : 1);',
    );
    vi.stubEnv("EIDOLON_APP_ROOT", dir);
    expect(await supervise(["--port", "41234"], { signals: () => () => {} })).toBe(7);
  });

  test("a server the signal kills reports 128 plus its number", async () => {
    plan([{}]);
    const done = run([]);
    await started();
    fire?.("SIGTERM");
    expect(await done).toBe(143);
  });

  test("starts the server, and each restart, with the runtime's flags before its entry", async () => {
    plan([{ port: 41234, exit: 75 }, { exit: 0 }]);
    const restore = asElectron();
    try {
      expect(await run([])).toBe(0);
    } finally {
      restore();
    }
    expect(recorded("flags.ndjson")).toEqual(
      Array(2).fill(["--disable-sigusr1", "--use-system-ca"]),
    );
    expect(runs()).toHaveLength(2);
  });
});
