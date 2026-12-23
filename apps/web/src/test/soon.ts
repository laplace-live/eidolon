import { vi } from "vitest";

/** Waits until `check` stops throwing, looking every few milliseconds. */
export function soon<T>(check: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(check, { interval: 5, timeout: 5_000 });
}
