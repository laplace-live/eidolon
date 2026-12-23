// Push notifications on the owner's computer: a paired phone registers through its tunnel, and the
// notifier tells it of her replies and tasks, sealed, by the rules the desktop app's watchers have.
// A fake Relay takes the pushes; nothing reaches a network.
import "../../../../packages/config/test/isolated-guard.ts";
import { createDecipheriv, randomBytes, webcrypto } from "node:crypto";
import { rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tasksDir } from "@eidolon/assistant";
import type { ChatEvent } from "@eidolon/chat";
import { activePersona, dataHome, newId } from "@eidolon/config";
import { Director } from "@eidolon/context";
import { type EngineDeps, type MindChunk, runChat, runTurn } from "@eidolon/engine";
import {
  parsePairingInput,
  performPairingHandshake,
  SubspaceClient,
  type SubspacePushOutcome,
  type SubspacePushRegistration,
  SubspaceStore,
} from "@eidolon/subspace";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type {
  ErrorBody,
  PushNotice,
  PushRegistration,
  TaskPending,
  TaskSnapshot,
} from "../../src/local/api.ts";
import { ChatRunner, type TurnFiles } from "../../src/local/chats/runner.ts";
import {
  PUSH_DELAY_MS,
  PushNotifier,
  type PushNotifierOptions,
} from "../../src/local/push/notifier.ts";
import { sealPush } from "../../src/local/push/seal.ts";
import { TaskManager } from "../../src/local/tasks/manager.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { type Booted, bootFixture, cleanUpBoot } from "./harness.ts";
import { asked, bash, calls, Minds } from "./tasks-harness.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const PERSONA = activePersona().id;
const KEY_A = randomBytes(32);
const KEY_B = randomBytes(32);

/** The notice `sealed` holds; throws for another key's, or one changed since it was sealed. */
function openPush(key: Uint8Array, sealed: string): unknown {
  const bytes = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from("eidolon-push-v1", "utf8"));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  const text = Buffer.concat([
    decipher.update(bytes.subarray(12, bytes.length - 16)),
    decipher.final(),
  ]);
  return JSON.parse(text.toString("utf8"));
}

describe("a sealed push", () => {
  const notice: PushNotice = {
    kind: "message",
    chat: "chat-1",
    seq: 7,
    title: "明前奶绿",
    body: "今天喝什么？😄",
    persona: "milky-green",
  };

  test("opens with the phone's key, and with nothing else", () => {
    const sealed = sealPush(KEY_A, notice);
    expect(openPush(KEY_A, sealed)).toEqual(notice);
    // A new nonce each time.
    expect(sealPush(KEY_A, notice)).not.toBe(sealed);
    expect(() => openPush(KEY_B, sealed)).toThrow();
    const bytes = Buffer.from(sealed, "base64");
    for (const at of [0, 12, bytes.length - 1]) {
      const changed = Buffer.from(bytes);
      changed[at] = (changed[at] as number) ^ 1;
      expect(() => openPush(KEY_A, changed.toString("base64"))).toThrow();
    }
    expect(() => openPush(KEY_A, bytes.subarray(0, 20).toString("base64"))).toThrow();
  });

  test("is laid out as the header says, for a phone that opens it with its own AES-GCM", async () => {
    const bytes = Buffer.from(sealPush(KEY_A, notice), "base64");
    const key = await webcrypto.subtle.importKey("raw", KEY_A, "AES-GCM", false, ["decrypt"]);
    const plain = await webcrypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, 12),
        additionalData: new TextEncoder().encode("eidolon-push-v1"),
        tagLength: 128,
      },
      key,
      bytes.subarray(12),
    );
    expect(JSON.parse(new TextDecoder().decode(plain))).toEqual(notice);
  });
});

function registration(
  grantId: string,
  key: Buffer,
  fields: Partial<SubspacePushRegistration> = {},
): SubspacePushRegistration {
  return {
    grantId,
    platform: "ios",
    token: "ab".repeat(32),
    environment: "production",
    keyB64: key.toString("base64"),
    locale: "en",
    previews: true,
    updatedAt: 1,
    ...fields,
  };
}

