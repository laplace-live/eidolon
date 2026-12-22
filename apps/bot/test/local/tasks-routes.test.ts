// /api/local/tasks over a manager on a scripted mind, with no network: each route's answers and
// refusals, the events stream, what PUT settings tells the tasks, and status' count. The booted
// server's guard, boot and stop are in tasks-server.test.ts.
import "../../../../packages/config/test/isolated-guard.ts";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  newTaskId,
  readSnapshot,
  type TaskChat,
  type TaskSnapshot,
  tasksDir,
} from "@eidolon/assistant";
import {
  assistantSettings,
  dataHome,
  installSettings,
  newId,
  resetSettings,
  withPersona,
} from "@eidolon/config";
import { acquireLock } from "@eidolon/config/lock";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { RouteHandler } from "../../src/app.ts";
import type { ErrorBody, TasksResponse } from "../../src/local/api.ts";
import { createLocalRouter, type LocalApp } from "../../src/local/router.ts";
import { settingsRoutes } from "../../src/local/routes/settings.ts";
import { tasksRoutes } from "../../src/local/routes/tasks.ts";
import { buildStatus, type StatusDeps } from "../../src/local/status.ts";
import type { TaskManager } from "../../src/local/tasks/manager.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { deferred } from "../fakes.ts";
import { type ServedRoutes, serveRoutes } from "../serve.ts";
import {
  asked,
  bash,
  call as callOf,
  calls,
  held,
  onDisk,
  reach,
  says,
  taskBench,
  types,
  until,
} from "./tasks-harness.ts";

// Taken before the bench's fetch that fails: the tests' own requests go to their servers through it.
const realFetch = globalThis.fetch;
const bench = taskBench("ask");
const folder = (name: string) => join(bench.work, name);

const AUTH = "Bearer test-secret";
const CHAT = newId();
const ORIGIN: TaskChat = { id: CHAT, persona: "milky-green", call: "call-1" };
const ELSEWHERE: TaskChat = { id: newId(), persona: "milky-green", call: "call-2" };

const app: LocalApp = {
  port: () => 0,
  activeCalls: () => 0,
  restart: () => {},
  onStop: () => {},
  memoryAdmin: () => null,
};

const servers: Promise<ServedRoutes>[] = [];

beforeEach(() => {
  ensureDataHome();
  installSettings();
});

afterEach(async () => {
  for (const server of servers.splice(0)) await (await server).stop();
  rmSync(join(dataHome(), "settings.yaml"), { force: true });
  resetSettings();
});

interface Init {
  readonly body?: unknown;
  /** Sent as it is, in place of `body`. */
  readonly raw?: string;
  readonly auth?: boolean;
}

interface Served {
  readonly tasks: TaskManager;
  call(method: string, path: string, init?: Init): Promise<Response>;
}

/** The task routes and PUT settings, as the local router serves them to the session. */
function serve(tasks: TaskManager, told: Parameters<typeof settingsRoutes>[1] = tasks): Served {
  const router: RouteHandler = createLocalRouter(
    [...settingsRoutes(app, told), ...tasksRoutes(tasks)],
    (request) => (request.headers.get("authorization") === AUTH ? "bearer" : null),
  );
  const listening = serveRoutes({ "/api/local/*": router });
  servers.push(listening);
  return {
    tasks,
    async call(method, path, init = {}) {
      const server = await listening;
      const headers: Record<string, string> = init.auth === false ? {} : { authorization: AUTH };
      let body: string | undefined;
      if (init.raw !== undefined || init.body !== undefined) {
        headers["content-type"] = "application/json";
        body = init.raw ?? JSON.stringify(init.body);
      }
      return realFetch(`${server.url}${path}`, { method, headers, body });
    },
  };
}

async function refusal(response: Response): Promise<[number, string]> {
  const body = (await response.json()) as ErrorBody;
  return [response.status, body.error.code];
}

async function json<T>(response: Response): Promise<[number, T]> {
  return [response.status, (await response.json()) as T];
}

async function ids(response: Response): Promise<string[]> {
  expect(response.status).toBe(200);
  return ((await response.json()) as TasksResponse).tasks.map((task) => task.id);
}

