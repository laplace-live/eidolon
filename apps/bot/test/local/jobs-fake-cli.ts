// A stand-in for the CLI in the jobs tests, never the real one, whose load-env.ts would read the
// repository's .env: `node jobs-fake-cli.ts <scenario> <command> --json [args]`. It writes progress
// events to stdout and log lines to stderr, as the CLI does, and takes the server's stop message as
// SIGTERM, as the CLI does.
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { relayStopMessages } from "@eidolon/cli/job";
import { eventLine, scripted, stagesOf } from "./jobs-scripted.ts";

process.on("message", (message) => process.stderr.write(`message ${JSON.stringify(message)}\n`));
relayStopMessages(process);
const [scenario = "ok", command = "", ...args] = process.argv.slice(2);
const { stage, summary: runStage } = stagesOf(command, args);

function emit(event: object): void {
  process.stdout.write(eventLine(event));
}

function summary(fields: object = {}): void {
  emit({ type: "summary", stage: runStage, ok: true, counts: {}, durationSec: 0.1, ...fields });
}

/** Runs until SIGTERM, which it answers as the CLI does: a cancelled run, then exit 143. */
function untilTerminated(): void {
  let signals = 0;
  process.on("SIGTERM", () => {
    signals++;
    process.stderr.write(`SIGTERM ${signals}\n`);
    if (signals > 1) return;
    // Long enough for a second stop sent with the first to arrive.
    setTimeout(() => {
      emit({ type: "stage", stage, status: "cancelled", code: "cancelled" });
      summary({ ok: false, cancelled: true });
      process.exit(143);
    }, 20);
  });
  setInterval(() => {}, 1000);
}

switch (scenario) {
  case "slow":
    emit({ type: "stage", stage, status: "start" });
    untilTerminated();
    break;

  case "stubborn": {
    // Ignores SIGTERM, and has a child of its own that only a kill of the group reaches.
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    process.on("SIGTERM", () => process.stderr.write("ignoring SIGTERM\n"));
    setInterval(() => {}, 1000);
    emit({ type: "stage", stage, status: "start", message: String(child.pid) });
    break;
  }

  case "steps":
    // Five items, the third written in two halves, then the summary, each write 15 ms after the last.
    for (const index of [1, 2, 3, 4, 5]) {
      const line = eventLine({ type: "item", stage, item: `s${index}`, status: "done" });
      for (const part of index === 3 ? [line.slice(0, 20), line.slice(20)] : [line]) {
        process.stdout.write(part);
        await delay(15);
      }
    }
    summary();
    break;

  case "echo": {
    const { PATH = null, EIDOLON_ENV_PROBE = null } = process.env;
    const said = { argv: [command, ...args], cwd: process.cwd(), PATH, EIDOLON_ENV_PROBE };
    emit({ type: "stage", stage, status: "done", message: JSON.stringify(said) });
    summary();
    break;
  }

  default: {
    const said = scripted(scenario, command, args);
    process.stdout.write(said?.out ?? "");
    process.stderr.write(said?.log ?? `unknown scenario ${scenario}\n`);
    process.exitCode = said?.code ?? 2;
  }
}
