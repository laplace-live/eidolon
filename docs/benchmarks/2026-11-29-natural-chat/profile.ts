// The viewer-profile experiment's setup, on a scratch data home's Mem0 (the local viewer, mid 0):
// `seed` stores profile-seed.json's chat as her turns store one (one extraction, billed), and
// `build --out <file>` writes his profile from every memory she holds of him, for run.ts's
// --profile (one request on her chat model, billed).

// Must stay the first import: the .env and settings files, as the laplace-* commands load them.
import "../../../apps/cli/src/load-env.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { dataHome, installHttpDefaults, setLogLevel } from "../../../packages/config/src/index.ts";
import type { ConversationContext } from "../../../packages/core/src/index.ts";
import { completeText, createMind } from "../../../packages/engine/src/index.ts";
import { createMemoryProvider } from "../../../packages/memory/src/index.ts";

/** What the profile asks of her chat model: an always-on summary, not a list to recite. */
export const PROFILE_SYSTEM = `你在帮一位主播整理她对一位常来聊天的观众的了解。下面是她记得的关于这位观众的记忆条目，新的在前。
写一份「关于ta」的小档案，最多 300 字，分这几块，每块几条短句：
- 称呼与身份：怎么称呼ta、在哪、做什么
- 喜好与忌讳：喜欢什么，不吃/不喝/过敏/讨厌什么
- 跟ta聊天：ta喜欢被怎样对待，不想被提起的事
- 最近：ta最近在忙的事、接下来的安排
只写记忆里有依据的事，拿不准的不写，没有内容的块省略。只输出档案本身。`;

const here = import.meta.dirname;
const [command, ...rest] = process.argv.slice(2);
const outAt = rest.indexOf("--out");
const out = outAt === -1 ? undefined : rest[outAt + 1];
if (!process.env.EIDOLON_HOME || dataHome() !== process.env.EIDOLON_HOME) {
  throw new Error("EIDOLON_HOME must name a scratch data home: this reads and writes its Mem0");
}
setLogLevel("WARNING");
installHttpDefaults();
process.env.MEM0_ENABLED = "1";
const memory = await createMemoryProvider({ userId: "0" });

/** Stores `lines` as one chat of hers, the way her turn's Mem0 stores what it saw. */
async function store(lines: readonly [string, string][]): Promise<void> {
  let messages: unknown[] = lines.map(([speaker, text]) => ({
    role: speaker === "viewer" ? "user" : "assistant",
    content: text,
  }));
  const context: ConversationContext = {
    getMessages: () => messages,
    setMessages: (next) => {
      messages = next;
    },
    setHiddenTools: () => {},
  };
  const stores: Promise<void>[] = [];
  await memory.onContext({
    context,
    metadata: {},
    signal: AbortSignal.timeout(120_000),
    spawn: (_name, job) => stores.push(job()),
  });
  await Promise.all(stores);
}

async function lines(file: string): Promise<[string, string][]> {
  return (JSON.parse(await readFile(join(here, file), "utf8")) as { lines: [string, string][] })
    .lines;
}

if (command === "seed") {
  await store(await lines("profile-seed.json"));
  // --more: months of small talk after it, 20 lines a chat, so his facts are old and outnumbered.
  if (rest.includes("--more")) {
    const more = await lines("profile-seed-more.json");
    for (let start = 0; start < more.length; start += 20)
      await store(more.slice(start, start + 20));
  }
  const held = await memory.newestFirst();
  console.log(`${held.length} memories:\n${held.map((item) => `- ${item.memory}`).join("\n")}`);
} else if (command === "build" && out !== undefined) {
  const held = await memory.newestFirst();
  if (held.length === 0) throw new Error("no memories: run `seed` first");
  const listed = held.map((item) => `- ${item.memory}`).join("\n");
  const body = await completeText(createMind("mind"), {
    system: PROFILE_SYSTEM,
    prompt: `记忆条目：\n${listed}`,
    signal: AbortSignal.timeout(120_000),
  });
  const block = `（关于「小明」，你记得的：内部参考，自然地用，不要逐条念出来，也别硬往话里塞）\n${body.trim()}`;
  await writeFile(out, `${block}\n`);
  console.log(block);
} else {
  throw new Error("usage: node profile.ts seed | build --out <file>");
}
