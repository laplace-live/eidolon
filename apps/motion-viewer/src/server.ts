// The viewer's local server, on 127.0.0.1 only: the page through Vite, her models from the data
// home, the library's clips, reference clips converted in memory, and picks.json.
import {
  createReadStream,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { resolveProjectPath } from "@eidolon/config";
import { createServer as createViteServer } from "vite";
import { findModels, type ModelEntry, readConfig, type ViewerPaths } from "./home.ts";
import type { Clip, Library } from "./library.ts";
import { References } from "./references.ts";

export interface ServeOptions {
  readonly paths: ViewerPaths;
  readonly port: number;
  /** A .vrm to offer first, besides the data home's. */
  readonly vrm?: string;
  readonly log: (line: string) => void;
}

function readLibrary(paths: ViewerPaths): Library | null {
  if (!existsSync(paths.libraryJson)) return null;
  return JSON.parse(readFileSync(paths.libraryJson, "utf8")) as Library;
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendFile(res: ServerResponse, file: string, type: string): void {
  res.writeHead(200, {
    "content-type": type,
    "content-length": statSync(file).size,
    "cache-control": "no-store",
  });
  createReadStream(file).pipe(res);
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function serve(options: ServeOptions): Promise<() => Promise<void>> {
  const { paths, port, log } = options;
  const models: ModelEntry[] = [
    ...(options.vrm
      ? [{ persona: "", name: options.vrm.split(/[\\/]/).pop() ?? "model.vrm", path: options.vrm }]
      : []),
    ...findModels(),
  ];
  const references = new References(readConfig(paths).references);
  references.scan(log);
  let library = readLibrary(paths);
  let libraryMtime = existsSync(paths.libraryJson) ? statSync(paths.libraryJson).mtimeMs : 0;
  const currentLibrary = () => {
    const mtime = existsSync(paths.libraryJson) ? statSync(paths.libraryJson).mtimeMs : 0;
    if (mtime !== libraryMtime) {
      library = readLibrary(paths);
      libraryMtime = mtime;
    }
    return library;
  };
  const clipById = (id: string): Clip | undefined =>
    currentLibrary()?.clips.find((c) => c.id === id) ?? references.clips.find((c) => c.id === id);

  // A page on another site could reach 127.0.0.1 through DNS rebinding; only our own Host passes.
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname;
    if (req.method === "GET" && path === "/api/state") {
      const lib = currentLibrary();
      return json(res, {
        home: paths.home,
        models: models.map((m, index) => ({ index, persona: m.persona, name: m.name })),
        library: lib ? { generatedAt: lib.generatedAt, clips: lib.clips.length } : null,
        references: [...new Set(references.clips.map((c) => c.reference))].map((name) => ({
          name,
          clips: references.clips.filter((c) => c.reference === name).length,
        })),
      });
    }
    if (req.method === "GET" && path === "/api/model") {
      const model = models[Number(url.searchParams.get("i") ?? 0)];
      if (!model || !existsSync(model.path)) return json(res, { error: "no such model" }, 404);
      return sendFile(res, model.path, "model/gltf-binary");
    }
    if (req.method === "GET" && path === "/api/library") {
      return json(res, { clips: [...(currentLibrary()?.clips ?? []), ...references.clips] });
    }
    if (req.method === "GET" && path === "/api/clip") {
      const id = url.searchParams.get("id") ?? "";
      const clip = clipById(id);
      if (!clip) return json(res, { error: "no such clip" }, 404);
      if (clip.reference) {
        const bytes = references.vrma(id);
        if (!bytes) return json(res, { error: "no such clip" }, 404);
        res.writeHead(200, { "content-type": "model/gltf-binary", "cache-control": "no-store" });
        return void res.end(bytes);
      }
      const file = join(paths.home, clip.path);
      if (!existsSync(file)) return json(res, { error: `missing ${clip.path}` }, 404);
      return sendFile(res, file, "model/gltf-binary");
    }
    if (path === "/api/picks") {
      if (req.method === "GET") {
        if (!existsSync(paths.picks)) return json(res, { version: 1, picks: {} });
        return sendFile(res, paths.picks, "application/json; charset=utf-8");
      }
      if (req.method === "PUT") {
        // JSON only: a cross-site form can't send it without a preflight this server never answers.
        if (!req.headers["content-type"]?.startsWith("application/json")) {
          return json(res, { error: "send JSON" }, 415);
        }
        const body = JSON.parse(await readBody(req, 8 * 1024 * 1024)) as { picks?: unknown };
        if (typeof body !== "object" || body === null || typeof body.picks !== "object") {
          return json(res, { error: "bad picks" }, 400);
        }
        writeFileSync(`${paths.picks}.tmp`, `${JSON.stringify(body, null, 1)}\n`);
        renameSync(`${paths.picks}.tmp`, paths.picks);
        res.writeHead(204).end();
        return;
      }
    }
    json(res, { error: "not found" }, 404);
  }

  const http = createServer();
  const vite = await createViteServer({
    configFile: false,
    root: resolveProjectPath("apps/motion-viewer/src/web"),
    cacheDir: resolveProjectPath("apps/motion-viewer/node_modules/.vite"),
    appType: "spa",
    logLevel: "warn",
    server: { middlewareMode: true, hmr: { server: http } },
  });
  http.on("request", (req, res) => {
    if (!allowedHosts.has(req.headers.host ?? "")) {
      res.writeHead(403).end("forbidden host");
      return;
    }
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      api(req, res, url).catch((error: unknown) => {
        if (!res.headersSent) json(res, { error: (error as Error).message }, 500);
        else res.end();
      });
      return;
    }
    vite.middlewares(req, res, () => {
      res.writeHead(404).end("not found");
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, "127.0.0.1", resolve);
  });
  log(
    `Motion Viewer: http://127.0.0.1:${port}/ (models: ${models.length}, library: ${library?.clips.length ?? 0} clips, references: ${references.clips.length} clips)`,
  );
  return async () => {
    await vite.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
}
