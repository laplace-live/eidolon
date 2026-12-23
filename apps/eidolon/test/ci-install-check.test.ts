// The install check's own plumbing: waiting on the app it stops leaves nothing to hold it open.
import type { Subprocess } from "@eidolon/config";
import { afterEach, expect, test, vi } from "vitest";
import { exitWithin } from "../scripts/ci-install-check.ts";

afterEach(() => {
  vi.useRealTimers();
});

test("a wait on a child that exits leaves no timer to keep the script running", async () => {
  vi.useFakeTimers();
  const child = { exited: Promise.resolve(0) } as Subprocess;
  expect(await exitWithin(child, 5_000)).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
