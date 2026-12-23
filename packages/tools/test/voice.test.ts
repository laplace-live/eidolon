import "../../config/test/isolated-guard.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome, installSettings, resetSettings } from "@eidolon/config";
import { afterEach, describe, expect, test } from "vitest";
import {
  createVoiceTool,
  loadVoiceStyles,
  VOICE_TOOL_NAME,
  voicePromptHint,
  voiceToolSchema,
} from "../src/index.ts";
import { captureLogs, invoke, logLines, restoreEnv, restoreLogs, setEnv } from "./helpers.ts";

const STYLES = new Map([
  ["default", "refdefault0000"],
  ["gentle", "refgentle0000"],
]);

afterEach(() => {
  restoreEnv();
  restoreLogs();
});

describe("loadVoiceStyles", () => {
  test("strips, lowercases and skips blanks in environment order, as Python does", () => {
    const styles = loadVoiceStyles({
      FISH_VOICE_ID: "  base  ",
      FISH_VOICE_ID_GENTLE: " g ",
      FISH_VOICE_ID_BLANK: "   ",
      FISH_VOICE_ID_EMPTY: "",
      FISH_VOICE_ID_: "nosuffix",
      FISH_VOICE_ID_NAI_HEI: "nh",
      FISH_VOICE_ID_Gentle: "g2",
      FISH_VOICE_ID_DEFAULT: "override",
      fish_voice_id_lower: "case-sensitive prefix",
      UNRELATED: "x",
    });
    expect([...styles]).toEqual([
      ["default", "override"],
      ["gentle", "g2"],
      ["nai_hei", "nh"],
    ]);
  });

  test("a voice on an account credentials.json adds keeps its styles", () => {
    const credentials = join(dataHome(), "credentials.json");
    mkdirSync(dataHome(), { recursive: true });
    writeFileSync(
      credentials,
      JSON.stringify({ accounts: { "fish-2": { provider: "fish", apiKey: "fk" } } }),
      { mode: 0o600 },
    );
    installSettings();
    try {
      const styles = loadVoiceStyles({
        TTS_PROVIDER: "fish-2",
        TTS_VOICE_ID: "base",
        TTS_VOICE_ID_GENTLE: "g",
      });
      expect([...styles]).toEqual([
        ["default", "base"],
        ["gentle", "g"],
      ]);
    } finally {
      rmSync(credentials, { force: true });
      resetSettings();
    }
  });

  test("an unset or blank FISH_VOICE_ID leaves no default", () => {
    expect([...loadVoiceStyles({ FISH_VOICE_ID_LIVELY: "l" })]).toEqual([["lively", "l"]]);
    expect([...loadVoiceStyles({ FISH_VOICE_ID: " ", FISH_VOICE_ID_LIVELY: "l" })]).toEqual([
      ["lively", "l"],
    ]);
  });

  test("TTS_VOICE_ID_<STYLE> overrides Fish's name for the same style", () => {
    const styles = loadVoiceStyles({
      TTS_VOICE_ID_GENTLE: "t",
      FISH_VOICE_ID: "base",
      FISH_VOICE_ID_GENTLE: "f",
      FISH_VOICE_ID_CALM: "c",
    });
    expect([...styles]).toEqual([
      ["default", "base"],
      ["gentle", "t"],
      ["calm", "c"],
    ]);
  });

  test("Fish's names apply only while Fish speaks", () => {
    const styles = loadVoiceStyles({
      TTS_PROVIDER: "elevenlabs",
      TTS_VOICE_ID: "eleven",
      FISH_VOICE_ID: "fish",
      FISH_VOICE_ID_GENTLE: "f",
      TTS_VOICE_ID_CALM: "c",
    });
    expect([...styles]).toEqual([
      ["default", "eleven"],
      ["calm", "c"],
    ]);
  });

  test("a voice provider Eidolon doesn't know has no styles; the call reports it", () => {
    expect([...loadVoiceStyles({ TTS_PROVIDER: "nope", TTS_VOICE_ID_CALM: "c" })]).toEqual([]);
  });

  test("reads process.env by default", () => {
    setEnv("FISH_VOICE_ID_EIDOLONTEST", " ref ");
    expect(loadVoiceStyles().get("eidolontest")).toBe("ref");
  });
});

