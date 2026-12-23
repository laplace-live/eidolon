import { CHAT_DISPLAYS, PERMISSION_LEVELS } from "@eidolon/chat";
import {
  assistantSettings,
  chatDisplay,
  chatFollowUps,
  chatReplyMode,
  chatTalkativeness,
  PY_SPACE_CLASS,
  pyParseFloat,
  pyParseInt,
  pyStrip,
  SETTINGS,
} from "@eidolon/config";
import { describe, expect, test } from "vitest";
import type { SettingRow } from "@/lib/api";
import { defaultModel, roleById } from "@/lib/providers";
import { settingRows } from "@/test/settings";
import {
  appendPath,
  cardSections,
  changes,
  controlFor,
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

const row = (path: string, extra: Partial<SettingRow> = {}): SettingRow => {
  const found = settingRows({ [path]: extra }).find((setting) => setting.path === path);
  if (!found) throw new Error(`no setting ${path}`);
  return found;
};
const control = (path: string) => controlFor(row(path));

/** What a draft saves, or the locale key of what is wrong with it. */
const saved = (draft: string, by: Parameters<typeof parseDraft>[1]) => {
  const parsed = parseDraft(draft, by);
  return parsed.ok ? parsed.value : parsed.error;
};
const invalid = (what: string) => `settings.form.invalid.${what}`;

/** How the bot's readers split a list or paths variable: on ",", Python-stripped, blanks dropped. */
const readerSplit = (variable: string): string[] =>
  variable
    .split(",")
    .map((item) => pyStrip(item))
    .filter((item) => item !== "");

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

  test("a role's rows take the catalog's, an API base shows its provider's, and a persona's paths her folder", () => {
    expect(control("voice.model")).toEqual({ type: "model", role: roleById("voice") });
    expect(control("voice.provider")).toEqual({ type: "provider", role: roleById("voice") });
    expect(control("providers.openai.baseUrl")).toEqual({
      type: "text",
      placeholder: "https://api.openai.com/v1",
    });
    expect(control("prompt")).toEqual({ type: "path", inPersona: true });
    expect(control("selfie.references")).toEqual({ type: "paths", inPersona: true });
    expect(control("memory.historyDb")).toEqual({ type: "path", inPersona: false });
  });

  test("a control stands at what the bot reads while nothing sets its row", () => {
    const fallback = (path: string) => {
      const shown = control(path);
      if (shown.type === "number") return shown.slider?.fallback;
      return shown.type === "select" || shown.type === "flag" ? shown.fallback : undefined;
    };
    const assistant = assistantSettings();
    const flag = (on: boolean) => (on ? "on" : "off");
    expect(fallback("chat.talkativeness")).toBe(chatTalkativeness());
    expect(fallback("chat.replyMode")).toBe(chatReplyMode());
    expect(fallback("chats.display")).toBe(chatDisplay());
    expect(fallback("chats.followUps")).toBe(flag(chatFollowUps()));
    expect(fallback("assistant.permissions")).toBe(assistant.permissions);
    expect(fallback("assistant.enabled")).toBe(flag(assistant.enabled));
    expect(fallback("assistant.bash")).toBe(flag(assistant.bash));
    // @eidolon/config can't import the chat format, so its own copies are held to it here.
    expect(CHAT_DISPLAYS).toContain(chatDisplay());
    expect(PERMISSION_LEVELS).toContain(assistant.permissions);
  });

  test("a slider stands at the draft's number, else the environment's, else its fallback, within its range", () => {
    const slider = { min: 0, max: 1, step: 0.05, fallback: 0.5 };
    expect(sliderValue(slider, "0.8", "0.2")).toBe(0.8);
    expect(sliderValue(slider, "", "0.2")).toBe(0.2);
    expect(sliderValue(slider, "  ", null)).toBe(0.5);
    expect(sliderValue(slider, "1.5", null)).toBe(1);
    expect(sliderValue(slider, "-1", null)).toBe(0);
    // A value that isn't a number counts as unset.
    expect(sliderValue(slider, "lots", "0.9")).toBe(0.9);
    expect(sliderValue(slider, "lots", "much")).toBe(0.5);
  });

  test("a select keeps a file's value that isn't one of its choices", () => {
    const cookies = { type: "select", options: ["none", "chrome", "firefox"] } as const;
    expect(optionsOf(cookies, "chrome:Profile 1")).toEqual([
      ...cookies.options,
      "chrome:Profile 1",
    ]);
    expect(optionsOf(cookies, "firefox")).toEqual([...cookies.options]);
    expect(optionsOf(cookies, "")).toEqual([...cookies.options]);
  });
});

