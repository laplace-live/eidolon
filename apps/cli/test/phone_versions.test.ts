// The phone app (apps/mobile) installs by itself, so pnpm holds none of its versions to the
// workspace's. The source it bundles from the workspace is typechecked and tested against the
// workspace's packages and runs with the phone's: for what that source imports, the two are one pin.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");

/**
 * Each package the shared source imports, and the workspace member whose source that is. react
 * isn't one: React Native's renderer runs only with the version it was built for.
 */
const SHARED = {
  zod: "packages/subspace",
  "@tanstack/react-query": "apps/web",
  // Its types alone reach the phone.
  "@pipecat-ai/client-js": "packages/sdk",
};

function pin(dir: string, name: string): string | undefined {
  const manifest = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
}

test.each(Object.entries(SHARED))("the phone's %s is the version %s pins", (name, owner) => {
  const version = pin(owner, name);
  expect(version).toMatch(/^\d+\.\d+\.\d+/);
  expect(pin("apps/mobile", name)).toBe(version);
});
