import { DEFAULT_PERSONA, IDENTITY_DEFAULTS } from "@eidolon/config";
import { describe, expect, test } from "vitest";
import type { SettingRow } from "@/lib/api";
import { account, hers, settingRows } from "@/test/settings";
import { HEALTHY, withoutKeys } from "@/test/status";
import { LOCAL_ROUTES } from "../../../../bot/src/local/api.ts";
import {
  cookieDefault,
  createRequest,
  DEFAULT_FANS,
  DEMO_PERSONA,
  EMPTY_PERSONA,
  firstStep,
  fishVoiceAccount,
  flagOn,
  inheritedValue,
  isNewInstall,
  memoryStepAction,
  nextStep,
  PERSONA_ID,
  personaErrors,
  pickedVoice,
  previousStep,
  RESERVED_IDS,
  shouldSkipVoiceStep,
  suggestPersonaId,
  targetUsesRealtime,
  voiceProvider,
} from "./wizard";

/** The one row at `path`, as `patch` has it. */
const row = (path: string, patch: Partial<SettingRow> = {}) =>
  settingRows({ [path]: patch }).find((each) => each.path === path)!;

const keyed = { key: { value: null, source: "account" as const } };

describe("steps", () => {
  test("the wizard opens at the keys while one the app waits for is missing, whatever the link asks", () => {
    expect(firstStep(withoutKeys("openrouter"), "memory")).toBe("keys");
    expect(firstStep(HEALTHY, "memory")).toBe("memory");
    // Only calls need her voice's key.
    expect(firstStep(withoutKeys("fish"), "memory")).toBe("memory");
    expect(firstStep(HEALTHY, "nonsense")).toBe("keys");
    expect(firstStep(HEALTHY, null)).toBe("keys");
  });

  test("next and previous walk the order and stop at its ends", () => {
    expect(nextStep("keys")).toBe("persona");
    expect(nextStep("done")).toBe("done");
    expect(previousStep("voice")).toBe("persona");
    expect(previousStep("keys")).toBeNull();
  });

  test("the demo is the bot's default persona", () => {
    expect(DEMO_PERSONA).toBe(DEFAULT_PERSONA);
  });
});

describe("the new-install cookie default", () => {
  const COOKIES = "sources.cookiesFromBrowser";

  test("a fresh install writes none, never over a value a file or the environment already sets", () => {
    expect(cookieDefault(settingRows(), true)).toEqual({ [COOKIES]: "none" });
    expect(cookieDefault(settingRows(), false)).toBeNull();
    const saved = settingRows({ [COOKIES]: { source: "app", value: "firefox" } });
    expect(cookieDefault(saved, true)).toBeNull();
    expect(cookieDefault(settingRows({ [COOKIES]: { envOverride: true } }), true)).toBeNull();
    expect(cookieDefault([], true)).toBeNull();
  });

  test("any saved setting, environment value or key makes the install an existing one", () => {
    const none = [account("soniox")];
    expect(isNewInstall(settingRows({ "voice.voiceId": hers("x") }), none)).toBe(true);
    const saved = settingRows({ "local.viewerName": { source: "app", value: "Ann" } });
    expect(isNewInstall(saved, none)).toBe(false);
    expect(isNewInstall(settingRows({ "memory.enabled": { envOverride: true } }), none)).toBe(
      false,
    );
    const fromEnv = account("soniox", "soniox", { key: { value: null, source: "env" } });
    expect(isNewInstall(settingRows(), [fromEnv])).toBe(false);
    expect(isNewInstall(settingRows(), [account("soniox", "soniox", { saved: true })])).toBe(false);
  });
});

test("a persona inherits the environment's value only while her file leaves it unset", () => {
  const inherited = (patch: Partial<SettingRow>) => inheritedValue(row("voice.voiceId", patch));
  expect(inherited({ envValue: "env-voice" })).toBe("env-voice");
  expect(inherited({ envValue: "env-voice", value: "" })).toBe("env-voice");
  expect(inherited({ envValue: "env-voice", ...hers("hers") })).toBeNull();
  expect(inherited({})).toBeNull();
  expect(inheritedValue(undefined)).toBeNull();
});