describe("numbers parse as Python's int() and float() do", () => {
  const read = (type: "integer" | "number", text: string) => {
    const parsed = parseDraft(text, { type });
    return [text, parsed.ok ? parsed.value : null];
  };

  test("an integer is accepted exactly when int() would read it", () => {
    for (const text of "12| 7 |+5|-3|0|1_000|１２|1__0|_1|1_|1.0|1e3|0x10|12a|- 3".split("|")) {
      expect(read("integer", text)).toEqual([text, pyParseInt(text)]);
    }
  });

  test("a number is accepted exactly when float() would read it as a finite value", () => {
    const texts = "0.5|.5|5.|-1.25|1e-3|2E+2|1_0.5|７.５|1._5|.|e3|1e|0.5.1|abc".split("|");
    for (const text of texts) expect(read("number", text)).toEqual([text, pyParseFloat(text)]);
  });

  test("inf and nan are refused: JSON can't carry them, and null would remove the key", () => {
    for (const text of ["inf", "-Infinity", "nan"]) {
      expect(Number.isFinite(pyParseFloat(text))).toBe(false);
      expect(saved(text, { type: "number" })).toBe(invalid("number"));
    }
  });

  test("bounds, and integers past 2^53", () => {
    const port = { type: "integer", min: 1, max: 65535 } as const;
    expect(saved("65535", port)).toBe(65535);
    expect(saved("65536", port)).toBe(invalid("max"));
    expect(saved("0", port)).toBe(invalid("min"));
    expect(saved("2.5", port)).toBe(invalid("integer"));
    expect(saved("9007199254740993", { type: "integer" })).toBe(invalid("integer"));
    expect(saved("3072", control("embeddings.dim"))).toBe(3072);
    expect(saved("0", control("embeddings.dim"))).toBe(invalid("min"));
  });

  test("0 turns the assistant's spend pause and context limit off, while her rounds start at 1", () => {
    for (const path of ["assistant.spendPauseUsd", "assistant.contextTokens"]) {
      expect(saved("0", control(path))).toBe(0);
      expect(saved("-1", control(path))).toBe(invalid("min"));
    }
    expect(saved("10.5", control("assistant.spendPauseUsd"))).toBe(10.5);
    expect(saved("0", control("chat.maxRounds"))).toBe(invalid("min"));
  });
});

describe("lists and paths round-trip through the reader", () => {
  const list = { type: "list" } as const;
  const paths = { type: "paths", inPersona: true } as const;

  test("the whitespace stripped is Python's, as @eidolon/config strips it", () => {
    expect(SPACE_CLASS).toBe(PY_SPACE_CLASS);
  });

  test("a list's items come back from the joined variable unchanged", () => {
    for (const draft of ["a, b,,c ", "*设定集.txt, *事件集.txt", "\u3000x\u3000,\u00a0y", "solo"]) {
      const items = saved(draft, list) as string[];
      expect(readerSplit(items.join(","))).toEqual(items);
    }
    expect(saved(" , ,", list)).toBeNull();
  });

  test("a list or paths held as one comma string show as their items", () => {
    expect(draftOf("anime_audio,karaoke", list)).toBe("anime_audio, karaoke");
    expect(draftOf(["*.txt", "notes.txt"], list)).toBe("*.txt, notes.txt");
    expect(draftOf("a.png, b.png", paths)).toBe("a.png\nb.png");
  });

  test("paths are one per line, and a comma, which the reader would split on, is refused", () => {
    const draft = "references/outfits/day.png\n\n  night.png  ";
    expect(saved(draft, paths)).toEqual(["references/outfits/day.png", "night.png"]);
    expect(saved("a,b.png", paths)).toBe(invalid("comma"));
  });

  test("a persona's paths stay in her folder; URLs pass as the reader passes them", () => {
    const prompt = control("prompt");
    for (const bad of ["~/x.png", "/etc/passwd", "../../credentials.json", "a/../../b", "C:\\x"]) {
      expect(saved(bad, paths)).toBe(invalid("relative"));
      expect(saved(bad, prompt)).toBe(invalid("relative"));
    }
    expect(saved("https://example.com/a.png", paths)).toEqual(["https://example.com/a.png"]);
    expect(saved("prompt-v2.md", prompt)).toBe("prompt-v2.md");
    expect(saved("~/eidolon/history.db", control("memory.historyDb"))).toBe("~/eidolon/history.db");
  });

  test("staysInside", () => {
    for (const path of ["a/./b/../c", "a/.."]) expect(staysInside(path)).toBe(true);
    for (const path of ["..", "a\\..\\..\\b"]) expect(staysInside(path)).toBe(false);
  });
});

