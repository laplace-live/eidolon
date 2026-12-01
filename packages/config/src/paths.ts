import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** The repository root. The Docker image keeps this layout. */
export const PROJECT_ROOT = resolve(import.meta.dirname, "../../..");

/** `PROJECT_ROOT / value`, as pathlib joins: an absolute `value` stands alone. */
export function resolveProjectPath(value: string): string {
  return isAbsolute(value) ? value : join(PROJECT_ROOT, value);
}

/**
 * A file the code ships with: `packaged` under `EIDOLON_APP_ROOT`, which the npm package's launcher
 * sets to the package, else `inCheckout` under this checkout. Every module of a bundle has dist/
 * as its `import.meta.dirname`, so a lookup relative to the code would break there.
 */
export function shippedPath(packaged: string, inCheckout: string): string {
  const root = process.env.EIDOLON_APP_ROOT;
  return root ? join(root, packaged) : join(PROJECT_ROOT, inCheckout);
}

/** The built web app the local server serves. */
export function webDist(): string {
  return shippedPath("web", "apps/web/dist");
}

/** The local web app's server, which its supervisor runs. */
export function serverEntry(): string {
  return shippedPath("dist/server.js", "apps/bot/src/local/server.ts");
}

/** The offline chain's CLI, which a job runs. */
export function cliEntry(): string {
  return shippedPath("dist/cli.js", "apps/cli/src/main.ts");
}

/**
 * What a task's codemode scripts run in, which Node starts directly: bundled in the package, as
 * Node strips no types under node_modules.
 */
export function codemodeBootstrap(): string {
  return shippedPath("dist/codemode.js", "packages/assistant/src/codemode/bootstrap.ts");
}

/** The Agent Skills that ship with Eidolon, which every task may load. */
export function builtinSkillsDir(): string {
  return shippedPath("skills", "packages/assistant/skills");
}

/** jieba's dictionary and HMM tables. */
export function jiebaDir(): string {
  return shippedPath("data/jieba", "packages/retrieval/data/jieba");
}

/** @eidolon/voice's resampler.wasm, with its license and notices. */
export function resamplerDir(): string {
  return shippedPath("data/resampler", "packages/voice/src/dsp/resampler/wasm");
}

/** PSD2Live's runtime, p2l_runtime.wasm with its licenses, which the SDK's avatar entry ships too. */
export function psd2liveDir(): string {
  return shippedPath("data/psd2live", "packages/sdk/src/avatar/psd2live/wasm");
}

/** @eidolon/voice's ONNX models, Silero VAD's and Smart Turn's, with their licenses. */
export function voiceModelsDir(): string {
  return shippedPath("data/models", "packages/voice/models");
}

/** `os.path.expanduser` for the current user's `~`, followed on Windows by either separator. */
export function expandUser(path: string): string {
  if (path === "~") return homedir();
  if (startsAtHome(path)) return join(homedir(), path.slice(2));
  return path;
}

export function startsAtHome(path: string): boolean {
  return path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"));
}
