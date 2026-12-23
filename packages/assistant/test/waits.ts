// How the tests of commands and servers wait: for real processes, and for a timeout on a clock the
// test moves.
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { vi } from "vitest";

export async function until(done: () => boolean, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await delay(5)) {
    if (Date.now() > end) throw new Error("Timed out waiting");
  }
}

/**
 * Stops the clock of every setTimeout from here to vi.useRealTimers(): only
 * vi.advanceTimersByTime moves it. Intervals, Date and `until` stay on real time.
 */
export function holdTimeouts(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

/** Back to real time. What was still held runs now: it may be the kill a process is due. */
export function releaseTimeouts(): void {
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
  vi.useRealTimers();
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What pidsIn found and deadWithin hasn't seen gone. */
const found = new Set<number>();

export async function deadWithin(pid: number, ms: number): Promise<boolean> {
  try {
    await until(() => !alive(pid), ms);
  } catch {
    return false;
  }
  found.delete(pid);
  return true;
}

/** The pids printed into `log`, one a line, once there are `count`. */
export async function pidsIn(log: string, count: number): Promise<number[]> {
  let lines: string[] = [];
  await until(() => {
    try {
      // The last line may still be half a pid.
      lines = readFileSync(log, "utf8").split("\n").slice(0, -1);
    } catch {}
    return lines.length >= count;
  });
  const pids = lines.map(Number);
  for (const pid of pids) found.add(pid);
  return pids;
}

/** Kills those of `pids` still running, as a failed test leaves them. */
export function killAlive(pids: Iterable<number>): void {
  for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
}

/** Kills what is left of the processes pidsIn found. */
export function killLeft(): void {
  killAlive(found);
  found.clear();
}
