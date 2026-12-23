import { onTestFinished, vi } from "vitest";

/**
 * Runs `cut` on every setTimeout's delay, for a wait of the source's no option sets: until the test
 * ends, its afterEach hooks included, or the spy it returns is restored.
 */
export function cutWaits(cut: (ms: number) => number) {
  const real = globalThis.setTimeout;
  const cutting = (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) =>
    real(run, cut(ms), ...args);
  const spy = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(cutting as unknown as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
  return spy;
}
