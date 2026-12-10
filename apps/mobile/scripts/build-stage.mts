// Builds the call stage's assets: assets/stage.html, the avatar stage page (stage/main.ts) with
// its worker, the PSD2Live runtime and the VRM code all inside one file, since a WebView loading it
// from the app's files can fetch nothing beside it; and assets/motions/, the web app's bundled
// motions, which the app reads as its own. Run `pnpm build:stage` after the SDK's avatar code
// changes; the root workspace must be installed, for three and three-vrm.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Plugin, rolldown } from "rolldown";

const HERE = resolve(import.meta.dirname, "..");
const ROOT = resolve(HERE, "../..");
const AVATAR = join(ROOT, "packages/sdk/src/avatar");
const OUT = join(HERE, "assets/stage.html");
const MOTIONS = join(HERE, "assets/motions");

const wasm = readFileSync(join(AVATAR, "psd2live/wasm/p2l_runtime.wasm")).toString("base64");

/** A stand-in module for imports the page never calls. */
function stub(id: string, code: string): Plugin {
  const virtual = `\0stub:${id}`;
  return {
    name: `stub ${id}`,
    resolveId: (source) => (source === id ? virtual : null),
    load: (loaded) => (loaded === virtual ? code : null),
  };
}

/**
 * Rewrites one source line of the SDK, with `imports` put above the file for what the new line
 * names; the build fails if the SDK no longer has the line.
 */
function rewrite(file: string, from: string, to: string, imports = ""): Plugin {
  let done = false;
  return {
    name: `rewrite ${file}`,
    transform(code, id) {
      if (!id.endsWith(file)) return null;
      if (!code.includes(from)) throw new Error(`${file} no longer has: ${from}`);
      done = true;
      return imports + code.replace(from, to);
    },
    buildEnd() {
      if (!done) throw new Error(`${file} was not bundled`);
    },
  };
}

async function bundle(input: string, plugins: Plugin[]): Promise<string> {
  const build = await rolldown({
    input,
    platform: "browser",
    plugins,
    resolve: {
      alias: {
        "@laplace.live/eidolon-sdk/avatar": join(AVATAR, "index.ts"),
        "@": join(ROOT, "apps/web/src"),
      },
    },
  });
  const { output } = await build.generate({
    format: "esm",
    codeSplitting: false,
    minify: true,
  });
  await build.close();
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== "chunk")
    throw new Error(`${input}: expected one chunk`);
  return chunk.code;
}

const RUNTIME_URL = 'new URL("./wasm/p2l_runtime.wasm", import.meta.url)';

// The page compiles the runtime and hands every worker the module, so the worker names no file.
const worker = await bundle(join(AVATAR, "worker-entry.ts"), [
  rewrite("psd2live/runtime.ts", RUNTIME_URL, 'new URL("about:blank")'),
  // A 3D model's textures are decoded at a phone's size (stage/textures.ts).
  rewrite(
    "vrm/loader.ts",
    "await createImageBitmap(blob, {",
    "await textureBitmap(copy, blob, {",
    `import { textureBitmap } from ${JSON.stringify(join(HERE, "stage/textures.ts"))};\n`,
  ),
]);
const page = await bundle(join(HERE, "stage/main.ts"), [
  // The runtime's bytes stand where its URL did: a page opened from a file may fetch nothing beside
  // it, a data: URL included (WebKit answers "Load failed"), and the SDK compiles bytes as readily.
  rewrite(
    "psd2live/runtime.ts",
    RUNTIME_URL,
    `Uint8Array.from(atob("${wasm}"), (char) => char.charCodeAt(0))`,
  ),
  rewrite(
    "worker-client.ts",
    'new URL("./worker-entry.ts", import.meta.url)',
    "globalThis.__stageWorkerUrl",
  ),
  // The page draws every model in the worker; the VRM code there needn't ship twice.
  {
    name: "no main-thread vrm",
    resolveId: (source, importer) =>
      source === "./vrm/model.ts" && importer?.endsWith("avatar/load.ts") ? "\0no-vrm" : null,
    load: (id) => (id === "\0no-vrm" ? "export {};" : null),
  },
  // character-models.ts also holds the web app's queries, which the page never runs.
  stub("@tanstack/react-query", "export const queryOptions = (options) => options;"),
]);

// A script's text ends at the first "</script", wherever it stands.
const inline = (code: string) => code.replaceAll("</script", "<\\/script");

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}canvas{position:fixed;inset:0;width:100%;height:100%}</style>
</head>
<body>
<canvas></canvas>
<script id="worker" type="text/plain">${inline(worker)}</script>
<script>globalThis.__stageWorkerUrl = URL.createObjectURL(new Blob([document.getElementById("worker").textContent], { type: "text/javascript" }));</script>
<script type="module">${inline(page)}</script>
</body>
</html>
`;

mkdirSync(join(HERE, "assets"), { recursive: true });
writeFileSync(OUT, html);
// Copied afresh: a file the web app renames then fails the app's bundle instead of shipping stale.
rmSync(MOTIONS, { recursive: true, force: true });
cpSync(join(ROOT, "apps/web/src/assets/motions"), MOTIONS, { recursive: true });
console.log(
  `${OUT}: ${(html.length / 1024).toFixed(0)} KiB (worker ${(worker.length / 1024).toFixed(0)}, page ${(page.length / 1024).toFixed(0)})`,
);
