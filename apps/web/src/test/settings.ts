// biome-ignore lint/style/noRestrictedImports: only tests import this file, and they run on Node.
import { SETTINGS } from "@eidolon/config";
import type { AccountView, SettingRow, SettingsResponse } from "@/lib/api";

/** Every SETTINGS row as a home with no file and no environment shows it, `values` set by path. */
export function settingRows(
  values: Readonly<Record<string, Partial<SettingRow>>> = {},
): SettingRow[] {
  return SETTINGS.map((setting) => ({
    ...setting,
    value: null,
    source: "default",
    envValue: null,
    envName: null,
    envOverride: false,
    productionOnly: false,
    readOnly: false,
    ...values[setting.path],
  }));
}

/** The one row at `path`, with `extra`. */
export function settingRow(path: string, extra: Partial<SettingRow> = {}): SettingRow {
  const found = settingRows({ [path]: extra }).find((setting) => setting.path === path);
  if (found === undefined) throw new Error(`no setting ${path}`);
  return found;
}

/** A row the persona's own settings.yaml sets. */
export const hers = (value: string): Partial<SettingRow> => ({ value, source: "persona" });

/** What GET settings answers for `persona`. */
export function settingsOf(
  persona: string,
  settings: readonly SettingRow[] = settingRows(),
): SettingsResponse {
  return {
    persona,
    settings,
    voiceStyles: { own: [], environment: [], builtInHints: {} },
    warnings: [],
    restartRequired: false,
  };
}

/** An account with nothing saved, its provider's default one when they share an id. */
export function account(
  id: string,
  provider: string = id,
  extra: Partial<AccountView> = {},
): AccountView {
  return {
    id,
    provider,
    name: id,
    isDefault: id === provider,
    saved: false,
    key: { value: null, source: null },
    baseUrl: { value: null, source: null },
    options: {},
    uses: [],
    needed: false,
    ...extra,
  };
}
