// /api/local/personas: creating and switching personas, and each one's files. Every write lands in
// the user's copy in the data home, and the templates' bytes are pinned across this whole file.
import "../../../../packages/config/test/isolated-guard.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  activePersona,
  dataHome,
  personaHomeDir,
  personaTemplateDir,
  readPersonaIdentity,
  sourceFolder,
  templatesDir,
} from "@eidolon/config";
import { referenceCandidates, referenceSources } from "@eidolon/imagegen";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { MAX_UPLOAD_BYTES } from "../../src/local/routes/personas.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";
import { type Booted, bootFixture, cleanUpBoot, fakeModules, raw } from "./harness.ts";

function hashTree(root: string): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    const path = join(root, name);
    if (statSync(path).isFile()) {
      hashes.set(name, createHash("sha256").update(readFileSync(path)).digest("hex"));
    }
  }
  return hashes;
}

let templates: Map<string, string>;
beforeAll(() => {
  templates = hashTree(templatesDir());
});
afterAll(() => {
  expect(hashTree(templatesDir())).toEqual(templates);
});

let booted: Booted;
let logs: CapturedLogs;
let calls = 0;
/** What the fake signalling server waits on before it answers an offer. */
let connecting: Promise<void> = Promise.resolve();
let offering = 0;
const saved = new Map<string, string | undefined>();

beforeEach(async () => {
  logs = captureLogs();
  calls = 0;
  connecting = Promise.resolve();
  offering = 0;
  const fakes = fakeModules();
  const runtime = fakes.modules.runtime;
  booted = await bootFixture({
    fakes: {
      ...fakes,
      modules: {
        ...fakes.modules,
        runtime: {
          ...runtime,
          createSignallingServer: (options) => {
            const signalling = runtime.createSignallingServer(options);
            return {
              ...signalling,
              // As the real one: the ICE plan and the SDP answer come before the session counts.
              async offer(admission) {
                offering++;
                await connecting;
                return signalling.offer(admission);
              },
              get activeSessions() {
                return calls;
              },
            };
          },
        },
      },
    },
  });
});

afterEach(async () => {
  await booted.stop();
  logs.restore();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
  cleanUpBoot();
});

const VOICE = "0123456789abcdef0123456789abcdef";
const MILKY = "milky-green";

function api(
  method: string,
  path: string,
  body?: unknown,
  type = "application/json",
): Promise<Response> {
  const encoded =
    body === undefined || body instanceof Uint8Array || body instanceof ReadableStream
      ? (body as BodyInit | undefined)
      : JSON.stringify(body);
  // Node's fetch sends a stream only as a half-duplex request.
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: { ...booted.session, "Content-Type": type },
    body: encoded,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  };
  return fetch(`${booted.base}/api/local${path}`, init);
}

