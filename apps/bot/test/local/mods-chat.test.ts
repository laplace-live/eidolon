// The mods' server halves in her chat turns: each running mod's text as a developer block just
// before the owner's line, replaced every turn, in every turn of hers; their tools only where she
// answers a line. A scripted mind and stand-in mods: nothing reaches a network or a child.
import "../../../../packages/config/test/isolated-guard.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { activePersona, dataHome } from "@eidolon/config";
import { Director } from "@eidolon/context";
import {
  type EngineDeps,
  type MindChunk,
  type MindRequest,
  runChat,
  runTurn,
} from "@eidolon/engine";
import { afterEach, expect, test } from "vitest";
import {
  ChatRunner,
  type ChatRunnerOptions,
  type TurnFiles,
} from "../../src/local/chats/runner.ts";
import type { ModServers, ModTurn, OfferedModTool } from "../../src/local/mods/servers.ts";
import { modBlock } from "../../src/local/mods/turns.ts";
import { staleTaskContext, withoutTaskContext } from "../../src/local/tasks/calls.ts";

const PERSONA = activePersona().id;
const DONE: MindChunk = { type: "done", finishReason: "stop" };

class ScriptedMind {
  readonly requests: MindRequest[] = [];
  readonly #rounds: (readonly MindChunk[])[];

  constructor(...rounds: (readonly MindChunk[])[]) {
    this.#rounds = rounds;
  }

  async *stream(request: MindRequest): AsyncGenerator<MindChunk> {
    this.requests.push(request);
    yield* this.#rounds.shift() ?? [{ type: "text", text: "嗯" }, DONE];
  }
}

function engine(mind: ScriptedMind): Pick<ChatRunnerOptions, "turn" | "answer"> {
  let n = 0;
  const deps = (files: TurnFiles): EngineDeps => ({
    createMind: () => mind,
    parts: async () => ({
      systemInstruction: "SYSTEM",
      providers: [],
      gate: null,
      tools: [],
      memories: async () => [],
    }),
    ...files,
    fetchImage: async () => {
      throw new Error("no images here");
    },
    newId: () => `id-${++n}`,
    speech: {
      canSpeak: () => false,
      synthesize: () => Promise.reject(new Error("no voice here")),
      transcribe: () => Promise.reject(new Error("no ears here")),
    },
  });
  return {
    turn: (request, files) => runTurn(request, deps(files)),
    answer: (request, files) => runChat(request, { ...deps(files), director: new Director(null) }),
  };
}

/** Stand-in mods: "weather" says it rains where she is, each turn a new count, with one tool. */
class Mods implements Pick<ModServers, "context" | "tools" | "runTool"> {
  turns: ModTurn[] = [];
  ran: { tool: string; input: unknown }[] = [];
  #asked = 0;

  async context(turn: ModTurn) {
    this.turns.push(turn);
    return [
      { name: "weather", text: `${turn.persona.name}那边下雨了（第 ${++this.#asked} 次）。` },
    ];
  }

  tools(): OfferedModTool[] {
    return [
      {
        mod: "weather",
        name: "mod__weather__umbrella",
        spec: {
          name: "umbrella",
          description: "Opens her umbrella.",
          properties: { color: { type: "string" } },
          required: ["color"],
        },
      },
    ];
  }

  async runTool(_mod: string, tool: string, input: unknown) {
    this.ran.push({ tool, input });
    return { opened: true };
  }
}

let runner: ChatRunner;

afterEach(async () => {
  await runner?.shutdown();
  rmSync(join(dataHome(), "chats"), { recursive: true, force: true });
});

const developerBlocks = (request: MindRequest | undefined): string[] =>
  (request?.messages ?? []).flatMap((message) => {
    const { role, content } = message as { role: string; content: unknown };
    return role === "developer" && typeof content === "string" && content.startsWith("模组 ")
      ? [content]
      : [];
  });

async function idle(id: string): Promise<void> {
  for (let live = runner.live(id); live !== null; live = runner.live(id)) await live.ended;
}

test("every turn of hers reads each mod's text before the owner's line; answers get its tools", async () => {
  const mods = new Mods();
  const mind = new ScriptedMind(
    // The greeting.
    [{ type: "text", text: "你好" }, DONE],
    // Her answer calls the mod's tool, then speaks.
    [
      {
        type: "tool-calls",
        calls: [{ id: "call-1", name: "mod__weather__umbrella", arguments: { color: "red" } }],
      },
      { type: "done", finishReason: "tool_calls" },
    ],
    [{ type: "text", text: "撑开了" }, DONE],
  );
  runner = new ChatRunner({ root: join(dataHome(), "chats"), mods, ...engine(mind) });
  const id = await runner.create([PERSONA]);
  await idle(id);

  const [greeting] = mind.requests;
  const name = activePersona().identity.name;
  expect(developerBlocks(greeting)).toEqual([
    modBlock("weather", `${name}那边下雨了（第 1 次）。`),
  ]);
  // A turn no line asked for gets no tool of a mod's.
  expect(greeting?.tools.map((tool) => tool.name)).not.toContain("mod__weather__umbrella");
  expect(mods.turns[0]).toMatchObject({ persona: { id: PERSONA, name }, chat: { id } });

  await (await runner.send(id, "外面怎么样")).ended;
  const answer = mind.requests[1];
  expect(answer?.tools.map((tool) => tool.name)).toContain("mod__weather__umbrella");
  // The block of this turn alone, just before the owner's line.
  const messages = (answer?.messages ?? []) as { role: string; content: unknown }[];
  expect(developerBlocks(answer)).toEqual([modBlock("weather", `${name}那边下雨了（第 2 次）。`)]);
  const at = messages.findIndex(
    (message) => developerBlocks({ messages: [message] } as never).length,
  );
  expect(messages[at + 1]).toMatchObject({ role: "user" });
  expect(String(messages[at + 1]?.content)).toContain("外面怎么样");

  expect(mods.ran).toEqual([{ tool: "umbrella", input: { color: "red" } }]);
  const after = (mind.requests[2]?.messages ?? []) as { role: string; content: unknown }[];
  const result = after.find((message) => message.role === "tool");
  expect(JSON.parse(String(result?.content))).toEqual({ opened: true });
});

test("a call's seed and a group call's opening leave out the mods' blocks, which it can't refresh", () => {
  const block = modBlock("weather", "下雨了。");
  expect(
    withoutTaskContext([
      { role: "developer", content: block },
      { role: "developer", content: "模组 Not A Name：\n这不是模组的" },
      { role: "user", content: "在吗" },
    ]),
  ).toEqual([
    { role: "developer", content: "模组 Not A Name：\n这不是模组的" },
    { role: "user", content: "在吗" },
  ]);
  const stored = { persona: PERSONA, turn: "t1", position: 0, at: 1 } as const;
  expect(
    staleTaskContext(
      [
        { type: "context", role: "developer", content: block, seq: 3, ...stored },
        { type: "context", role: "developer", content: "别的", seq: 4, ...stored },
      ] as never,
      "call-1",
    ),
  ).toEqual([{ type: "context-removed", persona: PERSONA, turn: "call-1", seqs: [3] }]);
});
