// Fakes and a booted local server for the local tests: the real local code over fake packages, a
// fixture web build (tests never read apps/web/dist), and raw-socket requests for what fetch
// would normalize or refuse to send.
import "../../../../packages/config/test/isolated-guard.ts";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AllowedOffer } from "@eidolon/access";
import * as access from "@eidolon/access";
import {
  dataHome,
  installSettings,
  type LogLevel,
  resetSettings,
  setSettingDefaults,
} from "@eidolon/config";
import type { MemoryAdmin } from "@eidolon/memory";
import type { AnyCallBinding } from "@eidolon/runtime";
import { PROOF_HEADER } from "../../src/local/api.ts";
import { bootLocal, type LocalModules, type LocalServer } from "../../src/local/boot.ts";
import type { BootIo } from "../../src/local/process-io.ts";
import type { ListeningMessage } from "../../src/local/supervisor.ts";
import { type LocalToken, loadLocalToken, sessionCookieName } from "../../src/local/token.ts";
import { ANSWER } from "../fakes.ts";

export const INDEX_HTML = '<!doctype html><html lang="en"><title>Eidolon</title></html>';
export const APP_JS = "console.log('eidolon');";

/** A web build: index.html, a hashed asset, a root file, and (on request) links out of it. */
export function fixtureDist(options: { outside?: string } = {}): string {
  const dist = mkdtempSync(join(tmpdir(), "eidolon-dist-"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), INDEX_HTML);
  writeFileSync(join(dist, "assets", "app-3f1c0d4e.js"), APP_JS);
  writeFileSync(join(dist, "robots.txt"), "User-agent: *\n");
  if (options.outside !== undefined) {
    symlinkSync(options.outside, join(dist, "assets", "leak.txt"));
    symlinkSync(join(options.outside, ".."), join(dist, "outside"));
  }
  return dist;
}

export interface RecordedOffer {
  readonly admission: AllowedOffer;
  readonly binding: AnyCallBinding | undefined;
}

export interface Fakes {
  readonly modules: LocalModules;
  readonly offers: RecordedOffer[];
  readonly admitted: string[];
  readonly levels: LogLevel[];
  memoryAdmin: MemoryAdmin | null;
}

/** The packages, faked where they would load models, open Zvec or reach a network. */
export function fakeModules(): Fakes {
  const offers: RecordedOffer[] = [];
  const admitted: string[] = [];
  const levels: LogLevel[] = [];
  const fakes: Fakes = {
    offers,
    admitted,
    levels,
    memoryAdmin: null,
    modules: {
      access: {
        ...access,
        admitOffer: async (input) => {
          admitted.push(input.bodyText);
          return access.admitOffer(input, { quota: new access.SlidingWindowQuota(5, 3600) });
        },
        anonOfferQuota: () => ({ maxPerWindow: 5, windowSeconds: 3600 }),
      },
      imagegen: { selfieResponse: () => new Response(null, { status: 404 }) },
      memory: { memoryAdmin: () => fakes.memoryAdmin },
      retrieval: {
        warmTokenizer: () => {},
        resolveDbPath: () => "/fake/index",
        warmStreamCatalog: async () => {},
      },
      runtime: {
        configureLogging: ({ level }) => {
          levels.push(level);
        },
        warmAudioModels: async () => {},
        createSignallingServer: () => ({
          offer: async (admission, binding) => {
            offers.push({ admission, binding });
            return { status: 200, body: ANSWER };
          },
          patch: async () => ({ status: 200, body: { status: "success" } }),
          close: async () => {},
          activeSessions: 0,
        }),
      },
      turn: {
        iceServiceFromEnv: () => ({
          browserPayload: async () => ({ iceServers: [] }),
          serverPlan: async () => ({ iceServers: [], relayOnly: false, turnUrl: null }),
        }),
      },
      mcp: { createMcpHandler: async () => ({ handle: async () => new Response("mcp") }) },
    },
  };
  return fakes;
}

export interface FakeIo extends BootIo {
  readonly out: string[];
  readonly err: string[];
  readonly exits: number[];
  readonly opened: string[];
  readonly notified: ListeningMessage[];
  shutdown: (() => void) | null;
  now: number;
}

