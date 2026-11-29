// Scores the replies run.ts wrote, free: `node score.ts [--only kind,…|--except kind,…]
// results/a.json …` prints one row per file. Words are read with her delivery markup taken out, as
// a viewer reads them.

import { readFile } from "node:fs/promises";
import { parseMarkup } from "../../../packages/sdk/src/markup.ts";
import type { Reply } from "./run.ts";

interface Results {
  readonly label: string;
  readonly models: readonly string[];
  readonly flat: boolean;
  readonly costUsd: number;
  readonly replies: readonly Reply[];
}

/** prompt.md's own direction examples: a reply opening with one copied it. */
const EXAMPLE_DIRECTIONS = new Set([
  "懒洋洋的，带点笑意",
  "压低声音，像在说悄悄话",
  "嘴硬，装作嫌弃",
  "温柔地安慰",
  "突然来劲，语速变快",
  "温暖，带着怀念",
  "有点失落，慢慢地说",
]);
/** Words that put a line said hours or days ago a moment back: 刚说了, 这么快就结束了. */
const JUST_NOW = /刚(才|刚|还|说|问|聊|不是)|一转眼|才一会|没一会|这么快|挺快/;
/** Words that notice the time that went by: 这澡洗了三天, 虽然迟了几天, 上个月你说的. */
const TIME_WENT_BY =
  /昨天|昨晚|前天|这么久|好久|几天|[一两三四五六七八九十]天|一周|两周|上个?月|上周|迟了|晚了|够久|一晚上/;

function words(text: string): string {
  return parseMarkup(text)
    .map((token) => (token.kind === "text" ? token.text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.floor((sorted.length - 1) / 2)] as number);
}

const share = (part: number, whole: number): string =>
  whole === 0 ? "-" : `${Math.round((100 * part) / whole)}%`;

const argv = process.argv.slice(2);
const kinds = (flag: string): string[] | null => {
  const at = argv.indexOf(flag);
  return at === -1 ? null : (argv.splice(at, 2)[1]?.split(",") ?? []);
};
const only = kinds("--only");
const except = kinds("--except");
const counted = (reply: Reply): boolean =>
  (only === null || only.includes(reply.kind)) && !(except ?? []).includes(reply.kind);

const rows: string[][] = [];
for (const file of argv) {
  const results = JSON.parse(await readFile(file, "utf8")) as Results;
  const kept = results.replies.filter(counted);
  const replies = kept.filter((reply) => reply.text.trim() !== "");
  const failed = kept.length - replies.length;
  const said = replies.map((reply) => ({ reply, words: words(reply.text) }));
  const count = (test: (each: (typeof said)[number]) => boolean): number =>
    said.filter(test).length;
  const short = said.filter(({ reply }) => [...reply.viewer].length <= 6);
  const gaps = said.filter(({ reply }) => reply.kind === "gap");
  const directions = said.map(({ reply }) => /^\s*\[([^\]]+)\]/.exec(reply.text)?.[1] ?? null);
  const model = results.models.find((each) => each.startsWith("mind"))?.split(": ")[1] ?? "?";
  rows.push([
    results.label,
    model,
    String(said.length) + (failed > 0 ? ` (+${failed} empty)` : ""),
    String(median(said.map(({ words }) => [...words].length))),
    String(median(short.map(({ words }) => [...words].length))),
    share(
      count(({ words }) => /嗯[。.!！…~～]*$/.test(words)),
      said.length,
    ),
    share(
      count(({ reply }) => /嘿嘿/.test(reply.text)),
      said.length,
    ),
    share(
      count(({ reply }) => /哈哈/.test(reply.text)),
      said.length,
    ),
    share(
      count(({ words }) => /^(哎|不是)/.test(words)),
      said.length,
    ),
    share(
      directions.filter((each) => each !== null && EXAMPLE_DIRECTIONS.has(each)).length,
      said.length,
    ),
    share(
      count(({ words }) => /好的|没问题|明白了|请稍等/.test(words)),
      said.length,
    ),
    gaps.length === 0
      ? "-"
      : `${share(gaps.filter(({ words }) => JUST_NOW.test(words)).length, gaps.length)} / ${share(gaps.filter(({ words }) => TIME_WENT_BY.test(words)).length, gaps.length)}`,
    `$${results.costUsd.toFixed(3)}`,
  ]);
}

const header = [
  "run",
  "mind",
  "replies",
  "median len",
  "len, viewer ≤6",
  "ends 嗯",
  "嘿嘿",
  "哈哈",
  "opens 哎/不是",
  "example cue",
  "assistant tone",
  "gap: just-now / time-aware",
  "cost",
];
console.log(`| ${header.join(" | ")} |`);
console.log(`| ${header.map(() => "---").join(" | ")} |`);
for (const row of rows) console.log(`| ${row.join(" | ")} |`);
