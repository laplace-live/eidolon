// A spy on one of node:fs's functions that lasts for the test that asks for it. An ES import of a
// built-in keeps the function it linked to until syncBuiltinESMExports() is told of a new one.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { type MockInstance, onTestFinished, vi } from "vitest";

export function spyOnFs<K extends "openSync" | "renameSync">(
  name: K,
): MockInstance<(typeof fs)[K]> {
  const spy = vi.spyOn(fs, name) as MockInstance<(typeof fs)[K]>;
  syncBuiltinESMExports();
  onTestFinished(() => {
    spy.mockRestore();
    syncBuiltinESMExports();
  });
  return spy;
}