async function call(method: string, path: string, body?: unknown, type?: string) {
  const response = await api(method, path, body, type);
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: an image.
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

function write(rel: string, text: string | Uint8Array): string {
  const path = join(dataHome(), rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const NEW_PERSONA = {
  id: "aria",
  name: "阿莉亚",
  shortName: "莉亚",
  fans: "星星",
  summary: "Aria, a Mandarin-speaking streamer who sings late at night",
  timezone: "Asia/Tokyo",
  voiceId: VOICE,
};

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = Uint8Array.from([
  ...new TextEncoder().encode("RIFF"),
  4,
  0,
  0,
  0,
  ...new TextEncoder().encode("WEBPVP8 "),
]);

describe("listing and creating", () => {
  test("lists the demo persona from her template", async () => {
    const { status, body } = await call("GET", "/personas");
    expect([status, body]).toEqual([
      200,
      {
        active: MILKY,
        personas: [
          {
            id: MILKY,
            name: "明前奶绿",
            shortName: "奶绿",
            template: true,
            own: false,
            avatar: false,
            appearance: { model: null },
          },
        ],
      },
    ]);
  });

  test("creates persona.yaml with her identity and voice, and a starter prompt", async () => {
    const created = await call("POST", "/personas", NEW_PERSONA);
    expect([created.status, created.body]).toEqual([
      201,
      {
        id: "aria",
        name: "阿莉亚",
        shortName: "莉亚",
        template: false,
        own: true,
        avatar: false,
        appearance: { model: null },
      },
    ]);
    const yaml = parseYaml(readFileSync(join(personaHomeDir("aria"), "persona.yaml"), "utf8"));
    expect(yaml).toEqual({
      identity: {
        name: "阿莉亚",
        shortName: "莉亚",
        fans: "星星",
        summary: NEW_PERSONA.summary,
        timezone: "Asia/Tokyo",
      },
      voice: { voiceId: VOICE },
    });
    const prompt = readFileSync(join(personaHomeDir("aria"), "prompt.md"), "utf8");
    expect(prompt).toContain("你是 **阿莉亚**");
    expect(prompt).toContain("星星");
    expect(prompt).toContain("## Delivery cues / 表演提示");
    expect(prompt).toContain("## Behavioural rules / 行为准则");
    expect(readPersonaIdentity("aria")).toMatchObject({ name: "阿莉亚", fans: "星星" });
    const listed = await call("GET", "/personas");
    expect(listed.body.personas.map((p: { id: string }) => p.id)).toEqual(["aria", MILKY]);
  });

  test("a field left blank is left out, so its default applies", async () => {
    const created = await call("POST", "/personas", {
      ...NEW_PERSONA,
      shortName: "",
      fans: "",
      summary: "",
    });
    expect(created.status).toBe(201);
    const yaml = parseYaml(readFileSync(join(personaHomeDir("aria"), "persona.yaml"), "utf8"));
    expect(Object.keys((yaml as { identity: object }).identity)).toEqual(["name", "timezone"]);
    expect(readPersonaIdentity("aria")).toMatchObject({ shortName: "阿莉亚", fans: "观众" });
    expect(readFileSync(join(personaHomeDir("aria"), "prompt.md"), "utf8")).toContain("观众");
  });

  test("starts on the active persona's providers, and speaks with one of her voice's", async () => {
    const own = await call("PUT", "/settings", {
      scope: "persona",
      persona: MILKY,
      values: {
        "hearing.provider": "deepgram",
        "hearing.language": "en",
        "mind.provider": "anthropic",
        "mind.model": "claude-sonnet-5-5",
        "voice.provider": "openai",
        "voice.model": "gpt-4o-mini-tts",
        "voice.voiceId": "marin",
        "knowledge.gate.provider": "openrouter",
        "knowledge.gate.model": "morph/reflex",
        "knowledge.gate.enabled": false,
      },
    });
    expect(own.status).toBe(200);
    for (const voiceId of ["a\nb", "x".repeat(201), 7]) {
      const refused = await call("POST", "/personas", { ...NEW_PERSONA, voiceId });
      expect([JSON.stringify(voiceId), refused.status]).toEqual([JSON.stringify(voiceId), 400]);
    }
    const created = await call("POST", "/personas", { ...NEW_PERSONA, voiceId: " nova " });
    expect(created.status).toBe(201);
    const yaml = parseYaml(readFileSync(join(personaHomeDir("aria"), "persona.yaml"), "utf8"));
    expect(yaml).toEqual({
      identity: {
        name: "阿莉亚",
        shortName: "莉亚",
        fans: "星星",
        summary: NEW_PERSONA.summary,
        timezone: "Asia/Tokyo",
      },
      voice: { provider: "openai", model: "gpt-4o-mini-tts", voiceId: "nova" },
      hearing: { provider: "deepgram" },
      mind: { provider: "anthropic", model: "claude-sonnet-5-5" },
      knowledge: { gate: { provider: "openrouter", model: "morph/reflex" } },
    });
    const prompt = readFileSync(join(personaHomeDir("aria"), "prompt.md"), "utf8");
    expect(prompt).not.toContain("Fish Audio Drama 3");
    expect(prompt).not.toContain("## Delivery cues / 表演提示");
  });

  test("creates a persona without a voiceId when omitted or blank", async () => {
    for (const [index, voiceId] of [undefined, null, "", " "].entries()) {
      const id = `aria-${index}`;
      const created = await call("POST", "/personas", { ...NEW_PERSONA, id, voiceId });
      expect([voiceId, created.status]).toEqual([voiceId, 201]);
      const yaml = parseYaml(readFileSync(join(personaHomeDir(id), "persona.yaml"), "utf8"));
      expect(yaml).toEqual({
        identity: {
          name: "阿莉亚",
          shortName: "莉亚",
          fans: "星星",
          summary: NEW_PERSONA.summary,
          timezone: "Asia/Tokyo",
        },
      });
    }
  });

  test("new persona prompt follows env realtime rather than active persona's own realtime setting", async () => {
    const rt = await call("PUT", "/settings", {
      scope: "persona",
      persona: MILKY,
      values: { "realtime.provider": "openai" },
    });
    expect(rt.status).toBe(200);
    const localTts = await call("POST", "/personas", { ...NEW_PERSONA, id: "aria-cues" });
    expect(localTts.status).toBe(201);
    expect(readFileSync(join(personaHomeDir("aria-cues"), "prompt.md"), "utf8")).toContain(
      "## Delivery cues / 表演提示",
    );

    saved.set("REALTIME_PROVIDER", process.env.REALTIME_PROVIDER);
    process.env.REALTIME_PROVIDER = "openai";
    const envRt = await call("POST", "/personas", { ...NEW_PERSONA, id: "aria-env-rt" });
    expect(envRt.status).toBe(201);
    expect(readFileSync(join(personaHomeDir("aria-env-rt"), "prompt.md"), "utf8")).not.toContain(
      "## Delivery cues / 表演提示",
    );
  });

  test("refuses a bad slug, a route word, a taken id, no name, bad voice or known zone", async () => {
    for (const [change, status, code] of [
      [{ id: "Aria" }, 400, "invalid-persona-id"],
      [{ id: "../x" }, 400, "invalid-persona-id"],
      [{ id: "-aria" }, 400, "invalid-persona-id"],
      [{ id: "a b" }, 400, "invalid-persona-id"],
      [{ id: "active" }, 400, "invalid-persona-id"],
      [{ id: "prompt" }, 400, "invalid-persona-id"],
      [{ id: MILKY }, 409, "persona-exists"],
      [{ name: "" }, 400, "bad-request"],
      [{ name: "a\nb" }, 400, "bad-request"],
      [{ voiceId: "not-a-voice" }, 400, "bad-request"],
      [{ timezone: "Mars/Olympus" }, 400, "bad-request"],
    ] as const) {
      const refused = await call("POST", "/personas", { ...NEW_PERSONA, ...change });
      expect([JSON.stringify(change), refused.status, refused.body.error.code]).toEqual([
        JSON.stringify(change),
        status,
        code,
      ]);
    }
    expect(existsSync(personaHomeDir("aria"))).toBe(false);
  });
});

describe("switching", () => {
  test("writes settings.yaml and installs the settings again", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    const switched = await call("PUT", "/personas/active", { id: "aria" });
    expect([switched.status, switched.body.active]).toEqual([200, "aria"]);
    expect(activePersona().id).toBe("aria");
    expect(activePersona().identity.name).toBe("阿莉亚");
    expect(parseYaml(readFileSync(join(dataHome(), "settings.yaml"), "utf8"))).toEqual({
      persona: "aria",
    });
  });

  test("is refused during a call, for an unknown id, and when the environment picks", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    calls = 1;
    const busy = await call("PUT", "/personas/active", { id: "aria" });
    expect([busy.status, busy.body.error.code]).toEqual([409, "call-active"]);
    calls = 0;
    const unknown = await call("PUT", "/personas/active", { id: "nobody" });
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "unknown-persona"]);
    saved.set("EIDOLON_PERSONA", process.env.EIDOLON_PERSONA);
    process.env.EIDOLON_PERSONA = MILKY;
    const pinned = await call("PUT", "/personas/active", { id: "aria" });
    expect([pinned.status, pinned.body.error.code]).toEqual([409, "conflict"]);
    expect(existsSync(join(dataHome(), "settings.yaml"))).toBe(false);
  });

  /** Sends an offer the fake signalling server holds until `settle` runs. */
  async function holdOffer(settle: "answer" | "fail"): Promise<{
    readonly answer: Promise<Response>;
    readonly settle: () => void;
  }> {
    let resolve = () => {};
    let reject = (_error: Error) => {};
    connecting = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const answer = fetch(`${booted.base}/api/offer`, {
      method: "POST",
      headers: { ...booted.session, "Content-Type": "application/json" },
      body: JSON.stringify({ sdp: "v=0\r\n", type: "offer" }),
    });
    for (let i = 0; i < 500 && offering === 0; i++) await delay(2);
    expect(offering).toBe(1);
    return {
      answer,
      settle: () => (settle === "answer" ? resolve() : reject(new Error("ICE plan failed"))),
    };
  }

  test("an offer still connecting is a call: no switch or restart until it is answered", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    const offer = await holdOffer("answer");
    for (const [method, path, body] of [
      ["PUT", "/personas/active", { id: "aria" }],
      ["PUT", "/settings", { scope: "app", values: { persona: "aria" } }],
      ["POST", "/restart", undefined],
    ] as const) {
      const refused = await call(method, path, body);
      expect([path, refused.status, refused.body.error?.code]).toEqual([path, 409, "call-active"]);
    }
    expect((await call("GET", "/status")).body.activeCalls).toBe(1);
    expect(existsSync(join(dataHome(), "settings.yaml"))).toBe(false);
    offer.settle();
    expect((await offer.answer).status).toBe(200);
    expect((await call("GET", "/status")).body.activeCalls).toBe(0);
    expect((await call("PUT", "/personas/active", { id: "aria" })).status).toBe(200);
  });

  test("an offer that fails to connect stops counting as a call", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    const offer = await holdOffer("fail");
    expect((await call("PUT", "/personas/active", { id: "aria" })).status).toBe(409);
    offer.settle();
    expect((await offer.answer).status).toBe(500);
    expect((await call("PUT", "/personas/active", { id: "aria" })).status).toBe(200);
  });
});

