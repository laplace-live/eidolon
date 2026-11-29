import { CHAT_DISPLAYS, PERMISSION_LEVELS } from "@eidolon/chat";
import {
  DEFAULT_ASSISTANT_PERMISSIONS,
  DEFAULT_CHAT_DISPLAY,
  DEFAULT_CHAT_MAX_ROUNDS,
  DEFAULT_CHAT_REPLY_MODE,
  DEFAULT_CHAT_TALKATIVENESS,
  PY_SPACE_CLASS,
  pyParseFloat,
  pyParseInt,
  pyStrip,
  SETTINGS,
  type SettingField,
} from "@eidolon/config";
import { describe, expect, test } from "vitest";
import type { SettingRow } from "../../lib/api";
import { defaultModel, roleById } from "../../lib/providers";
import {
  appendPath,
  cardSections,
  changes,
  controlFor,
  DEFAULT_DISPLAY,
  DEFAULT_PERMISSIONS,
  DEFAULT_REPLY_MODE,
  DEFAULT_TALKATIVENESS,
  draftOf,
  effectiveModel,
  effectiveProvider,
  envDraft,
  fallbackModel,
  GROUPS,
  groupOf,
  isFullPath,
  optionsOf,
  originOf,
  orphanedByProvider,
  parseDraft,
  REINDEX_PATHS,
  SPACE_CLASS,
  sliderValue,
  staysInside,
  visibleRows,
} from "./controls";

function row(field: SettingField, extra: Partial<SettingRow> = {}): SettingRow {
  return {
    ...field,
    value: null,
    source: "default",
    envValue: null,
    envName: null,
    envOverride: false,
    productionOnly: false,
    readOnly: false,
    ...extra,
  };
}

const field = (path: string): SettingField => {
  const found = SETTINGS.find((setting) => setting.path === path);
  if (!found) throw new Error(`no setting ${path}`);
  return found;
};

const control = (path: string) => controlFor(field(path));

/** How the bot's readers split a list or paths variable: on ",", Python-stripped, blanks dropped. */
function readerSplit(variable: string): string[] {
  return variable
    .split(",")
    .map((item) => pyStrip(item))
    .filter((item) => item !== "");
}

