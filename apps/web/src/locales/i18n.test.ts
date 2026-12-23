import { i18n } from "@lingui/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { detectLang, dynamicActivate } from "./i18n";

describe("detectLang", () => {
  test("a stored choice wins over the browser's languages", () => {
    expect(detectLang("zh-Hans", ["en-US"])).toBe("zh-Hans");
    expect(detectLang("en", ["zh-CN"])).toBe("en");
    expect(detectLang("zh-CN", ["en-US"])).toBe("zh-Hans");
  });

  test("otherwise the first Chinese or English entry, any Chinese as simplified", () => {
    expect(detectLang(null, ["zh-CN", "en"])).toBe("zh-Hans");
    expect(detectLang(null, ["zh-TW"])).toBe("zh-Hans");
    expect(detectLang(null, ["ja-JP", "en-GB", "zh-CN"])).toBe("en");
    expect(detectLang(null, ["ja-JP", "ZH-hans"])).toBe("zh-Hans");
  });

  test("English when nothing matches, or the stored value isn't a language", () => {
    expect(detectLang(null, ["ja-JP"])).toBe("en");
    expect(detectLang("fr", [])).toBe("en");
  });
});

describe("dynamicActivate", () => {
  const missing = () => Promise.reject(new Error("chunk failed to load"));

  afterEach(() => {
    vi.unstubAllGlobals();
    // None active again, for the files after this one in its process.
    i18n.load("", {});
    i18n.activate("");
  });

  test("a catalog that can't load falls back to English's", async () => {
    const root = { lang: "" };
    vi.stubGlobal("document", { documentElement: root });
    const en = async () => ({ messages: { hello: "Hello" } });
    await dynamicActivate("zh-Hans", { en, "zh-Hans": missing });
    expect([i18n.locale, root.lang, i18n._("hello")]).toEqual(["en", "en", "Hello"]);
  });
});
