import type { Locale } from "~/lib/i18n";
import { createStore } from "~/lib/store";

export type ThemePref = "system" | "light" | "dark";

export interface Prefs {
  theme: ThemePref;
  /** Null follows the phone's language. */
  locale: Locale | null;
  /** Asks for Face ID, Touch ID or the device's lock before showing anything. */
  appLock: boolean;
  /** The owner asked for notifications; the system's own permission is asked for apart. */
  notifications: boolean;
  /** Whether a notice shows her words or only that she wrote. */
  notificationPreviews: boolean;
}

export const prefsStore = createStore<Prefs>("prefs", {
  theme: "system",
  locale: null,
  appLock: false,
  notifications: false,
  notificationPreviews: true,
});

export const setPrefs = (patch: Partial<Prefs>) =>
  prefsStore.set((prefs) => ({ ...prefs, ...patch }));
