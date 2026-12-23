import { describe, expect, test } from "vitest";
import type { AccountView, SettingRow } from "@/lib/api";
import { providersFor, type RoleId, roleById } from "@/lib/providers";
import { account, hers, settingRows } from "@/test/settings";
import {
  activeRiders,
  callNeeds,
  choicesFor,
  envLock,
  keyNeeds,
  missingFields,
  modelAfter,
  pickChanges,
} from "./choices";

const mind = roleById("mind");
/** An OpenAI-compatible server of the owner's own. */
const lab = account("lab", "openai-compatible");

describe("choices", () => {
  test("every provider that offers a role, the recommended one first, and Off for one a call can go without", () => {
    const hearing = roleById("hearing");
    const others = providersFor(hearing.category).filter(({ id }) => id !== "soniox");
    expect(choicesFor(hearing, [], null)).toEqual([
      { account: "soniox", name: "Soniox", recommended: true },
      ...others.map(({ id, name }) => ({ account: id, name, recommended: false })),
      { account: "none", name: "Off", recommended: false },
    ]);
    const minds = choicesFor(mind, [], null);
    expect(minds[0]).toEqual({ account: "openrouter", name: "OpenRouter", recommended: true });
    expect(minds.map((choice) => choice.account)).not.toContain("none");
  });

  test("the accounts Settings has join their provider's, and the current one is never lost", () => {
    const accounts = [
      account("openai-2", "openai", { name: "OpenAI (work)" }),
      account("openai-compatible", "openai-compatible", { name: "LM Studio" }),
    ];
    const listed = choicesFor(mind, accounts, "gone").map((choice) => choice.name);
    expect(listed.slice(0, 3)).toEqual(["OpenRouter", "OpenAI", "OpenAI (work)"]);
    expect(listed.slice(-2)).toEqual(["LM Studio", "gone"]);
  });
});

describe("the model a pick runs", () => {
  test("hers while the provider stays, the new provider's default once it moves", () => {
    const set = settingRows({ "mind.model": hers("~anthropic/claude-sonnet-latest") });
    expect(modelAfter(mind, set, {}, [])).toBe("~anthropic/claude-sonnet-latest");
    expect(modelAfter(mind, set, { "mind.provider": "openrouter" }, [])).toBe(
      "~anthropic/claude-sonnet-latest",
    );
    const openai = modelAfter(mind, set, { "mind.provider": "openai" }, []);
    expect(openai).toBe(modelAfter(mind, settingRows({ "mind.provider": hers("openai") }), {}, []));
    expect(openai).not.toBeNull();
  });

  test("one typed wins, and an endpoint of your own has none until one is", () => {
    const moved = { "mind.provider": "lab" };
    expect(modelAfter(mind, settingRows(), moved, [lab])).toBeNull();
    expect(modelAfter(mind, settingRows(), { ...moved, "mind.model": " qwen3 " }, [lab])).toBe(
      "qwen3",
    );
  });

  test("one cleared falls back to the environment's or the provider's, and the save writes null", () => {
    const cleared = { "mind.model": "" };
    const own = (model: Partial<SettingRow>) =>
      settingRows({ "mind.provider": hers("openai-compatible"), "mind.model": model });
    expect(modelAfter(mind, own({ ...hers("custom"), envValue: "qwen3" }), cleared, [])).toBe(
      "qwen3",
    );
    expect(modelAfter(mind, own(hers("custom")), cleared, [])).toBeNull();
    // The environment's was for the provider it moves from.
    const from = settingRows({
      "mind.provider": hers("openai"),
      "mind.model": { ...hers("gpt-6-luna"), envValue: "qwen3" },
    });
    expect(modelAfter(mind, from, { "mind.provider": "openai-compatible" }, [])).toBeNull();

    const voice = settingRows({
      "voice.provider": hers("openai-compatible"),
      "voice.model": hers("kokoro"),
    });
    expect(modelAfter(roleById("voice"), voice, { "voice.model": "" }, [])).toBe("tts-1");
    expect(pickChanges(voice, { "voice.model": "" }, [])).toEqual({
      persona: { "voice.model": null },
      app: {},
    });
  });

  test("the environment holds a pick with its provider, or a model any provider would get", () => {
    const held = (values: Parameters<typeof settingRows>[0]) =>
      envLock(roleById("embeddings"), settingRows(values))?.env;
    expect(held({})).toBeUndefined();
    expect(held({ "embeddings.model": { envValue: "a-model", envOverride: true } })).toBe(
      "EMBED_MODEL",
    );
    expect(held({ "embeddings.provider": { envValue: "google", envOverride: true } })).toBe(
      "EMBED_PROVIDER",
    );
  });
});

