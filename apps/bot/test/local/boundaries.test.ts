// What keeps the local app out of production: main.ts reaches none of it, nor the store it keeps
// chats in, nor the assistant, nor the desktop app, nothing outside apps/bot/src/local names it,
// apps/bot gains no dependency unlisted here, and the SPA's leaves import nothing but
// @eidolon/chat's types.
import "../../../../packages/config/test/isolated-guard.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  ERROR_CODES,
  JOB_COMMANDS,
  LOCAL_ROUTES,
  type LocalApi,
  type LocalRoute,
} from "../../src/local/api.ts";
import { localRouteModules } from "../../src/local/extension.ts";
import type { LocalApp } from "../../src/local/router.ts";
import { chatRunner } from "../../src/local/routes/chats.ts";
import { sessionRoutes } from "../../src/local/session.ts";
import { TaskManager } from "../../src/local/tasks/manager.ts";
import { LocalToken } from "../../src/local/token.ts";
import { scan } from "./scan.ts";

const ROOT = resolve(import.meta.dirname, "../../../..");
const BOT_SRC = join(ROOT, "apps", "bot", "src");
const LOCAL_SRC = join(BOT_SRC, "local");
/** The one local module that copies the environment: for the children that apply the .env. */
const ENVIRON = join(LOCAL_SRC, "environ.ts");

interface Workspace {
  readonly dir: string;
  readonly exports: Readonly<Record<string, string>>;
}

function workspaces(): Map<string, Workspace> {
  const found = new Map<string, Workspace>();
  for (const group of ["apps", "packages"]) {
    for (const name of readdirSync(join(ROOT, group))) {
      const manifest = join(ROOT, group, name, "package.json");
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
        name: string;
        exports?: Record<string, string>;
      };
      found.set(pkg.name, { dir: join(ROOT, group, name), exports: pkg.exports ?? {} });
    }
  }
  return found;
}

/** Every workspace file main.ts loads, and every specifier it meets on the way. */
function importGraph(entry: string): { files: Set<string>; specifiers: Set<string> } {
  const packages = workspaces();
  const files = new Set<string>();
  const specifiers = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of scan(file)) {
      specifiers.add(specifier);
      let target: string | null = null;
      if (specifier.startsWith(".")) {
        target = resolve(dirname(file), specifier);
      } else {
        const parts = specifier.split("/");
        const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] as string);
        const workspace = packages.get(name);
        const sub = `.${specifier.slice(name.length)}` || ".";
        const entryPath = workspace?.exports[sub === "." ? "." : sub];
        if (workspace && entryPath) target = join(workspace.dir, entryPath);
      }
      if (target !== null && existsSync(target) && statSync(target).isFile()) queue.push(target);
    }
  }
  return { files, specifiers };
}

function sources(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((name) => name.endsWith(".ts"))
    .map((name) => join(dir, name));
}

describe("production never loads the local app", () => {
  test("main.ts reaches the engine and the chat format, but none of local/, ingest, the assistant, cli, apps/web, apps/desktop or the chat store", () => {
    const { files, specifiers } = importGraph(join(BOT_SRC, "main.ts"));
    const reached = [...files].map((file) => relative(ROOT, file));
    expect(reached).toContain("apps/bot/src/server.ts");
    expect(reached).toContain("packages/runtime/src/index.ts");
    expect(reached).toContain("packages/memory/src/admin.ts");
    // The production chat endpoint (apps/bot/src/chat) runs turns, and keeps nothing.
    expect(reached).toContain("apps/bot/src/chat/routes.ts");
    expect(reached).toContain("packages/engine/src/index.ts");
    expect(reached).toContain("packages/chat/src/index.ts");
    const forbidden = reached.filter(
      (file) =>
        file.startsWith("apps/bot/src/local/") ||
        file.startsWith("apps/web/") ||
        file.startsWith("apps/desktop/") ||
        file.startsWith("apps/cli/") ||
        file.startsWith("apps/relay/") ||
        file.startsWith("packages/ingest/") ||
        file.startsWith("packages/assistant/") ||
        file.startsWith("packages/sdk/") ||
        file.startsWith("packages/subspace/") ||
        file === "packages/chat/src/jsonl.ts" ||
        file === "packages/chat/src/contract.ts",
    );
    expect(forbidden).toEqual([]);
    expect(
      [...specifiers].filter(
        (s) =>
          /^@eidolon\/(ingest|assistant|cli|subspace|relay)(\/|$)/.test(s) ||
          /^@laplace\.live\/eidolon-sdk(\/|$)/.test(s) ||
          /^@eidolon\/chat\/(jsonl|contract)$/.test(s) ||
          s.includes("/local"),
      ),
    ).toEqual([]);
  });

  test("main.ts reaches the voice engine only through runtime, and the turn engine through it or the chat endpoint", () => {
    const { files } = importGraph(join(BOT_SRC, "main.ts"));
    const reached = [...files].map((file) => relative(ROOT, file));
    expect(reached).toContain("packages/runtime/src/native/engine.ts");
    expect(reached).toContain("packages/engine/src/index.ts");
    const importers = (pattern: RegExp): string[] =>
      [...files]
        .filter((file) => scan(file).some((s) => pattern.test(s)))
        .map((file) => relative(ROOT, file))
        .filter(
          (file) =>
            !file.startsWith("packages/runtime/src/") && !file.startsWith("packages/voice/src/"),
        );
    expect(importers(/^@eidolon\/voice(\/|$)/)).toEqual([]);
    expect(importers(/^@eidolon\/engine(\/|$)/).toSorted()).toEqual([
      "apps/bot/src/chat/call.ts",
      "apps/bot/src/chat/routes.ts",
    ]);
  });

  test("no file outside local/ names it", () => {
    for (const file of sources(BOT_SRC).filter((f) => !f.startsWith(`${LOCAL_SRC}/`))) {
      const text = readFileSync(file, "utf8");
      expect([relative(ROOT, file), text.includes("./local")]).toEqual([
        relative(ROOT, file),
        false,
      ]);
      const named = scan(file).filter((specifier) => /(^|\/)local(\/|$)/.test(specifier));
      expect([relative(ROOT, file), named]).toEqual([relative(ROOT, file), []]);
    }
  });

  test("apps/bot's external dependencies are exactly these", () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, "apps", "bot", "package.json"), "utf8"),
    ) as {
      dependencies: Record<string, string>;
    };
    const external = Object.entries(manifest.dependencies).filter(
      ([, version]) => !version.startsWith("workspace:"),
    );
    expect(Object.fromEntries(external)).toEqual({
      "@modelcontextprotocol/sdk": "1.32.2",
      sharp: "0.35.6",
      "smol-toml": "1.9.1",
      srvx: "1.0.8",
      yaml: "2.9.1",
      zod: "4.6.7",
    });
  });
});