describe("voiceToolSchema", () => {
  test("her voice.styles hint replaces the built-in words, or names a style that has none", () => {
    const yaml = join(dataHome(), "personas", "milky-green", "persona.yaml");
    mkdirSync(join(yaml, ".."), { recursive: true });
    writeFileSync(
      yaml,
      "voice:\n  styles:\n    gentle:\n      voiceId: g\n      hint: 轻声细语\n" +
        "    nai_hei:\n      voiceId: n\n      hint: 奶黑/黑化\n",
    );
    installSettings();
    try {
      const styles = new Map([
        ["default", "a"],
        ["gentle", "g"],
        ["lively", "l"],
        ["nai_hei", "n"],
      ]);
      expect(voiceToolSchema(styles).properties.style).toMatchObject({
        description:
          "声线名称。`default` (默认/原来的/正常的声音); `gentle` (轻声细语); " +
          "`lively` (活泼/精神/有活力/欢快/明亮/营业声线); `nai_hei` (奶黑/黑化)。",
      });
    } finally {
      rmSync(yaml, { force: true });
      resetSettings();
    }
  });

  test("a style without a hint shows its own name; the enum sorts by code point", () => {
    const styles = new Map([
      ["calm", "a"],
      ["default", "b"],
      ["constructor", "c"],
      ["Z", "d"],
    ]);
    expect(voiceToolSchema(styles)).toEqual({
      name: VOICE_TOOL_NAME,
      description: expect.stringContaining("奶糖花明确要求换声音"),
      properties: {
        style: {
          type: "string",
          description:
            "声线名称。`Z` (Z); `calm` (平静/冷静/沉稳); `constructor` (constructor); " +
            "`default` (默认/原来的/正常的声音)。",
          enum: ["Z", "calm", "constructor", "default"],
        },
      },
      required: ["style"],
    });
  });
});

describe("createVoiceTool", () => {
  test("offers nothing when only default is configured", () => {
    const records = captureLogs();
    expect(createVoiceTool(new Map([["default", "a"]]))).toBeNull();
    expect(createVoiceTool(new Map())).toBeNull();
    expect(logLines(records)).toEqual([
      "INFO [voice] Voice switching disabled (no TTS_VOICE_ID_<STYLE> voices set).",
      "INFO [voice] Voice switching disabled (no TTS_VOICE_ID_<STYLE> voices set).",
    ]);
  });

  test("is a synchronous tool with no timeout of its own", () => {
    const records = captureLogs();
    const tool = createVoiceTool(
      new Map([
        ["default", "a"],
        ["lively", "c"],
        ["gentle", "b"],
      ]),
    );
    expect(tool?.schema.name).toBe(VOICE_TOOL_NAME);
    expect(tool?.cancelOnInterruption).toBe(true);
    expect(tool?.timeoutSecs).toBeNull();
    expect(logLines(records)).toEqual([
      "INFO [voice] Voice switching enabled. Default='default', alternatives=['gentle', 'lively'].",
    ]);
  });
});

describe("change_voice_style", () => {
  test("switches before its result, or names the styles there are", async () => {
    captureLogs();
    const tool = createVoiceTool(STYLES);
    if (!tool) throw new Error("tool expected");
    const available = ["default", "gentle"];
    const rows: [Record<string, unknown>, unknown[][]][] = [
      [
        { style: " Gentle " },
        [
          ["push", "TTSUpdateSettingsFrame", "refgentle0000"],
          ["result", { ok: true, style: "gentle" }],
        ],
      ],
      [
        { style: "default" },
        [
          ["push", "TTSUpdateSettingsFrame", "refdefault0000"],
          ["result", { ok: true, style: "default" }],
        ],
      ],
      [{ style: "it's" }, [["result", { ok: false, error: 'unknown style "it\'s"', available }]]],
      [
        { style: ["gentle"] },
        [["result", { ok: false, error: "unknown style ['gentle']", available }]],
      ],
      [{}, [["result", { ok: false, error: "unknown style None", available }]]],
    ];
    for (const [args, expected] of rows) {
      const { events } = await invoke(tool, args);
      expect([args, events]).toEqual([args, expected]);
    }
  });

  test("logs the switch, or the style it doesn't know", async () => {
    const records = captureLogs();
    const tool = createVoiceTool(STYLES);
    if (!tool) throw new Error("tool expected");
    records.length = 0;
    await invoke(tool, { style: " Gentle " });
    await invoke(tool, { style: "it's" });
    await invoke(tool, {});
    expect(logLines(records)).toEqual([
      "INFO [voice] Switching style → 'gentle' (reference_id=refgentl…)",
      `WARNING [voice] LLM requested unknown style "it's"; configured: ['default', 'gentle']`,
      "WARNING [voice] LLM requested unknown style None; configured: ['default', 'gentle']",
    ]);
  });
});

describe("voicePromptHint", () => {
  test("is empty without alternatives", () => {
    expect(voicePromptHint(new Map([["default", "a"]]))).toBe("");
    expect(voicePromptHint(new Map())).toBe("");
  });

  test("names the tool and its styles, default first even when it isn't configured", () => {
    const styles = new Map([
      ["lively", "c"],
      ["default", "a"],
      ["gentle", "b"],
    ]);
    const hint = voicePromptHint(styles);
    expect(hint).toContain(`调用 ${VOICE_TOOL_NAME} 工具`);
    expect(hint).toContain("可选：default、gentle、lively。");
    styles.delete("default");
    expect(voicePromptHint(styles)).toBe(hint);
  });
});
