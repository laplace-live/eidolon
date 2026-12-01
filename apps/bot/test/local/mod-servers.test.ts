// The mods' server halves with real children: a server.js sets up under Node's permission model,
// gives her text and tools, answers its page's actions and keeps its store; one that throws as it
// sets up fails at once, one that crashes starts again until its third crash in a minute.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import { type ModListed, modFound, modsDir, writeModSource } from "@eidolon/config/ui-mods";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ModServerError, ModServers, type ModTurn } from "../../src/local/mods/servers.ts";
import { ensureDataHome } from "../../src/local/write.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";

const TURN: ModTurn = {
  persona: { id: "milky-green", name: "明前奶绿" },
  chat: { id: "chat-1" },
  timeZone: "Asia/Shanghai",
};

let logs: CapturedLogs;
let servers: ModServers;
let changes: number;

beforeEach(() => {
  ensureDataHome();
  rmSync(uiDir(), { recursive: true, force: true });
  logs = captureLogs();
  changes = 0;
  servers = new ModServers({
    dir: uiDir(),
    version: "9.9.9",
    onChange: () => changes++,
    restartMs: 20,
  });
});

afterEach(async () => {
  await servers.stop();
  logs.restore();
});

/** Writes `source` as mod `name`'s server.js, and the mod as the ui folder would list it. */
function mod(name: string, source: string, on = true): ModListed {
  writeModSource(name, source, uiDir(), "server.js");
  return { ...modFound(name), on };
}

