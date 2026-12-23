// A setup file of every test file (vitest.config.ts). Personas resolve from the repo's templates and
// an empty data home, never the developer's own, and tasks find none of the developer's shared
// skills; the real-data tests find the owner's home in EIDOLON_REAL_HOME. Files share processes, so
// each starts from the environment and folder its process started with, on real timers and globals,
// and with a data home no other file has touched.
import fs, { rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, vi } from "vitest";

interface Start {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  files: number;
}
const shared = globalThis as { eidolonTestStart?: Start };
if (shared.eidolonTestStart === undefined) {
  shared.eidolonTestStart = { env: { ...process.env }, cwd: process.cwd(), files: 0 };
  await skipFlushes();
}
const start = shared.eidolonTestStart;
start.files += 1;

vi.useRealTimers();
vi.unstubAllGlobals();
vi.unstubAllEnvs();
for (const name of Object.keys(process.env)) {
  if (start.env[name] === undefined) delete process.env[name];
}
Object.assign(process.env, start.env);
process.chdir(start.cwd);

const home = join(tmpdir(), `eidolon-test-home-${process.pid}-${start.files}`);
process.env.EIDOLON_REAL_HOME ??=
  process.env.EIDOLON_HOME || join(homedir(), ".laplace", "eidolon");
process.env.EIDOLON_HOME = home;
process.env.EIDOLON_SHARED_SKILLS = join(
  tmpdir(),
  `eidolon-test-shared-skills-${process.pid}-${start.files}`,
);
delete process.env.EIDOLON_PERSONA;
delete process.env.EIDOLON_APP_ROOT;

// Windows refuses to remove a folder while a process that just ended still holds it.
afterAll(() => rmSync(home, { recursive: true, force: true, maxRetries: 10 }));

/** Flushing a file takes a Mac about 7 ms, a fifth of the local app's tests, and no test cuts the power. */
async function skipFlushes(): Promise<void> {
  fs.fsyncSync = () => {};
  syncBuiltinESMExports();
  const handle = await open(import.meta.filename);
  const prototype = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  prototype.sync = async () => {};
  prototype.datasync = async () => {};
}
