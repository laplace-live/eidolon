// A codemode script's process: Node runs this file in the task's folder, the channel to the task as
// fd 3, and it runs the script with the task's tools as `tools`, then says the script ended and
// waits to be killed, after DeepSeek Harness's Node runtime for programmatic tool calls
// (github.com/deepseek-ai/deepseek-harness). Node runs it type-stripped from a checkout, so it is
// erasable TypeScript that imports only Node's modules and protocol.ts.
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { join } from "node:path";
import { inspect } from "node:util";
import { constants, Script } from "node:vm";
import { CHANNEL_FD, type HostFrame, MAX_FRAME_BYTES, MAX_PENDING_CALLS } from "./protocol.ts";

// The desktop app runs this file on Electron as Node by it: inherited, it would start any Electron
// the script runs as Node too.
delete process.env.ELECTRON_RUN_AS_NODE;

const channel = new Socket({ fd: CHANNEL_FD });

/** Ends this process with what it started, once the task is gone or let the channel go. */
function die(): void {
  if (process.platform === "win32") process.exit(1);
  // Its own group: the task started it at the head of one.
  process.kill(-process.pid, "SIGKILL");
}

channel.on("end", die);
channel.on("error", die);

interface Answer {
  readonly ok: boolean;
  readonly text: string;
}

type Answered = (answer: Answer) => void;

/** The calls sent and not yet answered, by id. */
const answering = new Map<number, Answered>();
/** The calls past MAX_PENDING_CALLS, each sending itself, in the order made, which ids follow. */
const waiting: (() => void)[] = [];
let lastId = 0;
/** The script returned or threw: its calls fail at once, and no result reaches it. */
let ended = false;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** `tools[name](args)`: the task's answer to the call, or the Error it threw. */
async function callTool(name: string, args: unknown = {}): Promise<string> {
  // Made before any await, so its stack points at the script's line that called.
  const error = new Error();
  const failed = (text: string): Error => {
    error.message = text;
    return error;
  };
  if (ended) throw failed(`tools.${name} was called after the script ended.`);
  if (!isPlainObject(args)) throw failed(`tools.${name} takes one object: its tool's arguments.`);
  const id = lastId + 1;
  let line: string;
  try {
    line = `{"t":"call","id":${id},"tool":${JSON.stringify(name)},"args":${JSON.stringify(args)}}`;
  } catch (cause) {
    throw failed(`tools.${name}'s arguments aren't JSON: ${(cause as Error).message}`);
  }
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
    throw failed(`tools.${name}'s arguments are over ${MAX_FRAME_BYTES / 1024 / 1024}MB.`);
  }
  lastId = id;
  const { ok, text } = await new Promise<Answer>((answered) => {
    const send = () => {
      answering.set(id, answered);
      channel.write(`${line}\n`);
    };
    if (answering.size < MAX_PENDING_CALLS) send();
    else waiting.push(send);
  });
  if (!ok) throw failed(text);
  return text;
}

/** What the script returned, as its output's last line shows it. */
function returned(value: unknown): string {
  try {
    const json = JSON.stringify(value, null, 2);
    return json === undefined
      ? `Returned a value that isn't JSON: a ${typeof value}`
      : `Returned: ${json}`;
  } catch (error) {
    return `Returned a value that isn't JSON: ${(error as Error).message}`;
  }
}

/** What the script threw: an error's stack, its header and the script's own frames. */
function thrown(error: unknown): string {
  if (!(error instanceof Error) || typeof error.stack !== "string") {
    return `Uncaught ${inspect(error)}`;
  }
  return error.stack
    .split("\n")
    .filter((line) => !/^ {4}at /.test(line) || line.includes("<script>"))
    .join("\n");
}

function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => stream.write("", () => resolve()));
}

async function run(code: string, names: readonly string[]): Promise<void> {
  const tools = Object.freeze(
    Object.fromEntries(names.map((name) => [name, (args?: unknown) => callTool(name, args)])),
  );
  const folder = process.cwd();
  // A file in the folder, so that import() resolves from there.
  const filename = join(folder, "<script>");
  let ok = true;
  try {
    const script = new Script(
      `(async function (tools, require, __filename, __dirname) {\n${code}\n})`,
      {
        filename,
        // The wrapper's own line: the script's first is line 1.
        lineOffset: -1,
        importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
      },
    );
    const value: unknown = await script.runInThisContext()(
      tools,
      createRequire(filename),
      filename,
      folder,
    );
    if (value !== undefined) process.stdout.write(`${returned(value)}\n`);
  } catch (error) {
    ok = false;
    process.stderr.write(`${thrown(error)}\n`);
  }
  ended = true;
  const left = answering.size + waiting.length;
  if (left > 0) {
    process.stderr.write(
      left === 1
        ? "[1 tools.* call was still running when the script ended, and was stopped: await it.]\n"
        : `[${left} tools.* calls were still running when the script ended, and were stopped: await them.]\n`,
    );
  }
  // The task kills this process once it reads done: output still queued here would be lost.
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  channel.write(`${JSON.stringify({ t: "done", ok })}\n`);
}

function receive(frame: HostFrame): void {
  if (frame.t === "run") {
    void run(frame.code, frame.tools);
    return;
  }
  if (ended) return;
  const answered = answering.get(frame.id);
  if (answered === undefined) return;
  answering.delete(frame.id);
  waiting.shift()?.();
  answered({ ok: frame.ok, text: frame.text });
}

let buffered = "";
channel.setEncoding("utf8");
channel.on("data", (text: string) => {
  buffered += text;
  for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
    const line = buffered.slice(0, end);
    buffered = buffered.slice(end + 1);
    receive(JSON.parse(line) as HostFrame);
  }
});
