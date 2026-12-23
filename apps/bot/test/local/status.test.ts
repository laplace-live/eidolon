// GET status: its shape on a fresh home, the background probes it reports from their last answer,
// the index read from build records alone, the yt-dlp states, the last failed call and restarts.
import "../../../../packages/config/test/isolated-guard.ts";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  dataHome,
  installSettings,
  logger,
  PROJECT_ROOT,
  personaHomeDir,
  resetSettings,
} from "@eidolon/config";
import type { MemoryAdmin } from "@eidolon/memory";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import manifest from "../../package.json" with { type: "json" };
import { importModel } from "../../src/local/appearance.ts";
import { checkRig } from "../../src/local/psd2live.ts";
import { reinstallSettings } from "../../src/local/restart.ts";
import type { LocalApp } from "../../src/local/router.ts";
import { statusRoutes } from "../../src/local/routes/status.ts";
import { buildStatus, type StatusDeps } from "../../src/local/status.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";

interface FakeApp extends LocalApp {
  calls: number;
  readonly stops: (() => Promise<void>)[];
}

function fakeApp(): FakeApp {
  const app: FakeApp = {
    calls: 0,
    stops: [],
    port: () => 7860,
    activeCalls: () => app.calls,
    restart: () => {},
    onStop: (hook) => {
      app.stops.push(hook);
    },
    memoryAdmin: (): MemoryAdmin | null => null,
  };
  return app;
}

const NO_KINDS = { quick: null, coding: null, research: null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A clock tests move, and a fetch that answers by URL prefix and counts what it was asked. */
function fakeDeps(replies: Record<string, () => Response>) {
  const asked: string[] = [];
  const deps: StatusDeps & { clock: number } = {
    clock: Date.now(),
    now: () => deps.clock,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const key = Object.keys(replies)
        .sort((a, b) => b.length - a.length)
        .find((prefix) => url.startsWith(prefix));
      if (key === undefined) throw new TypeError("fetch failed");
      return (replies[key] as () => Response)();
    }) as typeof fetch,
  };
  return { deps, asked };
}

async function until(done: () => boolean): Promise<void> {
  // A deadline, not a count of sleeps: spawning --version took over 0.5 s on a loaded Mac.
  const deadline = Date.now() + 2_000;
  while (!done() && Date.now() < deadline) await delay(2);
  expect(done()).toBe(true);
}

let app: FakeApp;
let logs: CapturedLogs;
const saved = new Map<string, string | undefined>();

function setEnv(name: string, value: string): void {
  if (!saved.has(name)) saved.set(name, process.env[name]);
  process.env[name] = value;
}

