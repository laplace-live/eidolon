// A group chat's answer waiting for the viewer to stop typing, on a fake clock: the lines sent
// meanwhile join one answer, a typing signal holds it back up to its cap, and stop, delete, a call
// and shutdown cancel it. Then the routes' part: the typing signal, and the setting.
import "../../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ChatEvent, type ChatStreamLine, type ParticipantId, summarize } from "@eidolon/chat";
import { dataHome, newId, resetSettings } from "@eidolon/config";
import type { ChatRequest } from "@eidolon/engine";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { LiveTurn } from "../../src/local/chats/live.ts";
import {
  type ChatAnswer,
  type ChatHear,
  ChatRunner,
  type ChatTurn,
  HOLD_MS,
  MAX_HOLD_MS,
} from "../../src/local/chats/runner.ts";
import { createLocalRouter } from "../../src/local/router.ts";
import { chatsRoutes } from "../../src/local/routes/chats.ts";
import { type CapturedLogs, captureLogs, deferred } from "../fakes.ts";
import { serveRoutes } from "../serve.ts";

const ANN = "ann";
const BEA = "bea";
const PERSONAS: Record<ParticipantId, string> = {
  [ANN]: "identity:\n  name: 安妮\n",
  [BEA]: "identity:\n  name: 露比\n",
};
const ROOT = () => join(dataHome(), "typing-chats");
const CLIP = { bytes: new Uint8Array([1, 2, 3]), mime: "audio/webm", durationMs: 1200 };

/** Every answer asked for, in order. */
let answers: ChatRequest[];
/** Her turn waits for it, or the abort, before she says her line. */
let thinking: Promise<void>;
/** The viewer's voice message is heard once it resolves. */
let hearing: Promise<void>;

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** Chooses the chat's first persona for the line it answers, who then says 收到啦. */
const answer: ChatAnswer = (request) => {
  answers.push(request);
  return (async function* () {
    const { header, events } = request.chat;
    const persona = summarize(header, events).participants[0] as ParticipantId;
    const replies = [{ persona, mode: "text" as const }];
    yield { type: "decision", after: request.after, replies, source: "fallback" };
    const turn = newId();
    yield { type: "started", turn, persona };
    await Promise.race([thinking, aborted(request.signal)]);
    if (!request.signal.aborted) {
      const speaker = { kind: "persona" as const, id: persona };
      yield { type: "events", events: [{ type: "message", id: newId(), speaker, text: "收到啦" }] };
    }
    yield { type: "ended", turn };
  })();
};

/** A chat of one's greeting, which says nothing. */
const greeting: ChatTurn = (request) =>
  (async function* () {
    const turn = newId();
    yield { type: "started", turn, persona: request.persona };
    yield { type: "ended", turn };
  })();

const hear: ChatHear = async (request, files) => {
  await hearing;
  const audio = await files.saveAttachment(request.clip.bytes, request.clip.mime);
  return {
    type: "message",
    id: newId(),
    speaker: { kind: "user" },
    text: "我回来了",
    modality: "voice",
    attachments: [audio],
  };
};

/** Everything `live` streamed from its start, once it has ended. */
async function linesOf(live: LiveTurn): Promise<ChatStreamLine[]> {
  await live.ended;
  const text = await new Response(live.stream()).text();
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as ChatStreamLine);
}

/** Reads `live` until a line passes `check`; none of it waits on a timer. */
async function until(live: LiveTurn, check: (line: ChatStreamLine) => boolean): Promise<void> {
  const reader = live.stream().getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`the stream ended first: ${text}`);
    text += decoder.decode(value, { stream: true });
    const lines = text.split("\n").filter((line) => line !== "");
    if (lines.some((line) => check(JSON.parse(line) as ChatStreamLine))) {
      await reader.cancel();
      return;
    }
  }
}

/** The stream's lines, each events line as its seqs and types. */
function shape(lines: readonly ChatStreamLine[]): string[] {
  return lines.map((line) =>
    line.type === "events"
      ? `events ${line.events.map((event) => `${event.seq}:${event.type}`).join(",")}`
      : line.type,
  );
}

/** Each viewer line's text and each event's type, in order. */
function brief(events: readonly ChatEvent[]): string[] {
  return events.map((event) =>
    event.type === "message" && event.speaker.kind === "user" ? event.text : event.type,
  );
}

/**
 * Whether an answer still waits: its timer is the runner's only one, and the answer's first step
 * once it stops waiting, reading the log, isn't on the fake clock.
 */
const holding = () => vi.getTimerCount() === 1;

let logs: CapturedLogs;
let runner: ChatRunner;

beforeEach(() => {
  logs = captureLogs();
  for (const [id, yaml] of Object.entries(PERSONAS)) {
    mkdirSync(join(dataHome(), "personas", id), { recursive: true });
    writeFileSync(join(dataHome(), "personas", id, "persona.yaml"), yaml);
  }
  resetSettings();
  answers = [];
  thinking = Promise.resolve();
  hearing = Promise.resolve();
});