describe("the control for each kind", () => {
  test("every SETTINGS row gets one that writes a value its kind's reader accepts", () => {
    const allowed: Record<string, readonly string[]> = {
      string: ["text", "select", "timezone", "language", "provider", "model", "voice"],
      int: ["integer"],
      float: ["number"],
      flag: ["flag"],
      list: ["list"],
      path: ["path"],
      paths: ["paths"],
    };
    const wrong = SETTINGS.filter(
      (setting) => !allowed[setting.kind]?.includes(controlFor(setting).type),
    ).map((setting) => setting.path);
    expect(wrong).toEqual([]);
  });

  test("known value sets are selects, and the path rule follows the scope", () => {
    expect(control("voice.model")).toEqual({ type: "model", role: roleById("voice") });
    expect(control("voice.provider")).toEqual({ type: "provider", role: roleById("voice") });
    expect(control("voice.voiceId")).toEqual({ type: "voice", role: roleById("voice") });

    expect(control("sources.cookiesFromBrowser").type).toBe("select");
    expect(control("selfie.quality").type).toBe("select");
    expect(control("knowledge.rerank.enabled")).toEqual({ type: "flag" });
    expect(control("prompt")).toEqual({ type: "path", inPersona: true });
    expect(control("memory.historyDb")).toEqual({ type: "path", inPersona: false });
    expect(control("memory.dir")).toEqual({ type: "path", inPersona: false });
    expect(control("memory.enabled")).toEqual({ type: "flag", fallback: "on" });
    expect(control("selfie.references")).toEqual({ type: "paths", inPersona: true });
    // A provider's API base shows the one it uses while unset.
    expect(control("providers.openai.baseUrl")).toEqual({
      type: "text",
      placeholder: "https://api.openai.com/v1",
    });
  });

  test("talkativeness is a slider from 0 to 1 that stands at the bot's default while unset", () => {
    const talkativeness = control("chat.talkativeness");
    if (talkativeness.type !== "number" || talkativeness.slider === undefined) {
      throw new Error("not a slider");
    }
    const { slider } = talkativeness;
    expect(slider).toMatchObject({ min: 0, max: 1, fallback: DEFAULT_CHAT_TALKATIVENESS });
    expect(DEFAULT_TALKATIVENESS).toBe(DEFAULT_CHAT_TALKATIVENESS);
    // The draft's, else the environment's, else the default.
    expect(sliderValue(slider, "0.8", "0.2")).toBe(0.8);
    expect(sliderValue(slider, "", "0.2")).toBe(0.2);
    expect(sliderValue(slider, "  ", null)).toBe(DEFAULT_TALKATIVENESS);
    // A full-width digit, as a Chinese input method types it.
    expect(sliderValue(slider, "０.３", null)).toBe(0.3);
    // Clamped to its range, and a value that isn't a number counts as unset.
    expect(sliderValue(slider, "1.5", null)).toBe(1);
    expect(sliderValue(slider, "-1", null)).toBe(0);
    expect(sliderValue(slider, "lots", "0.9")).toBe(0.9);
    expect(sliderValue(slider, "lots", "much")).toBe(DEFAULT_TALKATIVENESS);
  });

  test("the reply mode is a select of the three modes that names the bot's default while unset", () => {
    expect(control("chat.replyMode")).toEqual({
      type: "select",
      options: ["auto", "text", "voice"],
      fallback: DEFAULT_CHAT_REPLY_MODE,
    });
    expect(DEFAULT_REPLY_MODE).toBe(DEFAULT_CHAT_REPLY_MODE);
  });

  test("the task display is a select of the chat format's displays that names the bot's default while unset", () => {
    expect(control("chats.display")).toEqual({
      type: "select",
      options: [...CHAT_DISPLAYS],
      fallback: DEFAULT_CHAT_DISPLAY,
    });
    // @eidolon/config can't import the chat format, so its own copy is held to it here.
    expect(CHAT_DISPLAYS).toContain(DEFAULT_CHAT_DISPLAY);
    expect(DEFAULT_DISPLAY).toBe(DEFAULT_CHAT_DISPLAY);
    expect(groupOf("chats.display", "app")).toBe("assistant");
    for (const display of CHAT_DISPLAYS) {
      expect(parseDraft(display, control("chats.display"))).toEqual({ ok: true, value: display });
    }
  });

  test("follow-ups are a flag that reads on while unset, as the bot's default is", () => {
    expect(control("chats.followUps")).toEqual({ type: "flag", fallback: "on" });
  });

  test("task permissions are a select of the chat format's levels that names the bot's default while unset", () => {
    expect(control("assistant.permissions")).toEqual({
      type: "select",
      options: [...PERMISSION_LEVELS],
      fallback: DEFAULT_ASSISTANT_PERMISSIONS,
    });
    // @eidolon/config can't import the chat format, so its own copy is held to it here.
    expect(PERMISSION_LEVELS).toContain(DEFAULT_ASSISTANT_PERMISSIONS);
    expect(DEFAULT_PERMISSIONS).toBe(DEFAULT_ASSISTANT_PERMISSIONS);
    expect(groupOf("assistant.permissions", "app")).toBe("assistant");
    for (const level of PERMISSION_LEVELS) {
      expect(parseDraft(level, control("assistant.permissions"))).toEqual({
        ok: true,
        value: level,
      });
    }
  });

  test("her rounds per reply are a whole number of at least 1, as chatMaxRounds() takes", () => {
    const rounds = control("chat.maxRounds");
    expect(rounds).toEqual({ type: "integer", min: 1 });
    expect(parseDraft("1", rounds)).toEqual({ ok: true, value: 1 });
    expect(parseDraft(String(DEFAULT_CHAT_MAX_ROUNDS), rounds)).toEqual({
      ok: true,
      value: DEFAULT_CHAT_MAX_ROUNDS,
    });
    expect(parseDraft("0", rounds)).toEqual({ ok: false, error: "settings.form.invalid.min" });
    expect(parseDraft("2.5", rounds)).toEqual({
      ok: false,
      error: "settings.form.invalid.integer",
    });
    expect(parseDraft("", rounds)).toEqual({ ok: true, value: null });
  });

  test("a select keeps a file's value that isn't one of its choices", () => {
    const cookies = control("sources.cookiesFromBrowser");
    if (cookies.type !== "select") throw new Error("not a select");
    expect(optionsOf(cookies, "chrome:Profile 1").at(-1)).toBe("chrome:Profile 1");
    expect(optionsOf(cookies, "firefox")).toEqual([...cookies.options]);
    expect(optionsOf(cookies, "")).toEqual([...cookies.options]);
  });
});