describe("the other controls", () => {
  test("a flag is default, on or off, as envFlag reads the words", () => {
    const flag = { type: "flag" } as const;
    for (const word of [true, "Yes", " on ", "1"]) expect(draftOf(word, flag)).toBe("on");
    for (const word of [false, "no", "OFF", "0"]) expect(draftOf(word, flag)).toBe("off");
    expect(draftOf("maybe", flag)).toBe("");
    expect(["on", "off", ""].map((draft) => saved(draft, flag))).toEqual([true, false, null]);
  });

  test("time zones and language hints", () => {
    expect(saved("Asia/Shanghai", { type: "timezone" })).toBe("Asia/Shanghai");
    expect(saved("Mars/Olympus", { type: "timezone" })).toBe(invalid("timezone"));
    expect(saved("zh", { type: "language" })).toBe("zh");
    expect(saved("none", { type: "language" })).toBe("none");
    expect(saved("zh-CN", { type: "language" })).toBe(invalid("language"));
  });

  test("text is stripped, and a blank draft of any kind removes the key", () => {
    expect(saved("  ~google/gemini-flash-latest ", { type: "text" })).toBe(
      "~google/gemini-flash-latest",
    );
    for (const type of ["text", "integer", "number", "timezone"] as const) {
      expect(saved(" \u3000", { type })).toBeNull();
    }
  });
});

describe("a task's folders", () => {
  const folders = control("assistant.folders");

  test("are full paths, one per line", () => {
    const draft = "~/Projects\n\n /Users/me/work \nC:\\work";
    expect(saved(draft, folders)).toEqual(["~/Projects", "/Users/me/work", "C:\\work"]);
    // The settings file resolves a relative one in the data home, where every task is refused;
    // expandUser reads `~` and `~/` alone, and `~\` only on Windows, so `~Projects` is one.
    for (const relative of ["Projects", "./work", "../x", "~Projects", "~me/work", "~\\Projects"]) {
      expect(saved(relative, folders)).toBe(invalid("fullPath"));
    }
  });

  test("are never the disk or home, which FolderPolicy refuses as a grant", () => {
    for (const whole of ["/", "~", "~/", "//", "~//", "C:\\", "d:/"]) {
      expect(saved(`~/ok\n${whole}`, folders)).toBe(invalid("home"));
    }
    expect(saved("~/a,b", folders)).toBe(invalid("comma"));
  });

  test("isFullPath", () => {
    for (const path of ["/a", "~", "~/a", "C:\\a", "c:/a"]) expect(isFullPath(path)).toBe(true);
    for (const path of ["a", "./a", "", "C:", "C:a", "~a", "~me/a"]) {
      expect(isFullPath(path)).toBe(false);
    }
  });

  test("one the dialog picks goes on a line of its own after the rest", () => {
    expect(appendPath("", "/Users/me/site")).toBe("/Users/me/site");
    expect(appendPath(" \n\n", "/Users/me/site")).toBe("/Users/me/site");
    // Blank lines and spaces at the end go, which the reader drops anyway.
    expect(appendPath("~/Projects  \n\n", "/Users/me/site")).toBe("~/Projects\n/Users/me/site");
    expect(appendPath("C:\\work\r\n", "C:\\Users\\me\\site")).toBe("C:\\work\nC:\\Users\\me\\site");
  });

  test("one the draft already lists, as the reader strips its lines, leaves it as it is", () => {
    const draft = "~/Projects\n  /Users/me/site \n";
    expect(appendPath(draft, "/Users/me/site")).toBe(draft);
    expect(appendPath(draft, "~/Projects")).toBe(draft);
    // Only the same text is the same folder: the page can't resolve ~ or a link.
    expect(appendPath("~/site", "/Users/me/site")).toBe("~/site\n/Users/me/site");
  });

  test("one the list can't hold as it is adds nothing", () => {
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
      expect([path, appendPath("~/Projects", path)]).toEqual([path, null]);
    }
    for (const path of ["/Users/me/ Projects", "/Users/me/奶绿 (2)"]) {
      expect(appendPath("~/Projects", path)).toBe(`~/Projects\n${path}`);
    }
  });
});