/** The test's clock: timers run when `advance` passes them, and never by themselves. */
function fakeClock() {
  let now = 0;
  let last = 0;
  const due = new Map<number, { readonly at: number; readonly run: () => void }>();
  return {
    timers: {
      setTimeout: ((run: () => void, ms: number) => {
        due.set(++last, { at: now + ms, run });
        return last;
      }) as unknown as typeof setTimeout,
      clearTimeout: ((id: number) => {
        due.delete(id);
      }) as unknown as typeof clearTimeout,
    },
    advance(ms: number): void {
      now += ms;
      for (const [id, timer] of [...due]) {
        if (timer.at > now) continue;
        due.delete(id);
        timer.run();
      }
    },
  };
}

interface Sent {
  readonly grantId: string;
  readonly platform: string;
  readonly token: string;
  readonly environment?: string;
  readonly notice: PushNotice;
}

/** A notifier over fake phones and a fake Relay, which opens each push as its phone would. */
function harness(
  phones: SubspacePushRegistration[],
  overrides: Partial<PushNotifierOptions> = {},
  outcome: (grantId: string) => SubspacePushOutcome = () => "sent",
) {
  const clock = fakeClock();
  const sent: Sent[] = [];
  const read = new Set<string>();
  const notifier = new PushNotifier({
    registrations: () => phones,
    remove: (grantId, token) => {
      const at = phones.findIndex((phone) => phone.grantId === grantId && phone.token === token);
      if (at !== -1) phones.splice(at, 1);
    },
    send: async ({ e, ...push }) => {
      const phone = phones.find(({ grantId }) => grantId === push.grantId);
      if (phone === undefined) throw new Error(`no phone holds grant ${push.grantId}`);
      const notice = openPush(Buffer.from(phone.keyB64, "base64"), e) as PushNotice;
      sent.push({ ...push, notice });
      return outcome(push.grantId);
    },
    unread: async (chat, seq) => !read.has(`${chat}:${seq}`),
    chat: async (id) => ({ id, title: null, participants: [PERSONA] }),
    names: (id) => ({ name: id === PERSONA ? "明前奶绿" : id, shortName: id }),
    timers: clock.timers,
    ...overrides,
  });
  cleanups.push(() => notifier.stop());
  /** Runs the timers `ms` passes, then lets every notice they started finish. */
  const advance = async (ms = PUSH_DELAY_MS) => {
    clock.advance(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { notifier, sent, read, advance };
}

let seq = 0;

type Message = Extract<ChatEvent, { type: "message" }>;

function herLine(text: string, fields: Partial<Message> = {}): Message {
  seq += 1;
  return {
    seq,
    at: 1,
    type: "message",
    id: `m-${seq}`,
    speaker: { kind: "persona", id: PERSONA },
    text,
    ...fields,
  };
}

function task(fields: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    v: 1,
    id: "task-1",
    createdAt: 1,
    status: "running",
    chat: { id: "chat-1", persona: PERSONA, call: "call-1" },
    brief: { goal: "Sort my photos", deliverable: "Sorted", folder: "/photos", check: "Dated" },
    model: { account: "openrouter", model: "test/model" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
    ...fields,
  };
}

describe("the notifier's chat notices", () => {
  test("go to each phone in its language once the delay passes, with her words only where asked", async () => {
    const phones = [
      registration("grant-en", KEY_A),
      registration("grant-zh", KEY_B, {
        platform: "android",
        token: "fcm:token",
        environment: undefined,
        locale: "zh-Hans",
        previews: false,
      }),
    ];
    const { notifier, sent, advance } = harness(phones);
    const line = herLine("[laughing] 哈哈，今天喝<emphasis>奶绿</emphasis>吧。");
    notifier.chatStored("chat-1", [
      line,
      // Neither a viewer's line, a call's turn nor a reply cut short tells anything.
      herLine("hi", { speaker: { kind: "user" } }),
      herLine("on a call", { modality: "call" }),
      herLine("cut sh", { interrupted: true }),
      herLine("[break]"),
    ]);

    await advance(PUSH_DELAY_MS - 1);
    expect(sent).toEqual([]);
    await advance(1);
    const message = { kind: "message", chat: "chat-1", seq: line.seq, persona: PERSONA };
    expect(sent).toEqual([
      {
        grantId: "grant-en",
        platform: "ios",
        token: "ab".repeat(32),
        environment: "production",
        notice: { ...message, title: "明前奶绿", body: "😆 哈哈，今天喝奶绿吧。" },
      },
      {
        grantId: "grant-zh",
        platform: "android",
        token: "fcm:token",
        notice: { ...message, title: "明前奶绿", body: "新消息" },
      },
    ]);
  });

  test("leave out a reply the owner read within the delay", async () => {
    const { notifier, sent, read, advance } = harness([registration("grant-en", KEY_A)]);
    const seen = herLine("你来啦");
    notifier.chatStored("chat-1", [seen]);
    await advance(PUSH_DELAY_MS / 2);
    read.add(`chat-1:${seen.seq}`);
    const unseen = herLine("还在吗？");
    notifier.chatStored("chat-1", [unseen]);
    await advance(PUSH_DELAY_MS / 2);
    expect(sent).toEqual([]);
    await advance(PUSH_DELAY_MS / 2);
    expect(sent.map(({ notice }) => notice)).toMatchObject([{ seq: unseen.seq, body: "还在吗？" }]);
  });

  test("name a group chat, and stand in for a voice message or photos with no words", async () => {
    const phones = [
      registration("grant-en", KEY_A, { previews: false }),
      registration("grant-zh", KEY_B, { locale: "zh-Hans" }),
    ];
    const group = [PERSONA, "nana7mi"];
    const { notifier, sent, advance } = harness(phones, {
      chat: async (id) => ({ id, title: id === "titled" ? " 茶话会 " : null, participants: group }),
      names: (id) =>
        id === PERSONA
          ? { name: "明前奶绿", shortName: "奶绿" }
          : { name: "七海Nana7mi", shortName: "" },
    });
    const image = { kind: "image", name: "a.png", mime: "image/png" } as const;
    notifier.chatStored("untitled", [herLine("", { modality: "voice" })]);
    notifier.chatStored("titled", [herLine("", { attachments: [image] })]);
    notifier.chatStored("titled", [herLine("", { attachments: [image, image] })]);
    notifier.chatStored("titled", [herLine("x".repeat(200))]);
    await advance();

    expect(sent.map(({ grantId, notice }) => [grantId, notice.title, notice.body])).toEqual([
      ["grant-en", "奶绿, 七海Nana7mi", "New message"],
      ["grant-zh", "明前奶绿", "[语音消息]"],
      ["grant-en", "茶话会", "New message"],
      ["grant-zh", "明前奶绿", "[照片]"],
      ["grant-en", "茶话会", "New message"],
      ["grant-zh", "明前奶绿", "[2 张照片]"],
      ["grant-en", "茶话会", "New message"],
      ["grant-zh", "明前奶绿", `${"x".repeat(120)}…`],
    ]);
    for (const { notice } of sent) expect(notice).toMatchObject({ persona: PERSONA, group });
  });

  test("forget a phone whose token is gone, and keep telling the rest", async () => {
    const phones = [registration("grant-dead", KEY_A), registration("grant-live", KEY_B)];
    const { notifier, sent, advance } = harness(phones, {}, (grantId) =>
      grantId === "grant-dead" ? "unregistered" : "sent",
    );
    notifier.chatStored("chat-1", [herLine("一")]);
    await advance();
    expect(sent.map(({ grantId }) => grantId)).toEqual(["grant-dead", "grant-live"]);
    expect(phones.map(({ grantId }) => grantId)).toEqual(["grant-live"]);

    notifier.chatStored("chat-1", [herLine("二")]);
    await advance();
    expect(sent.map(({ grantId }) => grantId)).toEqual(["grant-dead", "grant-live", "grant-live"]);
  });

  test("keep a phone the Relay couldn't reach, refused or had no credentials for", async () => {
    for (const outcome of [
      "offline",
      "failed",
      "rejected",
      "unconfigured",
      "rate-limited",
    ] as const) {
      const phones = [registration("grant-en", KEY_A)];
      const { notifier, sent, advance } = harness(phones, {}, () => outcome);
      notifier.chatStored("chat-1", [herLine("在吗")]);
      await advance();
      expect(sent).toHaveLength(1);
      expect(phones).toHaveLength(1);
    }
  });
});

describe("the notifier's task notices", () => {
  const pending: TaskPending = {
    kind: "approval",
    id: "ask-1",
    at: 1,
    call: "b1",
    action: { kind: "command", command: "npm publish" },
  };
  const approval = { status: "waiting", pending } as const;

  test("tell of a task that newly waits on the owner, or ended, and of nothing at its start", async () => {
    const phones = [
      registration("grant-en", KEY_A),
      registration("grant-zh", KEY_B, { locale: "zh-Hans", previews: false }),
    ];
    const { notifier, sent, advance } = harness(phones);
    // Before start() nothing is known, and what start() is given is the baseline.
    notifier.taskChanged(task({ id: "early", ...approval }));
    notifier.start([
      task({ id: "old-wait", ...approval }),
      task({ id: "old-end", status: "failed" }),
    ]);
    notifier.taskChanged(task({ id: "old-wait", ...approval, spentUsd: 1 }));
    notifier.taskChanged(task({ id: "old-end", status: "failed", reported: true }));
    await advance();
    expect(sent).toEqual([]);

    const goal = `Sort my photos\n${"y".repeat(100)}`;
    const waiting = task({ ...approval, brief: { ...task().brief, goal } });
    notifier.taskChanged(waiting);
    // The same wait again, with a field the key leaves out, tells nothing more.
    notifier.taskChanged({ ...waiting, spentUsd: 0.2 });
    await advance();
    const waits = { kind: "task", task: "task-1", chat: "chat-1", state: "waiting" };
    expect(sent.map(({ notice }) => notice)).toEqual([
      {
        ...waits,
        title: "明前奶绿",
        body: `A task needs you\nSort my photos ${"y".repeat(65)}…`,
      },
      { ...waits, title: "明前奶绿", body: "有任务在等你" },
    ]);

    sent.length = 0;
    notifier.taskChanged(task({ status: "running" }));
    notifier.taskChanged(
      task({ status: "waiting", pending: { kind: "spend", id: "ask-2", at: 2, spentUsd: 1 } }),
    );
    await advance();
    notifier.taskChanged(task({ status: "succeeded" }));
    await advance();
    expect(sent.map(({ notice }) => [notice.kind === "task" && notice.state, notice.body])).toEqual(
      [
        ["waiting", "A task needs you\nSort my photos"],
        ["waiting", "有任务在等你"],
        ["ended", "A task finished\nSort my photos"],
        ["ended", "任务结束了"],
      ],
    );
  });

  test("leave out a wait the owner answered within the delay", async () => {
    const { notifier, sent, advance } = harness([registration("grant-en", KEY_A)]);
    notifier.start([]);
    notifier.taskChanged(task(approval));
    await advance(PUSH_DELAY_MS / 2);
    notifier.taskChanged(task({ status: "running" }));
    await advance(PUSH_DELAY_MS);
    expect(sent).toEqual([]);

    // A new question in place of the first is another wait.
    notifier.taskChanged(task(approval));
    await advance(PUSH_DELAY_MS / 2);
    notifier.taskChanged(task({ status: "waiting", pending: { ...pending, id: "ask-2" } }));
    await advance(PUSH_DELAY_MS / 2);
    expect(sent).toEqual([]);
    await advance(PUSH_DELAY_MS / 2);
    expect(sent.map(({ notice }) => notice.body)).toEqual(["A task needs you\nSort my photos"]);
  });
});

const DONE: MindChunk = { type: "done", finishReason: "stop" };

describe("the notifier in the server", () => {
  test("hears her replies from the chats' own log, and reads their read marks", async () => {
    ensureDataHome();
    const replies = ["你好呀", "嗯，读过了", "这句还没读"];
    const deps = (files: TurnFiles): EngineDeps => ({
      createMind: () => ({
        async *stream() {
          yield { type: "text", text: replies.shift() ?? "嗯" } satisfies MindChunk;
          yield DONE;
        },
      }),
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
      newId,
      speech: {
        canSpeak: () => false,
        synthesize: () => Promise.reject(new Error("no voice here")),
        transcribe: () => Promise.reject(new Error("no ears here")),
      },
    });
    const { notifier, sent, advance } = harness([registration("grant-en", KEY_A)], {
      unread: (chat, at) => chats.isUnread(chat, at),
      chat: (id) => chats.store.summary(id),
    });
    const chats: ChatRunner = new ChatRunner({
      root: join(dataHome(), "chats"),
      turn: (request, files) => runTurn(request, deps(files)),
      answer: (request, files) =>
        runChat(request, { ...deps(files), director: new Director(null) }),
      stored: (id, events) => notifier.chatStored(id, events),
    });
    cleanups.push(async () => {
      await chats.shutdown();
      rmSync(join(dataHome(), "chats"), { recursive: true, force: true });
    });
    const said = async (text: string) => {
      const found = (await chats.store.read(chat)).events.find(
        (event) => event.type === "message" && event.text === text,
      );
      if (found === undefined) throw new Error(`she hasn't said ${text}`);
      return found.seq;
    };

    const chat = await chats.create([PERSONA]);
    await vi.waitFor(() => said("你好呀"), { interval: 5 });
    await advance();
    await vi.waitFor(() => expect(sent).toHaveLength(1), { interval: 5 });
    expect(sent[0]?.notice).toEqual({
      kind: "message",
      chat,
      seq: await said("你好呀"),
      title: "明前奶绿",
      body: "你好呀",
      persona: PERSONA,
    });

    await (await chats.send(chat, "在吗", [])).ended;
    await chats.markRead(chat, await said("嗯，读过了"));
    // Its timer runs out before her next line: the owner's own line would mark it read too.
    await advance();
    await (await chats.send(chat, "再说一句", [])).ended;
    await advance();
    await vi.waitFor(() => expect(sent).toHaveLength(2), { interval: 5 });
    expect(sent[1]?.notice).toMatchObject({ seq: await said("这句还没读"), body: "这句还没读" });
  });

  test("hears a task wait and end from the task manager", async () => {
    ensureDataHome();
    for (const [name, value] of [
      ["ASSISTANT_PROVIDER", "openrouter"],
      ["ASSISTANT_MODEL", "test/model"],
    ] as const) {
      const before = process.env[name];
      process.env[name] = value;
      cleanups.push(() => {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
      });
    }
    const { notifier, sent, advance } = harness([registration("grant-en", KEY_A)]);
    const minds = new Minds();
    minds.script("Sort my photos", [calls([bash("b1", "touch sorted")])]);
    const tasks = new TaskManager({
      dataHome: dataHome(),
      builtinSkills: join(dataHome(), "builtin-skills"),
      settings: () => ({
        enabled: true,
        folders: [],
        bash: true,
        spendPauseUsd: 1,
        contextTokens: 128_000,
        permissions: "ask",
      }),
      problem: () => null,
      createMind: minds.createMind,
      report: async () => {},
      changed: (snapshot) => notifier.taskChanged(snapshot),
    });
    cleanups.push(async () => {
      await tasks.stop();
      rmSync(tasksDir(), { recursive: true, force: true });
      rmSync(join(dataHome(), "locks"), { recursive: true, force: true });
    });
    await tasks.boot();
    notifier.start(await tasks.list());

    const origin = { id: "chat-1", persona: PERSONA, call: "call-1" };
    const folder = join(tmpdir(), `eidolon-push-${newId()}`);
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const started = await tasks.start({ goal: "Sort my photos", folder }, origin);
    await asked(tasks, started.id);
    await advance();
    expect(sent.map(({ notice }) => notice)).toEqual([
      {
        kind: "task",
        task: started.id,
        chat: "chat-1",
        title: "明前奶绿",
        body: "A task needs you\nSort my photos",
        state: "waiting",
      },
    ]);

    expect((await tasks.cancel(started.id)).status).toBe("cancelled");
    await advance();
    expect(sent.map(({ notice }) => notice.kind === "task" && notice.state)).toEqual([
      "waiting",
      "ended",
    ]);
  });
});

describe("/api/local/push", () => {
  const body: PushRegistration = {
    platform: "ios",
    token: "0123456789abcdef".repeat(4),
    environment: "sandbox",
    keyB64: KEY_A.toString("base64"),
    locale: "zh-Hans",
    previews: false,
  };

  async function pairedPhone(host: Booted) {
    const offerRes = await fetch(`${host.base}/api/local/subspace/share/offer`, {
      method: "POST",
      headers: { ...host.session, "content-type": "application/json" },
      body: JSON.stringify({ mode: "direct", address: "127.0.0.1", port: 0 }),
    });
    const { pairingUrl } = (await offerRes.json()) as { pairingUrl: string };
    const parsed = parsePairingInput(pairingUrl);
    if (!parsed.ok) throw new Error(parsed.reason);
    const handshake = await performPairingHandshake(parsed.offer, { clientName: "Phone" });
    const client = new SubspaceClient(
      {
        id: newId(),
        name: "Host",
        hostPublicKeyB64: parsed.offer.hostPublicKeyB64,
        grantId: handshake.grantId,
        deviceToken: handshake.deviceToken,
        mode: "direct",
        endpoint: parsed.offer.endpoint,
        addedAt: Date.now(),
        lastConnectedAt: Date.now(),
        lastVersion: handshake.serverVersion,
      },
      {},
      handshake,
    );
    cleanups.push(() => client.stop());
    const call = (method: "PUT" | "DELETE", json?: unknown) =>
      client.proxyFetch(
        new Request("http://subspace.local/api/local/push", {
          method,
          headers: { "content-type": "application/json" },
          ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        }),
        "/api/local/push",
      );
    return { grantId: handshake.grantId, call };
  }

  test("keeps a paired phone's registration under its grant, and a revoke drops it", async () => {
    const host = await bootFixture();
    cleanups.push(cleanUpBoot);
    cleanups.push(() => host.stop());
    const store = new SubspaceStore(dataHome());
    const phone = await pairedPhone(host);
    const other = await pairedPhone(host);

    const registered = await phone.call("PUT", body);
    expect([registered.status, await registered.json()]).toEqual([200, { ok: true, relay: false }]);
    expect(store.readPushRegistrations()).toEqual([
      { grantId: phone.grantId, ...body, updatedAt: expect.any(Number) },
    ]);
    if (process.platform !== "win32") {
      expect(statSync(join(store.dir, "push.json")).mode & 0o777).toBe(0o600);
    }

    // The other phone's is its own, and a second PUT replaces a phone's first: Android has no
    // APNs environment, and a language the notices don't speak reads as English.
    store.saveRelayAuth({
      authUrl: "https://id.laplace.live",
      relayUrl: "http://127.0.0.1:9",
      token: "session",
      user: { id: "owner", name: "Owner", email: "owner@example.com", image: null },
      savedAt: Date.now(),
    });
    const android = { ...body, platform: "android", token: "fcm:APA91b-token_1", locale: "fr" };
    const second = await other.call("PUT", { ...android, previews: true });
    expect(await second.json()).toEqual({ ok: true, relay: true });
    await other.call("PUT", android);
    expect(store.readPushRegistrations()).toEqual([
      { grantId: phone.grantId, ...body, updatedAt: expect.any(Number) },
      {
        grantId: other.grantId,
        platform: "android",
        token: "fcm:APA91b-token_1",
        keyB64: body.keyB64,
        locale: "en",
        previews: false,
        updatedAt: expect.any(Number),
      },
    ]);

    for (const bad of [
      { ...body, token: "not hex/../x" },
      { ...body, platform: "android", token: "has space" },
      { ...body, keyB64: randomBytes(16).toString("base64") },
      { ...body, platform: "web" },
      { ...body, previews: "yes" },
      [],
    ]) {
      const refused = await phone.call("PUT", bad);
      expect([refused.status, ((await refused.json()) as ErrorBody).error.code]).toEqual([
        400,
        "bad-request",
      ]);
    }

    // The app's own page, signed in, is no paired device; nor is anything a request claims.
    for (const method of ["PUT", "DELETE"] as const) {
      const direct = await fetch(`${host.base}/api/local/push`, {
        method,
        headers: { ...host.session, "content-type": "application/json", "x-eidolon-grant": "x" },
        ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
      });
      expect([direct.status, ((await direct.json()) as ErrorBody).error.code]).toEqual([
        403,
        "forbidden",
      ]);
    }
    expect(store.readPushRegistrations()).toHaveLength(2);

    const removed = await other.call("DELETE");
    expect([removed.status, await removed.json()]).toEqual([200, { ok: true }]);
    expect(store.readPushRegistrations().map(({ grantId }) => grantId)).toEqual([phone.grantId]);

    const revoked = await fetch(
      `${host.base}/api/local/subspace/share/grants/${encodeURIComponent(phone.grantId)}`,
      { method: "DELETE", headers: host.session },
    );
    expect(revoked.status).toBe(200);
    expect(store.readPushRegistrations()).toEqual([]);
  });
});