describe("numbers parse as Python's int() and float() do", () => {
  const ints = [
    "12",
    " 7 ",
    "+5",
    "-3",
    "0",
    "1_000",
    "１２",
    "1__0",
    "_1",
    "1_",
    "1.0",
    "1e3",
    "0x10",
    "12a",
    "- 3",
  ];
  const floats = [
    "0.5",
    ".5",
    "5.",
    "-1.25",
    "1e-3",
    "2E+2",
    "1_0.5",
    "７.５",
    "1._5",
    ".",
    "e3",
    "1e",
    "0.5.1",
    "abc",
  ];

  test("an integer is accepted exactly when int() would read it", () => {
    for (const text of ints) {
      const parsed = parseDraft(text, { type: "integer" });
      const python = pyParseInt(text);
      expect([text, parsed.ok ? parsed.value : null]).toEqual([text, python]);
    }
  });

  test("a number is accepted exactly when float() would read it as a finite value", () => {
    for (const text of floats) {
      const parsed = parseDraft(text, { type: "number" });
      const python = pyParseFloat(text);
      expect([text, parsed.ok ? parsed.value : null]).toEqual([text, python]);
    }
  });

  test("inf and nan are refused: JSON can't carry them, and null would remove the key", () => {
    for (const text of ["inf", "-Infinity", "nan"]) {
      expect(Number.isFinite(pyParseFloat(text))).toBe(false);
      expect(parseDraft(text, { type: "number" })).toEqual({
        ok: false,
        error: "settings.form.invalid.number",
      });
    }
  });

  test("bounds, and integers past 2^53", () => {
    const dim = control("embeddings.dim");
    expect(dim).toEqual({ type: "integer", min: 1 });
    expect(parseDraft("3072", dim)).toEqual({ ok: true, value: 3072 });
    expect(parseDraft("0", dim)).toEqual({ ok: false, error: "settings.form.invalid.min" });
    const bounded = { type: "integer", min: 1, max: 65535 } as const;
    expect(parseDraft("65536", bounded)).toEqual({ ok: false, error: "settings.form.invalid.max" });
    expect(parseDraft("9007199254740993", dim).ok).toBe(false);
  });

  test("an empty draft removes the key", () => {
    expect(parseDraft("  ", { type: "integer" })).toEqual({ ok: true, value: null });
    expect(parseDraft("", { type: "number" })).toEqual({ ok: true, value: null });
  });
});

describe("lists and paths round-trip through the reader", () => {
  test("the whitespace stripped is Python's, as @eidolon/config strips it", () => {
    expect(SPACE_CLASS).toBe(PY_SPACE_CLASS);
  });

  test("a list's items come back from the joined variable unchanged", () => {
    for (const draft of ["a, b,,c ", "*设定集.txt, *事件集.txt", "\u3000x\u3000,\u00a0y", "solo"]) {
      const parsed = parseDraft(draft, { type: "list" });
      if (!parsed.ok || !Array.isArray(parsed.value)) throw new Error(`not a list: ${draft}`);
      expect(readerSplit(parsed.value.join(","))).toEqual(parsed.value);
    }
    expect(parseDraft(" , ,", { type: "list" })).toEqual({ ok: true, value: null });
  });

  test("a list held as one comma string shows as its items", () => {
    expect(draftOf("anime_audio,karaoke", { type: "list" })).toBe("anime_audio, karaoke");
    expect(draftOf(["*.txt", "notes.txt"], { type: "list" })).toBe("*.txt, notes.txt");
  });

  test("paths are one per line, and a comma, which the reader would split on, is refused", () => {
    const paths = control("selfie.references");
    expect(parseDraft("references/outfits/day.png\n\n  night.png  ", paths)).toEqual({
      ok: true,
      value: ["references/outfits/day.png", "night.png"],
    });
    expect(parseDraft("a,b.png", paths)).toEqual({
      ok: false,
      error: "settings.form.invalid.comma",
    });
    expect(draftOf("a.png, b.png", paths)).toBe("a.png\nb.png");
  });

  test("a persona's paths stay in her folder; URLs pass as the reader passes them", () => {
    const paths = control("selfie.references");
    for (const bad of ["~/x.png", "/etc/passwd", "../../credentials.json", "a/../../b", "C:\\x"]) {
      expect(parseDraft(bad, paths)).toEqual({
        ok: false,
        error: "settings.form.invalid.relative",
      });
      expect(parseDraft(bad, control("prompt")).ok).toBe(false);
    }
    expect(parseDraft("https://example.com/a.png", paths).ok).toBe(true);
    expect(parseDraft("prompt-v2.md", control("prompt"))).toEqual({
      ok: true,
      value: "prompt-v2.md",
    });
    expect(parseDraft("~/eidolon/history.db", control("memory.historyDb")).ok).toBe(true);
  });

  test("staysInside", () => {
    expect(staysInside("a/./b/../c")).toBe(true);
    expect(staysInside("a/..")).toBe(true);
    expect(staysInside("..")).toBe(false);
    expect(staysInside("a\\..\\..\\b")).toBe(false);
  });
});

