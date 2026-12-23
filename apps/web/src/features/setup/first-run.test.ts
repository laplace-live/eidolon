import { expect, test } from "vitest";
import { HEALTHY, withoutKeys } from "@/test/status";
import { firstRunRedirect, requiredKeyMissing } from "./first-run";

const PAGES = ["/", "/call", "/chats/c1", "/jobs/x", "/personas/a/voice", "/settingsx"];
const SETUP = ["/setup", "/setup/", "/settings", "/settings/"];

test("a missing key sends every page but the wizard and settings to the wizard", () => {
  const missing = withoutKeys("openrouter");
  for (const path of PAGES) {
    expect(firstRunRedirect(missing, path)).toBe("/setup");
    expect(firstRunRedirect(HEALTHY, path)).toBeNull();
    // Opening the wizard ends the call.
    expect(firstRunRedirect({ ...missing, activeCalls: 1 }, path)).toBeNull();
  }
  for (const path of SETUP) expect(firstRunRedirect(missing, path)).toBeNull();
});

test("the keys of hearing and voice alone, which only calls need, send no page anywhere", () => {
  for (const path of PAGES) {
    expect(firstRunRedirect(withoutKeys("soniox", "fish"), path)).toBeNull();
  }
});

test("an account the mind or a realtime model uses is waited for, whatever else it serves", () => {
  const waited = (...roles: string[]) =>
    requiredKeyMissing({
      keys: [{ account: "a", name: "a", provider: "openai", roles, set: false }],
    });
  expect(waited("hearing", "voice")).toBe(false);
  expect(waited("hearing", "mind", "voice")).toBe(true);
  expect(waited("realtime")).toBe(true);
});
