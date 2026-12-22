// Apple's clang, for the Objective-C the macOS app ships.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Compiles `source` into `output`, linked as `link` says. */
export function clang(source: string, output: string, link: readonly string[]): void {
  mkdirSync(dirname(output), { recursive: true });
  const args = [
    "-ObjC",
    "-fobjc-arc",
    "-arch",
    "arm64",
    "-mmacosx-version-min=13.0",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    ...link,
    source,
    "-o",
    output,
  ];
  const run = spawnSync("/usr/bin/clang", args, { encoding: "utf8" });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`clang failed (${run.status}):\n${run.stderr}`);
}