describe("the other controls", () => {
  test("a flag is default, on or off, as envFlag reads the words", () => {
    const flag = control("knowledge.gate.enabled");
    expect([true, "Yes", " on ", "1"].map((value) => draftOf(value, flag))).toEqual([
      "on",
      "on",
      "on",
      "on",
    ]);
    expect([false, "no", "OFF", "0"].map((value) => draftOf(value, flag))).toEqual([
      "off",
      "off",
      "off",
      "off",
    ]);
    expect(draftOf("maybe", flag)).toBe("");
    expect(parseDraft("on", flag)).toEqual({ ok: true, value: true });
    expect(parseDraft("off", flag)).toEqual({ ok: true, value: false });
    expect(parseDraft("", flag)).toEqual({ ok: true, value: null });
  });

  test("time zones and language hints", () => {
    expect(parseDraft("Asia/Shanghai", control("identity.timezone")).ok).toBe(true);
    expect(parseDraft("Mars/Olympus", control("identity.timezone")).ok).toBe(false);
    expect(parseDraft("zh", control("transcription.language")).ok).toBe(true);
    expect(parseDraft("none", control("transcription.language")).ok).toBe(true);
    expect(parseDraft("zh-CN", control("transcription.language")).ok).toBe(false);
  });

  test("text is stripped, and blank removes the key", () => {
    expect(parseDraft("  ~google/gemini-flash-latest ", { type: "text" })).toEqual({
      ok: true,
      value: "~google/gemini-flash-latest",
    });
    expect(parseDraft("\u3000", { type: "text" })).toEqual({ ok: true, value: null });
  });
});

describe("Assistant Mode", () => {
  test("is on while nothing sets it, as assistantSettings reads it, and its switch says so", () => {
    expect(control("assistant.enabled")).toEqual({ type: "flag", fallback: "on" });
  });

  test("its folders are full paths, one per line", () => {
    const folders = control("assistant.folders");
    expect(folders).toEqual({ type: "paths", inPersona: false, folders: true });
    expect(parseDraft("~/Projects\n\n /Users/me/work \nC:\\work", folders)).toEqual({
      ok: true,
      value: ["~/Projects", "/Users/me/work", "C:\\work"],
    });
    // The settings file resolves a relative one in the data home, where every task is refused;
    // expandUser reads `~` and `~/` alone, and `~\` only on Windows, so `~Projects` is one.
    for (const relative of ["Projects", "./work", "../x", "~Projects", "~me/work", "~\\Projects"]) {
      expect(parseDraft(relative, folders)).toEqual({
        ok: false,
        error: "settings.form.invalid.fullPath",
      });
    }
  });

  test("its folders are never the disk or home, which FolderPolicy refuses as a grant", () => {
    const folders = control("assistant.folders");
    for (const whole of ["/", "~", "~/", "//", "~//", "C:\\", "d:/"]) {
      expect(parseDraft(`~/ok\n${whole}`, folders)).toEqual({
        ok: false,
        error: "settings.form.invalid.home",
      });
    }
    expect(parseDraft("~/a,b", folders)).toEqual({
      ok: false,
      error: "settings.form.invalid.comma",
    });
  });

  test("isFullPath", () => {
    for (const path of ["/a", "~", "~/a", "C:\\a", "c:/a"]) expect(isFullPath(path)).toBe(true);
    for (const path of ["a", "./a", "", "C:", "C:a", "~a", "~me/a"]) {
      expect(isFullPath(path)).toBe(false);
    }
  });

  test("a folder the dialog picks goes on a line of its own after the rest", () => {
    expect(appendPath("", "/Users/me/site")).toBe("/Users/me/site");
    expect(appendPath(" \n\n", "/Users/me/site")).toBe("/Users/me/site");
    expect(appendPath("~/Projects", "/Users/me/site")).toBe("~/Projects\n/Users/me/site");
    // Blank lines and spaces at the end go, which the reader drops anyway.
    expect(appendPath("~/Projects  \n\n", "/Users/me/site")).toBe("~/Projects\n/Users/me/site");
    expect(appendPath("C:\\work\r\n", "C:\\Users\\me\\site")).toBe("C:\\work\nC:\\Users\\me\\site");
    const folders = control("assistant.folders");
    expect(parseDraft(appendPath("~/Projects\n", "/Users/me/site") as string, folders)).toEqual({
      ok: true,
      value: ["~/Projects", "/Users/me/site"],
    });
  });

  test("a folder the draft already lists, as the reader strips its lines, leaves it as it is", () => {
    const draft = "~/Projects\n  /Users/me/site \n";
    expect(appendPath(draft, "/Users/me/site")).toBe(draft);
    expect(appendPath(draft, "~/Projects")).toBe(draft);
    // Only the same text is the same folder: the page can't resolve ~ or a link.
    expect(appendPath("~/site", "/Users/me/site")).toBe("~/site\n/Users/me/site");
  });

  test("a folder the list can't hold as it is adds nothing", () => {
    const draft = "~/Projects";
    for (const path of [
      // Two other folders, one of them real.
      "/tmp/p/a\n/Users/me/Documents",
      "/tmp/p/a\r\n~/Documents",
      // Another folder, stripped of what ends it.
      "/Users/me/site ",
      "/Users/me/site\u3000",
      "/Users/me/site\u00a0",
      // What saving refuses.
      "/Users/me/a\tb",
      "/Users/me/a,b",
    ]) {
      expect([path, appendPath(draft, path)]).toEqual([path, null]);
    }
    expect(appendPath(draft, "/Users/me/ Projects")).toBe("~/Projects\n/Users/me/ Projects");
    expect(appendPath(draft, "/Users/me/奶绿 (2)")).toBe("~/Projects\n/Users/me/奶绿 (2)");
  });

  test("its commands are on while nothing sets them, as assistantSettings reads them", () => {
    expect(control("assistant.bash")).toEqual({ type: "flag", fallback: "on" });
  });

  test("its spend pause and context limit accept 0 and positive values and reject negatives", () => {
    const spend = control("assistant.spendPauseUsd");
    const context = control("assistant.contextTokens");
    expect(spend).toEqual({ type: "number", min: 0 });
    expect(context).toEqual({ type: "integer", min: 0 });
    expect(parseDraft("0", spend)).toEqual({ ok: true, value: 0 });
    expect(parseDraft("10.5", spend)).toEqual({ ok: true, value: 10.5 });
    expect(parseDraft("", spend)).toEqual({ ok: true, value: null });
    expect(parseDraft("-0.5", spend)).toEqual({ ok: false, error: "settings.form.invalid.min" });
    expect(parseDraft("0", context)).toEqual({ ok: true, value: 0 });
    expect(parseDraft("200000", context)).toEqual({ ok: true, value: 200_000 });
    expect(parseDraft("", context)).toEqual({ ok: true, value: null });
    expect(parseDraft("-1", context)).toEqual({ ok: false, error: "settings.form.invalid.min" });
    expect(parseDraft("1.5", context)).toEqual({
      ok: false,
      error: "settings.form.invalid.integer",
    });
  });
});