function write(rel: string, text: string): string {
  const path = join(dataHome(), rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

beforeEach(() => {
  logs = captureLogs();
  // As the boot does.
  ensureDataHome();
  installSettings();
  app = fakeApp();
});

afterEach(async () => {
  for (const hook of app.stops.splice(0)) await hook();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
  logs.restore();
  resetSettings();
  rmSync(dataHome(), { recursive: true, force: true });
});

describe("GET status", () => {
  test("on a fresh home: no keys, the demo persona, nothing built, memory on by default", () => {
    const { deps, asked } = fakeDeps({});
    statusRoutes(app, deps);
    const status = buildStatus(app, deps);
    expect(status).toMatchObject({
      version: manifest.version,
      restartRequired: false,
      mcpRestartRequired: false,
      keys: [
        { account: "soniox", name: "Soniox", provider: "soniox", roles: ["hearing"], set: false },
        {
          account: "openrouter",
          name: "OpenRouter",
          provider: "openrouter",
          roles: ["mind"],
          set: false,
        },
        { account: "fish", name: "Fish Audio", provider: "fish", roles: ["voice"], set: false },
      ],
      call: {
        realtime: false,
        roles: [
          { role: "hearing", provider: "soniox", model: "stt-rt-v6", problem: null },
          {
            role: "mind",
            provider: "openrouter",
            model: "~google/gemini-flash-latest",
            problem: null,
          },
          { role: "voice", provider: "fish", model: "drama-3", problem: null },
        ],
      },
      persona: {
        id: "milky-green",
        name: "明前奶绿",
        shortName: "奶绿",
        appearance: { model: null },
        voice: { id: null, source: "default", ok: null, provider: "fish" },
      },
      index: {
        tables: [
          { table: "stream_chunks", built: false, rows: null, stale: false },
          { table: "persona_facts", built: false, rows: null, stale: false },
        ],
        catalogBuiltAt: null,
      },
      selfieReferences: 2,
      memory: {
        configured: true,
        ready: false,
        problem:
          "OpenRouter needs an API key: set OPENROUTER_API_KEY in credentials.json or the environment, or EMBED_API_KEY for embeddings alone",
      },
      lastSessionError: null,
      activeCalls: 0,
    });
    expect(typeof status.ffmpeg).toBe("boolean");
    expect(status.freeBytes).toBeGreaterThan(0);
    expect(asked).toEqual([]);
  });

  test("reports keys and the voice as the bot reads them, and where the voice comes from", () => {
    setEnv("SONIOX_API_KEY", "s");
    write(
      "personas/milky-green/persona.yaml",
      "voice:\n  voiceId: 0123456789abcdef0123456789abcdef\n",
    );
    reinstallSettings(app);
    const { deps } = fakeDeps({});
    const status = buildStatus(app, deps);
    expect(status.keys.map(({ account, set }) => [account, set])).toEqual([
      ["soniox", true],
      ["openrouter", false],
      ["fish", false],
    ]);
    expect(status.persona.voice).toEqual({
      id: "0123456789abcdef0123456789abcdef",
      source: "persona",
      ok: null,
      provider: "fish",
      account: "fish",
    });
    setEnv("FISH_VOICE_ID", "fedcba9876543210fedcba9876543210");
    reinstallSettings(app);
    expect(buildStatus(app, deps).persona.voice).toEqual({
      id: "0123456789abcdef0123456789abcdef",
      source: "persona",
      ok: null,
      provider: "fish",
      account: "fish",
    });
    write("personas/milky-green/persona.yaml", "{}\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).persona.voice).toEqual({
      id: "fedcba9876543210fedcba9876543210",
      source: "env",
      ok: null,
      provider: "fish",
      account: "fish",
    });
  });

  test("a persona of her own providers needs their keys, and a realtime one needs one", () => {
    setEnv("DEEPGRAM_API_KEY", "dg");
    write(
      "personas/milky-green/persona.yaml",
      "hearing:\n  provider: deepgram\nmind:\n  provider: anthropic\nvoice:\n  provider: nope\n",
    );
    reinstallSettings(app);
    const { deps } = fakeDeps({});
    const status = buildStatus(app, deps);
    expect(status.keys.map(({ account, set }) => [account, set])).toEqual([
      ["deepgram", true],
      ["anthropic", false],
    ]);
    expect(status.call.roles.at(-1)).toEqual({
      role: "voice",
      provider: null,
      model: null,
      problem: "TTS_PROVIDER=nope is no provider or account Eidolon knows",
    });
    expect(status.persona.voice.provider).toBeNull();
    write("personas/milky-green/persona.yaml", "realtime:\n  provider: openai\n");
    reinstallSettings(app);
    const realtime = buildStatus(app, deps);
    expect(realtime.call).toEqual({
      realtime: true,
      roles: [{ role: "realtime", provider: "openai", model: "gpt-realtime-2.1", problem: null }],
    });
    expect(realtime.keys).toEqual([
      { account: "openai", name: "OpenAI", provider: "openai", roles: ["realtime"], set: false },
    ]);
    // A realtime provider that has no realtime model is what is wrong, not a failed poll.
    write("personas/milky-green/persona.yaml", "realtime:\n  provider: openrouter\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).call).toEqual({
      realtime: true,
      roles: [
        {
          role: "realtime",
          provider: null,
          model: null,
          problem: "OpenRouter offers no realtime voice model (REALTIME_PROVIDER)",
        },
      ],
    });
  });

  test("Assistant Mode defaults to OpenRouter and its default model, and is ready once the key is there", () => {
    const { deps } = fakeDeps({});
    const missingKey =
      "OpenRouter needs an API key: set OPENROUTER_API_KEY in credentials.json or the environment";
    expect(buildStatus(app, deps).assistant).toEqual({
      enabled: true,
      ready: false,
      problem: missingKey,
      running: 0,
      search: { on: false, problem: missingKey },
      kinds: NO_KINDS,
    });
    write("settings.yaml", "assistant:\n  provider: openai-compatible\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({
      ready: false,
      problem: "OpenAI-compatible endpoint needs a model: set ASSISTANT_MODEL",
    });
    write("settings.yaml", "assistant:\n  provider: openrouter\n  model: z-ai/glm-5\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({
      ready: false,
      problem: missingKey,
    });
    setEnv("OPENROUTER_API_KEY", "k");
    expect(buildStatus(app, deps).assistant).toEqual({
      enabled: true,
      ready: true,
      problem: null,
      running: 0,
      search: { on: true, problem: null },
      kinds: NO_KINDS,
    });
    write("settings.yaml", "assistant:\n  enabled: false\n  provider: openrouter\n  model: m\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({ enabled: false, ready: true });
  });

  test("web search defaults to OpenRouter, and says why a chosen account can't search", () => {
    const { deps } = fakeDeps({});
    expect(buildStatus(app, deps).assistant.search).toEqual({
      on: false,
      problem:
        "OpenRouter needs an API key: set OPENROUTER_API_KEY in credentials.json or the environment",
    });
    setEnv("OPENROUTER_API_KEY", "k");
    expect(buildStatus(app, deps).assistant.search).toEqual({ on: true, problem: null });
    write("settings.yaml", "assistant:\n  search:\n    provider: anthropic\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant.search).toEqual({
      on: false,
      problem: "Anthropic offers no web search (ASSISTANT_SEARCH_PROVIDER)",
    });
  });

  test("a kind whose own account or model can't run says why, while tasks are ready; one that follows Assistant Mode's says nothing", () => {
    const { deps } = fakeDeps({});
    setEnv("OPENROUTER_API_KEY", "k");
    write(
      "settings.yaml",
      [
        "assistant:",
        "  provider: openrouter",
        "  model: z-ai/glm-5",
        "  quick:",
        "    model: openai/gpt-6-luna",
        "  coding:",
        "    provider: openai-compatible",
        "",
      ].join("\n"),
    );
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant.kinds).toEqual({
      quick: null,
      coding: "OpenAI-compatible endpoint needs a model: set ASSISTANT_CODING_MODEL",
      research: null,
    });
    // Assistant Mode's own problem is the one to tell.
    write(
      "settings.yaml",
      "assistant:\n  provider: openai-compatible\n  coding:\n    provider: anthropic\n",
    );
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({ ready: false, kinds: NO_KINDS });
  });

  test("an assistant folder that is or holds the home folder keeps Assistant Mode from being ready", () => {
    const { deps } = fakeDeps({});
    setEnv("OPENROUTER_API_KEY", "k");
    const ready = "assistant:\n  provider: openrouter\n  model: z-ai/glm-5\n";
    write("settings.yaml", `${ready}  folders: [/tmp, ~/.]\n`);
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toEqual({
      enabled: true,
      ready: false,
      problem: `No task may be granted ${homedir()}: it is or holds the home folder`,
      running: 0,
      search: { on: true, problem: null },
      kinds: NO_KINDS,
    });
    write("settings.yaml", ready);
    setEnv("ASSISTANT_FOLDERS", dirname(homedir()));
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({
      ready: false,
      problem: `No task may be granted ${dirname(homedir())}: it is or holds the home folder`,
    });
    setEnv("ASSISTANT_FOLDERS", "/tmp,~/Documents");
    reinstallSettings(app);
    expect(buildStatus(app, deps).assistant).toMatchObject({ ready: true, problem: null });
  });

  test("the voice's source is the installed settings', so a poll reads no settings file", () => {
    const path = write(
      "personas/milky-green/persona.yaml",
      "voice:\n  voiceId: 0123456789abcdef0123456789abcdef\n",
    );
    reinstallSettings(app);
    // Edited by hand since: the bot keeps the installed voice until a restart.
    writeFileSync(path, "{}\n");
    const { deps } = fakeDeps({});
    expect(buildStatus(app, deps).persona.voice).toEqual({
      id: "0123456789abcdef0123456789abcdef",
      source: "persona",
      ok: null,
      provider: "fish",
      account: "fish",
    });
  });

  test("her active model is the installed setting's, while she has that model", () => {
    const rig = readFileSync(join(import.meta.dirname, "fixtures/psd2live/tml.p2lrt"));
    const checked = checkRig(rig);
    if (!checked.ok) throw new Error(checked.message);
    const { sha256, updatedAt } = importModel("milky-green", "tml.p2lrt", rig, checked.inventory);
    const { deps } = fakeDeps({});
    // Written by hand, never installed: a poll reads no settings file, so she shows none yet.
    const path = write("personas/milky-green/persona.yaml", "appearance:\n  model: tml\n");
    expect(buildStatus(app, deps).persona.appearance).toEqual({ model: null });
    reinstallSettings(app);
    const active = { id: "tml", name: "tml", kind: "psd2live", sha256, updatedAt };
    expect(buildStatus(app, deps).persona.appearance).toEqual({ model: active });
    // Edited by hand since: the installed setting stands.
    writeFileSync(path, "{}\n");
    expect(buildStatus(app, deps).persona.appearance).toEqual({ model: active });
    rmSync(join(personaHomeDir("milky-green"), "models"), { recursive: true });
    expect(buildStatus(app, deps).persona.appearance).toEqual({ model: null });
  });

  test("memory status reports missing keys by default, off when disabled, and ready once keys are set", () => {
    const { deps, asked } = fakeDeps({});
    expect(buildStatus(app, deps).memory).toEqual({
      configured: true,
      ready: false,
      problem:
        "OpenRouter needs an API key: set OPENROUTER_API_KEY in credentials.json or the environment, or EMBED_API_KEY for embeddings alone",
    });
    setEnv("MEM0_ENABLED", "false");
    expect(buildStatus(app, deps).memory).toEqual({
      configured: false,
      ready: false,
      problem: null,
    });
    setEnv("MEM0_ENABLED", "true");
    setEnv("OPENROUTER_API_KEY", "k");
    expect(buildStatus(app, deps).memory).toEqual({
      configured: true,
      ready: true,
      problem: null,
    });
    expect(asked).toEqual([]);
  });

  test("checks the voice with the key in the background, never during a call", async () => {
    setEnv("FISH_API_KEY", "fk");
    setEnv("FISH_VOICE_ID", "0123456789abcdef0123456789abcdef");
    const { deps, asked } = fakeDeps({
      "https://api.fish.audio/model/0123456789abcdef0123456789abcdef": () => json(404, {}),
    });
    app.calls = 1;
    buildStatus(app, deps);
    await delay(5);
    expect(asked).toEqual([]);
    app.calls = 0;
    expect(buildStatus(app, deps).persona.voice.ok).toBeNull();
    await until(() => buildStatus(app, deps).persona.voice.ok === false);
    expect(asked).toEqual(["https://api.fish.audio/model/0123456789abcdef0123456789abcdef"]);
    // The voice she inherits, which the page offers to replace with her own.
    expect(buildStatus(app, deps).persona.voice.source).toBe("env");
  });

  test("a Fish key the app saved in its account gets the voice checked too", async () => {
    setEnv("FISH_VOICE_ID", "0123456789abcdef0123456789abcdef");
    const path = write(
      "credentials.json",
      JSON.stringify({ accounts: { fish: { provider: "fish", apiKey: "fk-saved" } } }),
    );
    chmodSync(path, 0o600);
    reinstallSettings(app);
    const { deps, asked } = fakeDeps({
      "https://api.fish.audio/model/0123456789abcdef0123456789abcdef": () => json(404, {}),
    });
    await until(() => buildStatus(app, deps).persona.voice.ok === false);
    expect(asked).toEqual(["https://api.fish.audio/model/0123456789abcdef0123456789abcdef"]);
  });

  test("a voice's answer belongs to the key that asked: another key asks again", async () => {
    const VOICE = "0123456789abcdef0123456789abcdef";
    setEnv("FISH_VOICE_ID", VOICE);
    setEnv("FISH_API_KEY", "fk-other-account");
    const keys: string[] = [];
    const deps: StatusDeps = {
      now: Date.now,
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const key = new Headers(init?.headers).get("authorization") ?? "";
        keys.push(key);
        // The voice is the second account's own, so only its key may use it.
        return json(key === "Bearer fk-owner" ? 200 : 403, {});
      }) as typeof fetch,
    };
    await until(() => buildStatus(app, deps).persona.voice.ok === false);
    setEnv("FISH_API_KEY", "fk-owner");
    expect(buildStatus(app, deps).persona.voice.ok).toBeNull();
    await until(() => buildStatus(app, deps).persona.voice.ok === true);
    expect(keys).toEqual(["Bearer fk-other-account", "Bearer fk-owner"]);
    expect(logs.lines().join("\n")).not.toContain("fk-");
    expect(JSON.stringify(buildStatus(app, deps))).not.toContain("fk-");
  });

  test("an answer for a key replaced while Fish answered is dropped", async () => {
    setEnv("FISH_VOICE_ID", "0123456789abcdef0123456789abcdef");
    setEnv("FISH_API_KEY", "fk-old");
    const pending: ((response: Response) => void)[] = [];
    const keys: string[] = [];
    const deps: StatusDeps = {
      now: Date.now,
      fetch: ((_input: RequestInfo | URL, init?: RequestInit) => {
        keys.push(new Headers(init?.headers).get("authorization") ?? "");
        return new Promise<Response>((resolve) => pending.push(resolve));
      }) as typeof fetch,
    };
    buildStatus(app, deps);
    await until(() => pending.length === 1);
    // A key saved meanwhile is checked at once, not after the old key's answer.
    setEnv("FISH_API_KEY", "fk-new");
    buildStatus(app, deps);
    await until(() => pending.length === 2);
    pending[0]?.(json(200, {}));
    await delay(5);
    setEnv("FISH_API_KEY", "fk-old");
    expect(buildStatus(app, deps).persona.voice.ok).toBeNull();
    await until(() => pending.length === 3);
    expect(keys).toEqual(["Bearer fk-old", "Bearer fk-new", "Bearer fk-old"]);
    for (const answer of pending.slice(1)) answer(json(404, {}));
  });

  test("reads the index from its build records and the catalog's head, opening no table", () => {
    const index = join(personaHomeDir("milky-green"), "index");
    for (const table of ["stream_chunks", "persona_facts"]) {
      mkdirSync(join(index, `${table}.zvec`, "b1"), { recursive: true });
      writeFileSync(join(index, `${table}.zvec`, "CURRENT"), "b1\n");
    }
    write(
      "personas/milky-green/index/stream_chunks.meta.json",
      JSON.stringify({
        embedModel: "google/gemini-embedding-2-preview",
        embedDim: 3072,
        rows: 1234,
        builtAt: "2026-11-01T00:00:00.000Z",
        sources: [],
      }),
    );
    write(
      "personas/milky-green/index/stream_catalog.json",
      `{"schema_version": 1, "built_at": "2026-11-02T03:04:05.000006+00:00", "broadcasts": []}`,
    );
    const { deps } = fakeDeps({});
    const { index: status } = buildStatus(app, deps);
    expect(status.catalogBuiltAt).toBe("2026-11-02T03:04:05.000006+00:00");
    expect(status.tables).toEqual([
      {
        table: "stream_chunks",
        built: true,
        rows: 1234,
        builtAt: "2026-11-01T00:00:00.000Z",
        model: "google/gemini-embedding-2-preview",
        dim: 3072,
        stale: false,
      },
      // Built without a meta record: nothing to judge it by.
      {
        table: "persona_facts",
        built: true,
        rows: null,
        builtAt: null,
        model: null,
        dim: null,
        stale: false,
      },
    ]);
    setEnv("EMBED_DIM", "1024");
    expect(buildStatus(app, deps).index.tables[0]?.stale).toBe(true);
  });

  test("counts the selfie references the bot picks among", () => {
    const { deps } = fakeDeps({});
    expect(buildStatus(app, deps).selfieReferences).toBe(2);
    write("personas/milky-green/references/outfits/summer.png", "png");
    expect(buildStatus(app, deps).selfieReferences).toBe(3);
    setEnv("SELFIE_REFERENCE_IMAGES", "a.png, b.png, c.png, d.png");
    expect(buildStatus(app, deps).selfieReferences).toBe(4);
  });
});

