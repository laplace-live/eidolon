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
  app = mkdtempSync(join(tmpdir(), "eidolon-cli-load-env-"));
  mkdirSync(join(app, "src"));
  for (const file of ["load-env.ts", "persona-arg.ts"]) {
    writeFileSync(
      join(app, "src", file),
      readFileSync(join(import.meta.dirname, "..", "src", file)),
    );
  }
  writeFileSync(
    join(app, "src", "settings.ts"),
    [
      'import "./load-env.ts";',
      'import { envEntries, envOptional } from "@eidolon/config";',
      "const scan = new Map(envEntries());",
      'console.log("settings=" + JSON.stringify({',
      '  voice: envOptional("TTS_VOICE_ID") ?? envOptional("FISH_VOICE_ID") ?? null,',
      '  gentle: envOptional("FISH_VOICE_ID_GENTLE") ?? null,',
      '  scanned: scan.get("FISH_VOICE_ID_GENTLE") ?? null,',
      '  refine: envOptional("REFINE_MODEL") ?? null,',
      "}));",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(app, ".env"),
    "FISH_VOICE_ID=dotenv-voice\nFISH_VOICE_ID_GENTLE=dotenv-gentle\n",
  );
  symlinkSync(join(import.meta.dirname, "..", "node_modules"), join(app, "node_modules"));
});

afterAll(() => {
  // The link first, so the removal can't reach the real node_modules through it.
  unlinkSync(join(app, "node_modules"));
  rmSync(app, { recursive: true, force: true });
});

/** What the bot would read, from stdout alone, which holds nothing else; and the log. */
async function settingsOf(
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ settings: unknown; log: string }> {
  expect(findDotenv(join(app, "src"))).toBe(join(app, ".env"));
  const child = spawnProcess([process.execPath, join(app, "src", "settings.ts"), ...args], {
    cwd: app,
    env: { ...jsRuntime().env, PATH: process.env.PATH ?? "", EIDOLON_HOME: dataHome(), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, log, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, log).toBe(0);
  expect(out).toStartWith("settings=");
  expect(out.trimEnd().split("\n")).toHaveLength(1);
  return { settings: JSON.parse(out.slice("settings=".length)), log };
}

test("--persona installs her settings: her own file, over the .env unless EIDOLON_NO_DOTENV=1, over the environment", async () => {
  const personas = join(dataHome(), "personas");
  mkdirSync(join(personas, "alice"), { recursive: true });
  mkdirSync(join(personas, "bob"), { recursive: true });
  writeFileSync(
    join(personas, "alice", "persona.yaml"),
    "voice:\n  voiceId: alice-voice\nrefine:\n  model: alice/refiner\n",
  );
  try {
    const env = { REFINE_MODEL: "env/refiner", FISH_VOICE_ID: "env-voice" };
    const [alice, bob, bare] = await Promise.all([
      settingsOf(["--persona", "alice"], env),
      settingsOf(["--persona=bob"], env),
      settingsOf(["--persona=bob"], { ...env, EIDOLON_NO_DOTENV: "1" }),
    ]);
    expect(alice.settings).toEqual({
      voice: "alice-voice",
      gentle: null,
      scanned: null,
      refine: "alice/refiner",
    });
    expect(alice.log).toContain(
      "FISH_VOICE_ID from the environment is ignored: persona alice sets voice.voiceId",
    );
    expect(alice.log).not.toContain("dotenv-voice");
    expect(bob.settings).toEqual({
      voice: "dotenv-voice",
      gentle: "dotenv-gentle",
      scanned: "dotenv-gentle",
      refine: "env/refiner",
    });
    expect(bob.log).not.toContain("is ignored");
    // EIDOLON_NO_DOTENV=1 skips the .env: the environment is all there is.
    expect(bare.settings).toEqual({
      voice: "env-voice",
      gentle: null,
      scanned: null,
      refine: "env/refiner",
    });
  } finally {
    rmSync(join(personas, "alice"), { recursive: true, force: true });
    rmSync(join(personas, "bob"), { recursive: true, force: true });
  }
});
