import "../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEntry, dataHome, personaIds, resetSettings, sourceFolder } from "@eidolon/config";
import { CLEANUP_LIMIT_MS } from "@eidolon/ingest";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  CLI_USAGE,
  COMMANDS,
  cleanupLimitMs,
  commandPersona,
  EVAL_PARSER,
  jobArgv,
  personaArg,
  runCli,
} from "../src/index.ts";
import { type MessageHost, relayStopMessages, STOP_MESSAGE } from "../src/job.ts";
import { blockNetwork, captureIo, captureLogs, setEnv } from "./helpers.ts";

blockNetwork();

let work = "";
let logs!: ReturnType<typeof captureLogs>;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "cli-dispatch-"));
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  rmSync(work, { recursive: true, force: true });
});

test("every command has its root script, and answers -h with its own usage", async () => {
  const { scripts } = JSON.parse(
    await readFile(join(import.meta.dirname, "../../../package.json"), "utf8"),
  ) as {
    scripts: Record<string, string>;
  };
  for (const name of Object.keys(COMMANDS)) {
    // A benchmark, which takes no arguments: -h would run it.
    const benchmark = name === "gate-decisions";
    const script = benchmark ? name : `laplace-${name}`;
    expect(scripts[script], name).toBe(`node apps/cli/src/main.ts ${name}`);
    if (benchmark) continue;
    const io = captureIo();
    expect(await runCli([name, "-h"], io.io), name).toBe(0);
    expect(io.stdout(), name).toStartWith(`usage: laplace-${name} [-h]`);
    expect(io.stderr(), name).toBe("");
  }
});

test("Ctrl-C quits a command that never reads its signal at once; the others get time to stop", () => {
  expect(cleanupLimitMs(["search", "晚安"])).toBe(0);
  expect(cleanupLimitMs(["refine", "--dry-run"])).toBe(CLEANUP_LIMIT_MS);
  expect(cleanupLimitMs([])).toBe(CLEANUP_LIMIT_MS);
});

test("no command, or an unknown one, is a usage error", async () => {
  for (const [argv, message] of [
    [[], "the following arguments are required: command"],
    [
      ["serach"],
      `argument command: invalid choice: 'serach' (choose from ${Object.keys(COMMANDS).join(", ")})`,
    ],
    [
      ["toString"],
      `argument command: invalid choice: 'toString' (choose from ${Object.keys(COMMANDS).join(", ")})`,
    ],
  ] as const) {
    const io = captureIo();
    expect(await runCli(argv, io.io)).toBe(2);
    expect(io.stderr()).toBe(`${CLI_USAGE}main.ts: error: ${message}\n`);
  }
});

test("-h lists the commands", async () => {
  const io = captureIo();
  expect(await runCli(["--help"], io.io)).toBe(0);
  expect(io.stdout()).toStartWith(CLI_USAGE);
  expect(io.stdout()).toContain("laplace-eval-retrieval");
  expect(io.stdout()).toContain("\n    prepare-batch       laplace-prepare-batch\n");
});

test("a command's usage error keeps its exit code", async () => {
  const usage = captureIo();
  expect(await runCli(["generate-image", "-n", "x"], usage.io)).toBe(2);
  expect(usage.stderr()).toEndWith(
    "laplace-generate-image: error: argument -n: invalid int value: 'x'\n",
  );
});

test("an uncaught error is the traceback's equivalent: its stack on stderr, exit 1", async () => {
  const io = captureIo();
  const code = await runCli(["eval-retrieval", "--queries", join(work, "missing.toml")], io.io);
  expect(code).toBe(1);
  expect(io.stderr()).toStartWith(
    `FileNotFoundError: Queries file not found: ${join(work, "missing.toml")}\n`,
  );
});

test("eval-retrieval reports an empty post-filter set and exits 1", async () => {
  const queries = join(work, "q.toml");
  writeFileSync(
    queries,
    '[[query]]\ntable = "persona_facts"\ntext = "x"\nexpect_substrings = ["x"]\n',
  );
  const io = captureIo();
  expect(
    await runCli(["eval-retrieval", "--queries", queries, "--table", "stream_chunks"], io.io),
  ).toBe(1);
  expect(logs.records).toEqual([["ERROR", "No queries to evaluate (post-filter)."]]);
});

test("eval-retrieval's queries default to the persona's eval sources", async () => {
  const io = captureIo();
  expect(await runCli(["eval-retrieval"], io.io)).toBe(1);
  const path = join(sourceFolder("milky-green", "eval"), "queries.toml");
  expect(logs.records).toEqual([
    ["ERROR", `Queries file not found: ${path}. Pass --queries <file>.`],
  ]);
});

test("main.ts loads .env before any other module is evaluated", async () => {
  const source = await readFile(join(import.meta.dirname, "../src/main.ts"), "utf8");
  const imports = source.split("\n").filter((line) => line.startsWith("import "));
  expect(imports[0]).toBe('import "./load-env.ts";');
  // The proxy variables it reads come from the .env, so it runs in the body, before any request.
  expect(source).toContain("\ninstallHttpDefaults();\n");
  expect(source.indexOf("installHttpDefaults();")).toBeLessThan(source.indexOf("runWithSignals("));
  expect(source).toContain("const argv = process.argv.slice(2);");
  expect(source).toContain(
    "runWithSignals((signal) => runCli(argv, { signal }), process, cleanupLimitMs(argv))",
  );
  expect(source.indexOf("installUsageLedger();")).toBeLessThan(source.indexOf("runWithSignals("));
});