test("the voice step offers the voices of the provider she speaks through", () => {
  const accounts = [{ id: "speech", provider: "openai" }];
  const through = (voice: Partial<SettingRow>, known: typeof accounts | undefined = accounts) =>
    voiceProvider(settingRows({ "voice.provider": voice }), known);
  expect(voiceProvider(settingRows(), undefined)).toBe("fish");
  expect(through(hers("fish"))).toBe("fish");
  expect(through(hers("openai"))).toBe("openai");
  expect(through(hers("speech"))).toBe("openai");
  expect(through({ envValue: "elevenlabs" })).toBe("elevenlabs");
  // An account Eidolon doesn't know: the Fish library, as the server takes a new persona's voice.
  expect(through(hers("nobody"))).toBe("fish");
  // Until the accounts load, an account's provider is unknown, not Fish's.
  expect(voiceProvider(settingRows({ "voice.provider": hers("speech") }), undefined)).toBeNull();
  // Turned off.
  expect(through(hers("none"))).toBeNull();
});

test("skips the voice step when realtime is on, voice is off, or the keyed account has no key", () => {
  const fish = account("fish", "fish", keyed);
  const off = settingRows({ "voice.provider": hers("none") });
  const ownServer = settingRows({ "voice.provider": hers("fish-speech") });
  expect(shouldSkipVoiceStep(true, settingRows(), [fish])).toBe(true);
  expect(shouldSkipVoiceStep(false, off, [fish])).toBe(true);
  expect(shouldSkipVoiceStep(false, settingRows(), [account("fish")])).toBe(true);
  expect(shouldSkipVoiceStep(false, settingRows(), [fish])).toBe(false);
  expect(shouldSkipVoiceStep(false, ownServer, [account("fish-speech")])).toBe(false);
});

test("a persona's calls are realtime by her own settings, a new one's by the environment alone", () => {
  const realtime = (patch: Partial<SettingRow>, creating?: boolean) =>
    targetUsesRealtime(settingRows({ "realtime.provider": patch }), creating);
  expect(realtime(hers("openai"))).toBe(true);
  expect(realtime(hers("none"))).toBe(false);
  expect(realtime({})).toBe(false);
  // The active persona's own choice isn't among a new one's starter settings.
  expect(realtime(hers("openai"), true)).toBe(false);
  expect(realtime({ ...hers("none"), envValue: "openai" }, true)).toBe(true);
  expect(realtime({ envValue: "none" }, true)).toBe(false);
});

test("the picker lists the own voices of the Fish account she speaks through, and no other's", () => {
  const accounts = [
    { id: "fish-2", provider: "fish" },
    { id: "speech", provider: "openai" },
  ];
  const own = (voice: Partial<SettingRow>, known: typeof accounts | undefined = accounts) =>
    fishVoiceAccount(settingRows({ "voice.provider": voice }), known);
  expect(fishVoiceAccount(settingRows(), undefined)).toBe("fish");
  expect(own(hers("fish-2"))).toBe("fish-2");
  expect(own({ envValue: "FISH-2" })).toBe("fish-2");
  expect(own(hers("speech"))).toBeNull();
  expect(own(hers("nobody"))).toBeNull();
  // Until the accounts load, only a provider's own account is known to be one of its.
  expect(fishVoiceAccount(settingRows({ "voice.provider": hers("fish-2") }), undefined)).toBeNull();
});

test("a voice picked from one provider is dropped once she speaks through another", () => {
  const pick = { provider: "fish", voice: "fish-voice" };
  expect(pickedVoice(pick, "fish")).toBe("fish-voice");
  expect(pickedVoice(pick, "openai")).toBeNull();
  expect(pickedVoice(null, "fish")).toBeNull();
});

