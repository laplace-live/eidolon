// A codemode script's run: Node on the bootstrap in the task's folder, in a process group of its
// own, with the channel to it as its fd 3, whose calls go to the task's tools until the script
// ends or is stopped with everything it started, after DeepSeek Harness's Node runtime for
// programmatic tool calls (github.com/deepseek-ai/deepseek-harness). The channel's bytes are the
// script's, so they are bounded and checked as untrusted.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Duplex } from "node:stream";
import {
  codemodeBootstrap,
  errorText,
  isPlainObject,
  jsRuntime,
  type Subprocess,
  spawnProcess,
} from "@eidolon/config";
import { killChildTree, OUTPUT_CAP_BYTES, PIPE_DRAIN_MS } from "../tools/bash.ts";
import { pathExists } from "../tools/path.ts";
import {
  type HostFrame,
  MAX_FRAME_BYTES,
  MAX_PENDING_CALLS,
  type ScriptFrame,
} from "./protocol.ts";

/** How a script ended. */
export type ScriptEnd =
  /** It returned, or its process exited with 0 first. */
  | "returned"
  /** Its code threw, or didn't compile. */
  | "threw"
  /** Its process exited otherwise before the script ended. */
  | "exit"
  /** Its process couldn't start. */
  | "failed"
  | "timeout"
  | "output-limit"
  /** Its process broke the channel's rules. */
  | "broke"
  /** Its call's signal aborted. */
  | "stopped";

export interface ScriptRunOptions {
  readonly folder: string;
  /** Its environment, which jsRuntime()'s joins: the commands' (shellEnv). */
  readonly env: Readonly<Record<string, string>>;
  readonly code: string;
  readonly tools: readonly string[];
  /** Runs one of its calls; `signal` aborts once the script has ended. */
  readonly call: (
    tool: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<{ readonly text: string; readonly ok: boolean }>;
  /** From its start, its calls' time included. */
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  /** OUTPUT_CAP_BYTES, unless a test lowers it. */
  readonly outputCapBytes?: number;
}

export interface ScriptRun {
  readonly end: ScriptEnd;
  /** What it printed to stdout and stderr in the order it came, decoded, up to the cap. */
  readonly output: string;
  /** Its process's, when its exit ended the script. */
  readonly exitCode?: number;
  /** Why it failed or broke. */
  readonly why?: string;
  readonly ms: number;
}

type Call = Extract<ScriptFrame, { readonly t: "call" }>;

/** The frame `line` is, or why it breaks the channel's rules. */
function scriptFrame(line: string): ScriptFrame | string {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "a line that isn't a JSON object";
  }
  if (!isPlainObject(value)) return "a line that isn't a JSON object";
  const fields = Object.keys(value).sort().join();
  if (value.t === "done") {
    return fields === "ok,t" && typeof value.ok === "boolean"
      ? { t: "done", ok: value.ok }
      : "a done line with other fields";
  }
  if (value.t !== "call") return "a line that is neither a call nor done";
  const { id, tool, args } = value;
  if (
    fields !== "args,id,t,tool" ||
    !Number.isInteger(id) ||
    typeof tool !== "string" ||
    !isPlainObject(args)
  ) {
    return "a call with other fields";
  }
  return { t: "call", id: id as number, tool, args };
}

/**
 * Runs `options.code` to its end, and resolves with how it ended and what it printed; never
 * rejects.
 */
export async function runScript(options: ScriptRunOptions): Promise<ScriptRun> {
  const started = Date.now();
  const { folder, signal } = options;
  if (signal.aborted) return { end: "stopped", output: "", ms: 0 };
  if (!(await pathExists(folder))) {
    return {
      end: "failed",
      output: "",
      why: `its folder doesn't exist: ${folder}`,
      ms: Date.now() - started,
    };
  }
  const runtime = jsRuntime();
  let child: Subprocess;
  try {
    child = spawnProcess(
      [
        runtime.command,
        ...runtime.args,
        "--max-old-space-size=512",
        // The vm module's loader for import() is experimental, and Node says so on stderr.
        "--disable-warning=ExperimentalWarning",
        codemodeBootstrap(),
      ],
      {
        cwd: folder,
        env: { ...options.env, ...runtime.env },
        // Input ends at once, and with no terminal a prompt fails rather than waiting.
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        channel: true,
        // setsid(): its own group, which killProcessTree reaches whole.
        detached: process.platform !== "win32",
      },
    );
  } catch (error) {
    return { end: "failed", output: "", why: errorText(error), ms: Date.now() - started };
  }
  return await new ScriptProcess(child, options, started).run();
}

