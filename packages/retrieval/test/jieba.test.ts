// Expected jieba cuts were printed by Python jieba 0.42.1.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { JiebaTokenizer, tokenizeZh, tokenizeZhQuery, warmTokenizer } from "../src/index.ts";
import { lnExact } from "../src/jieba.ts";
import { materializeRow } from "../src/tables.ts";
import { chunkFtsText, FTS_COLUMNS, factFtsText } from "./fts_text.ts";
import { realTable } from "./helpers.ts";

// [input, " ".join(cut_for_search), tokenizeZh, tokenizeZhQuery]
const CASES: [string, string, string, string][] = [
  ["", "", "", ""],
  [" ", " ", "", ""],
  ["　你好　", "　 你好 　", "你好", "你好"],
  ["嗯吗", "嗯 吗", "嗯 吗", "嗯 吗"],
  ["OK吗？", "OK 吗 ？", "OK 吗 ？", "OK ？"],
  ["你最喜欢的歌是哪首", "你 最 喜欢 的 歌 是 哪首", "你 最 喜欢 的 歌 是 哪首", "最 喜欢 歌 哪首"],
  ["坚果 体重", "坚果   体重", "坚果 体重", "坚果 体重"],
  ["a\x1fb", "a \x1f b", "a b", "a b"],
  ["﻿你好", "﻿ 你好", "﻿ 你好", "﻿ 你好"],
  ["K-pop是什么", "K - pop 是 什么", "K - pop 是 什么", "K - pop"],
  ["D.Va好玩吗", "D . Va 好玩 吗", "D . Va 好玩 吗", "D . Va 好玩"],
  ["坚果5.5kg吗", "坚果 5.5 kg 吗", "坚果 5.5 kg 吗", "坚果 5.5 kg"],
  ["163.com", "163 . com", "163 . com", "163 . com"],
  ["哈哈哈哈哈", "哈哈 哈哈 哈哈哈 哈哈", "哈哈 哈哈 哈哈哈 哈哈", "哈哈 哈哈 哈哈哈 哈哈"],
  ["啊啊啊啊啊啊", "啊啊啊 啊啊啊", "啊啊啊 啊啊啊", "啊啊啊 啊啊啊"],
  ["２６年", "２ ６ 年", "２ ６ 年", "２ ６"],
  ["😀你好", "😀 你好", "😀 你好", "😀 你好"],
  ["㵘㵘", "㵘 㵘", "㵘 㵘", "㵘 㵘"],
  ["卑卑卑卑卑卑卑", "卑卑卑 卑卑卑卑", "卑卑卑 卑卑卑卑", "卑卑卑 卑卑卑卑"],
  ["指桑桑桑桑桑", "指桑桑 桑桑桑", "指桑桑 桑桑桑", "指桑桑 桑桑桑"],
  ["10.49.00", "10.49 . 00", "10.49 . 00", "10.49 . 00"],
  ["05-15", "05 - 15", "05 - 15", "05 - 15"],
  ["AT&T", "AT&T", "AT&T", "AT&T"],
  ["C++", "C++", "C++", "C++"],
  ["c#", "c#", "c#", "c#"],
  ["100%", "100%", "100%", "100%"],
  ["3.14", "3.14", "3.14", "3.14"],
  ["U盘", "U盘", "U盘", "U盘"],
  ["iPhone15", "iPhone15", "iPhone15", "iPhone15"],
  ["x\r\ny", "x \r\n y", "x y", "x y"],
  ["\r\r\n", "\r \r\n", "", ""],
  ["a\tb\nc", "a \t b \n c", "a b c", "a b c"],
  [
    "他来到了网易杭研大厦",
    "他 来到 了 网易 杭研 大厦",
    "他 来到 了 网易 杭研 大厦",
    "来到 网易 杭研 大厦",
  ],
  [
    "小明硕士毕业于中国科学院计算所，后在日本京都大学深造",
    "小明 硕士 毕业 于 中国 科学 学院 科学院 中国科学院 计算 计算所 ， 后 在 日本 京都 大学 日本京都大学 深造",
    "小明 硕士 毕业 于 中国 科学 学院 科学院 中国科学院 计算 计算所 ， 后 在 日本 京都 大学 日本京都大学 深造",
    "小明 硕士 毕业 于 中国 科学 学院 科学院 中国科学院 计算 计算所 ， 后 日本 京都 大学 日本京都大学 深造",
  ],
  ["我们中出了一个叛徒", "我们 中出 了 一个 叛徒", "我们 中出 了 一个 叛徒", "中出 一个 叛徒"],
  ["abc_def", "abc _ def", "abc _ def", "abc _ def"],
  [
    "Bilibili的BV1RL411p72W",
    "Bilibili 的 BV1RL411p72W",
    "Bilibili 的 BV1RL411p72W",
    "Bilibili BV1RL411p72W",
  ],
  [
    "\u{20000}\u{20001}中文",
    "\u{20000} \u{20001} 中文",
    "\u{20000} \u{20001} 中文",
    "\u{20000} \u{20001} 中文",
  ],
  ["ａｂｃ１２３", "ａ ｂ ｃ １ ２ ３", "ａ ｂ ｃ １ ２ ３", "ａ ｂ ｃ １ ２ ３"],
];

