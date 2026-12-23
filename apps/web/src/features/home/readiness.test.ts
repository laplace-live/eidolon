import { describe, expect, test } from "vitest";
import type { Status } from "@/lib/api";
import { studioPath } from "@/lib/paths";
import { HEALTHY, withoutKeys } from "@/test/status";
import { type Formats, formatsFor, type Item, readiness, verdict } from "./readiness";

const plain: Formats = {
  bytes: (bytes) => `${bytes}B`,
  date: (iso) => `@${iso}`,
  count: (count) => String(count),
};

function item(status: Status, id: string): Item | undefined {
  return readiness(status, plain).find((entry) => entry.id === id);
}

const withVoice = (
  patch: Partial<Status["persona"]["voice"]>,
  status: Status = HEALTHY,
): Status => ({
  ...status,
  persona: { ...status.persona, voice: { ...status.persona.voice, ...patch } },
});

const NO_VOICE = { id: null, source: "default", ok: null } as const;

type Role = Status["call"]["roles"][number];
const [HEARING, MIND, VOICE] = HEALTHY.call.roles as [Role, Role, Role];

test("a healthy install is all ok, in a fixed order, and only her voice offers a change", () => {
  const items = readiness(HEALTHY, plain);
  expect(items.map((entry) => entry.id)).toEqual([
    "keys",
    "voice",
    "memory",
    "facts",
    "streams",
    "selfies",
    "ytdlp",
    "ffmpeg",
    "disk",
  ]);
  expect(items.every((entry) => entry.tone === "ok")).toBe(true);
  expect(items.filter((entry) => entry.fix !== undefined).map((entry) => entry.id)).toEqual([
    "voice",
  ]);
  expect(item(HEALTHY, "voice")?.fix).toEqual({
    kind: "pick-voice",
    label: "home.fix.changeVoice",
  });
  expect(item(HEALTHY, "streams")?.vars).toEqual({ rows: "900", date: "@2026-11-01T00:00:00Z" });
  expect(verdict(items)).toBe("ready");
});

test("missing call-only keys stay informational while required keys block readiness", () => {
  const callOnly = withoutKeys("fish", "soniox");
  expect(item(callOnly, "keys")).toEqual({
    id: "keys",
    tone: "info",
    text: "home.ready.keys.callOnly",
    vars: { names: "Soniox, Fish Audio" },
    fix: { kind: "link", to: "/setup", label: "home.fix.setup" },
  });
  expect(verdict(readiness(callOnly, plain))).toBe("ready");

  const missingMind = withoutKeys("openrouter");
  expect(item(missingMind, "keys")).toEqual({
    id: "keys",
    tone: "error",
    text: "home.ready.keys.missing",
    vars: { names: "OpenRouter" },
    fix: { kind: "link", to: "/setup", label: "home.fix.setup" },
  });
  expect(verdict(readiness(missingMind, plain))).toBe("blocked");
});

describe("the voice", () => {
  test("unset or unknown to Fish blocks calls, and the fix is picking one in place", () => {
    const pick = { kind: "pick-voice", label: "home.fix.pickVoice" } as const;
    expect(item(withVoice(NO_VOICE), "voice")).toEqual({
      id: "voice",
      tone: "error",
      text: "home.ready.voice.none",
      fix: pick,
    });
    expect(item(withVoice({ ok: false }), "voice")).toMatchObject({
      tone: "error",
      text: "home.ready.voice.bad",
      fix: pick,
    });
  });

  test("unchecked offers the Fish check, and says whether she inherits it", () => {
    expect(item(withVoice({ ok: null }), "voice")).toMatchObject({
      text: "home.ready.voice.unchecked",
      fix: { kind: "check", account: "fish" },
    });
    expect(item(withVoice({ source: "env", ok: null }), "voice")).toMatchObject({
      text: "home.ready.voice.uncheckedEnv",
      fix: { kind: "check", account: "fish" },
    });
  });

  test("an inherited voice says so, and is changed in her studio's voice section", () => {
    const studio = { kind: "link", to: "/personas/milky-green/voice" } as const;
    expect(item(withVoice({ source: "env", ok: false }), "voice")).toMatchObject({
      tone: "error",
      text: "home.ready.voice.badEnv",
      vars: { id: "a".repeat(32) },
      fix: { ...studio, label: "home.fix.pickVoice" },
    });
    expect(item(withVoice({ source: "env", ok: true }), "voice")).toMatchObject({
      tone: "ok",
      text: "home.ready.voice.env",
      fix: { ...studio, label: "home.fix.changeVoice" },
    });
  });
});

