// Her follow-ups in the local app's chats: the tools and block her turns are handed, and never on a
// call; one that comes due starting her turn once the chat is free, a group's included; what a
// delete or a persona leaving drops; the catch-up at the next start; a call's seed; and the routes.
// A scripted mind and the test's clock: nothing reaches a network.
import "../../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CHAT_WINDOW_MESSAGES, type ChatEvent, type ChatEventOf, viewOf } from "@eidolon/chat";
import { activePersona, dataHome, withPersona } from "@eidolon/config";
import { Director } from "@eidolon/context";
import {
  type ChatRequest,
  type EngineDeps,
  type MindChunk,
  type MindRequest,
  runChat,
  runTurn,
  type TurnExtras,
  type TurnRequest,
} from "@eidolon/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatFollowUps, ErrorBody, TaskSnapshot } from "../../src/local/api.ts";
import {
  CANCEL_FOLLOW_UP,
  FOLLOW_UP_NUDGE_LEAD,
  FOLLOW_UPS_BLOCK_PREFIX,
  followUpNudge,
  followUpsBlock,
  SCHEDULE_FOLLOW_UP,
} from "../../src/local/chats/follow-up-tools.ts";
import type { FollowUp, FollowUpTimer } from "../../src/local/chats/follow-ups.ts";
import {
  type ChatAnswer,
  ChatRunner,
  type ChatRunnerOptions,
  type ChatTurn,
  type TurnFiles,
} from "../../src/local/chats/runner.ts";
import { createLocalRouter } from "../../src/local/router.ts";
import { followUpsRoutes } from "../../src/local/routes/follow-ups.ts";
import type { TaskManager } from "../../src/local/tasks/manager.ts";
import { TASKS_BLOCK_PREFIX } from "../../src/local/tasks/status.ts";
import { type CapturedLogs, captureLogs, deferred } from "../fakes.ts";
import { serveRoutes } from "../serve.ts";

const PERSONA = activePersona().id;
const SHANGHAI = "Asia/Shanghai";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 2026-11-29 14:00 in Shanghai. */
const START = Date.UTC(2026, 10, 29, 6, 0);
const DONE: MindChunk = { type: "done", finishReason: "stop" };
const FOLLOW_UP_TOOLS = [SCHEDULE_FOLLOW_UP, CANCEL_FOLLOW_UP];

const chatsRoot = () => join(dataHome(), "chats");

/** One turn of the event loop. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The runner's clock, and its follow-ups' timers, which only `advance` runs. */
class Time {
  now = START;
  readonly #timers = new Set<{ readonly at: number; readonly fire: () => void }>();

  readonly timer: FollowUpTimer = (fire, ms) => {
    const entry = { at: this.now + ms, fire };
    this.#timers.add(entry);
    return () => this.#timers.delete(entry);
  };

  /** Moves the clock `ms` on, running each timer as it comes due. */
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      const [next] = [...this.#timers]
        .filter((entry) => entry.at <= until)
        .sort((a, b) => a.at - b.at);
      if (next === undefined) break;
      this.#timers.delete(next);
      this.now = Math.max(this.now, next.at);
      next.fire();
      await turn();
    }
    this.now = until;
    await turn();
  }
}

type Round = readonly MindChunk[] | ((request: MindRequest) => AsyncIterable<MindChunk>);

/** A mind that answers each request with the next round, and says "嗯" after them. */
class ScriptedMind {
  readonly requests: MindRequest[] = [];
  readonly #rounds: Round[];

  constructor(...rounds: Round[]) {
    this.#rounds = rounds;
  }

  async *stream(request: MindRequest): AsyncGenerator<MindChunk> {
    this.requests.push(request);
    const round = this.#rounds.shift() ?? [{ type: "text", text: "嗯" }, DONE];
    yield* typeof round === "function" ? round(request) : round;
  }
}

const says = (text: string): MindChunk[] => [{ type: "text", text }, DONE];

/** Says `text`, then holds until `open` resolves. */
const holds = (text: string, open: Promise<void>): Round =>
  async function* () {
    yield { type: "text", text };
    await open;
    yield DONE;
  };