async function until<T>(read: () => T, done: (value: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out; last ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const running = (name: string) =>
  until(
    () => servers.status(name).state,
    (s) => s === "running",
  );

const WEATHER = `
export default function setup(mod) {
  mod.context((turn) => turn.persona.name + "在" + turn.timeZone + "，下雨了。" + mod.name + "@" + mod.version);
  mod.tool(
    {
      name: "umbrella",
      description: "Opens her umbrella.",
      parameters: { type: "object", properties: { color: { type: "string" } }, required: ["color"] },
    },
    (input, turn) => {
      mod.store.set({ open: true, color: input.color, by: turn.persona.id });
      return { ok: true };
    },
  );
  mod.tool({ name: "count", description: "Counts." }, () => 3);
  mod.action("close", (input) => {
    mod.store.set({ open: false, why: input?.why ?? null });
    return "closed";
  });
  mod.action("boom", () => {
    throw new RangeError("no umbrella here");
  });
  mod.store.subscribe((value) => console.log("heard", JSON.stringify(value)));
}
`;

describe("a server.js", () => {
  test("gives her text and tools, answers its page, and keeps its store", async () => {
    servers.sync([mod("weather", WEATHER)]);
    expect(servers.status("weather").state).toBe("starting");
    await running("weather");
    expect(servers.status("weather")).toEqual({
      state: "running",
      tools: ["mod__weather__umbrella", "mod__weather__count"],
      context: null,
    });

    const signal = new AbortController().signal;
    expect(await servers.context(TURN, signal)).toEqual([
      { name: "weather", text: "明前奶绿在Asia/Shanghai，下雨了。weather@9.9.9" },
    ]);
    expect(servers.status("weather").context).toBe(
      "明前奶绿在Asia/Shanghai，下雨了。weather@9.9.9",
    );

    expect(servers.tools().map(({ name, spec }) => [name, spec.required])).toEqual([
      ["mod__weather__umbrella", ["color"]],
      ["mod__weather__count", []],
    ]);
    expect(await servers.runTool("weather", "umbrella", { color: "red" }, TURN, signal)).toEqual({
      ok: true,
    });
    expect(await servers.runTool("weather", "count", {}, TURN, signal)).toBe(3);
    expect(servers.store("weather")).toEqual({ open: true, color: "red", by: "milky-green" });

    expect(await servers.action("weather", "close", { why: "sun" })).toBe("closed");
    expect(servers.store("weather")).toEqual({ open: false, why: "sun" });
    await expect(servers.action("weather", "boom", null)).rejects.toMatchObject({
      code: "mod-action-failed",
      message: expect.stringContaining("RangeError: no umbrella here"),
    });
    await expect(servers.action("weather", "nope", null)).rejects.toMatchObject({
      code: "unknown-mod-action",
    });
    await expect(servers.action("nobody", "close", null)).rejects.toBeInstanceOf(ModServerError);

    // A page's set reaches the child, which logs what it heard.
    servers.setStore("weather", { open: true, color: "blue" });
    await until(
      () => logs.lines().join("\n"),
      (text) => text.includes('[mod weather] heard {"open":true,"color":"blue"}'),
    );
    const path = join(modsDir(uiDir()), "weather", "store.json");
    await until(
      () => (existsSync(path) ? readFileSync(path, "utf8") : ""),
      (text) => text === '{"open":true,"color":"blue"}\n',
    );
    expect(() => servers.setStore("weather", "x".repeat(1024 * 1024))).toThrow(RangeError);
  });

  test("streams each store, none included, then each change", async () => {
    servers.sync([mod("weather", WEATHER)]);
    writeModSource("quiet", "export default () => {};\n", uiDir());
    await running("weather");
    const reader = servers.live().getReader();
    const decoder = new TextDecoder();
    const next = async () => JSON.parse(decoder.decode((await reader.read()).value));
    expect(await next()).toEqual({ name: "quiet", value: null });
    expect(await next()).toEqual({ name: "weather", value: null });
    await servers.action("weather", "close", {});
    expect(await next()).toEqual({ name: "weather", value: { open: false, why: null } });
    await reader.cancel();
  });

  test("reads its own folder and nothing else, with none of the app's environment", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-secret");
    try {
      servers.sync([
        mod(
          "nosy",
          `
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
const tryIt = (f) => { try { f(); return "allowed"; } catch (e) { return e.code ?? e.message; } };
export default function setup(mod) {
  const folder = new URL(".", import.meta.url);
  mod.action("probe", () => ({
    own: tryIt(() => readFileSync(new URL("server.js", folder))),
    home: tryIt(() => readdirSync(homedir())),
    spawn: tryIt(() => execFileSync(process.execPath, ["-v"])),
    keys: Object.keys(process.env).filter((key) => key.includes("API_KEY")),
  }));
}
`,
        ),
      ]);
      await running("nosy");
      expect(await servers.action("nosy", "probe", null)).toEqual({
        own: "allowed",
        home: "ERR_ACCESS_DENIED",
        spawn: "ERR_ACCESS_DENIED",
        keys: [],
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("one that throws as it sets up fails at once, its error kept for this server.js", async () => {
    const broken = mod(
      "broken",
      "export default function setup(mod) {\n  mod.tool({ name: 'Bad Name', description: 'x' }, () => 1);\n}\n",
    );
    servers.sync([broken]);
    await until(
      () => servers.status("broken").state,
      (state) => state === "failed",
    );
    const found = modFound("broken");
    expect(found.server?.error).toMatch(/^TypeError: a tool's name is lowercase letters/);
    expect(found.server?.error).toContain("server.js:2:");
    expect(readFileSync(join(modsDir(uiDir()), "broken", "server.error"), "utf8")).toMatch(
      new RegExp(`\\nserver\\.js sha256:${broken.server?.hash}\\n$`),
    );
    // Saved again, it starts over.
    servers.sync([mod("broken", "export default function setup() {}\n")]);
    await running("broken");
  });

  test("one that crashes starts again, until its third crash in a minute", async () => {
    servers.sync([
      mod(
        "flaky",
        `export default function setup(mod) {
  mod.action("crash", () => { setTimeout(() => { throw new Error("crashed on purpose"); }); return 1; });
}
`,
      ),
    ]);
    for (let crash = 1; crash <= 2; crash++) {
      await running("flaky");
      await servers.action("flaky", "crash", null);
      await until(
        () => servers.status("flaky").state,
        (state) => state !== "running",
      );
    }
    await running("flaky");
    await servers.action("flaky", "crash", null);
    await until(
      () => servers.status("flaky").state,
      (state) => state === "failed",
    );
    expect(modFound("flaky").server?.error).toContain("Error: crashed on purpose");
  });

  test("a slow mod is left out of her turn, and a stopped one stops", async () => {
    servers.sync([
      mod(
        "slow",
        "export default (mod) => mod.context(() => new Promise((done) => setTimeout(() => done('late'), 2000)));\n",
      ),
      mod("weather", WEATHER),
    ]);
    await running("slow");
    await running("weather");
    const blocks = await servers.context(TURN, new AbortController().signal, 200);
    expect(blocks.map(({ name }) => name)).toEqual(["weather"]);
    expect(logs.lines().join("\n")).toContain("[mod slow] Gave her no text");

    servers.sync([{ ...modFound("weather"), on: false }]);
    expect(servers.status("weather").state).toBe("off");
    expect(servers.status("slow").state).toBe("off");
    expect(servers.tools()).toEqual([]);
    await expect(
      servers.runTool("weather", "count", {}, TURN, new AbortController().signal),
    ).rejects.toMatchObject({ code: "mod-not-running" });
  });

  test("stderr with no newline is logged as it comes, never held", async () => {
    servers.sync([
      mod(
        "noisy",
        "export default (mod) => mod.action('shout', () => { process.stderr.write('x'.repeat(5000)); return 1; });\n",
      ),
    ]);
    await running("noisy");
    await servers.action("noisy", "shout", null);
    await until(
      () => logs.lines().join("\n"),
      (text) => text.includes(`[mod noisy] ${"x".repeat(1000)}`),
    );
  });

  test("a store.json that isn't JSON starts empty, and is kept until the mod sets one", async () => {
    mod("weather", WEATHER, false);
    const path = join(modsDir(uiDir()), "weather", "store.json");
    writeFileSync(path, "{");
    expect(servers.store("weather")).toBeNull();
    expect(readFileSync(path, "utf8")).toBe("{");
    expect(changes).toBe(0);
    servers.setStore("weather", { open: true });
    await until(
      () => readFileSync(path, "utf8"),
      (text) => text === '{"open":true}\n',
    );
  });

  test("a child's write made before a page's set reached it loses to the page's", async () => {
    servers.sync([
      mod(
        "race",
        `export default function setup(mod) {
  mod.store.subscribe((value) => console.log("heard", JSON.stringify(value)));
  mod.action("later", () => {
    setTimeout(() => mod.store.set({ by: "child" }), 20);
    return 1;
  });
}
`,
      ),
    ]);
    await running("race");
    await servers.action("race", "later", null);
    // The child sets its write going while this process is busy, before the page's set reaches it.
    const end = Date.now() + 300;
    while (Date.now() < end) {
      // Held: the child's message waits in the pipe.
    }
    servers.setStore("race", { by: "page" });
    await until(
      () => logs.lines().join("\n"),
      (text) => text.includes('[mod race] heard {"by":"page"}'),
    );
    expect(servers.store("race")).toEqual({ by: "page" });
  });

  test("a removed mod's store goes with it: one added again by its name starts from its own", async () => {
    const weather = mod("weather", WEATHER, false);
    servers.setStore("weather", { open: true });
    rmSync(join(modsDir(uiDir()), "weather"), { recursive: true, force: true });
    servers.sync([]);
    writeModSource("weather", WEATHER, uiDir(), "server.js");
    writeFileSync(join(modsDir(uiDir()), "weather", "store.json"), '{"fresh":true}');
    expect(servers.store("weather")).toEqual({ fresh: true });
    expect(weather.on).toBe(false);
  });

  // Node may emit a child's exit before its stderr ends, which no test here can force: this one
  // holds the tail's path into server.error.
  test("what a child wrote to stderr as it died is in its server.error", async () => {
    servers.sync([
      mod(
        "dying",
        "export default (mod) => mod.action('die', () => { process.stderr.write('last words\\n'); process.exit(3); });\n",
      ),
    ]);
    await running("dying");
    await servers.action("dying", "die", null).catch(() => {});
    const error = await until(
      () => modFound("dying").server?.error ?? null,
      (text) => text !== null,
    );
    expect(error).toMatch(/^server\.js exited with code 3:\nlast words$/);
  });

  test("an async store listener that rejects is logged, and the mod runs on", async () => {
    servers.sync([
      mod(
        "sulky",
        "export default (mod) => mod.store.subscribe(async () => { throw new Error('no thanks'); });\n",
      ),
    ]);
    await running("sulky");
    servers.setStore("sulky", { poke: 1 });
    await until(
      () => logs.lines().join("\n"),
      (text) => text.includes("[mod sulky] A store listener threw: Error: no thanks"),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(servers.status("sulky").state).toBe("running");
  });
});