const transcriptPath = (id: string) => join(tasksDir(), id, "transcript.jsonl");

describe("GET tasks", () => {
  test("lists the app's tasks newest first, or one chat's, and never laplace-task's", async () => {
    await bench.seed({ chat: undefined, status: "succeeded", createdAt: bench.clock + 60_000 });
    const { call, tasks } = serve(bench.manager());
    const first = await tasks.start({ goal: "First", folder: folder("1") }, ORIGIN, "Owner: 好");
    bench.clock += 1000;
    const second = await tasks.start({ goal: "Second", folder: folder("2") }, ELSEWHERE);
    bench.clock += 1000;
    const third = await tasks.start({ goal: "Third", folder: folder("3") }, ORIGIN);

    expect(await ids(await call("GET", "/api/local/tasks"))).toEqual([
      third.id,
      second.id,
      first.id,
    ]);
    expect(await ids(await call("GET", `/api/local/tasks?chat=${CHAT}`))).toEqual([
      third.id,
      first.id,
    ]);
    expect(await ids(await call("GET", `/api/local/tasks?chat=${newId()}`))).toEqual([]);
    // What was said before each is GET :id's alone.
    expect(first.asked).toEqual(["Owner: 好"]);
    const [, listed] = await json<TasksResponse>(await call("GET", "/api/local/tasks"));
    expect(listed.tasks.filter((task) => "asked" in task)).toEqual([]);
    for (const chat of ["", "chat-1", CHAT.toUpperCase()]) {
      expect([chat, await refusal(await call("GET", `/api/local/tasks?chat=${chat}`))]).toEqual([
        chat,
        [400, "bad-request"],
      ]);
    }
  });

  test("GET :id answers the task as it stands", async () => {
    const { call, tasks } = serve(bench.manager());
    const { id } = await tasks.start({ goal: "Look", folder: folder("look") }, ORIGIN);
    await until(async () => (await tasks.get(id)).reported === true);
    const got = await call("GET", `/api/local/tasks/${id}`);
    expect(got.headers.get("content-type")).toBe("application/json");
    expect(await json(got)).toEqual([200, await tasks.get(id)]);
  });

  test("every :id route answers 400 for a malformed id, and 404 for an unknown one or laplace-task's", async () => {
    const cli = await bench.seed({ chat: undefined, status: "running" });
    const { call } = serve(bench.manager());
    const routes: readonly [string, string, unknown?][] = [
      ["GET", ""],
      ["GET", "/events"],
      ["POST", "/approve", { answer: "allow" }],
      ["POST", "/continue"],
      ["DELETE", ""],
    ];
    for (const [method, suffix, body] of routes) {
      for (const id of ["nope", newTaskId().toUpperCase(), `${newTaskId()}0`, "a%2Fb"]) {
        const response = await call(method, `/api/local/tasks/${id}${suffix}`, { body });
        expect([method, suffix, id, await refusal(response)]).toEqual([
          method,
          suffix,
          id,
          [400, "bad-request"],
        ]);
      }
      for (const id of [newTaskId(), cli.id]) {
        const response = await call(method, `/api/local/tasks/${id}${suffix}`, { body });
        expect([method, suffix, await refusal(response)]).toEqual([
          method,
          suffix,
          [404, "unknown-task"],
        ]);
      }
    }
    // laplace-task may be running it: nothing here touched it.
    expect(await readSnapshot(join(tasksDir(), cli.id))).toEqual(cli);
    expect(types(cli.id)).toEqual(["brief"]);
  });

  test("every route needs the session", async () => {
    const { call, tasks } = serve(bench.manager());
    bench.minds.script("Private", [calls([bash("b1", "touch x")])]);
    const { id } = await tasks.start({ goal: "Private", folder: folder("p") }, ORIGIN);
    await asked(tasks, id);
    for (const [method, path, body] of [
      ["GET", "/api/local/tasks"],
      ["GET", `/api/local/tasks/${id}`],
      ["GET", `/api/local/tasks/${id}/events`],
      ["POST", `/api/local/tasks/${id}/approve`, { answer: "deny" }],
      ["POST", `/api/local/tasks/${id}/continue`, undefined],
      ["DELETE", `/api/local/tasks/${id}`],
    ] as const) {
      const response = await call(method, path, { body, auth: false });
      expect([method, path, await refusal(response)]).toEqual([
        method,
        path,
        [401, "unauthorized"],
      ]);
    }
    expect((await tasks.get(id)).status).toBe("waiting");
  });
});