describe("prompt, glossary and identity", () => {
  test("the prompt reads from the template and writes the user's copy", async () => {
    const template = readFileSync(join(personaTemplateDir(MILKY), "prompt.md"), "utf8");
    const read = await call("GET", `/personas/${MILKY}/prompt`);
    expect(read.body).toEqual({ text: template, source: "template" });
    const saved = await call("PUT", `/personas/${MILKY}/prompt`, { text: "# 新的人设\n" });
    expect(saved.body).toEqual({ text: "# 新的人设\n", source: "own" });
    expect(readFileSync(join(personaHomeDir(MILKY), "prompt.md"), "utf8")).toBe("# 新的人设\n");
  });

  test("the prompt follows her prompt setting, but only inside her folder", async () => {
    await call("PUT", "/settings", {
      scope: "persona",
      persona: MILKY,
      values: { prompt: "drafts/prompt-v2.md" },
    });
    const saved = await call("PUT", `/personas/${MILKY}/prompt`, { text: "v2" });
    expect(saved.body).toEqual({ text: "v2", source: "own" });
    expect(readFileSync(join(personaHomeDir(MILKY), "drafts", "prompt-v2.md"), "utf8")).toBe("v2");
    // A hand-edited setting that leaves her folder is neither read nor written.
    write(`personas/${MILKY}/persona.yaml`, "prompt: /etc/hosts\n");
    for (const [method, body] of [
      ["GET", undefined],
      ["PUT", { text: "x" }],
    ] as const) {
      const refused = await call(method, `/personas/${MILKY}/prompt`, body);
      expect([refused.status, refused.body.error.code]).toEqual([409, "invalid-path"]);
    }
  });

  test("a glossary that isn't TOML isn't saved; Soniox's objections come back", async () => {
    const read = await call("GET", `/personas/${MILKY}/glossary`);
    expect([read.body.source, read.body.errors]).toEqual(["template", []]);
    const broken = await call("PUT", `/personas/${MILKY}/glossary`, { text: "terms = [1,\n" });
    expect([broken.status, broken.body.error.code]).toEqual([400, "invalid-toml"]);
    expect(broken.body.error.message).toBe("line 2, column 1: invalid value");
    // The place in the TOML, counted in characters, never this server's own source position.
    for (const [text, message] of [
      ["a = 1\n\n  b = = 2\n", "line 3, column 7: invalid value"],
      ['"名字" = "奶绿"\n"别名" = = "x"\n', "line 2, column 8: invalid value"],
      ['terms = ["a", "b"\n', "line 2, column 1: expected comma or end of structure"],
    ] as const) {
      const refused = await call("PUT", `/personas/${MILKY}/glossary`, { text });
      expect([refused.status, refused.body.error.message]).toEqual([400, message]);
    }
    expect(existsSync(join(personaHomeDir(MILKY), "glossary.toml"))).toBe(false);
    const shaped = await call("PUT", `/personas/${MILKY}/glossary`, { text: 'terms = "x"\n' });
    expect(shaped.status).toBe(200);
    expect(shaped.body.source).toBe("own");
    expect(shaped.body.errors).toEqual([
      "`terms` must be an array of strings, as Soniox's StructuredContext requires.",
    ]);
  });

  test("identity round trips; a blank field falls back; the rest of persona.yaml stays", async () => {
    const read = await call("GET", `/personas/${MILKY}/identity`);
    expect(read.body).toMatchObject({
      name: "明前奶绿",
      shortName: "奶绿",
      fans: "奶糖花",
      timezone: "Asia/Shanghai",
    });
    const saved = await call("PUT", `/personas/${MILKY}/identity`, {
      ...read.body,
      shortName: "绿",
      fans: "",
    });
    expect(saved.body).toEqual({ ...read.body, shortName: "绿", fans: "" });
    const own = parseYaml(
      readFileSync(join(personaHomeDir(MILKY), "persona.yaml"), "utf8"),
    ) as Record<string, any>;
    expect(own.identity.viewerLine).toBe("今天来花店的{fans}叫「{viewer}」（B站UID:{uid}）。");
    expect(own.identity.localViewerLine).toBe("今天来花店的{fans}叫「{viewer}」。");
    expect("fans" in own.identity).toBe(false);
    expect(own.knowledge.facts.subject).toBe("明前奶[绿黑]");
    // She is active, so the next call reads the new identity.
    expect(activePersona().identity).toMatchObject({ shortName: "绿", fans: "观众" });
    const zone = await call("PUT", `/personas/${MILKY}/identity`, {
      ...read.body,
      timezone: "Nope/Zone",
    });
    expect(zone.status).toBe(400);
  });

  test("a field the save leaves out stays, so the Profile card can't undo a newer time zone", async () => {
    const tz = await call("PUT", `/personas/${MILKY}/identity`, { timezone: "Asia/Tokyo" });
    expect(tz.body.timezone).toBe("Asia/Tokyo");
    const named = await call("PUT", `/personas/${MILKY}/identity`, {
      name: "明前奶绿",
      shortName: "奶绿",
      fans: "奶糖花",
      summary: "s",
    });
    expect(named.body).toMatchObject({ summary: "s", timezone: "Asia/Tokyo" });
  });
});