test("saved keys name their providers; a persona whose providers take none needs none", () => {
  expect(item(HEALTHY, "keys")).toMatchObject({
    tone: "ok",
    text: "home.ready.keys.ok",
    vars: { names: "Soniox, OpenRouter, Fish Audio" },
  });
  expect(item({ ...HEALTHY, keys: [] }, "keys")?.text).toBe("home.ready.keys.none");
});

test("a role her settings can't fill blocks calls, and links to her models", () => {
  const mind = { ...MIND, provider: null, model: null, problem: "no model" };
  const call = { ...HEALTHY.call, roles: [HEARING, mind, VOICE] };
  expect(item({ ...HEALTHY, call }, "models-mind")).toEqual({
    id: "models-mind",
    tone: "error",
    text: "home.ready.models.problem",
    detail: "no model",
    fix: { kind: "link", to: "/personas/milky-green/models", label: "home.fix.models" },
  });
});

test("another provider's voice is its own to know; a realtime call has no voice item", () => {
  const elevenlabs = { ok: null, provider: "elevenlabs", account: "elevenlabs" };
  expect(item(withVoice({ ...elevenlabs, id: "v1" }), "voice")).toMatchObject({
    tone: "ok",
    text: "home.ready.voice.provider",
    vars: { provider: "ElevenLabs", id: "v1" },
  });
  expect(item(withVoice({ ...elevenlabs, ...NO_VOICE }), "voice")).toMatchObject({
    tone: "error",
    text: "home.ready.voice.providerNone",
    fix: { kind: "link", to: "/personas/milky-green/voice", label: "home.fix.voice" },
  });
  const realtime: Status = {
    ...HEALTHY,
    call: {
      realtime: true,
      roles: [{ role: "realtime", provider: "openai", model: "gpt-realtime-2.1", problem: null }],
    },
  };
  expect(item(realtime, "voice")).toBeUndefined();
});

test("turned-off hearing or voice and default-voice custom servers keep readiness ready", () => {
  const turnedOff = { provider: null, model: null };
  const voiceOff = withVoice({ ...NO_VOICE, provider: null, account: null });
  const off: Status = {
    ...voiceOff,
    call: {
      realtime: false,
      roles: [{ ...HEARING, ...turnedOff }, MIND, { ...VOICE, ...turnedOff }],
    },
  };
  expect(item(off, "models-hearing")).toMatchObject({
    tone: "info",
    text: "home.ready.hearing.off",
  });
  expect(item(off, "voice")).toMatchObject({ tone: "info", text: "home.ready.voice.off" });
  expect(verdict(readiness(off, plain))).toBe("ready");

  const noFishKeyOrVoice = withVoice(NO_VOICE, withoutKeys("fish"));
  expect(item(noFishKeyOrVoice, "voice")).toMatchObject({
    tone: "info",
    text: "home.ready.voice.noneTextOnly",
  });
  expect(verdict(readiness(noFishKeyOrVoice, plain))).toBe("ready");

  const selfHosted = { ...NO_VOICE, provider: "fish-speech", account: "fish-speech" };
  expect(item(withVoice(selfHosted), "voice")).toMatchObject({
    tone: "ok",
    text: "home.ready.voice.providerDefault",
    vars: { provider: "Fish Speech (self-hosted)" },
  });

  // A broken voice provider reports models-voice error without a contradictory "Off" voice row.
  const problem = "OpenAI-compatible endpoint needs an API base: set OPENAI_COMPATIBLE_BASE_URL";
  const brokenVoice: Status = {
    ...voiceOff,
    call: { realtime: false, roles: [HEARING, MIND, { ...VOICE, ...turnedOff, problem }] },
  };
  expect(item(brokenVoice, "models-voice")?.tone).toBe("error");
  expect(item(brokenVoice, "voice")).toBeUndefined();
});

test("the verdict: an error blocks calls, a warning wants a look, information is fine", () => {
  expect(verdict([{ tone: "ok" }, { tone: "info" }])).toBe("ready");
  expect(verdict([{ tone: "info" }, { tone: "warn" }])).toBe("attention");
  expect(verdict([{ tone: "warn" }, { tone: "error" }, { tone: "ok" }])).toBe("blocked");
});

