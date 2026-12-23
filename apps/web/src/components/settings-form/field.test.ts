import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { accountsQuery } from "@/lib/accounts";
import type { SettingRow } from "@/lib/api";
import { OFF_PROVIDER } from "@/lib/providers";
import { markup } from "@/test/app";
import { desktopApp } from "@/test/desktop";
import { showSelects } from "@/test/parts";
import { settingRows } from "@/test/settings";
import { SettingField } from "./field";

beforeEach(showSelects);
afterEach(() => {
  globalThis.eidolonDesktop = undefined;
});

function field(
  path: string,
  row: Partial<SettingRow> = {},
  provider: string | null = null,
): string {
  const client = new QueryClient();
  client.setQueryData(accountsQuery.queryKey, { accounts: [] });
  const found = settingRows({ [path]: row }).find((entry) => entry.path === path);
  if (found === undefined) throw new Error(`missing setting ${path}`);
  return markup(
    createElement(SettingField, {
      row: found,
      provider,
      draft: "",
      error: null,
      onDraft: () => {},
      personaName: "奶绿",
    }),
    { client },
  );
}

test("ModelPicker receives null instead of OFF_PROVIDER when a role is turned off", () => {
  expect(field("voice.model", {}, OFF_PROVIDER)).not.toContain(
    "Asking the provider for its models",
  );
});

test("provider field uses the localized off label instead of Default (none) when inherited from env", () => {
  const shown = field("voice.provider", { envValue: OFF_PROVIDER });
  expect(shown).toContain("Default (Off: Text Only)");
  expect(shown).not.toContain("Default (none)");
});

test("each kind of control says what stands while nothing sets it", () => {
  expect(field("hearing.provider")).toContain("Default (Soniox)");
  expect(field("chats.followUps")).toContain("Default (On)");
  // Hers, inherited from the environment.
  expect(field("knowledge.gate.enabled", { envValue: "0" })).toContain("Default (Off)");
  expect(field("chat.replyMode")).toContain("Default (Auto)");
  expect(field("assistant.contextTokens")).toMatch(
    /placeholder="Default"[^>]* inputMode="numeric"/,
  );
  expect(field("assistant.spendPauseUsd")).toContain('inputMode="decimal"');
});

test("a provider's closed list of models is offered as it is, each model under its label", () => {
  const models = field("voice.model", {}, "fish");
  expect(models).toContain(">s2.1-pro<");
  expect(models).toContain(">s2.1-pro-free (Free, under Fair Use)<");
  expect(models).not.toContain("Asking the provider for its models");
});

test("the task folders have the desktop app's folder dialog, shut while the environment sets them", () => {
  /** The opening tag of the row's Choose Folder button, or null when it has none. */
  const dialog = (path: string, row: Partial<SettingRow> = {}) => {
    const shown = field(path, row);
    const at = shown.indexOf("Choose Folder</button>");
    return at < 0
      ? null
      : /^<button[^>]*>/.exec(shown.slice(shown.lastIndexOf("<button", at)))?.[0];
  };
  expect(dialog("assistant.folders")).toBeNull();
  globalThis.eidolonDesktop = desktopApp();
  expect(dialog("assistant.folders")).toBeNull();
  globalThis.eidolonDesktop = desktopApp({ chooseFolder: async () => "/Users/me/site" });
  // It never submits the card.
  expect(dialog("assistant.folders")).toContain('type="button"');
  expect(dialog("assistant.folders")).not.toContain('disabled=""');
  const locked = { envValue: "/Users/me/work", envName: "ASSISTANT_FOLDERS", envOverride: true };
  expect(dialog("assistant.folders", locked)).toContain('disabled=""');
  // A persona's selfie references live in her folder.
  expect(dialog("selfie.references")).toBeNull();
});