describe("providers and the models they fill", () => {
  const rows = (values: Record<string, string>, env: Record<string, string> = {}) =>
    SETTINGS.map((setting) =>
      row(setting, { value: values[setting.path] ?? null, envValue: env[setting.path] ?? null }),
    );

  test("a role's provider: the draft, her file, the environment, the one it follows, the default", () => {
    const memory = roleById("memory");
    expect(effectiveProvider(memory, rows({}), {})).toBe("openrouter");
    expect(effectiveProvider(memory, rows({ "mind.provider": "deepseek" }), {})).toBe("deepseek");
    expect(effectiveProvider(memory, rows({}, { "mind.provider": "anthropic" }), {})).toBe(
      "anthropic",
    );
    const own = rows({ "mind.provider": "deepseek", "memory.provider": "OpenAI" });
    expect(effectiveProvider(memory, own, {})).toBe("openai");
    expect(effectiveProvider(memory, own, { "memory.provider": "" })).toBe("deepseek");
    expect(effectiveProvider(roleById("realtime"), rows({}), {})).toBeNull();
  });

  test("an app row's environment value wins over its file's, as the bot reads it", () => {
    const embeddings = rows({ "embeddings.provider": "google" }).map((setting) =>
      setting.path === "embeddings.provider"
        ? { ...setting, envValue: "openai", envOverride: true }
        : setting,
    );
    expect(effectiveProvider(roleById("embeddings"), embeddings, {})).toBe("openai");
  });

  test("memory unset takes her chat model while both use one provider, as the bot does", () => {
    const memory = roleById("memory");
    const chat = rows({ "mind.model": "anthropic/claude-sonnet-5.5" });
    expect(fallbackModel(memory, chat, {}, [])).toBe("anthropic/claude-sonnet-5.5");
    expect(fallbackModel(memory, chat, { "mind.model": "x-ai/grok-5" }, [])).toBe("x-ai/grok-5");
    const elsewhere = rows({
      "mind.model": "anthropic/claude-sonnet-5.5",
      "memory.provider": "openai",
    });
    expect(fallbackModel(memory, elsewhere, {}, [])).toBe(defaultModel(memory, "openai"));
    expect(fallbackModel(roleById("realtime"), rows({}), {}, [])).toBeNull();
    expect(
      fallbackModel(roleById("mind"), rows({ "mind.provider": "openai-compatible" }), {}, []),
    ).toBeNull();
  });

  test("a task kind's provider follows the assistant's, and its model too while the providers match", () => {
    const coding = roleById("assistant-coding");
    expect(control("assistant.coding.provider")).toEqual({ type: "provider", role: coding });
    expect(control("assistant.coding.model")).toEqual({ type: "model", role: coding });
    // Nothing set anywhere: follows assistant, which defaults to OpenRouter.
    expect(effectiveProvider(coding, rows({}), {})).toBe("openrouter");
    expect(effectiveModel(coding, rows({}), {}, [])).toBe(
      defaultModel(roleById("assistant"), "openrouter"),
    );
    const assistant = rows({
      "assistant.provider": "openrouter",
      "assistant.model": "anthropic/claude-sonnet-5.5",
    });
    expect(effectiveProvider(coding, assistant, {})).toBe("openrouter");
    expect(effectiveModel(coding, assistant, {}, [])).toBe("anthropic/claude-sonnet-5.5");
    // A model alone runs on the assistant's account.
    const own = { "assistant.coding.model": "openai/gpt-6" };
    expect(effectiveModel(coding, assistant, own, [])).toBe("openai/gpt-6");
    // On another provider's account with no model named, it uses that provider's default model.
    const elsewhere = { "assistant.coding.provider": "anthropic" };
    expect(effectiveProvider(coding, assistant, elsewhere)).toBe("anthropic");
    expect(effectiveModel(coding, assistant, elsewhere, [])).toBe(
      defaultModel(coding, "anthropic"),
    );
    expect(
      effectiveModel(coding, assistant, { "assistant.coding.provider": "openai-compatible" }, []),
    ).toBeNull();
  });

  test("web search defaults to OpenRouter, and takes the offer's engine while none is named", () => {
    const search = roleById("search");
    expect(control("assistant.search.provider")).toEqual({ type: "provider", role: search });
    expect(control("assistant.search.model")).toEqual({ type: "model", role: search });
    expect(effectiveProvider(search, rows({ "assistant.provider": "anthropic" }), {})).toBe(
      "openrouter",
    );
    expect(effectiveModel(search, rows({}), {}, [])).toBe("exa");
    const chosen = rows({ "assistant.search.provider": "openrouter" });
    expect(effectiveModel(search, chosen, {}, [])).toBe(defaultModel(search, "openrouter"));
    expect(defaultModel(search, "openrouter")).toBe("exa");
  });

  test("a role's model: its own as the drafts stand, else its provider's default", () => {
    const assistant = roleById("assistant");
    expect(effectiveModel(assistant, rows({ "assistant.provider": "openrouter" }), {}, [])).toBe(
      defaultModel(assistant, "openrouter"),
    );
    expect(
      effectiveModel(assistant, rows({ "assistant.provider": "openai-compatible" }), {}, []),
    ).toBeNull();
    const chosen = rows({ "assistant.provider": "openrouter", "assistant.model": "x-ai/grok-5" });
    expect(effectiveModel(assistant, chosen, {}, [])).toBe("x-ai/grok-5");
    expect(effectiveModel(assistant, chosen, { "assistant.model": "" }, [])).toBe(
      defaultModel(assistant, "openrouter"),
    );
    expect(effectiveModel(roleById("mind"), rows({}), {}, [])).toBe(
      defaultModel(roleById("mind"), "openrouter"),
    );
  });
});