describe("yt-dlp", () => {
  test("installs on first download, then shows the managed copy's tag", () => {
    const { deps } = fakeDeps({});
    expect(buildStatus(app, deps).ytDlp).toEqual({ state: "installs-on-first-download" });
    write("bin/yt-dlp", "#!/bin/sh\n");
    // As download's writeStamp leaves it.
    const stamp = { tag: "2026.10.30", asset: "yt-dlp_macos", sha256: "0".repeat(64) };
    write("bin/yt-dlp.stamp.json", JSON.stringify({ ...stamp, checkedAt: new Date(0) }));
    const fresh = fakeApp();
    expect(buildStatus(fresh, deps).ytDlp).toEqual({ state: "installed", tag: "2026.10.30" });
  });

  test("a configured yt-dlp that isn't there is unavailable; one that is, its version", async () => {
    setEnv("YT_DLP_PATH", join(dataHome(), "nowhere", "yt-dlp"));
    const { deps } = fakeDeps({});
    const missing = buildStatus(app, deps).ytDlp;
    expect(missing.state).toBe("unavailable");

    // Node stands in for it: macOS scans a script just written before it first runs, for 300 ms.
    setEnv("YT_DLP_PATH", process.execPath);
    const own = fakeApp();
    expect(buildStatus(own, deps).ytDlp).toEqual({ state: "installed", tag: "" });
    // Within the minute the lookup is kept: the next poll after --version answers has the tag.
    await until(() => {
      const ytDlp = buildStatus(own, deps).ytDlp;
      return ytDlp.state === "installed" && ytDlp.tag === process.version;
    });
  });
});

