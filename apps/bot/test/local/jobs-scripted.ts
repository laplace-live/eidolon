// The fake CLI's scenarios that only print, apart from it and import-free: jobs-fake-cli.ts plays
// them in Node, and jobs-harness.ts in a shell, which starts ten times faster.

/** The stage a run of the CLI's `command` reports, and the one its summary names. */
export function stagesOf(
  command: string,
  args: readonly string[],
): { readonly stage: string; readonly summary: string } {
  const summary =
    command === "pipeline"
      ? args.includes("--dry-run")
        ? "plan"
        : "pipeline"
      : command === "download" && args.includes("--expand")
        ? "expand"
        : command === "build-stream-catalog"
          ? "catalog"
          : command;
  return { stage: summary === "pipeline" ? "download" : summary, summary };
}

/** One line of the CLI's stdout. */
export const eventLine = (event: object): string =>
  `${JSON.stringify({ v: 1, t: Date.now(), ...event })}\n`;

/** What `scenario` writes to stdout and stderr, and its exit code; null when it does more. */
export function scripted(
  scenario: string,
  command: string,
  args: readonly string[],
): { readonly out: string; readonly log: string; readonly code: number } | null {
  const { stage, summary } = stagesOf(command, args);
  const log = `fake CLI ${scenario} ${command}\n`;
  if (scenario === "ok") {
    const item = (name: string, index: number, status: string) =>
      eventLine({ type: "item", stage, item: name, video: name, index, total: 2, status });
    const out = [
      eventLine({ type: "stage", stage, status: "start", total: 2 }),
      ...["a", "b"].flatMap((name, i) => [item(name, i + 1, "start"), item(name, i + 1, "done")]),
      eventLine({ type: "stage", stage, status: "done" }),
      eventLine({ type: "summary", stage: summary, ok: true, counts: {}, durationSec: 0.1 }),
    ];
    return { out: out.join(""), log, code: 0 };
  }
  if (scenario === "crash") {
    const out = [
      eventLine({ type: "stage", stage, status: "start", total: 1 }),
      eventLine({ type: "item", stage, item: "a", status: "start" }),
    ];
    const trace = Array.from({ length: 60 }, (_, i) => `trace line ${i + 1}\n`);
    return { out: out.join(""), log: `${log}${trace.join("")}TypeError: boom\n`, code: 1 };
  }
  return null;
}
