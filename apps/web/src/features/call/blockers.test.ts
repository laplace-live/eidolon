import { expect, test } from "vitest";
import { HEALTHY, withoutKeys } from "@/test/status";
import { callBlocker } from "./blockers";

const [hearing, ...roles] = HEALTHY.call.roles;
const NO_KEY = withoutKeys("openrouter");
const BAD_ROLE = {
  ...HEALTHY,
  call: { realtime: false, roles: [{ ...hearing!, problem: "No model is chosen." }, ...roles] },
};
const NO_VOICE = {
  ...HEALTHY,
  persona: { ...HEALTHY.persona, voice: { ...HEALTHY.persona.voice, id: null } },
};

test("a call is held back by a key, then a role, then her voice", () => {
  expect(callBlocker(HEALTHY)).toBeNull();
  expect(callBlocker(NO_VOICE)).toBe("voice");
  expect(callBlocker(BAD_ROLE)).toBe("roles");
  expect(callBlocker({ ...BAD_ROLE, persona: NO_VOICE.persona })).toBe("roles");
  expect(callBlocker(NO_KEY)).toBe("keys");
  expect(callBlocker({ ...BAD_ROLE, keys: NO_KEY.keys, persona: NO_VOICE.persona })).toBe("keys");
});

test("a realtime call needs no voice of hers", () => {
  expect(callBlocker({ ...NO_VOICE, call: { ...HEALTHY.call, realtime: true } })).toBeNull();
});