describe("a provider's models and voices go with it", () => {
  const rows = (values: Record<string, string>) =>
    SETTINGS.map((setting) => row(setting, { value: values[setting.path] ?? null }));

  test("a new chat provider clears her chat model, and memory's while memory follows it", () => {
    const hers = rows({ "mind.model": "x-ai/grok-5", "memory.model": "x-ai/grok-5-mini" });
    const drafts = { "mind.provider": "anthropic" };
    expect(orphanedByProvider(hers, drafts, drafts, [])).toEqual(["mind.model", "memory.model"]);
    const own = rows({
      "mind.model": "x-ai/grok-5",
      "memory.provider": "openrouter",
      "memory.model": "x-ai/grok-5-mini",
    });
    expect(orphanedByProvider(own, drafts, drafts, [])).toEqual(["mind.model"]);
    expect(orphanedByProvider(hers, drafts, { ...drafts, "mind.model": "claude-x" }, [])).toEqual([
      "memory.model",
    ]);
    expect(orphanedByProvider(hers, { "mind.provider": "openrouter" }, {}, [])).toEqual([]);
  });

  test("a new assistant provider clears a kind's model while the kind follows it", () => {
    const kinds = rows({
      "assistant.provider": "openrouter",
      "assistant.model": "anthropic/claude-sonnet-5.5",
      "assistant.coding.model": "openai/gpt-6",
      "assistant.research.provider": "openrouter",
      "assistant.research.model": "x-ai/grok-5",
    });
    const drafts = { "assistant.provider": "anthropic" };
    // research names its own account, which the change leaves where it was.
    expect(orphanedByProvider(kinds, drafts, drafts, [])).toEqual([
      "assistant.model",
      "assistant.coding.model",
    ]);
  });

  test("another account of the same provider keeps its models; one of another provider doesn't", () => {
    const accounts = [
      { id: "openrouter-2", provider: "openrouter" },
      { id: "deepseek-work", provider: "deepseek" },
    ];
    const hers = rows({ "mind.model": "x-ai/grok-5" });
    const second = { "mind.provider": "openrouter-2" };
    expect(orphanedByProvider(hers, second, second, accounts)).toEqual([]);
    const work = { "mind.provider": "deepseek-work" };
    expect(orphanedByProvider(hers, work, work, accounts)).toEqual(["mind.model"]);
    const memory = roleById("memory");
    expect(fallbackModel(memory, rows({ "mind.provider": "openrouter-2" }), {}, accounts)).toBe(
      defaultModel(memory, "openrouter"),
    );
    expect(fallbackModel(memory, rows({ "mind.provider": "deepseek-work" }), {}, accounts)).toBe(
      defaultModel(memory, "deepseek"),
    );
  });
});