describe("what a save writes", () => {
  test("a changed pick, with the model and voice the old provider owned cleared", () => {
    const set = settingRows({
      "hearing.model": hers("stt-rt-v5"),
      "voice.voiceId": hers("0123456789abcdef0123456789abcdef"),
      "mind.model": hers("~google/gemini-flash-latest"),
    });
    const drafts = {
      "hearing.provider": "deepgram",
      "voice.provider": "openai",
      "mind.provider": "openrouter",
    };
    expect(pickChanges(set, drafts, [])).toEqual({
      persona: {
        "hearing.provider": "deepgram",
        "hearing.model": null,
        "voice.provider": "openai",
        "voice.voiceId": null,
      },
      app: {},
    });
  });

  test("embeddings go in settings.yaml, unless the environment sets them", () => {
    const drafts = { "embeddings.provider": "openai" };
    const set = settingRows({ "embeddings.model": { value: "a-model", source: "app" } });
    expect(pickChanges(set, drafts, [])).toEqual({
      persona: {},
      app: { "embeddings.provider": "openai", "embeddings.model": null },
    });
    const locked = settingRows({
      "embeddings.provider": { envValue: "google", envOverride: true },
    });
    expect(pickChanges(locked, drafts, [])).toEqual({ persona: {}, app: {} });
  });

  test("a model typed for an endpoint of your own", () => {
    const drafts = { "mind.provider": "lab", "mind.model": " qwen3 " };
    expect(pickChanges(settingRows(), drafts, [lab]).persona).toEqual({
      "mind.provider": "lab",
      "mind.model": "qwen3",
    });
  });
});

describe("the keys the picks need", () => {
  const needs = (accounts: readonly AccountView[], ...picks: (readonly [RoleId, string])[]) =>
    keyNeeds(
      picks.map(([role, id]) => ({ role, account: id, call: callNeeds(role) })),
      accounts,
    );

  test("one key fills every role its account does, and asks the most any of them does", () => {
    const openai = account("openai", "openai", { key: { value: null, source: "account" } });
    expect(
      needs(
        [openai],
        ["embeddings", "openai"],
        ["hearing", "openai"],
        ["mind", "openai"],
        ["voice", "openai"],
      ),
    ).toEqual([
      {
        account: "openai",
        name: "openai",
        provider: "openai",
        roles: ["embeddings", "hearing", "mind", "voice"],
        key: "required",
        tier: "required",
        set: true,
      },
    ]);
    // A realtime model stands in for the three.
    const realtime = [{ role: "realtime", account: "xai", call: true }] as const;
    expect(keyNeeds(realtime, [])[0]?.tier).toBe("required");
  });

  test("her hearing's and voice's are recommended, the other roles' optional, and a server of your own may take none", () => {
    const listed = needs(
      [lab],
      ["mind", "anthropic"],
      ["hearing", "soniox"],
      ["voice", "openai"],
      ["embeddings", "openai"],
      ["rerank", "openrouter"],
      ["selfie", "openrouter"],
      ["hearing", "lab"],
      ["mind", "ollama"],
      ["hearing", "nobody"],
    );
    expect(
      listed.map(({ name, roles, key, tier, set }) => [name, roles.join(), key, tier, set]),
    ).toEqual([
      ["Anthropic", "mind", "required", "required", false],
      ["Soniox", "hearing", "required", "recommended", false],
      ["OpenAI", "voice,embeddings", "required", "recommended", false],
      ["OpenRouter", "rerank,selfie", "required", "optional", false],
      ["lab", "hearing", "optional", "optional", false],
      ["Ollama", "mind", "none", "optional", true],
    ]);
  });

  test("rerank or the assistant switched off needs none, nor selfies without outfits", () => {
    expect(activeRiders(settingRows(), 0)).toEqual(["rerank", "assistant", "search"]);
    expect(activeRiders(settingRows(), 2)).toEqual(["rerank", "selfie", "assistant", "search"]);
    const off = (path: string) => activeRiders(settingRows({ [path]: { value: false } }), 1);
    expect(off("knowledge.rerank.enabled")).toEqual(["selfie", "assistant", "search"]);
    expect(off("assistant.enabled")).toEqual(["rerank", "selfie"]);
  });

  test("MiniMax's group id, unless it is set or typed", () => {
    const need = { account: "minimax", provider: "minimax" };
    expect(missingFields(need, [], undefined)).toEqual(["groupId"]);
    expect(missingFields(need, [], { groupId: " 42 " })).toEqual([]);
    const saved = account("minimax", "minimax", {
      options: { groupId: { value: "42", source: "env" } },
    });
    expect(missingFields(need, [saved], undefined)).toEqual([]);
    expect(missingFields({ account: "openai", provider: "openai" }, [], undefined)).toEqual([]);
  });

  test("an OpenAI-compatible account requires an API base, while sttProtocol is optional", () => {
    const id = "openai-compatible";
    const missing = (
      source: AccountView["baseUrl"]["source"] | undefined,
      typed: string | undefined,
    ) =>
      missingFields(
        { account: id, provider: id },
        source === undefined
          ? []
          : [account(id, id, { baseUrl: { value: "http://127.0.0.1:8000/v1", source } })],
        undefined,
        typed,
      );
    expect(missing(undefined, "")).toEqual(["baseUrl"]);
    expect(missing(undefined, " http://127.0.0.1:8000/v1 ")).toEqual([]);
    expect(missing("account", undefined)).toEqual([]);
    expect(missing("account", "")).toEqual(["baseUrl"]);
    expect(missing("env", "")).toEqual([]);
    expect(missing("settings", "")).toEqual([]);
    const speech = { account: "fish-speech", provider: "fish-speech" };
    expect(missingFields(speech, [], undefined)).toEqual([]);
  });
});