class ScriptProcess {
  readonly #child: Subprocess;
  readonly #channel: Duplex;
  readonly #options: ScriptRunOptions;
  readonly #started: number;
  readonly #cap: number;
  readonly #tools: ReadonlySet<string>;
  /**
   * The task's async context, where its usage is billed: the calls run in it, whatever the
   * channel's callbacks run in.
   */
  readonly #inScope = AsyncLocalStorage.snapshot();
  /** Aborts the calls in flight once the script has ended. */
  readonly #over = new AbortController();
  readonly #calls: Promise<void>[] = [];
  readonly #text: string[] = [];
  #bytes = 0;
  #end: ScriptEnd | undefined;
  #why: string | undefined;
  #exited = false;
  #lastId = 0;
  #pending = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(child: Subprocess, options: ScriptRunOptions, started: number) {
    this.#child = child;
    this.#channel = child.channel as Duplex;
    this.#options = options;
    this.#started = started;
    this.#cap = options.outputCapBytes ?? OUTPUT_CAP_BYTES;
    this.#tools = new Set(options.tools);
  }

  async run(): Promise<ScriptRun> {
    const { code, tools, timeoutMs, signal } = this.#options;
    const child = this.#child;
    // A write to a script that is gone fails, and how it ended is told by its exit.
    this.#channel.on("error", () => {});
    const closed = this.#read();
    const readers = [child.stdout!.getReader(), child.stderr!.getReader()];
    const pumped = Promise.all(readers.map((reader) => this.#pump(reader)));
    const stop = () => this.#decide("stopped");
    signal.addEventListener("abort", stop, { once: true });
    this.#timer = setTimeout(() => this.#decide("timeout"), timeoutMs);
    // An abort that landed while the folder was checked fires no listener added after it.
    if (signal.aborted) stop();
    this.#send({ t: "run", code, tools });

    const exitCode = await child.exited;
    this.#exited = true;
    // What the script left running would hold the pipes open (pi #5303): it dies with its group.
    this.#halt();
    // A line its process sent before it exited may still be in the channel: a done there wins.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const drained = await Promise.race([
      Promise.all([pumped, closed]).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), PIPE_DRAIN_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!drained) {
      await Promise.all(readers.map((reader) => reader.cancel().catch(() => {})));
      this.#channel.destroy();
    }
    await pumped;
    const byExit = this.#end === undefined;
    if (byExit) this.#decide(exitCode === 0 ? "returned" : "exit");
    signal.removeEventListener("abort", stop);
    await Promise.all(this.#calls);
    return {
      end: this.#end as ScriptEnd,
      output: this.#text.join(""),
      ...(byExit ? { exitCode } : {}),
      ...(this.#why === undefined ? {} : { why: this.#why }),
      ms: Date.now() - this.#started,
    };
  }

  /** Ends the script once, the first end to come deciding how. */
  #decide(end: ScriptEnd, why?: string): void {
    if (this.#end !== undefined) return;
    this.#end = end;
    this.#why = why;
    this.#halt();
  }

  /** Kills its group and stops its calls. */
  #halt(): void {
    clearTimeout(this.#timer);
    killChildTree(this.#child);
    this.#over.abort();
  }

  /** Reads one stream into the output, each decoded on its own, until it ends or is let go. */
  async #pump(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const room = this.#cap - this.#bytes;
        // Before the room check: a chunk that lands once the output is exactly at the cap stops it.
        if (value.length > room) this.#decide("output-limit");
        if (room <= 0) continue;
        const kept = value.length > room ? value.subarray(0, room) : value;
        this.#bytes += kept.length;
        this.#text.push(decoder.decode(kept, { stream: true }));
      }
    } catch {
      // A pipe that fails ends the output it carries there.
    }
    this.#text.push(decoder.decode());
  }

  /** Reads the script's lines until the channel closes, with a line held at most MAX_FRAME_BYTES. */
  #read(): Promise<void> {
    let held: Buffer[] = [];
    let heldBytes = 0;
    this.#channel.on("data", (chunk: Buffer) => {
      for (let from = 0; this.#end === undefined; ) {
        const at = chunk.indexOf(0x0a, from);
        const part = chunk.subarray(from, at === -1 ? chunk.length : at);
        if (heldBytes + part.length > MAX_FRAME_BYTES) {
          this.#decide("broke", `a line over ${MAX_FRAME_BYTES / 1024 / 1024}MB`);
          return;
        }
        if (at === -1) {
          if (part.length > 0) {
            held.push(part);
            heldBytes += part.length;
          }
          return;
        }
        from = at + 1;
        const line = held.length === 0 ? part : Buffer.concat([...held, part]);
        held = [];
        heldBytes = 0;
        this.#frame(line.toString("utf8"));
      }
    });
    return new Promise((resolve) => this.#channel.once("close", () => resolve()));
  }

  #frame(line: string): void {
    const frame = scriptFrame(line);
    if (typeof frame === "string") {
      this.#decide("broke", frame);
      return;
    }
    if (frame.t === "done") {
      this.#decide(frame.ok ? "returned" : "threw");
      return;
    }
    if (frame.id !== this.#lastId + 1) {
      this.#decide("broke", `call ${frame.id} after call ${this.#lastId}`);
      return;
    }
    if (!this.#tools.has(frame.tool)) {
      this.#decide("broke", "a call to a tool it wasn't given");
      return;
    }
    if (this.#pending >= MAX_PENDING_CALLS) {
      this.#decide("broke", `a call while ${MAX_PENDING_CALLS} waited for their results`);
      return;
    }
    this.#lastId = frame.id;
    // Its process is gone, and nothing would hear the result.
    if (this.#exited) return;
    this.#pending++;
    this.#calls.push(this.#answer(frame));
  }

  async #answer({ id, tool, args }: Call): Promise<void> {
    let answer: { readonly text: string; readonly ok: boolean };
    try {
      answer = await this.#inScope(() => this.#options.call(tool, args, this.#over.signal));
    } catch (error) {
      // The task's run stopped, which stops the script too.
      answer = { ok: false, text: errorText(error) };
    }
    this.#pending--;
    this.#send({ t: "result", id, ok: answer.ok, text: answer.text });
  }

  #send(frame: HostFrame): void {
    if (this.#end === undefined) this.#channel.write(`${JSON.stringify(frame)}\n`);
  }
}