afterEach(() => {
  logs.restore();
  rmSync(ROOT(), { recursive: true, force: true });
  for (const id of Object.keys(PERSONAS)) {
    rmSync(join(dataHome(), "personas", id), { recursive: true, force: true });
  }
  resetSettings();
});

describe("a group's answer, while the viewer types", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    runner = new ChatRunner({ root: ROOT(), answer, turn: greeting, hear });
  });

  afterEach(async () => {
    await runner.shutdown();
    vi.useRealTimers();
  });

  test("waits for the viewer to be quiet, and the lines sent meanwhile join one answer to the newest", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    await vi.advanceTimersByTimeAsync(HOLD_MS - 100);
    expect(await runner.send(id, "今天播什么")).toBe(live);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 100);
    expect(await runner.send(id, "想听你唱歌")).toBe(live);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 100);
    expect(holding()).toBe(true);
    // It counts as a reply under way: GET live streams it, and the list shows the chat active.
    expect(runner.live(id)).toBe(live);
    expect((await runner.list()).find((chat) => chat.id === id)?.active).toBe(true);

    await vi.advanceTimersByTimeAsync(100);
    expect(shape(await linesOf(live))).toEqual([
      "events 1:message",
      "events 2:message",
      "events 3:message",
      "events 4:decision",
      "started",
      "events 5:message",
      "ended",
    ]);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.after).toBe(3);
    expect(answers[0]?.owed).toBeUndefined();
    expect(brief(answers[0]?.chat.events ?? [])).toEqual(["在吗", "今天播什么", "想听你唱歌"]);
    expect(runner.live(id)).toBeNull();
    expect((await runner.list()).find((chat) => chat.id === id)?.active).toBe(false);
  });

  test("a typing signal holds it back as a line does, and changes nothing once it runs", async () => {
    const id = await runner.create([ANN, BEA]);
    thinking = new Promise(() => {});
    const live = await runner.send(id, "在吗");
    await vi.advanceTimersByTimeAsync(1000);
    await runner.typing(id);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(holding()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(holding()).toBe(false);
    await until(live, (line) => line.type === "started");
    expect(answers).toHaveLength(1);

    await runner.typing(id);
    await vi.advanceTimersByTimeAsync(MAX_HOLD_MS);
    expect(answers[0]?.signal.aborted).toBe(false);
    expect(runner.live(id)).toBe(live);
  });

  test("a signal that never stops holds it MAX_HOLD_MS from the first line at most", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    for (let at = 1000; at < MAX_HOLD_MS; at += 1000) {
      await vi.advanceTimersByTimeAsync(1000);
      await runner.typing(id);
    }
    await vi.advanceTimersByTimeAsync(999);
    await runner.typing(id);
    expect(holding()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(holding()).toBe(false);
    await live.ended;
    expect(answers.map(({ after }) => after)).toEqual([1]);
  });

  test("once it runs, a new line stops it as before, owing the line, and waits in turn", async () => {
    const id = await runner.create([ANN, BEA]);
    thinking = new Promise(() => {});
    const first = await runner.send(id, "在吗");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await until(first, (line) => line.type === "started");
    const second = await runner.send(id, "算了");
    expect(second).not.toBe(first);
    expect(answers[0]?.signal.aborted).toBe(true);
    expect(answers).toHaveLength(1);
    thinking = Promise.resolve();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await second.ended;
    expect(answers.map(({ after, owed }) => [after, owed])).toEqual([
      [1, undefined],
      [3, [{ line: 1, replies: [{ persona: ANN, mode: "text" }] }]],
    ]);
  });

  test("a voice message being heard as it would start joins it first", async () => {
    const id = await runner.create([ANN, BEA]);
    const heard = deferred();
    hearing = heard.promise;
    const live = await runner.send(id, "在吗");
    const voiced = runner.sendVoice(id, CLIP);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(answers).toEqual([]);
    heard.resolve();
    expect(await voiced).toBe(live);
    // Heard just now, so the viewer has been quiet no time at all.
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(holding()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await live.ended;
    expect(answers.map(({ after, owed }) => [after, owed])).toEqual([[2, undefined]]);
    expect(brief(answers[0]?.chat.events ?? [])).toEqual(["在吗", "我回来了"]);
  });

  test("stop cancels it: no one is asked, nothing is owed, and no timer is left", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    await runner.send(id, "还在吗");
    await runner.stop(id);
    expect(shape(await linesOf(live))).toEqual(["events 1:message", "events 2:message"]);
    expect(answers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(runner.live(id)).toBeNull();

    const next = await runner.send(id, "好吧");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await next.ended;
    expect(answers.map(({ after, owed }) => [after, owed])).toEqual([[3, undefined]]);
  });

  test("a call cancels it, and nothing is owed after the call", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    const call = await runner.startCall(id, ANN);
    await live.ended;
    expect(answers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(brief((await runner.read(id)).events)).toEqual(["在吗", "call-started"]);
    await call.onEnded("hangup");

    const next = await runner.send(id, "挂了");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await next.ended;
    expect(answers.map(({ after, owed }) => [after, owed])).toEqual([[4, undefined]]);
  });

  test("a delete cancels it", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    await runner.remove(id);
    await live.ended;
    expect(answers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("shutdown cancels it", async () => {
    const id = await runner.create([ANN, BEA]);
    const live = await runner.send(id, "在吗");
    await runner.shutdown();
    await live.ended;
    expect(answers).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("with the chat's setting off, each line is answered as it lands, as before", async () => {
    const id = await runner.create([ANN, BEA]);
    await runner.changeSettings(id, { waitWhileTyping: false });
    thinking = new Promise(() => {});
    const first = await runner.send(id, "在吗");
    await until(first, (line) => line.type === "started");
    expect(vi.getTimerCount()).toBe(0);
    thinking = Promise.resolve();
    const second = await runner.send(id, "算了");
    await second.ended;
    expect(answers.map(({ after, owed }) => [after, owed])).toEqual([
      [2, undefined],
      [4, [{ line: 2, replies: [{ persona: ANN, mode: "text" }] }]],
    ]);

    await runner.changeSettings(id, { waitWhileTyping: true });
    await runner.send(id, "又来了");
    expect(vi.getTimerCount()).toBe(1);
  });

  test("a chat of one never waits", async () => {
    const id = await runner.create([ANN]);
    await runner.live(id)?.ended;
    const live = await runner.send(id, "在吗");
    expect(vi.getTimerCount()).toBe(0);
    await live.ended;
    expect(answers.map(({ after }) => after)).toEqual([1]);
  });
});

describe("the routes", () => {
  async function serve(): Promise<{
    call(method: string, path: string, body?: unknown): Promise<Response>;
    stop(): Promise<void>;
  }> {
    runner = new ChatRunner({ root: ROOT(), answer, turn: greeting, hear });
    const router = createLocalRouter(
      chatsRoutes(() => runner),
      () => "bearer",
    );
    const server = await serveRoutes({ "/api/local/*": router });
    return {
      call: (method, path, body) =>
        fetch(`${server.url}/api/local${path}`, {
          method,
          ...(body === undefined
            ? {}
            : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
        }),
      stop: async () => {
        await runner.shutdown();
        await server.stop();
      },
    };
  }

  async function errorCode(response: Response): Promise<[number, string]> {
    const body = (await response.json()) as { error: { code: string } };
    return [response.status, body.error.code];
  }

  test("POST typing tells the runner, answering 204; 400 for a bad id, 404 for no chat", async () => {
    const server = await serve();
    try {
      const id = await runner.create([ANN, BEA]);
      const typing = vi.spyOn(runner, "typing");
      const told = await server.call("POST", `/chats/${id}/typing`);
      expect([told.status, await told.text()]).toEqual([204, ""]);
      expect(typing).toHaveBeenCalledWith(id);
      expect(await errorCode(await server.call("POST", "/chats/nope/typing"))).toEqual([
        400,
        "bad-request",
      ]);
      expect(await errorCode(await server.call("POST", `/chats/${newId()}/typing`))).toEqual([
        404,
        "unknown-chat",
      ]);
    } finally {
      await server.stop();
    }
  });

  test("POST typing needs a session, as its neighbours do", async () => {
    runner = new ChatRunner({ root: ROOT(), answer, turn: greeting, hear });
    const router = createLocalRouter(
      chatsRoutes(() => runner),
      () => null,
    );
    const server = await serveRoutes({ "/api/local/*": router });
    try {
      const id = await runner.create([ANN, BEA]);
      const response = await fetch(`${server.url}/api/local/chats/${id}/typing`, {
        method: "POST",
      });
      expect(await errorCode(response)).toEqual([401, "unauthorized"]);
    } finally {
      await runner.shutdown();
      await server.stop();
    }
  });

  test("PATCH keeps waitWhileTyping as a settings event, and takes nothing but true or false", async () => {
    const server = await serve();
    try {
      const id = await runner.create([ANN, BEA]);
      const patch = (body: unknown) => server.call("PATCH", `/chats/${id}`, body);
      for (const waitWhileTyping of [false, true]) {
        const response = await patch({ waitWhileTyping });
        expect([response.status, await response.json()]).toEqual([200, { ok: true }]);
      }
      expect((await runner.read(id)).events).toEqual([
        { seq: 1, at: expect.any(Number), type: "settings", waitWhileTyping: false },
        { seq: 2, at: expect.any(Number), type: "settings", waitWhileTyping: true },
      ]);
      for (const body of [
        { waitWhileTyping: "false" },
        { waitWhileTyping: 0 },
        { waitWhileTyping: null },
        { waitWhileTyping: true, chainLimit: 1 },
      ]) {
        expect([body, await errorCode(await patch(body))]).toEqual([body, [400, "bad-request"]]);
      }
      expect((await runner.read(id)).events).toHaveLength(2);
    } finally {
      await server.stop();
    }
  });
});