/** Every row, its file's values and the environment's by path. */
const rowsWith = (values: Record<string, string>, env: Record<string, string> = {}) =>
  settingRows(
    Object.fromEntries(
      [...Object.keys(values), ...Object.keys(env)].map((path) => [
        path,
        { value: values[path] ?? null, envValue: env[path] ?? null },
      ]),
    ),
  );

describe("providers and the models they fill", () => {
  const memory = roleById("memory");
  const assistant = roleById("assistant");

  test("a role's provider: the draft, her file, the environment, the one it follows, the default", () => {
    const provider = (rows: SettingRow[], drafts = {}, role = memory) =>
      effectiveProvider(role, rows, drafts);
    expect(provider(rowsWith({}))).toBe("openrouter");
    expect(provider(rowsWith({ "mind.provider": "deepseek" }))).toBe("deepseek");
    expect(provider(rowsWith({}, { "mind.provider": "anthropic" }))).toBe("anthropic");
    const own = rowsWith({ "mind.provider": "deepseek", "memory.provider": "OpenAI" });
    expect(provider(own)).toBe("openai");
    expect(provider(own, { "memory.provider": "" })).toBe("deepseek");
    expect(provider(rowsWith({}), {}, roleById("realtime"))).toBeNull();
    // Web search follows no other role.
    const elsewhere = rowsWith({ "assistant.provider": "anthropic" });
    expect(provider(elsewhere, {}, roleById("search"))).toBe("openrouter");
  });

  test("an app row's environment value wins over its file's, as the bot reads it", () => {
    const rows = settingRows({
      "embeddings.provider": { value: "google", envValue: "openai", envOverride: true },
    });
    expect(effectiveProvider(roleById("embeddings"), rows, {})).toBe("openai");
  });

  test("memory unset takes her chat model while both use one provider, as the bot does", () => {
    const chat = { "mind.model": "anthropic/claude-sonnet-5.5" };
    const fallback = (values: Record<string, string>, drafts = {}, role = memory) =>
      fallbackModel(role, rowsWith(values), drafts, []);
    expect(fallback(chat)).toBe("anthropic/claude-sonnet-5.5");
    expect(fallback(chat, { "mind.model": "x-ai/grok-5" })).toBe("x-ai/grok-5");
    expect(fallback({ ...chat, "memory.provider": "openai" })).toBe(defaultModel(memory, "openai"));
    expect(fallback({}, {}, roleById("realtime"))).toBeNull();
    const compatible = { "mind.provider": "openai-compatible" };
    expect(fallback(compatible, {}, roleById("mind"))).toBeNull();
  });

  test("a role's model: its own as the drafts stand, else its provider's default", () => {
    const rows = rowsWith({ "assistant.model": "x-ai/grok-5" });
    const standard = defaultModel(assistant, "openrouter");
    expect(effectiveModel(assistant, rowsWith({}), {}, [])).toBe(standard);
    expect(effectiveModel(assistant, rows, {}, [])).toBe("x-ai/grok-5");
    expect(effectiveModel(assistant, rows, { "assistant.model": "" }, [])).toBe(standard);
  });

  test("a task kind's model follows the assistant's while they share a provider", () => {
    const coding = roleById("assistant-coding");
    const rows = rowsWith({ "assistant.model": "anthropic/claude-sonnet-5.5" });
    const model = (drafts: Record<string, string>) => effectiveModel(coding, rows, drafts, []);
    expect(model({})).toBe("anthropic/claude-sonnet-5.5");
    // A model alone runs on the assistant's account.
    expect(model({ "assistant.coding.model": "openai/gpt-6" })).toBe("openai/gpt-6");
    // On another provider's account with no model named, it uses that provider's default model.
    const elsewhere = { "assistant.coding.provider": "anthropic" };
    expect(effectiveProvider(coding, rows, elsewhere)).toBe("anthropic");
    expect(model(elsewhere)).toBe(defaultModel(coding, "anthropic"));
    expect(model({ "assistant.coding.provider": "openai-compatible" })).toBeNull();
  });
});