describe("layout", () => {
  test("every row the form shows has a group of its own, so none lands in Other", () => {
    const rows = SETTINGS.map((setting) => row(setting));
    const shown = [...visibleRows(rows, "app"), ...visibleRows(rows, "persona")];
    expect(shown.filter((r) => groupOf(r.path, r.scope) === "other").map((r) => r.path)).toEqual(
      [],
    );
    expect(GROUPS.at(-1)).toBe("other");
  });

  test("REINDEX_PATHS name real rows", () => {
    const paths = new Set(SETTINGS.map((setting) => setting.path));
    expect(REINDEX_PATHS.filter((path) => !paths.has(path))).toEqual([]);
  });

  test("the form leaves out production-only rows, the persona row and the other scope", () => {
    const rows = SETTINGS.map((setting) =>
      row(setting, { productionOnly: setting.path.startsWith("mcp.") }),
    );
    const app = visibleRows(rows, "app").map((r) => r.path);
    expect(app).not.toContain("persona");
    expect(app.some((path) => path.startsWith("mcp."))).toBe(false);
    expect(app).toContain("local.viewerName");
    expect(app.every((path) => field(path).scope === "app")).toBe(true);
  });
});

describe("changes", () => {
  const rows = [
    row(field("embeddings.dim"), { value: 3072, source: "app" }),
    row(field("memory.dir")),
    row(field("embeddings.model"), { envOverride: true }),
    row(field("sources.ytDlp"), { readOnly: true }),
    row(field("knowledge.facts.files"), { scope: "persona", value: "*.txt" }),
  ];

  test("sends only what was edited and differs, with null for a cleared value", () => {
    expect(
      changes(rows, {
        "embeddings.dim": "3072",
        "memory.dir": "~/mem0-vectors",
        "knowledge.facts.files": "",
      }),
    ).toEqual({
      values: { "memory.dir": "~/mem0-vectors", "knowledge.facts.files": null },
      errors: {},
    });
  });

  test("skips rows the environment or the API owns, and reports drafts that don't parse", () => {
    expect(
      changes(rows, {
        "embeddings.model": "x",
        "sources.ytDlp": "/bin/sh",
        "embeddings.dim": "dim",
      }),
    ).toEqual({ values: {}, errors: { "embeddings.dim": "settings.form.invalid.integer" } });
  });
});

