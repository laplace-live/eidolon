import { i18n } from "@lingui/core";
import { getLocales } from "expo-localization";
import { messages as en } from "~/locales/en.po";
import { messages as zhHans } from "~/locales/zh-Hans.po";

export const LOCALES = ["en", "zh-Hans"] as const;
export type Locale = (typeof LOCALES)[number];

const CATALOGS = { en, "zh-Hans": zhHans } as const;

/** The phone's language where the app has it, English otherwise. */
export function systemLocale(): Locale {
  return getLocales()[0]?.languageCode === "zh" ? "zh-Hans" : "en";
}

export function activateLocale(locale: Locale): void {
  i18n.loadAndActivate({ locale, messages: CATALOGS[locale] });
}

export { i18n };