describe("references and the avatar", () => {
  const upload = (path: string, bytes: Uint8Array | ReadableStream, type = "image/png") =>
    call("POST", `/personas/${MILKY}/references/${path}`, bytes, type);

  test("lists the template's outfits; the user's image of the same name hides it", async () => {
    const before = await call("GET", `/personas/${MILKY}/references`);
    expect(before.body).toEqual({
      outfits: [
        {
          name: "day.png",
          source: "template",
          size: statSync(join(personaTemplateDir(MILKY), "references/outfits/day.png")).size,
        },
        {
          name: "night.png",
          source: "template",
          size: statSync(join(personaTemplateDir(MILKY), "references/outfits/night.png")).size,
        },
      ],
      friends: [],
      avatar: null,
    });
    expect((await upload("outfits/day.png", PNG)).status).toBe(200);
    const after = await call("GET", `/personas/${MILKY}/references`);
    expect(after.body.outfits[0]).toEqual({ name: "day.png", source: "own", size: PNG.length });
  });

  test("takes PNG, JPEG and WebP by their bytes, renaming the extension to match", async () => {
    for (const [name, bytes, saved] of [
      ["summer.png", JPEG, "summer.jpg"],
      ["winter.jpeg", JPEG, "winter.jpeg"],
      ["rain.jpg", WEBP, "rain.webp"],
      ["小明.webp", PNG, "小明.png"],
    ] as const) {
      const answer = await upload(`friends/${encodeURIComponent(name)}`, bytes);
      expect([name, answer.status, answer.body]).toEqual([
        name,
        200,
        { name: saved, source: "own", size: bytes.length },
      ]);
      expect(existsSync(join(personaHomeDir(MILKY), "references", "friends", saved))).toBe(true);
    }
  });

  test("refuses SVG and HTML whatever the name, and past 20 MiB, leaving nothing", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    for (const bytes of [svg, html]) {
      const refused = await upload("outfits/evil.png", bytes);
      expect([refused.status, refused.body.error.code]).toEqual([415, "unsupported-media-type"]);
    }
    const svgName = await upload("outfits/evil.svg", svg, "image/svg+xml");
    expect([svgName.status, svgName.body.error.code]).toEqual([400, "invalid-file-name"]);

    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1024 * 1024);
    big.set(PNG);
    const declared = await upload("outfits/big.png", big);
    expect([declared.status, declared.body.error.code]).toEqual([413, "payload-too-large"]);
    // Chunked, so only counting the bytes as they stream can stop it.
    const streamed = await upload(
      "outfits/big.png",
      new ReadableStream({
        start(controller) {
          for (let sent = 0; sent < MAX_UPLOAD_BYTES + 1024 * 1024; sent += 1024 * 1024) {
            controller.enqueue(
              sent === 0 ? big.subarray(0, 1024 * 1024) : new Uint8Array(1024 * 1024),
            );
          }
          controller.close();
        },
      }),
    );
    expect([streamed.status, streamed.body.error.code]).toEqual([413, "payload-too-large"]);
    expect(existsSync(join(personaHomeDir(MILKY), "references"))).toBe(false);
  });

  test("an image the selfie tool takes in a type the app can't show is listed and deletable", async () => {
    write(`personas/${MILKY}/references/outfits/beach.gif`, "GIF89a");
    const listed = await call("GET", `/personas/${MILKY}/references`);
    expect(listed.body.outfits.map((image: { name: string }) => image.name)).toEqual([
      "beach.gif",
      "day.png",
      "night.png",
    ]);
    // What the home page counts: the same images.
    expect(referenceCandidates().map((path) => basename(path))).toEqual([
      "beach.gif",
      "day.png",
      "night.png",
    ]);
    const shown = await call("GET", `/personas/${MILKY}/references/outfits/beach.gif`);
    expect([shown.status, shown.body.error.code]).toEqual([415, "unsupported-media-type"]);
    const uploaded = await upload("outfits/beach.gif", PNG, "image/gif");
    expect([uploaded.status, uploaded.body.error.code]).toEqual([400, "invalid-file-name"]);
    expect((await call("DELETE", `/personas/${MILKY}/references/outfits/beach.gif`)).status).toBe(
      200,
    );
    const after = await call("GET", `/personas/${MILKY}/references`);
    expect(after.body.outfits.map((image: { name: string }) => image.name)).toEqual([
      "day.png",
      "night.png",
    ]);
  });

  test("a template image stays; the user's goes, and the template's shows again", async () => {
    const template = await call("DELETE", `/personas/${MILKY}/references/outfits/day.png`);
    expect([template.status, template.body.error.code]).toEqual([409, "template-file"]);
    await upload("outfits/day.png", PNG);
    expect((await call("DELETE", `/personas/${MILKY}/references/outfits/day.png`)).status).toBe(
      200,
    );
    const listed = await call("GET", `/personas/${MILKY}/references`);
    expect(listed.body.outfits[0].source).toBe("template");
    const missing = await call("DELETE", `/personas/${MILKY}/references/outfits/nope.png`);
    expect([missing.status, missing.body.error.code]).toEqual([404, "not-found"]);
    expect((await call("DELETE", `/personas/${MILKY}/references/hats/day.png`)).status).toBe(400);
  });

  test("a preview is typed by its bytes, sandboxed, and never cached", async () => {
    const response = await api("GET", `/personas/${MILKY}/references/outfits/day.png`);
    expect(response.status).toBe(200);
    expect(
      Object.fromEntries(
        ["content-type", "x-content-type-options", "content-security-policy", "cache-control"].map(
          (name) => [name, response.headers.get(name)],
        ),
      ),
    ).toEqual({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "no-store",
    });
    const picture = readFileSync(join(personaTemplateDir(MILKY), "references/outfits/day.png"));
    expect(picture.equals(await response.bytes())).toBe(true);
    // Planted by hand under an image's name: never served as what it says it is.
    write(`personas/${MILKY}/references/outfits/fake.png`, "<svg/>");
    const fake = await call("GET", `/personas/${MILKY}/references/outfits/fake.png`);
    expect(fake.status).toBe(415);
  });

  test("the avatar: one file, replaced by type, served, and deleted", async () => {
    expect((await call("GET", `/personas/${MILKY}/avatar`)).status).toBe(404);
    const png = await call("PUT", `/personas/${MILKY}/avatar`, PNG);
    expect(png.body).toEqual({ name: "avatar.png", source: "own", size: PNG.length });
    const jpeg = await call("PUT", `/personas/${MILKY}/avatar`, JPEG, "image/jpeg");
    expect(jpeg.body.name).toBe("avatar.jpg");
    // At the root of her folder, beside persona.yaml, and the only one.
    expect(readdirSync(personaHomeDir(MILKY))).toEqual(["avatar.jpg"]);
    const served = await api("GET", `/personas/${MILKY}/avatar?v=2`);
    expect([served.status, served.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    const listed = await call("GET", `/personas/${MILKY}/references`);
    expect(listed.body.avatar).toEqual({ name: "avatar.jpg", source: "own", size: JPEG.length });
    // The list says she has one, so the pages request it; without one they show her monogram.
    const withAvatar = await call("GET", "/personas");
    expect(withAvatar.body.personas.find((p: { id: string }) => p.id === MILKY).avatar).toBe(true);
    expect((await call("DELETE", `/personas/${MILKY}/avatar`)).status).toBe(200);
    const without = await call("GET", "/personas");
    expect(without.body.personas.find((p: { id: string }) => p.id === MILKY).avatar).toBe(false);
    expect((await call("GET", `/personas/${MILKY}/avatar`)).status).toBe(404);
    expect(
      (await call("PUT", `/personas/${MILKY}/avatar`, new TextEncoder().encode("<svg/>"))).status,
    ).toBe(415);
  });

  test("an avatar alone turns on no selfies: the selfie tool finds no outfit", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    await call("PUT", "/personas/active", { id: "aria" });
    expect((await call("PUT", "/personas/aria/avatar", PNG)).status).toBe(200);
    expect(activePersona().id).toBe("aria");
    expect(referenceSources()).toEqual([]);
    // What GET status counts.
    expect(referenceCandidates()).toEqual([]);
  });
});

