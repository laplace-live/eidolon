import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type TestProjectInlineConfiguration } from "vitest/config";

const root = import.meta.dirname;
const web = resolve(root, "apps/web/src");
// Every test file runs against the repo's persona templates and an empty data home, with the
// matchers toStartWith, toEndWith and toBeNumber.
const setupFiles = [
  resolve(root, "packages/config/test/isolated-home.ts"),
  resolve(root, "packages/config/test/matchers.ts"),
];
const exclude = [
  "**/node_modules/**",
  "**/.git/**",
  "**/dist/**",
  "apps/eidolon/pack/**",
  "packages/sdk/pack/**",
  // The owner's real corpus: minutes of work, and no other machine has it.
  ...(process.env.EIDOLON_REQUIRE_PARITY === "1" ? [] : ["**/*_real.test.ts"]),
];

/**
 * One set of test files as two projects. In `<name>` a process runs one file after another and
 * keeps the modules it has loaded, since loading them again for each file took a third of a run. A
 * file that mocks modules would leave its mocks linked into them, so it gets a process of its own
 * in `<name>-alone`.
 */
function shared(
  name: string,
  include: string[],
  alias?: Record<string, string>,
): TestProjectInlineConfiguration[] {
  const alone = globSync(include, { cwd: root, exclude: ["**/node_modules/**"] })
    .filter((file) =>
      /\bvi\.(?:mock|doMock|resetModules)\(/.test(readFileSync(resolve(root, file), "utf8")),
    )
    .map((file) => file.replaceAll("\\", "/"));
  // Without a `resolve` the project shares the root's Vite server, and every module it transforms.
  const base = { extends: true as const, resolve: alias && { alias } };
  return [
    {
      ...base,
      test: { name, include, exclude: [...exclude, ...alone], setupFiles, isolate: false },
    },
    { ...base, test: { name: `${name}-alone`, include: alone, exclude, setupFiles } },
  ];
}

export default defineConfig({
  // No .env reaches a test: load-env.ts is the only reader, and tests never import it.
  envDir: false,
  test: {
    // A mock keeps its calls until the test resets it.
    clearMocks: false,
    // Test files run side by side, one per core, so a test's time includes the others' load: tests
    // that take 1–2 s alone (bash output, 2,000 skill folders, a tokenizer parity sample) passed
    // 5 s with every core busy.
    testTimeout: 20_000,
    // Hooks build what a file's tests share.
    hookTimeout: 20_000,
    projects: [
      ...shared("node", [
        "apps/{bot,cli,eidolon,motion-viewer,relay}/test/**/*.test.ts",
        "packages/*/test/**/*.test.ts",
        "scripts/**/*.test.ts",
      ]),
      // The desktop's Electron-free modules: nothing a test imports loads `electron`.
      ...shared("desktop", ["apps/desktop/test/**/*.test.ts"]),
      // Lingui's macros compile at build time and throw when run, so stubs stand in for them.
      ...shared("web", ["apps/web/**/*.test.ts"], {
        "@lingui/core/macro": resolve(web, "test/lingui-core-macro.ts"),
        "@lingui/react/macro": resolve(web, "test/lingui-react-macro.ts"),
        "@": web,
      }),
    ],
  },
});
