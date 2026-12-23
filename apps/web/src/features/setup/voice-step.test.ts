// The voice step while the account her voice names waits on the accounts list.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { expect, test } from "vitest";
import { settingsQuery } from "@/components/settings-form/queries";
import { accountsQuery } from "@/lib/accounts";
import { markup } from "@/test/app";
import { account, hers, settingRows, settingsOf } from "@/test/settings";
import { VoiceStep } from "./voice-step";

const persona = { id: "milky-green", name: "明前奶绿", shortName: "奶绿" };

function render(accounts: "pending" | "failed" | "loaded"): string {
  // A retry on mount would render a failed request as loading again.
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
  // An account of OpenAI's that only the accounts list names.
  const rows = settingRows({ "voice.provider": hers("speech") });
  client.setQueryData(settingsQuery(persona.id).queryKey, settingsOf(persona.id, rows));
  if (accounts === "loaded") {
    client.setQueryData(accountsQuery.queryKey, { accounts: [account("speech", "openai")] });
  }
  if (accounts === "failed") {
    const query = client.getQueryCache().build(client, { queryKey: [...accountsQuery.queryKey] });
    query.setState({
      ...query.state,
      status: "error",
      error: new Error("accounts are down"),
      errorUpdatedAt: 1,
      errorUpdateCount: 1,
    });
  }
  return markup(
    createElement(VoiceStep, {
      target: { kind: "existing", persona },
      onBack: () => {},
      onDone: () => {},
    }),
    { client },
  );
}

/** Whether the step's Continue button is off. */
const continueOff = (shown: string) =>
  /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Continue<\/button>/.test(shown);

test("an account's voices wait for the accounts list, not Fish's library in its place", () => {
  const pending = render("pending");
  expect(pending).not.toContain("Search Voices");
  expect(pending).not.toContain("accounts are down");
  expect(continueOff(pending)).toBe(true);

  const failed = render("failed");
  expect(failed).not.toContain("Search Voices");
  expect(failed).toContain("accounts are down");
  expect(continueOff(failed)).toBe(true);

  const loaded = render("loaded");
  expect(loaded).toContain("One of OpenAI&#x27;s voices.");
  expect(loaded).not.toContain("Search Voices");
});