describe("GET :id/events", () => {
  test("streams the transcript from an offset, then each entry while the task runs, and ends when it stops", async () => {
    const open = deferred();
    bench.minds.script("Watch", [held(open.promise, says("Watched."))]);
    const { call, tasks } = serve(bench.manager());
    const { id } = await tasks.start({ goal: "Watch", folder: folder("w") }, ORIGIN);
    await until(() => bench.minds.for("Watch").length === 1);

    const live = await call("GET", `/api/local/tasks/${id}/events`);
    expect(live.status).toBe(200);
    expect(live.headers.get("content-type")).toBe("application/x-ndjson");
    const reader = (live.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const typesIn = (text: string) =>
      text
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).type);
    let text = "";
    while (!text.endsWith("\n")) {
      const { value, done } = await reader.read();
      if (done) throw new Error("the stream ended while the task ran");
      text += decoder.decode(value);
    }
    expect(typesIn(text)).toEqual(["brief"]);

    // Still open while the run waits: what it stores next comes down the same stream.
    open.resolve();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect((await tasks.get(id)).status).toBe("succeeded");
    expect(text).toBe(readFileSync(transcriptPath(id), "utf8"));
    expect(typesIn(text)).toEqual(["brief", "assistant", "end"]);

    // From an offset, of a task that no longer runs: the lines after it, and the end.
    const firstLine = Buffer.byteLength(`${text.split("\n")[0]}\n`);
    const rest = await call("GET", `/api/local/tasks/${id}/events?after=${firstLine}`);
    expect([rest.status, await rest.text()]).toEqual([200, text.slice(text.indexOf("\n") + 1)]);
    const size = Buffer.byteLength(text);
    const atEnd = await call("GET", `/api/local/tasks/${id}/events?after=${size}`);
    expect([atEnd.status, await atEnd.text()]).toEqual([200, ""]);

    const past = await call("GET", `/api/local/tasks/${id}/events?after=${size + 1}`);
    expect(await refusal(past)).toEqual([416, "range-not-satisfiable"]);
    for (const after of ["-1", "1.5", "1e3", " 1", "x", "", "1234567890123456"]) {
      const response = await call(
        "GET",
        `/api/local/tasks/${id}/events?after=${encodeURIComponent(after)}`,
      );
      expect([after, await refusal(response)]).toEqual([after, [400, "bad-request"]]);
    }
  });
});

describe("POST :id/approve", () => {
  test("answers the question the card shows; one it no longer asks, or a second answer, is 409", async () => {
    bench.minds.script("Say", [calls([bash("b1", "touch said.txt")]), says("Said it.")]);
    const { call, tasks } = serve(bench.manager());
    const { id } = await tasks.start({ goal: "Say", folder: folder("say") }, ORIGIN);
    const pending = await asked(tasks, id);
    const approve = (body: unknown) => call("POST", `/api/local/tasks/${id}/approve`, { body });
    expect(await refusal(await approve({ answer: "allow", pending: newId() }))).toEqual([
      409,
      "nothing-pending",
    ]);
    const allowed = await approve({ answer: "allow", pending: pending.id });
    expect(await json(allowed)).toEqual([200, expect.objectContaining({ status: "running" })]);
    expect(await refusal(await approve({ answer: "allow" }))).toEqual([409, "nothing-pending"]);
    await reach(tasks, id, "succeeded");
  });

  test("a body that isn't an answer is 400, and one over 16 KB 413", async () => {
    bench.minds.script("Pick", [calls([bash("b1", "touch x")])]);
    const { call, tasks } = serve(bench.manager());
    const { id } = await tasks.start({ goal: "Pick", folder: folder("pick") }, ORIGIN);
    await asked(tasks, id);
    const waiting = await tasks.get(id);
    const approve = (init: Init) =>
      call("POST", `/api/local/tasks/${id}/approve`, init).then(refusal);

    expect(await approve({ raw: "{" })).toEqual([400, "bad-json"]);
    expect(await approve({})).toEqual([400, "bad-json"]);
    for (const body of [null, [], { answer: "maybe" }, { answer: "once" }]) {
      expect([body, await approve({ body })]).toEqual([body, [400, "bad-request"]]);
    }
    expect(await approve({ body: { answer: "allow", note: "x".repeat(16 * 1024) } })).toEqual([
      413,
      "payload-too-large",
    ]);
    expect(await tasks.get(id)).toEqual(waiting);
  });
});