describe("facts and the index", () => {
  const facts = () => sourceFolder(MILKY, "facts");

  test("lists her fact files: which her patterns pick, which changed since the ingest", async () => {
    await call("PUT", `/personas/${MILKY}/facts/${encodeURIComponent("明前奶绿设定集.txt")}`, {
      text: "2024-01-01 明前奶绿喜欢猫\n",
    });
    const notes = await call("PUT", `/personas/${MILKY}/facts/notes.txt`, { text: "草稿\n" });
    expect(notes.body).toMatchObject({ name: "notes.txt", matched: false, changed: false });
    let listed = await call("GET", `/personas/${MILKY}/facts`);
    expect(listed.body.patterns).toEqual(["*设定集.txt", "*事件集.txt"]);
    expect(listed.body.files.map((f: any) => [f.name, f.matched, f.changed])).toEqual([
      ["notes.txt", false, false],
      ["明前奶绿设定集.txt", true, true],
    ]);
    expect(listed.body.removed).toEqual([]);

    const stat = statSync(join(facts(), "明前奶绿设定集.txt"));
    write(
      `personas/${MILKY}/index/persona_facts.meta.json`,
      JSON.stringify({
        embedModel: "google/gemini-embedding-2-preview",
        embedDim: 3072,
        rows: 1,
        builtAt: "2026-11-01T00:00:00.000Z",
        sources: [
          { name: "明前奶绿设定集.txt", size: stat.size, mtime: stat.mtime.toISOString() },
          { name: "旧事件集.txt", size: 10, mtime: "2026-01-01T00:00:00.000Z" },
        ],
        patterns: ["*设定集.txt", "*事件集.txt"],
      }),
    );
    listed = await call("GET", `/personas/${MILKY}/facts`);
    expect(listed.body.files.find((f: any) => f.name === "明前奶绿设定集.txt").changed).toBe(false);
    expect(listed.body.removed).toEqual(["旧事件集.txt"]);
  });

  test("a persona that isn't active is listed with her own patterns, not the active one's", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    await call("PUT", "/personas/aria/facts/notes.txt", { text: "草稿\n" });
    const listed = await call("GET", "/personas/aria/facts");
    expect(listed.body.patterns).toEqual(["*.txt"]);
    expect(listed.body.files.map((f: any) => [f.name, f.matched])).toEqual([["notes.txt", true]]);
  });

  test("reads, writes and deletes one .txt file, inside her fact folder only", async () => {
    expect((await call("GET", `/personas/${MILKY}/facts/a.txt`)).status).toBe(404);
    const saved = await call("PUT", `/personas/${MILKY}/facts/a.txt`, { text: "一\n二\n" });
    expect(saved.body).toMatchObject({ name: "a.txt", size: "一\n二\n".length + 4 });
    expect((await call("GET", `/personas/${MILKY}/facts/a.txt`)).body).toEqual({
      text: "一\n二\n",
    });
    expect((await call("DELETE", `/personas/${MILKY}/facts/a.txt`)).status).toBe(200);
    expect(existsSync(join(facts(), "a.txt"))).toBe(false);
    for (const name of ["a.md", ".hidden.txt", "a%2Fb.txt", "a%00.txt", "a%5Cb.txt"]) {
      const refused = await call("PUT", `/personas/${MILKY}/facts/${name}`, { text: "x" });
      expect([name, refused.status]).toEqual([name, 400]);
    }
  });

  test("the index comes from its build records, for any persona", async () => {
    await call("POST", "/personas", NEW_PERSONA);
    mkdirSync(join(personaHomeDir("aria"), "index", "persona_facts.zvec", "b1"), {
      recursive: true,
    });
    writeFileSync(join(personaHomeDir("aria"), "index", "persona_facts.zvec", "CURRENT"), "b1\n");
    write(
      "personas/aria/index/persona_facts.meta.json",
      JSON.stringify({
        embedModel: "other/model",
        embedDim: 1024,
        rows: 5,
        builtAt: "2026-11-03T00:00:00.000Z",
      }),
    );
    const index = await call("GET", "/personas/aria/index");
    expect(index.body).toEqual({
      tables: [
        {
          table: "stream_chunks",
          built: false,
          rows: null,
          builtAt: null,
          model: null,
          dim: null,
          stale: false,
        },
        {
          table: "persona_facts",
          built: true,
          rows: 5,
          builtAt: "2026-11-03T00:00:00.000Z",
          model: "other/model",
          dim: 1024,
          stale: true,
        },
      ],
      catalogBuiltAt: null,
    });
    expect((await call("GET", "/personas/nobody/index")).status).toBe(404);
  });
});

