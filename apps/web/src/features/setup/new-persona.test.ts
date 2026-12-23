// NewPersonaDialog Create readiness: only blocked by accounts while voice is on.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { beforeEach, describe, expect, test } from "vitest";
import { settingsQuery } from "@/components/settings-form/queries";
import { accountsQuery } from "@/lib/accounts";
import { markup } from "@/test/app";
import { inCall } from "@/test/call";
import { showDialogs } from "@/test/parts";
import { account, hers, settingRows, settingsOf } from "@/test/settings";
import { NewPersonaDialog } from "./new-persona";

beforeEach(showDialogs);

/** Whether Create is off, with her voice on `provider`, or her settings not here yet. */
function createOff(provider: string | null, accountsLoaded: boolean): boolean {
  const client = new QueryClient();
  if (provider !== null) {
    const rows = settingRows({ "voice.provider": hers(provider) });
    client.setQueryData(settingsQuery().queryKey, settingsOf("milky-green", rows));
  }
  if (accountsLoaded) {
    client.setQueryData(accountsQuery.queryKey, { accounts: [account("fish")] });
  }
  const dialog = createElement(NewPersonaDialog, { open: true, onOpenChange: () => {} });
  const shown = markup(inCall(dialog), { client });
  const create = /<button(?:(?!<button)[\s\S])*Create<\/button>/.exec(shown)?.[0];
  if (create === undefined) throw new Error("no Create button");
  return create.includes('disabled=""');
}

describe("NewPersonaDialog Create readiness", () => {
  test("stays disabled while settings are pending", () => {
    expect(createOff(null, true)).toBe(true);
  });

  test("enables Create for a text-only persona even while accounts are pending", () => {
    expect(createOff("none", false)).toBe(false);
  });

  test("waits on accounts when voice is enabled and unlocks once loaded", () => {
    expect(createOff("fish", false)).toBe(true);
    expect(createOff("fish", true)).toBe(false);
  });
});
