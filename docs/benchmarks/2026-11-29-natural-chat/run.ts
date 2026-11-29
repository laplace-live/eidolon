// Runs scenarios.json (or --scenarios <file>) through her real turn (runTurn: her parts, recall
// and mind) and writes her replies to results/<label>.json for score.ts. Billed: every reply is a
// turn, recall included. Run it on a scratch data home with viewer memory off, since a turn's Mem0
// stores the viewer's lines: `EIDOLON_HOME=<scratch> MEM0_ENABLED=0 node run.ts --label <name>`.
// --memory searches that home's Mem0 for the local viewer each turn, as her Mem0 would, and
// stores nothing.

// Must stay the first import: the .env and settings files, as the laplace-* commands load them.
import "../../../apps/cli/src/load-env.ts";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  CHAT_FORMAT,
  type ChatEvent,
  type ChatEventOf,
  type ChatHeader,
} from "../../../packages/chat/src/index.ts";
import {
  activePersona,
  dataHome,
  envFlag,
  installHttpDefaults,
  newId,
  setLogLevel,
} from "../../../packages/config/src/index.ts";
import type { ContextProvider } from "../../../packages/core/src/index.ts";
import { defaultEngineDeps, runTurn } from "../../../packages/engine/src/index.ts";
import { createMemoryProvider } from "../../../packages/memory/src/index.ts";
import { setUsageSink, type UsageRecord } from "../../../packages/providers/src/index.ts";

type Speaker = "viewer" | "her";

export interface Scenario {
  readonly id: string;
  readonly kind: string;
  /** Speaker, text, and minutes before the last line, which is the viewer's she answers. */
  readonly lines: readonly (readonly [Speaker, string, number])[];
}

export interface Reply {
  readonly id: string;
  readonly kind: string;
  readonly sample: number;
  readonly viewer: string;
  readonly text: string;
  readonly cutOff?: string;
  readonly failed?: string;
  readonly ms: number;
}

const here = import.meta.dirname;
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const label = option("--label");
if (!label || !/^[\w.-]+$/.test(label)) {
  throw new Error("usage: node run.ts --label <name> [--samples 3] [--only kind,kind] [--flat]");
}
const samples = Number(option("--samples") ?? 3);
const concurrency = Number(option("--concurrency") ?? 6);
const only = option("--only")?.split(",");
// Every line said at one moment: her view as it was before time notes.
const flat = argv.includes("--flat");
// A block given to her as a request provider puts at the start of her view, as Mem0's would be.
const profileFile = option("--profile");
const scenariosFile = option("--scenarios") ?? "scenarios.json";
const searchMemory = argv.includes("--memory");

if (envFlag("MEM0_ENABLED", true)) {
  throw new Error("MEM0_ENABLED=0 first: a turn's Mem0 would store these lines as the viewer's");
}
setLogLevel("WARNING");
installHttpDefaults();

const { viewer: viewerName, scenarios } = JSON.parse(
  await readFile(join(here, scenariosFile), "utf8"),
) as { viewer: string; scenarios: Scenario[] };
const profile = profileFile === undefined ? null : (await readFile(profileFile, "utf8")).trim();
const persona = activePersona().id;
const viewer = { mid: 0, uname: viewerName, face: null, isLoggedIn: true };

const usage: UsageRecord[] = [];
setUsageSink((record) => usage.push(record));

function chatOf(scenario: Scenario): { header: ChatHeader; events: ChatEvent[] } {
  const now = Date.now();
  const header: ChatHeader = {
    format: CHAT_FORMAT,
    id: randomUUID(),
    createdAt: now,
    participants: [persona],
  };
  const events = scenario.lines.map(
    ([speaker, text, minutes], i): ChatEventOf<"message"> => ({
      seq: i + 1,
      at: flat ? now : now + minutes * 60_000,
      type: "message",
      id: newId(),
      speaker: speaker === "viewer" ? { kind: "user" } : { kind: "persona", id: persona },
      text,
    }),
  );
  return { header, events };
}

const profileProvider: ContextProvider | null =
  profile === null
    ? null
    : {
        async onContext(turn) {
          const messages = turn.context.getMessages();
          turn.context.setMessages([{ role: "user", content: profile }, ...messages]);
        },
        errorMessage: (error) => `bench profile: ${String(error)}`,
      };