describe("the local entries", () => {
  test("note the environment they started with, then load .env, before anything else", () => {
    for (const entry of ["main.ts", "server.ts"]) {
      expect([entry, scan(join(LOCAL_SRC, entry)).slice(0, 2)]).toEqual([
        entry,
        ["./environ.ts", "../load-env.ts"],
      ]);
    }
    expect(scan(ENVIRON)).toEqual([]);
  });

  test("read no env themselves: settings go through @eidolon/config", () => {
    for (const file of sources(LOCAL_SRC).filter((f) => f !== ENVIRON)) {
      const text = readFileSync(file, "utf8");
      expect([relative(ROOT, file), text.includes("process.env")]).toEqual([
        relative(ROOT, file),
        false,
      ]);
    }
  });

  test("hash no key: token.ts digests its random secret to compare it in constant time, chatgpt.ts its sign-in's random PKCE verifier", () => {
    const hashing = sources(LOCAL_SRC)
      .filter((file) => /\b(createHash|CryptoHasher)\b/.test(readFileSync(file, "utf8")))
      .map((file) => relative(LOCAL_SRC, file));
    expect(hashing).toEqual(["chatgpt.ts", "token.ts"]);
  });
});

describe("the SPA's leaves", () => {
  test("import nothing, so the browser build sees no Node", () => {
    for (const leaf of ["packages/ingest/src/progress.ts", "apps/cli/src/job.ts"]) {
      const text = readFileSync(join(ROOT, leaf), "utf8");
      expect([leaf, scan(join(ROOT, leaf)), /^\s*import\s/m.test(text)]).toEqual([leaf, [], false]);
    }
  });

  test("api.ts imports only types, and only from @eidolon/chat's main entry", () => {
    const file = join(LOCAL_SRC, "api.ts");
    const text = readFileSync(file, "utf8");
    // scan() sees every import a build keeps, so what is left is type-only.
    expect(scan(file)).toEqual([]);
    expect(/^\s*import\s+(?!type\s)/m.test(text)).toBe(false);
    const from = [...text.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((match) => match[1]);
    expect(from).toEqual(["@eidolon/chat"]);
  });

  test("@eidolon/chat's main entry reaches only its own modules, never the JSONL store", () => {
    const { files, specifiers } = importGraph(join(ROOT, "packages/chat/src/index.ts"));
    expect([...specifiers].filter((specifier) => !specifier.startsWith("./"))).toEqual([]);
    expect([...files].map((file) => relative(ROOT, file)).toSorted()).toEqual([
      "packages/chat/src/async_tool.ts",
      "packages/chat/src/format.ts",
      "packages/chat/src/index.ts",
      "packages/chat/src/join.ts",
      "packages/chat/src/memory.ts",
      "packages/chat/src/mentions.ts",
      "packages/chat/src/sig.ts",
      "packages/chat/src/summary.ts",
      "packages/chat/src/time_note.ts",
      "packages/chat/src/view.ts",
    ]);
  });
});

describe("the route table", () => {
  test("is exactly api.ts's LOCAL_ROUTES, each once", () => {
    const app: LocalApp = {
      port: () => 7860,
      activeCalls: () => 0,
      restart: () => {},
      onStop: () => {},
      memoryAdmin: () => null,
    };
    // Never booted: building the routes reads nothing of it.
    const tasks = new TaskManager({
      dataHome: "/nowhere",
      settings: () => ({
        enabled: false,
        folders: [],
        bash: true,
        spendPauseUsd: 1,
        contextTokens: 1,
        permissions: "ask",
      }),
      addFolder: () => {},
      problem: () => null,
      report: async () => {},
    });
    const registered = [
      ...sessionRoutes(app, new LocalToken("s".repeat(43))),
      ...localRouteModules(app, chatRunner(app), tasks),
    ].map((spec) => spec.route);
    expect(registered.toSorted()).toEqual([...LOCAL_ROUTES].toSorted());
    expect(new Set(registered).size).toBe(registered.length);
  });

  test("LOCAL_ROUTES lists every endpoint LocalApi types", () => {
    type Unlisted = Exclude<keyof LocalApi, LocalRoute>;
    const complete: [Unlisted] extends [never] ? true : Unlisted = true;
    expect(complete).toBe(true);
  });

  test("codes are unique", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(new Set(JOB_COMMANDS).size).toBe(JOB_COMMANDS.length);
    expect(new Set(LOCAL_ROUTES).size).toBe(LOCAL_ROUTES.length);
  });
});