test("memory off links to the wizard's memory step; missing keys warn and link to providers", () => {
  const memory = (state: Status["memory"]) => item({ ...HEALTHY, memory: state }, "memory");
  expect(memory({ configured: false, ready: false, problem: null })?.fix).toEqual({
    kind: "link",
    to: "/setup?step=memory",
    label: "home.fix.memory",
  });
  expect(memory({ configured: true, ready: false, problem: "missing key" })).toMatchObject({
    tone: "warn",
    detail: "missing key",
    fix: { kind: "link", to: "/settings?tab=providers", label: "home.fix.setup" },
  });
});

test("index tables: never built, stale, and a missing broadcast overview link to the studio", () => {
  type Index = Status["index"];
  const [streams, facts] = HEALTHY.index.tables as [
    Index["tables"][number],
    Index["tables"][number],
  ];
  const index = (patch: Partial<Index>): Status => ({
    ...HEALTHY,
    index: { ...HEALTHY.index, ...patch },
  });
  expect(item(index({ tables: [] }), "facts")).toMatchObject({
    tone: "info",
    text: "home.ready.facts.none",
    fix: { to: "/personas/milky-green/knowledge" },
  });
  expect(item(index({ tables: [{ ...streams, stale: true }, facts] }), "streams")).toMatchObject({
    tone: "warn",
    fix: { to: "/personas/milky-green/videos", label: "home.fix.reingest" },
  });
  const unbuilt = { ...facts, built: false, rows: null, builtAt: null };
  expect(item(index({ tables: [streams, unbuilt] }), "facts")?.text).toBe("home.ready.facts.none");
  const unrecorded = { ...facts, rows: null, builtAt: null, model: null, dim: null };
  expect(item(index({ tables: [streams, unrecorded] }), "facts")).toEqual({
    id: "facts",
    tone: "ok",
    text: "home.ready.facts.built",
  });
  expect(item(index({ catalogBuiltAt: null }), "streams")).toMatchObject({
    tone: "info",
    text: "home.ready.streams.noCatalog",
  });
});

test("tools, disk, the last error, a live call and a pending restart", () => {
  const status: Status = {
    ...HEALTHY,
    restartRequired: true,
    activeCalls: 1,
    selfieReferences: 0,
    ytDlp: { state: "unavailable", reason: "GitHub unreachable" },
    ffmpeg: false,
    freeBytes: 2e9,
    lastSessionError: { message: "TTS 402", at: "2026-11-05T10:00:00Z" },
  };
  const items = readiness(status, plain);
  expect(items.slice(0, 2).map((entry) => entry.id)).toEqual(["restart", "call"]);
  const byId = Object.fromEntries(items.map((entry) => [entry.id, entry]));
  expect(byId.restart?.fix).toEqual({ kind: "restart" });
  expect(byId.selfies?.fix).toMatchObject({ to: "/personas/milky-green/references" });
  expect(byId.ytdlp).toMatchObject({ tone: "warn", detail: "GitHub unreachable" });
  expect(byId.ytdlp?.fix).toBeUndefined();
  expect(byId.ffmpeg?.tone).toBe("info");
  expect(byId.disk).toMatchObject({ tone: "warn", vars: { free: "2000000000B" } });
  expect(byId.lastError).toMatchObject({
    detail: "TTS 402",
    vars: { when: "@2026-11-05T10:00:00Z" },
  });
  expect(item({ ...HEALTHY, freeBytes: null }, "disk")).toBeUndefined();
});

test("a restart only the MCP server needs is information, not a warning", () => {
  expect(item({ ...HEALTHY, mcpRestartRequired: true }, "restart")).toEqual({
    id: "restart",
    tone: "info",
    text: "home.ready.mcpRestart",
    fix: { kind: "restart" },
  });
  const both = { ...HEALTHY, restartRequired: true, mcpRestartRequired: true };
  expect(item(both, "restart")?.text).toBe("home.ready.restart");
});

test("studio paths encode the id, and formats follow the language", () => {
  expect(studioPath("a b", "voice")).toBe("/personas/a%20b/voice");
  const zh = formatsFor("zh-Hans");
  expect(formatsFor("en").bytes(12.34e9)).toBe("12.3 GB");
  expect(zh.count(12345)).toBe("12,345");
  expect(zh.date("not a date")).toBe("not a date");
});
