// A cancel that reaches the cleanup limit while writeTable is building the new table.
import { readdirSync } from "node:fs";
import { runWithSignals, type SignalHost } from "../src/index.ts";

/**
 * Runs `ingest` under runWithSignals with a 1 ms cleanup limit and sends SIGINT once a new build
 * shows beside the finished one in `tableDir`, a `.zvec` folder. Resolves to the exit code and, for
 * each forced exit, what the folder held at that moment.
 */
export async function cancelMidRebuild(
  ingest: (signal: AbortSignal) => Promise<{ readonly ok: boolean }>,
  tableDir: string,
): Promise<{ code: number; exits: string[][] }> {
  const listeners = new Map<string, () => void>();
  const exits: string[][] = [];
  const entries = (): string[] => readdirSync(tableDir).sort();
  const host: SignalHost = {
    on: (event, listener) => listeners.set(event, listener),
    off: (event) => listeners.delete(event),
    exit: () => exits.push(entries()),
    stderr: { write: () => {} },
  };
  const finished = entries().length;
  const watch = setInterval(() => {
    if (entries().length === finished) return;
    clearInterval(watch);
    listeners.get("SIGINT")?.();
  }, 1);
  try {
    const run = async (signal: AbortSignal) => ((await ingest(signal)).ok ? 0 : 1);
    return { code: await runWithSignals(run, host, 1), exits };
  } finally {
    clearInterval(watch);
  }
}
