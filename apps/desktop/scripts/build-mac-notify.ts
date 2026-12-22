// Compiles apps/desktop/native/mac-notify.m into dist/native/mac_notify.node on macOS.
import { join, resolve } from "node:path";
import { clang } from "./clang.ts";

const DESKTOP = resolve(import.meta.dirname, "..");
const SOURCE = join(DESKTOP, "native", "mac-notify.m");
const OUTPUT = join(DESKTOP, "dist", "native", "mac_notify.node");

export function macNotifyOutput(): string {
  return OUTPUT;
}

export function buildMacNotify(platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== "darwin") return null;
  clang(SOURCE, OUTPUT, [
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-framework",
    "Foundation",
    "-framework",
    "UserNotifications",
    "-framework",
    "Intents",
  ]);
  return OUTPUT;
}

if (import.meta.main) {
  const built = buildMacNotify();
  console.log(built === null ? "mac-notify skipped off macOS" : `built ${built}`);
}
