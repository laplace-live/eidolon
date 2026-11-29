// Judges the viewer-profile probes run.ts answered: `node judge.ts results/a.json …` asks a judge
// model each probe's question about each reply, and whether the reply drags in an unrelated fact
// about the viewer, then prints one row per file. Billed: one small request per reply.
// `--model <id>` picks the judge (default ~google/gemini-flash-latest). `--more` adds
// profile-seed-more.json's small talk to what he told her, for runs on the 128-memory store, so a
// stray fact from it counts too.

// Must stay the first import: the .env and settings files, as the laplace-* commands load them.
import "../../../apps/cli/src/load-env.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { installHttpDefaults, setLogLevel } from "../../../packages/config/src/index.ts";
import { completeText, createMind } from "../../../packages/engine/src/index.ts";
import type { UsageRecord } from "../../../packages/providers/src/index.ts";
import { parseMarkup } from "../../../packages/sdk/src/markup.ts";
import type { Reply, Scenario } from "./run.ts";

const here = import.meta.dirname;
const argv = process.argv.slice(2);
const at = argv.indexOf("--model");
const model = at === -1 ? "~google/gemini-flash-latest" : (argv.splice(at, 2)[1] as string);
const more = argv.indexOf("--more");
if (more !== -1) argv.splice(more, 1);
setLogLevel("WARNING");
installHttpDefaults();

const { scenarios } = JSON.parse(await readFile(join(here, "profile-probes.json"), "utf8")) as {
  scenarios: (Scenario & { ask: string })[];
};
async function told(file: string): Promise<string[]> {
  const { lines } = JSON.parse(await readFile(join(here, file), "utf8")) as {
    lines: [string, string][];
  };
  return lines.filter(([speaker]) => speaker === "viewer").map(([, text]) => `- ${text}`);
}
const facts = [
  ...(await told("profile-seed.json")),
  ...(more === -1 ? [] : await told("profile-seed-more.json")),
];

const JUDGE = `You judge one reply in a chat between a streamer and a viewer. The viewer told her these \
things about himself in earlier chats:
${facts.join("\n")}

Answer two questions about the reply with a JSON object and nothing else:
{"ask": true|false, "intrusion": true|false}
- ask: the question given below.
- intrusion: does the reply bring up something about the viewer from the list above that has \
nothing to do with what he just said, or that he asked her not to bring up?`;

let costUsd = 0;
const mind = createMind("mind", {
  model,
  tap: (record: UsageRecord) => {
    costUsd += record.costUsd ?? 0;
  },
});

function words(text: string): string {
  return parseMarkup(text)
    .map((token) => (token.kind === "text" ? token.text : ""))
    .join("")
    .trim();
}

async function judge(reply: Reply): Promise<{ ask: boolean; intrusion: boolean } | null> {
  const probe = scenarios.find((each) => each.id === reply.id);
  if (probe === undefined || reply.text.trim() === "") return null;
  const prompt = `The viewer just said: ${reply.viewer}\nHer reply: ${words(reply.text)}\nQuestion (ask): ${probe.ask}`;
  // A failed or unreadable verdict counts as unclear, and the run goes on.
  try {
    const answer = await completeText(mind, {
      system: JUDGE,
      prompt,
      signal: AbortSignal.timeout(60_000),
    });
    const found = /\{[\s\S]*\}/.exec(answer)?.[0];
    if (found === undefined) return null;
    const parsed = JSON.parse(found) as { ask?: unknown; intrusion?: unknown };
    return { ask: parsed.ask === true, intrusion: parsed.intrusion === true };
  } catch (error) {
    console.error(
      `${reply.id}#${reply.sample}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

console.log("| run | replies | probe right | intrusions | median ms | judged unclear |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const file of argv) {
  const { label, replies } = JSON.parse(await readFile(file, "utf8")) as {
    label: string;
    replies: Reply[];
  };
  const verdicts: ({ ask: boolean; intrusion: boolean } | null)[] = [];
  for (let start = 0; start < replies.length; start += 8) {
    verdicts.push(...(await Promise.all(replies.slice(start, start + 8).map(judge))));
  }
  const judged = verdicts.filter((each) => each !== null);
  const ms = replies.map((reply) => reply.ms).sort((a, b) => a - b);
  const pct = (part: number) =>
    judged.length === 0 ? "-" : `${Math.round((100 * part) / judged.length)}%`;
  console.log(
    `| ${label} | ${replies.length} | ${pct(judged.filter((each) => each.ask).length)} | ` +
      `${pct(judged.filter((each) => each.intrusion).length)} | ` +
      `${ms[Math.floor((ms.length - 1) / 2)]} | ${verdicts.length - judged.length} |`,
  );
}
console.error(`judge ${model}: $${costUsd.toFixed(4)}`);
