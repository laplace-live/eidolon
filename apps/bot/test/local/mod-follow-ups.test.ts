// A mod's server.js has her speak at a time through mod.followUps: a real child plans one in a chat
// for her, it comes due on the test's clock, and her line carries the mod as its source. A scripted
// mind: nothing reaches a network.
import "../../../../packages/config/test/isolated-guard.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activePersona, dataHome } from "@eidolon/config";
import { uiDir } from "@eidolon/config/ui";
import { modFound, writeModSource } from "@eidolon/config/ui-mods";
import { Director } from "@eidolon/context";
import {
  type EngineDeps,
  type MindChunk,
  type MindRequest,
  runChat,
  runTurn,
  type TurnRequest,
} from "@eidolon/engine";
import { afterEach, expect, test } from "vitest";
import { MOD_FOLLOW_UP_NUDGE_LEAD } from "../../src/local/chats/follow-up-tools.ts";
import type { FollowUpTimer } from "../../src/local/chats/follow-ups.ts";
import { modFollowUps } from "../../src/local/chats/mod-follow-ups.ts";
import { ChatRunner, type TurnFiles } from "../../src/local/chats/runner.ts";
import { ModServers } from "../../src/local/mods/servers.ts";
import { ensureDataHome } from "../../src/local/write.ts";

const PERSONA = activePersona().id;
const DONE: MindChunk = { type: "done", finishReason: "stop" };
const MINUTE = 60_000;

const POMODORO = `
export default function setup(mod) {
  mod.action("start", (input) => mod.followUps.schedule(input));
  mod.action("pending", (chat) => mod.followUps.pending(chat));
  mod.action("cancel", ({ chat, id }) => mod.followUps.cancel(chat, id));
}
`;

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

let runner: ChatRunner | undefined;
let servers: ModServers | undefined;

afterEach(async () => {
  await servers?.stop();
  await runner?.shutdown();
  rmSync(join(dataHome(), "chats"), { recursive: true, force: true });
  rmSync(uiDir(), { recursive: true, force: true });
});

async function until(check: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await delay(10);
  }
}

test("a mod's server.js has her speak at a time, and her line names the mod", async () => {
  ensureDataHome();
  let now = Date.UTC(2026, 11, 1, 2, 0);
  let fire: (() => void) | null = null;
  const timer: FollowUpTimer = (due) => {
    fire = due;
    return () => {
      fire = null;
    };
  };
  const mind = new ScriptedMind(
    [{ type: "text", text: "你好呀" }, DONE],
    [{ type: "text", text: "二十五分钟到啦，起来歇会儿。" }, DONE],
  );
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
  const turns: TurnRequest[] = [];
  const chats = new ChatRunner({
    root: join(dataHome(), "chats"),
    now: () => now,
    followUpTimer: timer,
    turn: (request, files) => {
      turns.push(request);
      return runTurn(request, deps(files));
    },
    answer: (request, files) => runChat(request, { ...deps(files), director: new Director(null) }),
  });
  runner = chats;
  servers = new ModServers({
    dir: uiDir(),
    version: "9.9.9",
    calls: modFollowUps(() => chats),
  });
  writeModSource("pomodoro", POMODORO, uiDir(), "server.js");
  servers.sync([{ ...modFound("pomodoro"), on: true }]);
  await until(() => servers?.status("pomodoro").state === "running");

  const chat = await chats.create([PERSONA]);
  await until(() => chats.live(chat) === null);
  await chats.startFollowUps();
  const note = "番茄钟：专注 25 分钟到了，提醒对方起来休息 5 分钟。";
  await expect(
    servers.action("pomodoro", "start", { chat, persona: PERSONA, at: now + 5_000, note }),
  ).rejects.toThrow("`at` is less than 10 seconds ahead");
  const planned = await servers.action("pomodoro", "start", {
    chat,
    persona: PERSONA,
    at: now + 25 * MINUTE,
    note,
    autoPlay: true,
  });
  expect(planned).toMatchObject({
    chat,
    persona: PERSONA,
    at: now + 25 * MINUTE,
    note,
    autoPlay: true,
  });
  expect(await servers.action("pomodoro", "pending", chat)).toEqual([planned]);

  now += 25 * MINUTE;
  (fire as (() => void) | null)?.();
  await until(async () =>
    (await chats.store.read(chat)).events.some(
      (event) => event.type === "message" && event.text.startsWith("二十五分钟"),
    ),
  );
  const told = mind.requests[1];
  expect(told?.messages.at(-1)).toEqual({
    role: "developer",
    content: `${MOD_FOLLOW_UP_NUDGE_LEAD}pomodoro 约你这个时候来找对方：${note.slice(0, -1)}。像平时聊天一样自然地开口。`,
  });
  // Her turn is asked to play it; with no voice here her line goes as text, which carries none.
  expect(turns.at(-1)).toMatchObject({ source: { kind: "mod", name: "pomodoro" }, autoPlay: true });
  const line = (await chats.store.read(chat)).events.at(-1);
  expect(line).toMatchObject({
    type: "message",
    speaker: { kind: "persona", id: PERSONA },
    text: "二十五分钟到啦，起来歇会儿。",
    source: { kind: "mod", name: "pomodoro" },
  });
  expect(line).not.toHaveProperty("autoPlay");
  expect(await servers.action("pomodoro", "pending", chat)).toEqual([]);
});