describe("a provider's models and voices go with it", () => {
  const orphaned = (
    values: Record<string, string>,
    drafts: Record<string, string>,
    saving = drafts,
    accounts: Parameters<typeof orphanedByProvider>[3] = [],
  ) => orphanedByProvider(rowsWith(values), drafts, saving, accounts);

  test("a new chat provider clears her chat model, and memory's while memory follows it", () => {
    const hers = { "mind.model": "x-ai/grok-5", "memory.model": "x-ai/grok-5-mini" };
    const drafts = { "mind.provider": "anthropic" };
    expect(orphaned(hers, drafts)).toEqual(["mind.model", "memory.model"]);
    expect(orphaned({ ...hers, "memory.provider": "openrouter" }, drafts)).toEqual(["mind.model"]);
    expect(orphaned(hers, drafts, { ...drafts, "mind.model": "claude-x" })).toEqual([
      "memory.model",
    ]);
    expect(orphaned(hers, { "mind.provider": "openrouter" })).toEqual([]);
  });

  test("a new voice provider clears her model and voice", () => {
    const hers = { "voice.model": "s2-pro", "voice.voiceId": "abc" };
    expect(orphaned(hers, { "voice.provider": "elevenlabs" })).toEqual([
      "voice.model",
      "voice.voiceId",
    ]);
  });

  test("another account of the same provider keeps its models; one of another provider doesn't", () => {
    const accounts = [
      { id: "openrouter-2", provider: "openrouter" },
      { id: "deepseek-work", provider: "deepseek" },
    ];
    const memory = roleById("memory");
    for (const { id, provider } of accounts) {
      const drafts = { "mind.provider": id };
      const kept = provider === "openrouter";
      expect(orphaned({ "mind.model": "x-ai/grok-5" }, drafts, drafts, accounts)).toEqual(
        kept ? [] : ["mind.model"],
      );
      expect(fallbackModel(memory, rowsWith(drafts), {}, accounts)).toBe(
        defaultModel(memory, provider),
      );
    }
  });
});

describe("layout", () => {
  test("every row the form shows has a group of its own, so none lands in Other", () => {
    const rows = settingRows();
    const shown = [...visibleRows(rows, "app"), ...visibleRows(rows, "persona")];
    expect(shown.filter((r) => groupOf(r.path, r.scope) === "other").map((r) => r.path)).toEqual(
      [],
    );
    expect(GROUPS.at(-1)).toBe("other");
  });

  test("REINDEX_PATHS name real rows", () => {
    const paths = SETTINGS.map((setting) => setting.path);
    expect(paths).toEqual(expect.arrayContaining([...REINDEX_PATHS]));
  });

  test("the form leaves out production-only rows, the persona row and the other scope", () => {
    const shown = visibleRows(
      [
        row("persona"),
        row("local.viewerName"),
        row("mcp.allowedHosts", { productionOnly: true }),
        row("voice.model"),
      ],
      "app",
    );
    expect(shown.map((r) => r.path)).toEqual(["local.viewerName"]);
  });
});