const calls = (name: string, args: Record<string, unknown>, id: string): MindChunk[] => [
  { type: "tool-calls", calls: [{ id, name, arguments: args }] },
  { type: "done", finishReason: "tool_calls" },
];

/** The engine over `mind`, with her own parts empty, as the runner's turn and answer. */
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

let runner: ChatRunner;
let time: Time;
let logs: CapturedLogs;
let turns: TurnRequest[];
let answers: ChatRequest[];

beforeEach(() => {
  time = new Time();
  logs = captureLogs();
  turns = [];
  answers = [];
});

afterEach(async () => {
  await runner?.shutdown();
  logs.restore();
  rmSync(chatsRoot(), { recursive: true, force: true });
  rmSync(join(dataHome(), "personas"), { recursive: true, force: true });
});

/** Persona `id` in the data home, as the studio makes one. */
function persona(id: string): void {
  const dir = join(dataHome(), "personas", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "persona.yaml"), `identity:\n  name: ${id}\n`);
}

/** Records each greeting, report or follow-up turn, and answers it with nothing. */
const fakeTurn: ChatTurn = (request) => {
  turns.push(request);
  return (async function* () {
    yield { type: "started", turn: "t", persona: request.persona } as const;
    yield { type: "ended", turn: "t" } as const;
  })();
};

/** Records each answer's request, and answers with nothing. */
const fakeAnswer: ChatAnswer = (request) => {
  answers.push(request);
  return (async function* () {})();
};

function serve(options: ChatRunnerOptions = { turn: fakeTurn, answer: fakeAnswer }): ChatRunner {
  runner = new ChatRunner({
    root: chatsRoot(),
    now: () => time.now,
    followUpTimer: time.timer,
    holdMs: 0,
    ...options,
  });
  return runner;
}

/** Resolves once chat `id` runs no reply. */
async function idle(id: string): Promise<void> {
  for (let live = runner.live(id); live !== null; live = runner.live(id)) await live.ended;
}

/**
 * Resolves once chat `id`'s queue has run all it was given: a follow-up that comes due starts her
 * turn through it. Removing someone who isn't there waits its turn, and stores nothing.
 */
async function queued(id: string): Promise<void> {
  await turn();
  expect(await runner.changeParticipants(id, [], ["nobody"])).toBe(false);
}

/** Runs the follow-ups due now until `mind` has been asked `count` times: one is put back to come due again. */
const askedAgain = (mind: ScriptedMind, count: number) =>
  until(async () => {
    await time.advance(0);
    return mind.requests.length === count;
  });

async function until(check: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await delay(5);
  }
}

async function events(id: string): Promise<ChatEvent[]> {
  return (await runner.store.read(id)).events;
}

/** A chat of hers alone, greeted. */
async function greeted(): Promise<string> {
  const id = await runner.create([PERSONA]);
  await idle(id);
  return id;
}

/** Sends `text` and waits for the answer. */
async function send(id: string, text: string): Promise<void> {
  await (await runner.send(id, text)).ended;
}

/** Plans `persona`'s follow-up in chat `chat` at `at`, as her tool would. */
async function plan(chat: string, at: number, note = "问问考试", persona = PERSONA) {
  const planned = await runner.followUps.schedule({ chat, persona, at, note });
  if (!("id" in planned)) throw new Error(`refused: ${planned.refused}`);
  return planned;
}

/** The names of what a turn was handed beyond her tasks' start_task: its tools and providers. */
const handedOf = (extras: TurnExtras | null | undefined) => ({
  tools: extras?.tools?.map((tool) => tool.schema.name) ?? [],
  providers: extras?.providers?.map((entry) => entry.label) ?? [],
});

const toolNames = (request: MindRequest | undefined) =>
  (request?.tools ?? []).map((tool) => tool.name);

/** The developer blocks in `request` that list her follow-ups. */
const blocksIn = (request: MindRequest | undefined): string[] =>
  (request?.messages ?? []).flatMap((message) => {
    const { role, content } = message as { role: string; content: unknown };
    return role === "developer" &&
      typeof content === "string" &&
      content.startsWith(FOLLOW_UPS_BLOCK_PREFIX)
      ? [content]
      : [];
  });