export function fakeIo(): FakeIo {
  const io: FakeIo = {
    out: [],
    err: [],
    exits: [],
    opened: [],
    notified: [],
    shutdown: null,
    now: 1_793_000_000,
    stdout: (text) => {
      io.out.push(text);
    },
    stderr: (text) => {
      io.err.push(text);
    },
    exit: (code) => {
      io.exits.push(code);
    },
    openBrowser: (url) => {
      io.opened.push(url);
    },
    onShutdown: (handler) => {
      io.shutdown = handler;
    },
    notify: (message) => {
      io.notified.push(message);
    },
    nowSeconds: () => io.now,
  };
  return io;
}

export interface Booted {
  readonly server: LocalServer;
  readonly fakes: Fakes;
  readonly io: FakeIo;
  readonly port: number;
  readonly base: string;
  readonly token: LocalToken;
  /** `Cookie: …` for a signed-in browser. */
  readonly cookie: string;
  /** What the signed-in page sends as X-Eidolon-Proof beside the cookie. */
  readonly proof: string;
  readonly origin: string;
  /** The headers a signed-in page of the app sends: the cookie, the proof and its Origin. */
  readonly session: Readonly<Record<string, string>>;
  stop(): Promise<void>;
}

/** Boots the local server on 127.0.0.1 at a free port, over a fixture build. */
export async function bootFixture(
  options: { argv?: string[]; dist?: string; fakes?: Fakes; io?: FakeIo } = {},
): Promise<Booted> {
  const fakes = options.fakes ?? fakeModules();
  const io = options.io ?? fakeIo();
  const dist = options.dist ?? fixtureDist();
  const argv = options.argv ?? ["--host", "127.0.0.1", "--port", "0", "--no-open"];
  // What load-env.ts does in server.ts before the boot.
  installSettings();
  const server = await bootLocal(argv, fakes.modules, { dist, io });
  if (server === null) throw new Error(`boot exited: ${io.err.join("")}`);
  const port = server.bot.server.port as number;
  const token = loadLocalToken();
  const cookie = token.sessionCookie(port).split(";")[0] as string;
  const proof = token.proof();
  const origin = `http://127.0.0.1:${port}`;
  return {
    server,
    fakes,
    io,
    port,
    base: `http://127.0.0.1:${port}`,
    token,
    cookie,
    proof,
    origin,
    session: { Cookie: cookie, [PROOF_HEADER]: proof, Origin: origin },
    async stop() {
      await server.bot.stop();
      if (options.dist === undefined) rmSync(dist, { recursive: true, force: true });
    },
  };
}

/** Undoes what a boot leaves in the process: the per-persona defaults, settings, the data home. */
export function cleanUpBoot(): void {
  setSettingDefaults(null);
  resetSettings();
  rmSync(dataHome(), { recursive: true, force: true });
}

export interface RawResponse {
  readonly status: number;
  readonly headers: Map<string, string>;
  readonly body: string;
}

/** A chunked body's bytes, without the chunk sizes and trailers between them. */
function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let at = 0;
  for (;;) {
    const end = body.indexOf("\r\n", at);
    const size = end === -1 ? 0 : Number.parseInt(body.subarray(at, end).toString("latin1"), 16);
    if (!(size > 0)) return Buffer.concat(parts);
    parts.push(body.subarray(end + 2, end + 2 + size));
    at = end + 2 + size + 2;
  }
}

/** One HTTP/1.1 exchange over a socket, sent byte for byte: `..`, odd Hosts, no Host at all. */
export function raw(port: number, head: string, body = ""): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("error", reject);
    socket.on("end", () => {
      const bytes = Buffer.concat(chunks);
      const split = bytes.indexOf("\r\n\r\n");
      const [statusLine, ...lines] = bytes
        .subarray(0, split === -1 ? bytes.length : split)
        .toString("utf8")
        .split("\r\n");
      const headers = new Map<string, string>();
      for (const line of lines) {
        const colon = line.indexOf(":");
        headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
      }
      const rest = split === -1 ? Buffer.alloc(0) : bytes.subarray(split + 4);
      resolve({
        status: Number((statusLine ?? "").split(" ")[1]),
        headers,
        body: (headers.get("transfer-encoding") === "chunked" ? dechunk(rest) : rest).toString(
          "utf8",
        ),
      });
    });
    socket.write(`${head.replace(/\n/g, "\r\n")}\r\nConnection: close\r\n\r\n${body}`);
  });
}

export { sessionCookieName };
