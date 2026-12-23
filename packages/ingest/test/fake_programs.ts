// Scripts that stand in for yt-dlp, ffprobe and ffmpeg. A Mac checks a new script as it first runs,
// which takes it 80 to 300 ms, so a test file writes each only once.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** Writes `scripts`, by name, for every test of the file that calls this, and returns their paths. */
export function fakePrograms<Name extends string>(
  scripts: Readonly<Record<Name, string>>,
): Readonly<Record<Name, string>> {
  const dir = mkdtempSync(join(tmpdir(), "ingest-bin-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const paths: Partial<Record<Name, string>> = {};
  for (const name in scripts) {
    paths[name] = join(dir, name);
    writeFileSync(paths[name], scripts[name], { mode: 0o755 });
  }
  return paths as Record<Name, string>;
}