test("a flag reads an active env override first, else her value, else the environment's, else its default", () => {
  const on = (patch: Partial<SettingRow>, fallback: boolean) =>
    flagOn(row("knowledge.rerank.enabled", patch), fallback);
  expect(flagOn(undefined, true)).toBe(true);
  expect(on({}, false)).toBe(false);
  expect(on({ value: false }, true)).toBe(false);
  expect(on({ envValue: "off" }, true)).toBe(false);
  expect(on({ value: true, envValue: "0" }, false)).toBe(true);
  expect(on({ value: true, envValue: "false", envOverride: true }, false)).toBe(false);
  expect(on({ value: false, envValue: "1", envOverride: true }, false)).toBe(true);
});

describe("creating a persona", () => {
  test("an id is suggested from the name's ASCII, made unique, and always a slug", () => {
    const long = suggestPersonaId("a".repeat(80), ["a".repeat(64)]);
    expect(long).toBe(`${"a".repeat(62)}-2`);
    expect(suggestPersonaId("Milky Green", [])).toBe("milky-green");
    expect(suggestPersonaId("Milky Green", ["milky-green", "milky-green-2"])).toBe("milky-green-3");
    expect(suggestPersonaId("  Héloïse   d'Arc!  ", [])).toBe("heloise-d-arc");
    expect(suggestPersonaId("明前奶绿", [])).toBe("");
    for (const id of ["milky-green", "heloise-d-arc", long, "a".repeat(64)]) {
      expect([id, PERSONA_ID.test(id)]).toEqual([id, true]);
    }
    for (const bad of ["", "-x", "_x", "Ab", "a b", "a/b", "..", "a".repeat(65), "奶绿"]) {
      expect([bad, PERSONA_ID.test(bad)]).toEqual([bad, false]);
    }
  });

  test("the reserved ids are the API's literal path words, as the server derives them", () => {
    const words = LOCAL_ROUTES.flatMap((route) =>
      (route.split(" ")[1] as string).split("/"),
    ).filter((segment) => segment !== "" && !segment.startsWith(":"));
    expect([...RESERVED_IDS].sort()).toEqual([...new Set(words)].sort());
    expect(suggestPersonaId("Index", [])).toBe("index-2");
    const draft = { ...EMPTY_PERSONA, id: "status", name: "S", timezone: "UTC" };
    expect(personaErrors(draft, [])).toEqual({ id: "setup.persona.id.reserved" });
  });

  test("a draft needs an unused id, a name and a real time zone", () => {
    const draft = { ...EMPTY_PERSONA, id: "mine", name: "Mine", timezone: "Asia/Tokyo" };
    expect(personaErrors(draft, [])).toEqual({});
    expect(personaErrors(draft, ["mine"])).toEqual({ id: "errors.persona-exists" });
    expect(personaErrors({ ...draft, id: "Mine", name: " ", timezone: "Mars/Base" }, [])).toEqual({
      id: "errors.invalid-persona-id",
      name: "setup.persona.required",
      timezone: "settings.form.invalid.timezone",
    });
  });

  test("blank short name and fans word get the bot's defaults", () => {
    expect(DEFAULT_FANS).toBe(IDENTITY_DEFAULTS.fans);
    const draft = { ...EMPTY_PERSONA, id: " mine ", name: " 小绿 ", timezone: "Asia/Shanghai" };
    const request = {
      id: "mine",
      name: "小绿",
      shortName: "小绿",
      fans: DEFAULT_FANS,
      summary: "",
      timezone: "Asia/Shanghai",
    };
    expect(createRequest(draft, "a-voice")).toEqual({ ...request, voiceId: "a-voice" });
    expect(createRequest(draft, null)).toEqual(request);
  });
});

test("the memory step offers turning memory on until enabled or locked by the environment", () => {
  expect(memoryStepAction({ on: false, fromEnv: false })).toBe("turn-on");
  expect(memoryStepAction({ on: true, fromEnv: false })).toBe("next");
  expect(memoryStepAction({ on: false, fromEnv: true })).toBe("next");
});