describe("POST :id/continue", () => {
  test("goes on with an interrupted task, and refuses any other, or while tasks can't run", async () => {
    const { id } = await bench.seed({ status: "interrupted", held: true });
    const { call, tasks } = serve(bench.manager());
    const proceed = (of: string) => call("POST", `/api/local/tasks/${of}/continue`);

    bench.settings = { ...bench.settings, enabled: false };
    expect(await refusal(await proceed(id))).toEqual([409, "assistant-off"]);
    bench.settings = { ...bench.settings, enabled: true };
    bench.problem = "OpenRouter needs a model: set ASSISTANT_MODEL";
    const notReady = await proceed(id);
    expect([notReady.status, ((await notReady.json()) as ErrorBody).error]).toEqual([
      409,
      { code: "assistant-not-ready", message: bench.problem },
    ]);
    bench.problem = null;
    expect((await tasks.get(id)).status).toBe("interrupted");

    expect(await json(await proceed(id))).toEqual([
      200,
      expect.objectContaining({ status: "running" }),
    ]);
    await reach(tasks, id, "succeeded");
    expect(await refusal(await proceed(id))).toEqual([409, "not-interrupted"]);
  });
});

describe("DELETE :id", () => {
  test("stops a live task, even with Assistant Mode off, and answers an ended one as it is", async () => {
    bench.minds.script("Stop me", [held(new Promise(() => {}))]);
    const { call, tasks } = serve(bench.manager());
    const { id } = await tasks.start({ goal: "Stop me", folder: folder("s") }, ORIGIN);
    await until(() => bench.minds.for("Stop me").length === 1);

    bench.settings = { ...bench.settings, enabled: false };
    const [status, stopped] = await json<TaskSnapshot>(
      await call("DELETE", `/api/local/tasks/${id}`),
    );
    expect(status).toBe(200);
    expect(stopped).toMatchObject({ status: "cancelled", outcome: { status: "cancelled" } });
    expect(bench.minds.for("Stop me")[0]?.signal.aborted).toBe(true);

    const [again, ended] = await json<TaskSnapshot>(await call("DELETE", `/api/local/tasks/${id}`));
    expect([again, ended.status, ended.endedAt]).toEqual([200, "cancelled", stopped.endedAt]);
  });

  test("while laplace-task holds a task, continue and Stop answer 409 task-locked", async () => {
    const { id } = await bench.seed({ status: "interrupted", held: true });
    const { call, tasks } = serve(bench.manager());
    const release = acquireLock(`task:${id}`, "laplace-task");
    try {
      expect(await refusal(await call("POST", `/api/local/tasks/${id}/continue`))).toEqual([
        409,
        "task-locked",
      ]);
      expect(await refusal(await call("DELETE", `/api/local/tasks/${id}`))).toEqual([
        409,
        "task-locked",
      ]);
    } finally {
      release();
    }
    expect((await tasks.get(id)).status).toBe("interrupted");
  });
});

