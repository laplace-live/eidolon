import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeVrma } from "@laplace.live/eidolon-sdk/avatar";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readConfig, viewerPaths } from "../src/home.ts";
import { References } from "../src/references.ts";

const VRMA = writeVrma({
  fps: 30,
  frames: 2,
  rest: { hips: [0, 0.9, 0], spine: [0, 0.1, 0] },
  rotations: { spine: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) },
  hips: new Float32Array([0, 0.9, 0, 0, 0.9, 0]),
  generator: "test",
});

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "motion-viewer-refs-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("reference folders", () => {
  test("a folder added by a relative path is found from any other checkout", () => {
    const home = join(dir, "home");
    const main = join(import.meta.dirname, "../src/main.ts");
    const run = spawnSync(
      process.execPath,
      [main, "reference", "add", "Name", "clips", "--home", home],
      { cwd: dir, encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    // This process's folder is the repo, not where `add` ran.
    expect(readConfig(viewerPaths(home)).references[0]?.path).toBe(
      join(realpathSync(dir), "clips"),
    );
  });

  test("a file that isn't a VRMA is skipped, not fatal to the scan", () => {
    writeFileSync(join(dir, "good.vrma"), VRMA);
    writeFileSync(join(dir, "broken.vrma"), "not a VRMA");
    const clips = new References([{ id: "r", name: "R", path: dir }]).scan();
    expect(clips.map((c) => c.name)).toEqual(["good"]);
  });

  test("a clip played again outlasts the ones played once since", () => {
    // The cache holds 64 clips.
    for (let i = 0; i <= 64; i++) writeFileSync(join(dir, `clip${i}.vrma`), VRMA);
    const references = new References([{ id: "r", name: "R", path: dir }]);
    references.scan();
    const play = (i: number) => references.vrma(`ref:r:clip${i}.vrma`);
    for (let i = 0; i < 64; i++) play(i);
    play(0);
    play(64);
    // Gone from disk, it can only come from the cache.
    rmSync(join(dir, "clip0.vrma"));
    expect(play(0)).toEqual(VRMA);
  });
});
