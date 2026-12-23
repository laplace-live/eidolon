// load-env.ts run in a process of its own, as a copy in a temporary app with a .env of the test's:
// the walk up from the copy finds that .env first, so a developer's own never reaches a test.
import "../../../packages/config/test/isolated-guard.ts";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataHome, findDotenv, jsRuntime, spawnProcess } from "@eidolon/config";
import { afterAll, beforeAll, expect, test } from "vitest";

let app = "";

beforeAll(() => {
  app = mkdtempSync(join(tmpdir(), "eidolon-load-env-"));
  mkdirSync(join(app, "src"));
  writeFileSync(
    join(app, "src", "load-env.ts"),
    readFileSync(join(import.meta.dirname, "..", "src", "load-env.ts")),
  );
  writeFileSync(
    join(app, "src", "probe.ts"),
    'import "./load-env.ts";\nconst { EIDOLON_PROBE_NEW: added, EIDOLON_PROBE_SET: set } = process.env;\n' +
      'console.log("probe=" + JSON.stringify({ added, set }));\n',
  );
  writeFileSync(
    join(app, ".env"),
    "EIDOLON_PROBE_NEW=from-dotenv\nEIDOLON_PROBE_SET=from-dotenv\n",
  );
  symlinkSync(join(import.meta.dirname, "..", "node_modules"), join(app, "node_modules"));
});

afterAll(() => {
  // The link first, so the removal can't reach the real node_modules through it.
  unlinkSync(join(app, "node_modules"));
  rmSync(app, { recursive: true, force: true });
});

/** The .env's two variables once load-env.ts ran, where the environment sets the second too. */
async function probe(env: Record<string, string> = {}): Promise<unknown> {
  expect(findDotenv(join(app, "src"))).toBe(join(app, ".env"));
  const child = spawnProcess([process.execPath, join(app, "src", "probe.ts")], {
    cwd: app,
    env: {
      ...jsRuntime().env,
      PATH: process.env.PATH ?? "",
      EIDOLON_HOME: dataHome(),
      EIDOLON_PROBE_SET: "from-env",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(code).toBe(0);
  return JSON.parse(/^probe=(.*)$/m.exec(out)?.[1] ?? "null");
}

test("load-env.ts applies the .env it finds above it, over the environment", async () => {
  expect(await probe()).toEqual({ added: "from-dotenv", set: "from-dotenv" });
});

test("EIDOLON_NO_DOTENV=1 skips the .env: the process environment is all there is", async () => {
  expect(await probe({ EIDOLON_NO_DOTENV: "1" })).toEqual({ set: "from-env" });
});
