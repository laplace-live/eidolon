// Apple's clang, for the Objective-C the macOS app ships.
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Compiles `source` into `output`, linked as `link` says. */
export async function clang(
  source: string,
  output: string,
  link: readonly string[],
): Promise<void> {
  mkdirSync(dirname(output), { recursive: true });
  await run("/usr/bin/clang", [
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
  ]);
}