describe("the last failed call", () => {
  test("comes from the runtime's own log line, until the server stops", async () => {
    const { deps } = fakeDeps({});
    statusRoutes(app, deps);
    logger.error("Bot session failed: Soniox connect failed: 401");
    logger.error("Something else failed");
    const failed = buildStatus(app, deps).lastSessionError;
    expect(failed?.message).toBe("Soniox connect failed: 401");
    expect(Number.isNaN(Date.parse(failed?.at ?? ""))).toBe(false);
  });

  test("the runtime still logs a failed session with that prefix", () => {
    const source = readFileSync(
      join(PROJECT_ROOT, "packages/runtime/src/native/engine.ts"),
      "utf8",
    );
    expect(source).toContain("logger.error(`Bot session failed: ${");
  });
});

describe("restart flags", () => {
  test("a value read at boot flags calls; a persona switch flags only the MCP server", () => {
    const { deps } = fakeDeps({});
    statusRoutes(app, deps);
    mkdirSync(join(dataHome(), "personas", "beta"), { recursive: true });
    write("settings.yaml", "persona: beta\n");
    reinstallSettings(app);
    expect(buildStatus(app, deps)).toMatchObject({
      restartRequired: false,
      mcpRestartRequired: true,
    });
    setEnv("WEBRTC_STUN_URL", "stun:example.com");
    expect(buildStatus(app, deps).restartRequired).toBe(true);
  });
});