// Some of the retrieval eval's queries, through tokenizeZhQuery.
const EVAL_QUERIES: [string, string][] = [
  ["你为什么戴眼镜", "眼镜 戴眼镜"],
  ["奶糖花是什么", "奶糖 花是"],
  ["你2026年5月9号说了什么", "2026 5 9 说"],
  ["永雏塔菲是谁", "永雏塔菲"],
  ["你怕什么", "怕"],
  ["你玩塞尔达打火神殿了吗", "玩 塞尔 塞尔达 打火 神殿"],
  ["26年3月24直播内容", "26 3 24 直播 内容"],
];

describe("jieba port", () => {
  test("warmTokenizer builds the dictionary, which another test may have built", () => {
    const initialize = vi.spyOn(JiebaTokenizer.default(), "initialize");
    warmTokenizer();
    expect(initialize).toHaveBeenCalledOnce();
    expect(JiebaTokenizer.default().initialized).toBe(true);
    initialize.mockRestore();
  });

  test.each(CASES)("%j", (input, raw, zh, query) => {
    const searched = input ? JiebaTokenizer.default().cutForSearch(input).join(" ") : "";
    expect(searched).toBe(raw);
    expect(tokenizeZh(input)).toBe(zh);
    expect(tokenizeZhQuery(input)).toBe(query);
  });

  test.each(EVAL_QUERIES)("eval query %j", (input, expected) => {
    expect(tokenizeZhQuery(input)).toBe(expected);
  });

  test("ln of a count is the C library's, correctly rounded, where V8's Math.log is an ulp off", () => {
    expect([lnExact(1), lnExact(2)]).toEqual([0, Math.LN2]);
    // macOS's log, which Python's math.log calls, on four of the dictionary's counts.
    expect([3, 14, 48, 74].map(lnExact)).toEqual([
      1.0986122886681098, 2.6390573296152584, 3.871201010907891, 4.30406509320417,
    ]);
    for (let n = 1; n <= 5000; n++) {
      const v8 = Math.log(n);
      expect(Math.abs(lnExact(n) - v8)).toBeLessThanOrEqual(v8 * Number.EPSILON);
    }
  });

  test("a run of one character ties as Python cuts it, as the index's tokens column holds it", () => {
    expect(tokenizeZh("呀呀呀呀呀这是个啥玩意")).toBe("呀呀 呀呀 呀 这 是 个 啥 玩意");
    expect(tokenizeZh("我咚咚咚的磕大头呀")).toBe("我 咚咚 咚 的 磕 大头 呀");
    expect(tokenizeZhQuery("我咚咚咚的磕大头呀")).toBe("咚咚 咚 磕 大头");
  });
});

const facts = await realTable("persona_facts");
const chunks = await realTable("stream_chunks");

// `node packages/retrieval/test/jieba-parity.ts` checks every row; this samples it.
describe("parity with the stored tokens column", () => {
  test.skipIf(facts === null)("every persona_facts row", () => {
    const rows = facts?.readAll({ columns: [...FTS_COLUMNS.persona_facts] }).rows ?? [];
    const mismatched = rows.filter((r) => tokenizeZh(factFtsText(r)) !== r.tokens);
    expect(rows.length).toBeGreaterThan(3000);
    expect(mismatched.map((r) => r.id)).toEqual([]);
  });

  test.skipIf(chunks === null)("stream_chunks rows whose id ends in 7", () => {
    const cols = [...FTS_COLUMNS.stream_chunks];
    const total = chunks?.collection.stats.docCount ?? 0;
    let sampled = 0;
    const mismatched: unknown[] = [];
    for (let start = 0; start < total; start += 1_000) {
      const end = Math.min(total, start + 1_000);
      const ids: string[] = [];
      for (let i = start; i < end; i++) ids.push(String(i));
      const fetched = chunks!.collection.fetchSync({
        ids,
        outputFields: cols,
        includeVector: false,
      });
      for (const id of ids) {
        const doc = fetched[id];
        if (!doc || !String(doc.fields.id ?? "").endsWith("7")) continue;
        sampled++;
        const row = materializeRow(cols, doc);
        if (tokenizeZh(chunkFtsText(row)) !== row.tokens) mismatched.push(row.id);
      }
    }
    expect(sampled).toBeGreaterThan(1000);
    expect(mismatched).toEqual([]);
  });
});

test("a packaged install reads jieba's data from the package EIDOLON_APP_ROOT names", () => {
  const root = mkdtempSync(join(tmpdir(), "eidolon-app-root-"));
  const jieba = join(root, "data", "jieba");
  try {
    process.env.EIDOLON_APP_ROOT = root;
    expect(() => new JiebaTokenizer().initialize()).toThrow(join(jieba, "dict.txt"));
    // One word gets past the dictionary to the HMM tables, without building the real dictionary.
    mkdirSync(jieba, { recursive: true });
    writeFileSync(join(jieba, "dict.txt"), "哪首 3 r\n");
    expect(() => new JiebaTokenizer().initialize()).toThrow(join(jieba, "hmm.json"));
  } finally {
    delete process.env.EIDOLON_APP_ROOT;
    rmSync(root, { recursive: true, force: true });
  }
});
