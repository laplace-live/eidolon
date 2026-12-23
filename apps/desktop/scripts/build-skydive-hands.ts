// Compiles apps/desktop/native/skydive-hands.m, Skydive's hands, into dist/native/skydive-hands on
// macOS.
import { join, resolve } from "node:path";
import { clang } from "./clang.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const SOURCE = join(DESKTOP, "native", "skydive-hands.m");
const OUTPUT = join(DESKTOP, "dist", "native", "skydive-hands");

export async function buildSkydiveHands(source = SOURCE, output = OUTPUT): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  await clang(source, output, [
    "-framework",
    "AppKit",
    "-framework",
    "ApplicationServices",
    "-framework",
    "QuartzCore",
  ]);
  return output;
}

if (import.meta.main) {
  const built = await buildSkydiveHands();
  console.log(built === null ? "skydive-hands skipped off macOS" : `built ${built}`);
}
