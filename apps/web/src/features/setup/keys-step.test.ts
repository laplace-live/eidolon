// RolePicker's Model input and default hint in setup: default models stay visible under overrides,
// and switching providers clears orphaned saved models.
import { createElement } from "react";
import { describe, expect, test } from "vitest";
import type { SettingRow } from "@/lib/api";
import { markup } from "@/test/app";
import { account, hers, settingRows } from "@/test/settings";
import { RolePicker } from "./keys-step";

const compatible = (id: string) =>
  account(id, "openai-compatible", {
    saved: true,
    baseUrl: { value: "http://127.0.0.1:8000/v1", source: "account" },
  });

function picker(
  role: "hearing" | "voice" | "mind",
  values: Readonly<Record<string, Partial<SettingRow>>>,
  drafts: Readonly<Record<string, string>> = {},
  invalid = false,
): string {
  return markup(
    createElement(RolePicker, {
      role,
      rows: settingRows(values),
      drafts,
      accounts: [compatible("openai-compatible"), compatible("local-2")],
      invalid,
      disabled: false,
      onDraft: () => {},
    }),
  );
}

describe("RolePicker Model input", () => {
  test("keeps the fallback Default hint when an openai-compatible model is saved or typed", () => {
    const values = {
      "hearing.provider": hers("openai-compatible"),
      "hearing.model": hers("Systran/faster-whisper-large-v3"),
    };
    const saved = picker("hearing", values);
    expect(saved).toContain('value="Systran/faster-whisper-large-v3"');
    expect(saved).toContain('placeholder="whisper-1"');
    expect(saved).toContain("Default: whisper-1. Leave blank to use it");

    const drafted = picker("hearing", values, { "hearing.model": "custom-stt" });
    expect(drafted).toContain('value="custom-stt"');
    expect(drafted).toContain('placeholder="whisper-1"');
    expect(drafted).toContain("Default: whisper-1. Leave blank to use it");
  });

  test("hides an old provider's saved model after switching into openai-compatible", () => {
    const switched = picker(
      "voice",
      { "voice.provider": hers("openai"), "voice.model": hers("gpt-4o-mini-tts") },
      { "voice.provider": "openai-compatible" },
    );
    expect(switched).toContain('value=""');
    expect(switched).not.toContain("gpt-4o-mini-tts");
    expect(switched).toContain("Default: tts-1. Leave blank to use it");

    const sameProvider = picker(
      "voice",
      { "voice.provider": hers("openai-compatible"), "voice.model": hers("custom-tts") },
      { "voice.provider": "local-2" },
    );
    expect(sameProvider).toContain('value="custom-tts"');
  });

  test("keeps the no-default guidance on mind even while a custom model is typed, unless env supplies one", () => {
    const provider = { "mind.provider": hers("openai-compatible") };
    const typed = picker("mind", provider, { "mind.model": "qwen-2.5" }, true);
    expect(typed).toContain('value="qwen-2.5"');
    expect(typed).toContain('aria-invalid="true"');
    expect(typed).toContain("This account has no default model, so name the one to use.");
    expect(typed).not.toContain("Default:");

    const withEnv = picker("mind", {
      ...provider,
      "mind.model": { ...hers("custom-llm"), envValue: "qwen3" },
    });
    expect(withEnv).toContain('value="custom-llm"');
    expect(withEnv).toContain('placeholder="qwen3"');
    expect(withEnv).toContain("Default: qwen3. Leave blank to use it");
  });
});
