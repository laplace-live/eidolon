// docker.yml skips the bot image build for packages/ingest changes, which holds only while nothing
// the image loads imports @eidolon/ingest. Biome's noRestrictedImports is what enforces that.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PROJECT_ROOT, spawnProcess } from "@eidolon/config";
import { expect, test } from "vitest";

test("Biome refuses @eidolon/ingest everywhere the bot image loads code, and only there", async () => {
  const refused: Record<string, boolean> = {
    "apps/bot/src/x.ts": true,
    "packages/context/src/x.ts": true,
    "packages/runtime/src/x.ts": true,
    "packages/tools/src/x.ts": true,
    "packages/retrieval/test/x.ts": true,
    "apps/cli/src/x.ts": false,
    "packages/ingest/src/x.ts": false,
    "packages/ingest/test/x.ts": false,
  };
  const dir = mkdtempSync(join(tmpdir(), "ingest-boundary-"));
  try {
    copyFileSync(join(PROJECT_ROOT, "biome.json"), join(dir, "biome.json"));
    const files = Object.keys(refused);
    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), 'import "@eidolon/ingest";\n');
    }
    const lint = spawnProcess(
      [join(PROJECT_ROOT, "node_modules/.bin/biome"), "lint", "--reporter=github", ...files],
      { cwd: dir, stdout: "pipe", stderr: "ignore" },
    );
    // A line per error: ::error title=lint/style/noRestrictedImports,file=<path>,line=1,…
    const errors = await new Response(lint.stdout).text();
    expect(Object.fromEntries(files.map((file) => [file, errors.includes(`/${file},`)]))).toEqual(
      refused,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