/**
 * Her Mem0's recall alone: its search block, and its store's spawn dropped, so one probe's lines
 * never become memories another reads. One provider a turn, since a provider skips a query it just
 * searched, and samples repeat queries.
 */
async function searchOnly(): Promise<ContextProvider> {
  const provider = await createMemoryProvider({ userId: String(viewer.mid) });
  return {
    onContext: (turn) =>
      provider.onContext({
        context: turn.context,
        metadata: turn.metadata,
        signal: turn.signal,
        spawn: () => {},
      }),
    errorMessage: (error) => provider.errorMessage(error),
  };
}

async function reply(
  scenario: Scenario,
  sample: number,
  memory: ContextProvider | null,
): Promise<Reply> {
  const chat = chatOf(scenario);
  const providers = [
    ...(memory === null ? [] : [{ label: "bench memory", provider: memory }]),
    ...(profileProvider === null ? [] : [{ label: "bench profile", provider: profileProvider }]),
  ];
  const started = Date.now();
  const deps = defaultEngineDeps({
    saveAttachment: () => Promise.reject(new Error("no files in this benchmark")),
  });
  const signal = AbortSignal.timeout(90_000);
  let message: ChatEventOf<"message"> | undefined;
  let failed: string | undefined;
  for await (const out of runTurn(
    {
      chat,
      persona,
      viewer,
      signal,
      ...(providers.length === 0 ? {} : { providers }),
    },
    deps,
  )) {
    if (out.type !== "events") continue;
    for (const event of out.events) {
      if (event.type === "message" && event.speaker.kind === "persona") {
        message = event as ChatEventOf<"message">;
      }
      if (event.type === "turn-failed") failed = event.error;
    }
  }
  const last = scenario.lines.at(-1);
  return {
    id: scenario.id,
    kind: scenario.kind,
    sample,
    viewer: last?.[1] ?? "",
    text: message?.text ?? "",
    ...(message?.cutOff ? { cutOff: message.cutOff } : {}),
    ...(failed ? { failed } : {}),
    ms: Date.now() - started,
  };
}

const jobs = scenarios
  .filter((scenario) => only === undefined || only.includes(scenario.kind))
  .flatMap((scenario) => Array.from({ length: samples }, (_, i) => [scenario, i] as const));
if (searchMemory && (!process.env.EIDOLON_HOME || dataHome() !== process.env.EIDOLON_HOME)) {
  throw new Error("--memory reads the local viewer's Mem0: name a scratch EIDOLON_HOME");
}
// Opened while memory is on, then off again, so her parts still leave Mem0 out.
process.env.MEM0_ENABLED = searchMemory ? "1" : "0";
const memories = searchMemory ? await Promise.all(jobs.map(() => searchOnly())) : [];
process.env.MEM0_ENABLED = "0";
const replies: Reply[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const index = next++;
      const [scenario, sample] = jobs[index] as (typeof jobs)[number];
      const done = await reply(scenario, sample, memories[index] ?? null);
      replies.push(done);
      process.stderr.write(`${replies.length}/${jobs.length} ${done.id}#${sample}: ${done.text}\n`);
    }
  }),
);
replies.sort((a, b) => a.id.localeCompare(b.id) || a.sample - b.sample);

const models = [...new Set(usage.map((record) => `${record.role}: ${record.model}`))].sort();
const costUsd = usage.reduce((sum, record) => sum + (record.costUsd ?? 0), 0);
const unpriced = usage.filter((record) => record.costUsd === null).length;
await mkdir(join(here, "results"), { recursive: true });
await writeFile(
  join(here, "results", `${label}.json`),
  `${JSON.stringify(
    {
      label,
      at: new Date().toISOString(),
      persona,
      // File names alone: a scratch path says nothing to a reader of results/.
      prompt: basename(process.env.PERSONA_FILE ?? "prompt.md"),
      flat,
      profile: profileFile === undefined ? null : basename(profileFile),
      memory: searchMemory,
      scenarios: scenariosFile,
      samples,
      models,
      costUsd: Number(costUsd.toFixed(4)),
      unpriced,
      dataHome: dataHome() === process.env.EIDOLON_HOME ? "scratch" : "default",
      replies,
    },
    null,
    2,
  )}\n`,
);
process.stderr.write(`${label}: ${replies.length} replies, $${costUsd.toFixed(4)}\n`);
