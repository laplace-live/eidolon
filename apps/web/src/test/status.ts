import type { Status } from "@/lib/api";

/** What GET status answers on an install with nothing missing. */
export const HEALTHY: Status = {
  version: "1.0.0",
  restartRequired: false,
  mcpRestartRequired: false,
  keys: [
    { account: "soniox", name: "Soniox", provider: "soniox", roles: ["hearing"], set: true },
    {
      account: "openrouter",
      name: "OpenRouter",
      provider: "openrouter",
      roles: ["mind"],
      set: true,
    },
    { account: "fish", name: "Fish Audio", provider: "fish", roles: ["voice"], set: true },
  ],
  call: {
    realtime: false,
    roles: [
      { role: "hearing", provider: "soniox", model: "stt-rt-v4", problem: null },
      { role: "mind", provider: "openrouter", model: "m", problem: null },
      { role: "voice", provider: "fish", model: "drama-3", problem: null },
    ],
  },
  persona: {
    id: "milky-green",
    name: "明前奶绿",
    shortName: "奶绿",
    avatar: false,
    appearance: { model: null },
    voice: { id: "a".repeat(32), source: "persona", ok: true, provider: "fish", account: "fish" },
  },
  index: {
    tables: [
      {
        table: "stream_chunks",
        built: true,
        rows: 900,
        builtAt: "2026-11-01T00:00:00Z",
        model: "m",
        dim: 3072,
        stale: false,
      },
      {
        table: "persona_facts",
        built: true,
        rows: 40,
        builtAt: "2026-11-02T00:00:00Z",
        model: "m",
        dim: 3072,
        stale: false,
      },
    ],
    catalogBuiltAt: "2026-11-01T00:00:00Z",
  },
  selfieReferences: 2,
  memory: { configured: true, ready: true, problem: null },
  ytDlp: { state: "installed", tag: "2026.10.30" },
  ffmpeg: true,
  freeBytes: 200e9,
  lastSessionError: null,
  activeCalls: 0,
  assistant: {
    enabled: true,
    ready: true,
    problem: null,
    running: 0,
    search: { on: false, problem: null },
    kinds: { quick: null, coding: null, research: null },
  },
};

/** `HEALTHY` with these accounts' keys unset. */
export function withoutKeys(...accounts: string[]): Status {
  return {
    ...HEALTHY,
    keys: HEALTHY.keys.map((key) =>
      accounts.includes(key.account) ? { ...key, set: false } : key,
    ),
  };
}