describe("--persona", () => {
  test("personaArg reads it as argparse stores it", () => {
    const cases: [string[], string | undefined][] = [
      [["refine", "--persona", "a"], "a"],
      [["refine", "--persona=b"], "b"],
      [["refine", "--persona", "a", "--persona", "b"], "b"],
      [["refine", "--", "--persona", "a"], undefined],
      [["refine", "--persona"], undefined],
      [["refine", "--persona", "-x"], undefined],
      [["refine", "--persona="], undefined],
      [["refine", "--personas", "a"], undefined],
      [["refine", "x.md"], undefined],
    ];
    for (const [argv, expected] of cases)
      expect([argv, personaArg(argv)]).toEqual([argv, expected]);
  });

  test("commandPersona refuses a --persona other than the one installed", () => {
    expect(commandPersona(EVAL_PARSER, null)).toBe("milky-green");
    expect(commandPersona(EVAL_PARSER, "milky-green")).toBe("milky-green");
    expect(() => commandPersona(EVAL_PARSER, "other")).toThrow(
      expect.objectContaining({
        code: 2,
        stderr: expect.stringContaining(
          "error: argument --persona: write --persona other in full\n",
        ),
      }),
    );
  });

  test("commandPersona refuses a persona with no folder, in the data home or the templates", () => {
    const folder = join(dataHome(), "personas", "other");
    const restore = setEnv({ EIDOLON_PERSONA: "other" });
    try {
      resetSettings();
      // Named or only active, a typo would start a new persona's sources and index.
      for (const value of ["other", null]) {
        expect(() => commandPersona(EVAL_PARSER, value)).toThrow(
          expect.objectContaining({
            code: 2,
            stderr: expect.stringContaining(
              "error: argument --persona: unknown persona 'other' " +
                `(choose from ${personaIds().join(", ")})\n`,
            ),
          }),
        );
      }
      mkdirSync(folder, { recursive: true });
      expect(commandPersona(EVAL_PARSER, "other")).toBe("other");
    } finally {
      rmSync(folder, { recursive: true, force: true });
      restore();
      resetSettings();
    }
  });
});

/** Every import or re-export statement in `source`, type-only ones included. */
function importStatements(source: string): string[] {
  return (
    source.match(
      /^\s*(?:import\s[^;]*?from\s*["'][^"']*["']|import\s*["'][^"']*["']|export\s[^;]*?from\s*["'][^"']*["'])/gm,
    ) ?? []
  );
}

/** Every `import(…)` and `require(…)` call in `source`. */
function dynamicImports(source: string): string[] {
  return source.match(/\b(?:import|require)\s*\(\s*["'`][^"'`]*["'`]/g) ?? [];
}

test("@eidolon/cli/job and @eidolon/ingest/progress are import-free leaves the web app can import", async () => {
  const manifest = JSON.parse(await readFile(join(import.meta.dirname, "../package.json"), "utf8"));
  expect(manifest.exports["./job"]).toBe("./src/job.ts");
  const progress = createRequire(import.meta.filename).resolve("@eidolon/ingest/progress");
  expect(progress).toEndWith(join("packages", "ingest", "src", "progress.ts"));
  for (const path of [join(import.meta.dirname, "../src/job.ts"), progress]) {
    const source = await readFile(path, "utf8");
    expect(dynamicImports(source), path).toEqual([]);
    expect(importStatements(source), path).toEqual([]);
  }
  // The checks themselves: a type-only import counts too.
  expect(importStatements('import type { A } from "a";\nexport { b } from "b";')).toHaveLength(2);
  expect(dynamicImports('await import("a");\nrequire("b");')).toHaveLength(2);
});

test("a job runs the CLI on the runtime given, its flags first, and reports NDJSON", () => {
  const runtime = { command: "/opt/Eidolon", args: ["--disable-sigusr1", "--use-system-ca"] };
  expect(jobArgv(runtime, cliEntry(), "refine", ["--persona", "milky-green"])).toEqual([
    "/opt/Eidolon",
    "--disable-sigusr1",
    "--use-system-ca",
    cliEntry(),
    "refine",
    "--json",
    "--persona",
    "milky-green",
  ]);
});

describe("relayStopMessages", () => {
  function host(channel: boolean) {
    const listeners: ((message: unknown) => void)[] = [];
    const emitted: string[] = [];
    let unrefs = 0;
    const fake: MessageHost = {
      ...(channel ? { channel: { unref: () => void unrefs++ } } : {}),
      on: (_, listener) => listeners.push(listener),
      emit: (event) => emitted.push(event),
    };
    return { fake, listeners, emitted, unrefs: () => unrefs };
  }

  test("makes the local app's stop message a SIGTERM, and the channel keeps nothing alive", () => {
    const { fake, listeners, emitted, unrefs } = host(true);
    relayStopMessages(fake);
    expect(unrefs()).toBe(1);
    for (const listener of listeners) {
      listener({ kind: "other" });
      listener(null);
      listener(STOP_MESSAGE);
    }
    expect(emitted).toEqual(["SIGTERM"]);
  });

  test("does nothing in a CLI run without an IPC channel", () => {
    const { fake, listeners, unrefs } = host(false);
    relayStopMessages(fake);
    expect({ listeners: listeners.length, unrefs: unrefs() }).toEqual({ listeners: 0, unrefs: 0 });
  });
});
