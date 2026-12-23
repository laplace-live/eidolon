// Production never has the assistant, and docker.yml skips the bot image build for
// packages/assistant changes: both hold only while nothing the image loads imports
// @eidolon/assistant. Biome's noRestrictedImports is what enforces that.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { PROJECT_ROOT, spawnProcess } from "@eidolon/config";
import { expect, test } from "vitest";

test("Biome refuses @eidolon/assistant everywhere the bot image loads code, and only there", async () => {
  const refused = [
    "apps/bot/src/x.ts",
    "packages/engine/src/x.ts",
    "packages/retrieval/test/x.ts",
    "packages/runtime/src/x.ts",
    "packages/tools/src/x.ts",
  ];
  const allowed = [
    "apps/bot/src/local/x.ts",
    "apps/cli/src/x.ts",
    "packages/assistant/src/x.ts",
    "packages/assistant/test/x.ts",
  ];
  const all = [...refused, ...allowed].sort();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "assistant-boundary-")));
  try {
    copyFileSync(join(PROJECT_ROOT, "biome.json"), join(dir, "biome.json"));
    for (const file of all) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      // Biome's word on the debugger statement shows that it read the file.
      writeFileSync(join(dir, file), 'import "@eidolon/assistant";\ndebugger;\n');
    }
    const lint = spawnProcess(
      [join(PROJECT_ROOT, "node_modules/.bin/biome"), "lint", "--reporter=github", "."],
      { cwd: dir, stderr: "ignore" },
    );
    const report = await text(lint.stdout as ReadableStream<Uint8Array>);
    const flagged = (rule: string) =>
      all.filter((file) => report.includes(`title=${rule},file=${join(dir, file)},`));
    expect(flagged("lint/suspicious/noDebugger"), report).toEqual(all);
    expect(flagged("lint/style/noRestrictedImports"), report).toEqual(refused);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