describe("PUT settings", () => {
  /** The routes over a manager on the installed settings, and what they told it. */
  function served() {
    const tasks = bench.manager({ settings: assistantSettings });
    const told: unknown[] = [];
    const { call } = serve(tasks, {
      modeChanged(enabled) {
        told.push(enabled);
        return tasks.modeChanged(enabled);
      },
      permissionsChanged(chat) {
        told.push(["permissions", chat]);
        tasks.permissionsChanged(chat);
      },
    });
    const put = async (values: Record<string, unknown>) => {
      const response = await call("PUT", "/api/local/settings", { body: { scope: "app", values } });
      expect(response.status).toBe(200);
    };
    return { tasks, told, put };
  }

  test("turning Assistant Mode off stops every live task before it answers; nothing else does", async () => {
    const { tasks, told, put } = served();
    bench.minds.script("Running", [held(new Promise(() => {}))]);
    bench.minds.script("Waiting", [calls([bash("b1", "touch x")])]);
    await put({ "assistant.permissions": "ask" });
    const running = await tasks.start({ goal: "Running", folder: folder("r") }, ORIGIN);
    await until(() => bench.minds.for("Running").length === 1);
    const waiting = await tasks.start({ goal: "Waiting", folder: folder("w") }, ELSEWHERE);
    await asked(tasks, waiting.id);

    told.length = 0;
    await put({ "assistant.spendPauseUsd": 2 });
    expect(told).toEqual([]);
    expect((await tasks.get(running.id)).status).toBe("running");

    await put({ "assistant.enabled": false });
    expect(told).toEqual([false]);
    for (const { id } of [running, waiting]) {
      expect(await onDisk(id)).toMatchObject({
        status: "cancelled",
        outcome: { status: "cancelled" },
      });
    }
    expect(bench.minds.for("Running")[0]?.signal.aborted).toBe(true);

    // Only a change of the mode the server runs with is news.
    await put({ "assistant.enabled": false });
    await put({ "assistant.enabled": true });
    expect(told).toEqual([false, true]);
    vi.stubEnv("ASSISTANT_ENABLED", "true");
    await put({ "assistant.enabled": false });
    expect(assistantSettings().enabled).toBe(true);
    expect(told).toEqual([false, true]);
  });

  test("a level that no longer asks lets a task her turn started go on; one that asks again holds its next call", async () => {
    const { tasks, told, put } = served();
    const open = deferred();
    bench.minds.script("Wait", [
      calls([bash("b1", "touch x")]),
      held(open.promise, calls([bash("b2", "touch y")])),
    ]);
    await put({ "assistant.permissions": "ask" });
    const { id } = await withPersona(ORIGIN.persona, () =>
      tasks.start({ goal: "Wait", folder: folder("w") }, ORIGIN),
    );
    expect(await asked(tasks, id)).toMatchObject({ call: "b1" });

    told.length = 0;
    await put({ "assistant.permissions": "ask" });
    expect(told).toEqual([]);
    await put({ "assistant.permissions": "full" });
    expect(told).toEqual([["permissions", undefined]]);
    await until(() => bench.minds.for("Wait").length === 2);
    await put({ "assistant.permissions": "ask" });
    open.resolve();
    expect(await asked(tasks, id)).toMatchObject({ call: "b2" });
  });
});

describe("GET status", () => {
  test("assistant.running counts the app's tasks that are running, not one that waits", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    const open = deferred();
    bench.minds.script("Busy", [held(open.promise)]);
    bench.minds.script("Asks", [calls([callOf("w1", "write", { path: "/etc/x", content: "x" })])]);
    const { tasks } = serve(bench.manager());
    const deps: StatusDeps = {
      fetch: (async () => {
        throw new Error("status probed the network");
      }) as unknown as typeof fetch,
      now: Date.now,
    };
    expect(buildStatus(app, deps, tasks).assistant.running).toBe(0);

    const { id } = await tasks.start({ goal: "Busy", folder: folder("busy") }, ORIGIN);
    const asks = await tasks.start({ goal: "Asks", folder: folder("asks") }, ORIGIN);
    await asked(tasks, asks.id);
    expect(buildStatus(app, deps, tasks).assistant).toEqual({
      enabled: true,
      ready: true,
      problem: null,
      running: 1,
      search: { on: true, problem: null },
      kinds: { quick: null, coding: null, research: null },
    });
    open.resolve();
    await reach(tasks, id, "succeeded");
    expect(buildStatus(app, deps, tasks).assistant.running).toBe(0);
  });
});