describe("names that try to leave their folder", () => {
  test("never read or change a file outside, by any spelling", async () => {
    const sentinels = [
      write("secret.txt", "SENTINEL-HOME"),
      write(`sources/${MILKY}/secret.txt`, "SENTINEL-SOURCES"),
      write(`personas/${MILKY}/references/secret.png`, PNG),
    ];
    const before = sentinels.map((path) => readFileSync(path));
    const spellings = [
      "..%2F..%2Fsecret.txt",
      "%2e%2e%2f%2e%2e%2fsecret.txt",
      "..%5C..%5Csecret.txt",
      "%2Fetc%2Fpasswd",
      "secret.txt%00.png",
      "..",
      "..%2Fsecret.png",
    ];
    const paths = [
      ...spellings.map((s) => `/api/local/personas/${MILKY}/facts/${s}`),
      ...spellings.map((s) => `/api/local/personas/${MILKY}/references/outfits/${s}`),
      ...spellings.map((s) => `/api/local/personas/${s}/prompt`),
      ...spellings.map((s) => `/api/local/personas/${s}/glossary`),
      ...spellings.map((s) => `/api/local/personas/${s}/identity`),
      `/api/local/personas/${MILKY}/facts/../../../secret.txt`,
      `/api/local/personas/${MILKY}/references/../secret.png`,
    ];
    const head = (method: string, path: string, length: number) =>
      [
        `${method} ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${booted.port}`,
        `Cookie: ${booted.cookie}`,
        `X-Eidolon-Proof: ${booted.proof}`,
        `Origin: ${booted.origin}`,
        "Content-Type: application/json",
        `Content-Length: ${length}`,
      ].join("\n");
    const body = '{"text":"OVERWRITTEN"}';
    for (const path of paths) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        const response = await raw(
          booted.port,
          head(method, path, method === "PUT" ? body.length : 0),
          method === "PUT" ? body : "",
        );
        expect([method, path, response.status < 500, response.status === 200]).toEqual([
          method,
          path,
          true,
          false,
        ]);
        expect(response.body).not.toContain("SENTINEL");
      }
    }
    expect(sentinels.map((path) => readFileSync(path))).toEqual(before);
  });
});