/** Runs `body` with `name` set to `value`, as it was after. */
async function withEnv<T>(name: string, value: string, body: () => Promise<T>): Promise<T> {
  const saved = process.env[name];
  process.env[name] = value;
  try {
    return await body();
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
}

/** Her task in chat `id`, running. */
function runningTask(id: string): TaskSnapshot {
  return {
    v: 1,
    id: "0190f5c8-0000-7000-8000-00000000a001",
    createdAt: 1000,
    status: "running",
    brief: { goal: "写一个网页", deliverable: "写一个网页", folder: "/site", check: "Check it" },
    model: { account: "openrouter", model: "test/model" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
    chat: { id, persona: PERSONA, call: "c1" },
  };
}

/** Assistant Mode's manager as a call's binding asks it, ready, with no task in any chat. */
const NO_TASKS = {
  ready: () => true,
  offersCommands: () => false,
  skillNames: () => [],
  start: () => Promise.reject(new Error("no tasks here")),
  cancelChat: async () => {},
  list: async () => [],
  message: () => Promise.reject(new Error("no tasks here")),
  approve: () => Promise.reject(new Error("no tasks here")),
  permissionsChanged: () => {},
  cancel: () => Promise.reject(new Error("no tasks here")),
  snapshotsOf: () => [],
} satisfies Pick<
  TaskManager,
  | "ready"
  | "offersCommands"
  | "skillNames"
  | "start"
  | "cancelChat"
  | "list"
  | "message"
  | "approve"
  | "permissionsChanged"
  | "cancel"
  | "snapshotsOf"
>;

describe("what her turns are handed", () => {
  test("her answers to the owner's lines, in a chat of one or a group, her follow-up tools while they're on; every text turn the block", async () => {
    serve();
    const id = await greeted();
    await send(id, "我明天考试");
    const group = await runner.create([PERSONA, "beta"]);
    await send(group, "大家好");
    await withEnv("CHAT_FOLLOW_UPS", "false", () => send(id, "还在吗"));
    const offered = { tools: FOLLOW_UP_TOOLS, providers: ["FollowUps"] };
    expect(turns.map(handedOf)).toEqual([{ tools: [], providers: ["FollowUps"] }]);
    expect(answers.map(handedOf)).toEqual([
      offered,
      offered,
      { tools: [], providers: ["FollowUps"] },
    ]);
  });

  test("beside her task tools, her block ahead of the status block, and never on a call", async () => {
    let tasks: TaskSnapshot[] = [];
    serve({ turn: fakeTurn, answer: fakeAnswer, tasks: { ...NO_TASKS, list: async () => tasks } });
    const id = await greeted();
    await send(id, "我明天考试");
    expect(answers.map(handedOf)).toEqual([
      { tools: FOLLOW_UP_TOOLS, providers: ["FollowUps", "TasksStatus"] },
    ]);
    tasks = [runningTask(id)];
    const planned = await plan(id, START + DAY);
    let messages: unknown[] = [{ role: "user", content: "弄好了吗" }];
    const context = {
      getMessages: () => [...messages],
      setMessages: (next: unknown[]) => {
        messages = next;
      },
      setHiddenTools: () => {},
    };
    for (const { provider } of answers[0]?.providers ?? []) {
      await withPersona(PERSONA, () =>
        provider.onContext({
          context,
          metadata: {},
          signal: new AbortController().signal,
          spawn: () => {},
        }),
      );
    }
    const contents = messages.map((message) => String((message as { content: string }).content));
    expect(contents[0]).toBe(followUpsBlock([planned], { tools: true, timeZone: SHANGHAI }));
    expect(contents[1]?.startsWith(TASKS_BLOCK_PREFIX)).toBe(true);
    expect(contents[2]).toBe("弄好了吗");
    const call = await runner.startCall(id, PERSONA);
    expect([call.extras?.(true), call.extras?.(false)].map(handedOf)).toEqual([
      { tools: [], providers: ["TasksStatus"] },
      { tools: [], providers: ["TasksStatus"] },
    ]);
    await call.onEnded("hangup");
  });

  test("her answer plans one through the engine; her next turns read the block before the owner's line, until she calls it off", async () => {
    const note = "对方 11 月 30 日上午考高数，问问考得怎么样";
    let planned: FollowUp | undefined;
    const mind = new ScriptedMind(
      says("你好呀"),
      calls(SCHEDULE_FOLLOW_UP, { when: "2026-11-30 12:00", note }, "c1"),
      says("好，考完我来问你"),
      says("嗯嗯"),
      async function* () {
        yield* calls(CANCEL_FOLLOW_UP, { id: planned?.id }, "c2");
      },
      says("好，那就不问啦"),
      says("在的"),
    );
    serve(engine(mind));
    const id = await greeted();
    await send(id, "我明天上午考高数");
    [planned] = await runner.followUps.pending(id);
    expect(planned).toMatchObject({ persona: PERSONA, at: Date.UTC(2026, 10, 30, 4, 0), note });
    const results = (await events(id)).flatMap((event) =>
      event.type === "tool-result" ? [[event.callId, event.result, event.stage]] : [],
    );
    expect(results).toEqual([
      ["c1", { id: planned?.id, when: "2026-11-30 12:00", status: "scheduled" }, undefined],
    ]);
    expect(toolNames(mind.requests[1])).toEqual(FOLLOW_UP_TOOLS);

    await send(id, "谢谢");
    const block = followUpsBlock([planned as FollowUp], { tools: true, timeZone: SHANGHAI });
    expect(mind.requests[3]?.messages.slice(-2)).toEqual([
      { role: "developer", content: block },
      { role: "user", content: "谢谢" },
    ]);
    await send(id, "算了，不用问了");
    expect(await runner.followUps.pending(id)).toEqual([]);
    await send(id, "在吗");
    expect(blocksIn(mind.requests.at(-1))).toEqual([]);
    const log = await events(id);
    const stored = log.find(
      (event): event is ChatEventOf<"context"> =>
        event.type === "context" && event.content === block,
    );
    expect(
      log.some(
        (event) => event.type === "context-removed" && event.seqs.includes(stored?.seq ?? -1),
      ),
    ).toBe(true);
  });
});

describe("one that comes due", () => {
  test("waits for the reply running in the chat, then starts her turn as a report's: her nudge, streamed through GET live, no tool", async () => {
    const replying = deferred<void>();
    const asking = deferred<void>();
    const mind = new ScriptedMind(
      says("你好呀"),
      holds("在的", replying.promise),
      holds("考得怎么样呀？", asking.promise),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    const reply = await runner.send(id, "在吗");
    await until(() => mind.requests.length === 2);
    await time.advance(HOUR);
    await queued(id);
    expect(runner.live(id)).toBe(reply);
    expect(mind.requests).toHaveLength(2);
    replying.resolve();
    await reply.ended;
    await until(() => mind.requests.length === 3);
    const live = runner.live(id);
    expect(live).not.toBeNull();
    asking.resolve();
    expect(await new Response(live?.stream()).text()).toContain('"text":"考得怎么样呀？"');
    await idle(id);

    const nudge = followUpNudge([{ at: START + HOUR, note: "问问考试" }], START + HOUR, SHANGHAI);
    const told = mind.requests[2] as MindRequest;
    expect(told.messages.at(-1)).toEqual({ role: "developer", content: nudge });
    expect(told.tools).toEqual([]);
    const log = await events(id);
    // The block her answer to 在吗 read lists none now.
    expect(log.slice(-3)).toMatchObject([
      { type: "context", persona: PERSONA, role: "developer", content: nudge },
      { type: "context-removed", persona: PERSONA },
      { type: "message", speaker: { kind: "persona", id: PERSONA }, text: "考得怎么样呀？" },
    ]);
    expect(await runner.followUps.pending(id)).toEqual([]);
    // Unread as any line of hers: her answer to 在吗, then this.
    expect((await runner.list()).find((chat) => chat.id === id)?.unread).toBe(2);
  });

  test("cut off by a newer line before she writes, comes due again once the chat is free", async () => {
    const open = deferred<void>();
    const mind = new ScriptedMind(
      says("你好呀"),
      // Her follow-up turn, still thinking when the owner's line comes and cuts it off.
      async function* (request: MindRequest) {
        const { signal } = request;
        await Promise.race([
          open.promise,
          new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
        ]);
        if (!signal.aborted) yield* says("考得怎么样呀？");
      },
      says("在呢"),
      says("考得怎么样呀？"),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    await time.advance(HOUR);
    await until(() => mind.requests.length === 2);
    await send(id, "在吗");
    await askedAgain(mind, 4);
    await idle(id);
    const said = (await events(id)).flatMap((event) =>
      event.type === "message" && event.speaker.kind === "persona" ? [event.text] : [],
    );
    expect(said).toEqual(["你好呀", "在呢", "考得怎么样呀？"]);
    expect(await runner.followUps.pending(id)).toEqual([]);
  });

  test("cut off when the log can't be read back, comes due again all the same", async () => {
    const mind = new ScriptedMind(
      says("你好呀"),
      async function* (request: MindRequest) {
        const { signal } = request;
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
      says("在呢"),
      says("考得怎么样呀？"),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    await time.advance(HOUR);
    await until(() => mind.requests.length === 2);
    const read = runner.store.read.bind(runner.store);
    let refused = 0;
    runner.store.read = (chat, options) => {
      if (options?.afterSeq !== undefined && refused === 0) {
        refused++;
        return Promise.reject(new Error("EIO: i/o error"));
      }
      return read(chat, options);
    };
    await send(id, "在吗");
    await askedAgain(mind, 4);
    await idle(id);
    expect(refused).toBe(1);
    expect(await runner.followUps.pending(id)).toEqual([]);
  });

  test("told while a newer line comes in, it isn't told again", async () => {
    const open = deferred<void>();
    const mind = new ScriptedMind(
      says("你好呀"),
      holds("考得怎么样呀？", open.promise),
      says("在呢"),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    await time.advance(HOUR);
    await until(() => mind.requests.length === 2);
    // She has written: the newer line waits for her to finish.
    const answering = runner.send(id, "在吗");
    open.resolve();
    await (await answering).ended;
    // Shutdown waits for one being put back, which would be told again.
    await runner.shutdown();
    expect(await runner.followUps.pending(id)).toEqual([]);
    expect(mind.requests).toHaveLength(3);
    const said = (await events(id)).flatMap((event) =>
      event.type === "message" && event.speaker.kind === "persona" ? [event.text] : [],
    );
    expect(said).toEqual(["你好呀", "考得怎么样呀？", "在呢"]);
  });

  test("cut off by a call before she writes, comes due again once the call ends", async () => {
    const mind = new ScriptedMind(
      says("你好呀"),
      async function* (request: MindRequest) {
        const { signal } = request;
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
      says("考得怎么样呀？"),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    await time.advance(HOUR);
    await until(() => mind.requests.length === 2);
    const call = await runner.startCall(id, PERSONA);
    await call.onEnded("hangup");
    await askedAgain(mind, 3);
    await idle(id);
    expect((await events(id)).at(-1)).toMatchObject({ type: "message", text: "考得怎么样呀？" });
    expect(await runner.followUps.pending(id)).toEqual([]);
  });

  test("waits out a call in the chat, and goes once it ends", async () => {
    const mind = new ScriptedMind(says("你好呀"), says("考得怎么样呀？"));
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    const call = await runner.startCall(id, PERSONA);
    const feed = runner.live(id);
    await time.advance(HOUR);
    await queued(id);
    expect(runner.live(id)).toBe(feed);
    expect(mind.requests).toHaveLength(1);
    await call.onEnded("hangup");
    await until(() => mind.requests.length === 2);
    await idle(id);
    expect((await events(id)).at(-1)).toMatchObject({ type: "message", text: "考得怎么样呀？" });
  });

  test("in a group, she alone speaks, with no director, in voice when the chat's reply mode is", async () => {
    persona("beta");
    serve();
    const id = await runner.create([PERSONA, "beta"]);
    await runner.changeSettings(id, { replyMode: "voice" });
    await runner.startFollowUps();
    await plan(id, START + HOUR, "问问旅行", "beta");
    await withEnv("FISH_API_KEY", "fish-test", async () => {
      await time.advance(HOUR);
      await until(() => turns.length === 1);
      await idle(id);
    });
    const nudge = followUpNudge([{ at: START + HOUR, note: "问问旅行" }], START + HOUR, SHANGHAI);
    expect(
      turns.map(({ persona, mode, nudge, kickoff }) => [persona, mode, nudge, kickoff]),
    ).toEqual([["beta", "voice", nudge, undefined]]);
    expect(turns.map(handedOf)).toEqual([{ tools: [], providers: ["FollowUps"] }]);
    expect(answers).toEqual([]);
  });

  test("of hers, several at once, are told in one turn", async () => {
    serve();
    const id = await greeted();
    await plan(id, START + HOUR, "问问考试");
    await plan(id, START + HOUR + MINUTE, "提醒带伞");
    await plan(id, START + HOUR + MINUTE, "问问旅行", "beta");
    time.now += 2 * HOUR;
    await runner.startFollowUps();
    await until(() => turns.length === 2);
    await idle(id);
    await queued(id);
    await idle(id);
    expect(turns).toHaveLength(2);
    expect(turns[1]?.nudge).toBe(
      followUpNudge(
        [
          { at: START + HOUR, note: "问问考试" },
          { at: START + HOUR + MINUTE, note: "提醒带伞" },
        ],
        START + 2 * HOUR,
        SHANGHAI,
      ),
    );
    // Beta isn't in the chat: hers is forgotten.
    expect(await runner.followUps.pending(id)).toEqual([]);
  });

  test("after a restart, is told late when it came due while the app was closed, and missed past 12 hours", async () => {
    serve();
    const id = await greeted();
    await plan(id, START + HOUR, "too late");
    await plan(id, START + 2 * HOUR, "late");
    await runner.shutdown();
    time.now = START + 14 * HOUR;
    serve();
    await runner.startFollowUps();
    await until(() => turns.length === 2);
    await idle(id);
    const nudge = turns[1]?.nudge ?? "";
    expect(nudge).toBe(
      followUpNudge([{ at: START + 2 * HOUR, note: "late" }], START + 14 * HOUR, SHANGHAI),
    );
    expect(nudge).toContain("在 2026-11-29 16:00 来找对方：late。现在已经过了约好的时间");
  });

  test("waiting for its chat when the server stops, is left for the next start", async () => {
    const mind = new ScriptedMind(
      says("你好呀"),
      // A reply that never ends, even aborted: shutdown gives up on it.
      holds("我想想", new Promise<void>(() => {})),
    );
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR);
    await runner.send(id, "在吗");
    await until(() => mind.requests.length === 2);
    await time.advance(HOUR);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const stopped = runner.shutdown();
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    await stopped;
    const nudged = (await events(id)).filter(
      (event) => event.type === "context" && event.content.startsWith(FOLLOW_UP_NUDGE_LEAD),
    );
    expect(nudged).toEqual([]);
    serve();
    expect((await runner.followUps.pending(id)).map((each) => each.note)).toEqual(["问问考试"]);
  });

  test("is dropped with its chat, and with a persona who leaves it", async () => {
    serve();
    const id = await runner.create([PERSONA, "beta"]);
    await plan(id, START + HOUR, "hers");
    await plan(id, START + HOUR, "beta's", "beta");
    await runner.changeParticipants(id, [], ["beta"]);
    expect((await runner.followUps.pending(id)).map((each) => each.note)).toEqual(["hers"]);
    await runner.remove(id);
    expect(await runner.followUps.pending(id)).toEqual([]);
    await runner.startFollowUps();
    await time.advance(2 * HOUR);
    expect(turns).toEqual([]);
  });

  test("of a persona deleted since, who stays in the chat until removed, is dropped untold", async () => {
    persona("beta");
    serve();
    const id = await runner.create([PERSONA, "beta"]);
    await plan(id, START + HOUR, "beta's", "beta");
    rmSync(join(dataHome(), "personas", "beta"), { recursive: true });
    await runner.startFollowUps();
    await time.advance(2 * HOUR);
    await queued(id);
    await idle(id);
    expect(turns).toEqual([]);
    expect(await runner.followUps.pending(id)).toEqual([]);
  });
});

describe("a call in the chat", () => {
  test("opens on a seed without her follow-ups' block or nudge, and a group call takes them out of her view", async () => {
    const mind = new ScriptedMind(says("你好呀"), says("加油"), says("考得怎么样呀？"));
    serve(engine(mind));
    const id = await greeted();
    await runner.startFollowUps();
    await plan(id, START + HOUR, "问问考试");
    await plan(id, START + DAY, "问问成绩");
    await send(id, "我一会儿考试");
    await time.advance(HOUR);
    await until(() => mind.requests.length === 3);
    await idle(id);
    const ours = (log: readonly ChatEvent[]) =>
      log.filter(
        (event) =>
          event.type === "context" &&
          (event.content.startsWith(FOLLOW_UPS_BLOCK_PREFIX) ||
            event.content.startsWith(FOLLOW_UP_NUDGE_LEAD)),
      );
    expect(ours(await events(id))).toHaveLength(3);
    const call = await runner.startCall(id, PERSONA);
    expect(call.seedMessages.filter((message) => message.role === "developer")).toEqual([]);
    await call.onEnded("hangup");

    await runner.changeParticipants(id, ["beta"], []);
    const group = await runner.startGroupCall(id, PERSONA);
    await group.onEnded("hangup");
    const { header, events: log } = await runner.store.read(id);
    const view = viewOf(header, log, PERSONA, {
      windowMessages: CHAT_WINDOW_MESSAGES,
      nameOf: (persona) => persona,
    });
    expect(view.filter((message) => message.role === "developer")).toEqual([]);
  });
});

describe("/api/local/chats/:id/follow-ups", () => {
  async function routes() {
    const server = await serveRoutes({
      "/api/local/*": createLocalRouter(
        followUpsRoutes(() => runner),
        () => "bearer",
      ),
    });
    const call = async (method: string, path: string) => {
      const response = await fetch(`${server.url}/api/local/chats${path}`, { method });
      return [response.status, await response.json()] as const;
    };
    return { call, stop: () => server.stop() };
  }

  const code = (body: unknown) => (body as ErrorBody).error.code;

  test("lists the chat's still to come, soonest first, and cancels one, answering with the rest", async () => {
    serve();
    const id = await runner.create([PERSONA, "beta"]);
    const theirs = await plan(id, START + 2 * HOUR, "问问旅行", "beta");
    const hers = await plan(id, START + HOUR);
    const { call, stop } = await routes();
    try {
      const wire = ({ id, persona, at, note, createdAt }: FollowUp) => ({
        id,
        persona,
        at,
        note,
        createdAt,
      });
      const listed: ChatFollowUps = { followUps: [wire(hers), wire(theirs)], enabled: true };
      expect(await call("GET", `/${id}/follow-ups`)).toEqual([200, listed]);
      expect(await call("DELETE", `/${id}/follow-ups/${hers.id}`)).toEqual([
        200,
        { followUps: [wire(theirs)], enabled: true },
      ]);
      const [status, body] = await call("DELETE", `/${id}/follow-ups/${hers.id}`);
      expect([status, code(body)]).toEqual([404, "unknown-follow-up"]);
      await withEnv("CHAT_FOLLOW_UPS", "off", async () => {
        expect(await call("GET", `/${id}/follow-ups`)).toEqual([
          200,
          { followUps: [wire(theirs)], enabled: false },
        ]);
      });
    } finally {
      await stop();
    }
  });

  test("refuses a malformed id, and answers 404 for a chat or a follow-up it doesn't have", async () => {
    serve();
    const id = await runner.create([PERSONA]);
    const { call, stop } = await routes();
    const gone = "0190f5c8-0000-7000-8000-0000000000ff";
    try {
      for (const [method, path, want] of [
        ["GET", "/not-a-chat/follow-ups", [400, "bad-request"]],
        ["GET", `/${gone}/follow-ups`, [404, "unknown-chat"]],
        ["DELETE", `/${id}/follow-ups/NOPE`, [400, "bad-request"]],
        ["DELETE", `/${id}/follow-ups/0123abcd`, [404, "unknown-follow-up"]],
        ["DELETE", `/${gone}/follow-ups/0123abcd`, [404, "unknown-chat"]],
      ] as const) {
        const [status, body] = await call(method, path);
        expect([method, path, [status, code(body)]]).toEqual([method, path, want]);
      }
    } finally {
      await stop();
    }
  });
});
