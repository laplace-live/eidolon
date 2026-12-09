import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeVrma } from "@laplace.live/eidolon-sdk/avatar";
import { describe, expect, test } from "vitest";
import { viewerPaths } from "../src/home.ts";
import { buildLibrary, cmuSlot } from "../src/library.ts";
import { referenceSlot } from "../src/references.ts";

describe("slot guesses", () => {
  test("CMU descriptions sort into slots, set routines and junk apart", () => {
    expect(cmuSlot("Bow")).toBe("appear");
    expect(cmuSlot("shooting bow and arrow")).toBe("skip");
    expect(cmuSlot("Stretch and yawn")).toBe("fidget");
    expect(cmuSlot("laughing")).toBe("react");
    expect(cmuSlot("conversation - explain with hand gestures (2 subjects - subject a)")).toBe(
      "talk",
    );
    expect(cmuSlot("macarena dance")).toBe("choreo");
    expect(cmuSlot("chicken (human subject)")).toBe("animal");
    expect(cmuSlot("playing violin")).toBe("fidget");
    expect(cmuSlot("duck to avoid flying object")).toBe("skip");
    expect(cmuSlot("range of motion")).toBe("exclude");
    expect(cmuSlot("salsa dance")).toBe("dance");
  });

  test("reference clips get a slot from their folders and names", () => {
    expect(referenceSlot("Animations/PET_SITTING/ME_02/suwari1.anim")).toBe("sit");
    expect(referenceSlot("Animations/PET_SLEEPING/PET_SLEEPING.anim")).toBe("doze");
    expect(referenceSlot("Animations/PET_DANCING/PET_DANCING_3.anim")).toBe("dance");
    expect(referenceSlot("Animations/PET_IDLE/PET_IDLE_5.anim")).toBe("idle");
    expect(referenceSlot("Animations/PET_MISC/PET_DRAGGING.anim")).toBe("drag");
    expect(referenceSlot("Animations/PET_HIDING/PET_HIDE_SHOW_LOOP_RIGHT.anim")).toBe("peek");
    expect(referenceSlot("Animations/PET_INTRO/PET_INTRO.anim")).toBe("appear");
    expect(referenceSlot("Animations/PET_MISC/PET_LAUGHING.anim")).toBe("happy");
  });
});

describe("building the library", () => {
  test("numbers cached by an older measure are measured again", () => {
    const root = mkdtempSync(join(tmpdir(), "motion-viewer-library-"));
    try {
      const paths = viewerPaths(join(root, "home"));
      const dir = join(paths.sources, "chatvrm");
      mkdirSync(dir, { recursive: true });
      mkdirSync(paths.library, { recursive: true });
      writeFileSync(
        join(dir, "idle_loop.vrma"),
        writeVrma({
          fps: 30,
          frames: 31,
          rest: { hips: [0, 0.9, 0] },
          rotations: {},
          hips: new Float32Array(31 * 3).fill(0.9),
          generator: "test",
        }),
      );
      const measured = buildLibrary(paths).clips[0]!.metrics;
      const cachePath = join(paths.library, "metrics-cache.json");
      const cache = JSON.parse(readFileSync(cachePath, "utf8"));
      for (const entry of Object.values(cache) as { version?: number; metrics: object }[]) {
        delete entry.version;
        entry.metrics = { ...entry.metrics, duration: 99 };
      }
      writeFileSync(cachePath, JSON.stringify(cache));
      expect(buildLibrary(paths).clips[0]!.metrics).toEqual(measured);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("an open-vrma catalog row can't name a file outside the clone", () => {
    const root = mkdtempSync(join(tmpdir(), "motion-viewer-library-"));
    try {
      const paths = viewerPaths(join(root, "home"));
      const repo = join(paths.sources, "open-vrma", "repo");
      mkdirSync(repo, { recursive: true });
      mkdirSync(paths.library, { recursive: true });
      // A readable clip beside the viewer home, which the row reaches with ../
      writeFileSync(
        join(root, "outside.vrma"),
        writeVrma({
          fps: 30,
          frames: 2,
          rest: { hips: [0, 0.9, 0] },
          rotations: {},
          hips: new Float32Array([0, 0.9, 0, 0, 0.9, 0]),
          generator: "test",
        }),
      );
      writeFileSync(join(root, "outside.motion.json"), '{"license":{"spdx":"CC0-1.0"}}');
      const row = { id: "x", file: "../../../../outside.vrma", name: "x" };
      writeFileSync(join(repo, "catalog.jsonl"), `${JSON.stringify(row)}\n`);
      expect(() => buildLibrary(paths)).toThrow("outside the clone");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