describe("where a field's value comes from", () => {
  const voice = (extra: Partial<SettingRow>) => row(field("voice.voiceId"), extra);
  const host = (extra: Partial<SettingRow>) => row(field("memory.dir"), extra);

  test("a persona row inherits the environment's value while her draft is empty", () => {
    expect(originOf(voice({ envValue: "env-voice" }), "")).toBe("inherited");
    expect(originOf(voice({ envValue: "env-voice" }), " \u3000")).toBe("inherited");
  });

  test("her own value overrides the environment's, as soon as she types one", () => {
    const set = voice({ envValue: "env-voice", value: "mine", source: "persona" });
    expect(originOf(set, "mine")).toBe("overrides");
    // Cleared but not saved: the environment's value is what she would get.
    expect(originOf(set, "")).toBe("inherited");
    expect(originOf(voice({ envValue: "env-voice" }), "typed")).toBe("overrides");
  });

  test("without an environment value a row says nothing of it", () => {
    expect(originOf(voice({}), "")).toBe("own");
    expect(originOf(voice({ value: "mine", source: "persona" }), "mine")).toBe("own");
    expect(originOf(host({}), "")).toBe("own");
  });

  test("only an app row the environment overrides, or a read-only one, is locked", () => {
    expect(originOf(host({ envValue: "10.0.0.2", envOverride: true }), "")).toBe("locked");
    expect(originOf(host({ envValue: "10.0.0.2", envOverride: true }), "x")).toBe("locked");
    expect(originOf(row(field("sources.ytDlp"), { readOnly: true }), "")).toBe("readOnly");
    // A persona row is never overridden, whatever the environment holds.
    expect(originOf(voice({ envValue: "env-voice", envOverride: false }), "")).toBe("inherited");
  });

  test("the environment's value as each control shows it", () => {
    expect(envDraft(voice({ envValue: "env-voice" }), control("voice.voiceId"))).toBe("env-voice");
    expect(envDraft(voice({}), control("voice.voiceId"))).toBeNull();
    const rerank = control("knowledge.rerank.enabled");
    expect(envDraft({ envValue: "true" }, rerank)).toBe("on");
    expect(envDraft({ envValue: "0" }, rerank)).toBe("off");
    expect(envDraft({ envValue: "*.txt,notes.txt" }, control("knowledge.facts.files"))).toBe(
      "*.txt, notes.txt",
    );
    expect(envDraft({ envValue: "a.png,b.png" }, control("selfie.references"))).toBe(
      "a.png\nb.png",
    );
  });
});

describe("a settings card's rows", () => {
  const rows = SETTINGS.map((setting) =>
    row(setting, { productionOnly: setting.path.startsWith("mcp.") }),
  );
  const paths = (sections: ReturnType<typeof cardSections>) =>
    sections.map((section) => [
      section.group,
      section.lines.map((line) => line.map((r) => r.path)),
    ]);

  test("named rows come in the given order, an array of paths as one line", () => {
    const card = cardSections(rows, "app", [
      ["embeddings.provider", "embeddings.model"],
      "memory.enabled",
      "memory.historyDb",
    ]);
    expect(paths(card)).toEqual([
      [
        null,
        [["embeddings.provider", "embeddings.model"], ["memory.enabled"], ["memory.historyDb"]],
      ],
    ]);
  });

  test("rows of the other scope, hidden or production-only rows, and unknown paths drop out", () => {
    const card = cardSections(rows, "persona", [
      "voice.model",
      "memory.dir",
      ["nope", "mind.model"],
      "mcp.allowedHosts",
    ]);
    expect(paths(card)).toEqual([[null, [["voice.model"], ["mind.model"]]]]);
    expect(cardSections(rows, "app", ["persona", "mcp.allowedHosts"])).toEqual([]);
  });

  test("without paths, every shown row of the scope but the excluded ones, by group", () => {
    const shown = visibleRows(rows, "persona").map((r) => r.path);
    const exclude = shown.filter((path) => !path.startsWith("memory.") && path !== "prompt");
    const card = cardSections(rows, "persona", undefined, exclude);
    expect(paths(card)).toEqual([
      ["persona", [["prompt"]]],
      [
        "memory",
        visibleRows(rows, "persona")
          .filter((r) => r.path.startsWith("memory."))
          .map((r) => [r.path]),
      ],
    ]);
  });

  test("one group needs no legend, and exclude applies to named rows too", () => {
    const card = cardSections(rows, "persona", undefined, [
      ...visibleRows(rows, "persona")
        .map((r) => r.path)
        .filter((path) => !path.startsWith("selfie.")),
    ]);
    expect(card).toHaveLength(1);
    expect(card[0]?.group).toBeNull();
    expect(
      paths(cardSections(rows, "persona", ["voice.model", "mind.model"], ["mind.model"])),
    ).toEqual([[null, [["voice.model"]]]]);
  });
});