test("a save sends only what was edited and differs, null for a cleared value, and says what doesn't parse", () => {
  const rows = [
    row("embeddings.dim", { value: 3072, source: "app" }),
    row("memory.dir"),
    row("embeddings.model", { envOverride: true }),
    row("sources.ytDlp", { readOnly: true }),
    row("knowledge.facts.files", { value: "*.txt" }),
  ];
  expect(
    changes(rows, {
      "embeddings.dim": "3072",
      "memory.dir": "~/mem0-vectors",
      "knowledge.facts.files": "",
      // The environment owns the first, the API the second.
      "embeddings.model": "x",
      "sources.ytDlp": "/bin/sh",
    }),
  ).toEqual({
    values: { "memory.dir": "~/mem0-vectors", "knowledge.facts.files": null },
    errors: {},
  });
  expect(changes(rows, { "embeddings.dim": "dim" })).toEqual({
    values: {},
    errors: { "embeddings.dim": invalid("integer") },
  });
});

describe("where a field's value comes from", () => {
  test("a persona row inherits the environment's value until she types one of her own", () => {
    const voice = row("voice.voiceId", { envValue: "env-voice" });
    expect(originOf(voice, "")).toBe("inherited");
    expect(originOf(voice, " \u3000")).toBe("inherited");
    expect(originOf(voice, "typed")).toBe("overrides");
    expect(originOf(row("voice.voiceId"), "mine")).toBe("own");
  });

  test("only an app row the environment overrides, or a read-only one, is locked", () => {
    const host = row("memory.dir", { envValue: "10.0.0.2", envOverride: true });
    expect([originOf(host, ""), originOf(host, "x")]).toEqual(["locked", "locked"]);
    expect(originOf(row("memory.dir"), "")).toBe("own");
    expect(originOf(row("sources.ytDlp", { readOnly: true }), "")).toBe("readOnly");
  });

  test("the environment's value as each control shows it", () => {
    expect(envDraft({ envValue: null }, { type: "text" })).toBeNull();
    expect(envDraft({ envValue: "true" }, { type: "flag" })).toBe("on");
    expect(envDraft({ envValue: "*.txt,notes.txt" }, { type: "list" })).toBe("*.txt, notes.txt");
  });
});

describe("a settings card's rows", () => {
  const rows = settingRows({ "mcp.allowedHosts": { productionOnly: true } });
  const lines = (...card: Parameters<typeof cardSections>) =>
    cardSections(...card).map((section) => [
      section.group,
      section.lines.map((line) => line.map((r) => r.path)),
    ]);
  const hers = visibleRows(rows, "persona").map((r) => r.path);
  const allBut = (...heads: string[]) =>
    hers.filter((path) => !heads.includes(path.split(".")[0] ?? ""));

  test("named rows come in the given order, an array of paths as one line", () => {
    const named = [["embeddings.provider", "embeddings.model"], "memory.enabled"];
    expect(lines(rows, "app", named)).toEqual([
      [null, [["embeddings.provider", "embeddings.model"], ["memory.enabled"]]],
    ]);
  });

  test("rows of the other scope, hidden, production-only or excluded ones, and unknown paths drop out", () => {
    const named = ["voice.model", "memory.dir", ["nope", "mind.model"], "hearing.model"];
    expect(lines(rows, "persona", named, ["hearing.model"])).toEqual([
      [null, [["voice.model"], ["mind.model"]]],
    ]);
    expect(lines(rows, "app", ["persona", "mcp.allowedHosts"])).toEqual([]);
  });

  test("without paths, every shown row of the scope but the excluded ones, by group", () => {
    const memory = hers.filter((path) => path.startsWith("memory.")).map((path) => [path]);
    expect(lines(rows, "persona", undefined, allBut("memory", "prompt"))).toEqual([
      ["persona", [["prompt"]]],
      ["memory", memory],
    ]);
    // One group needs no legend.
    expect(lines(rows, "persona", undefined, allBut("memory"))).toEqual([[null, memory]]);
  });
});
