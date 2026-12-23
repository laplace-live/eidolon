import type { EidolonDesktop } from "@/lib/desktop";

/** A Mac app's bridge with what every version has, and the `members` a later one adds. */
export function desktopApp(members: Partial<EidolonDesktop> = {}): EidolonDesktop {
  return {
    platform: "darwin",
    version: "0.3.0",
    serverVersion: "0.14.0",
    setTheme() {},
    setLanguage() {},
    onCommand() {},
    ...members,
  };
}
