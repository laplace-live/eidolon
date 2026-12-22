// laplace-task: one assistant task in the foreground. A worker on the assistant role's model works
// in a folder with the task's tools until it can report; every step is kept in the task's
// transcript in the data home, which --resume goes on from, with a line of the owner's or without.
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  buildTaskPrompt,
  COMPACTION_INSTRUCTIONS,
  COMPACTION_SYSTEM,
  catalogOf,
  createTaskTools,
  FolderPolicy,
  grantRefusal,
  isTaskId,
  loadContextFiles,
  loadSkills,
  newTaskId,
  openTaskStore,
  PathRefused,
  readSnapshot,
  scanSkills,
  skillNames,
  type TaskSnapshot,
  taskDate,
  taskLockKey,
  taskSkills,
  tasksDir,
  writeSnapshot,
} from "@eidolon/assistant";
import {
  assistantSettings,
  builtinSkillsDir,
  dataHome,
  envOptional,
  errorText,
  expandUser,
  findDotenv,
  logger,
  pyRepr,
  pyStrip,
  sharedSkillsDir,
} from "@eidolon/config";
import { acquireLock, LockedError } from "@eidolon/config/lock";
import {
  createMind,
  type MindToolCall,
  runTask,
  type TaskBrief,
  type TaskEntry,
  type TaskEvent,
  type TaskInbox,
  type TaskMeter,
  type TaskOutcome,
  type TaskRequest,
  UsageMeter,
} from "@eidolon/engine";
import { ProviderConfigError, roleSearcher, selectRequired } from "@eidolon/providers";
import { ArgparseExit, type ParserSpec, parseArgs, parserError } from "./argparse.ts";
import { type CliIo, type CommandDeps, reportExit, resolveIo } from "./io.ts";

const PROG = "laplace-task";

const USAGE = `usage: laplace-task [-h] [--folder FOLDER] [--allow PATH] [--web]
                    [--model ACCOUNT/MODEL] [--skill NAME]
                    [--deliverable TEXT] [--check TEXT] [--resume ID] [--json]
                    [goal]
`;

const HELP = `${USAGE}
Run an assistant task in the foreground: a worker on the assistant's model
reads files, and writes and edits them in the task's folder, until the goal is
met, then reports. Every step is kept in tasks/<id>/ in the data home, and
--resume goes on from there. Assistant Mode (assistant.enabled) governs the
local app and her abilities, not this command, which runs a task whenever it
is asked to.

positional arguments:
  goal                  What the task should achieve; with --resume, what to
                        tell it before it goes on, such as an answer to what
                        its report asked

options:
  -h, --help            show this help message and exit
  --folder FOLDER       The task's folder, which it may write in; made if
                        missing
  --allow PATH          Another folder the task may write in; repeat for
                        more. It may write in assistant.folders too
  --web                 Let the task fetch web pages, from any site, and
                        search the web with assistant.search.provider
  --model ACCOUNT/MODEL
                        The account and model to run on, as in
                        openrouter/anthropic/claude-sonnet-5.5 (default:
                        assistant.provider and assistant.model)
  --skill NAME          A skill of yours, in the data home or the folder your
                        agents share, or one built into Eidolon, that the task
                        follows from its start, as if she had named it; repeat
                        for more
  --deliverable TEXT    What the task should leave in the folder
  --check TEXT          How the task should check its work
  --resume ID           Go on with task ID from where it stopped or ended;
                        with --model, on another model
  --json                Write the task's events to stdout as JSON lines

It exits 0 when the task succeeded, 1 when it failed, 3 when it stopped at its
spend limit, and 130 when Ctrl-C cancelled it. Each time its spend reaches
another multiple of assistant.spendPauseUsd, it asks in a terminal whether to
go on, and stops without one; --resume goes on.
`;

const PARSER: ParserSpec = {
  prog: PROG,
  usage: USAGE,
  help: HELP,
  actions: [
    { dest: "goal", flags: [], kind: "store", nargs: "?" },
    { dest: "folder", flags: ["--folder"], kind: "store" },
    { dest: "allow", flags: ["--allow"], kind: "append" },
    { dest: "web", flags: ["--web"], kind: "store_true" },
    { dest: "model", flags: ["--model"], kind: "store" },
    { dest: "skill", flags: ["--skill"], kind: "append" },
    { dest: "deliverable", flags: ["--deliverable"], kind: "store" },
    { dest: "check", flags: ["--check"], kind: "store" },
    { dest: "resume", flags: ["--resume"], kind: "store" },
    { dest: "json", flags: ["--json"], kind: "store_true" },
  ],
};

/** How a run ended, or, with no one to let it spend more, why it stopped where it stands. */
type Ending = TaskOutcome | { readonly status: "interrupted"; readonly detail: string };

const EXIT_CODES: Readonly<Record<Ending["status"], number>> = {
  succeeded: 0,
  failed: 1,
  interrupted: 3,
  cancelled: 130,
};

export interface ModelChoice {
  readonly account: string;
  readonly model: string;
}

export type TaskArgs =
  | {
      readonly kind: "new";
      readonly goal: string;
      /** Absolute. */
      readonly folder: string;
      /** Absolute. */
      readonly allow: readonly string[];
      readonly deliverable: string | null;
      readonly check: string | null;
      readonly model: ModelChoice | null;
      readonly web: boolean;
      /** The skills of the owner's it follows from its start, as if she had named them. */
      readonly skills: readonly string[];
      readonly json: boolean;
    }
  | {
      readonly kind: "resume";
      readonly id: string;
      /** What the owner tells the task before it goes on. */
      readonly message: string | null;
      readonly model: ModelChoice | null;
      readonly web: boolean;
      readonly json: boolean;
    };

/** `--model`, split at its first slash: OpenRouter's model ids have slashes of their own. */
function modelChoice(text: string): ModelChoice {
  const at = text.indexOf("/");
  const account = at === -1 ? "" : pyStrip(text.slice(0, at)).toLowerCase();
  const model = at === -1 ? "" : pyStrip(text.slice(at + 1));
  if (account === "" || model === "") {
    throw parserError(
      PARSER,
      `argument --model: expected ACCOUNT/MODEL, as in openrouter/anthropic/claude-sonnet-5.5, not ${pyRepr(text)}`,
    );
  }
  return { account, model };
}

/** Throws ArgparseExit for -h and usage errors. */
export function parseTaskArgs(argv: readonly string[]): TaskArgs {
  const ns = parseArgs(PARSER, argv);
  const model = ns.model === null ? null : modelChoice(ns.model as string);
  const web = ns.web as boolean;
  const json = ns.json as boolean;
  const goal = ns.goal as string | null;
  if (goal !== null && pyStrip(goal) === "") {
    throw parserError(PARSER, "argument goal: must not be empty");
  }
  const resume = ns.resume as string | null;
  if (resume !== null) {
    const given = (
      [
        ["--folder", ns.folder],
        ["--allow", ns.allow],
        ["--deliverable", ns.deliverable],
        ["--check", ns.check],
        ["--skill", ns.skill],
      ] as const
    ).find(([, value]) => value !== null);
    if (given !== undefined) {
      throw parserError(PARSER, `argument --resume: not allowed with argument ${given[0]}`);
    }
    if (!isTaskId(resume.toLowerCase())) {
      throw parserError(PARSER, `argument --resume: no task ${pyRepr(resume)}`);
    }
    const message = goal === null ? null : pyStrip(goal);
    return { kind: "resume", id: resume.toLowerCase(), message, model, web, json };
  }
  const folder = ns.folder as string | null;
  if (goal === null || folder === null) {
    const missing = [folder === null ? "--folder" : null, goal === null ? "goal" : null];
    throw parserError(
      PARSER,
      `the following arguments are required: ${missing.filter((name) => name !== null).join(", ")}`,
    );
  }
  const text = (value: unknown): string | null =>
    typeof value === "string" && pyStrip(value) !== "" ? pyStrip(value) : null;
  return {
    kind: "new",
    goal: pyStrip(goal),
    folder: resolve(expandUser(folder)),
    allow: ((ns.allow as string[] | null) ?? []).map((path) => resolve(expandUser(path))),
    deliverable: text(ns.deliverable),
    check: text(ns.check),
    model,
    web,
    skills: [...new Set(((ns.skill as string[] | null) ?? []).map((name) => pyStrip(name)))],
    json,
  };
}

/** The folders scanSkills reads a task's skills in, but the task folder's. */
function skillFolders(deps: TaskDeps): {
  readonly dataHome: string;
  readonly shared: string;
  readonly builtin: string;
} {
  return {
    dataHome: dataHome(),
    shared: sharedSkillsDir(),
    builtin: deps.builtinSkills ?? builtinSkillsDir(),
  };
}

/**
 * The owner's and the built-in skills `names` gives, as the task keeps them: a usage error names
 * one there is no skill by, or one switched off.
 */
async function namedSkills(names: readonly string[], deps: TaskDeps): Promise<readonly string[]> {
  if (names.length === 0) return [];
  const scan = await scanSkills(skillFolders(deps));
  const { requested, missing, off } = catalogOf(scan, names);
  if (missing.length === 0) return requested.map((skill) => skill.name);
  const why = missing.map((name) =>
    off.includes(name)
      ? `${pyRepr(name)} is switched off in the app's Settings`
      : `no skill ${pyRepr(name)}`,
  );
  const offered = skillNames(scan);
  const choose = offered.length === 0 ? "" : ` (choose from ${offered.map(pyRepr).join(", ")})`;
  throw parserError(PARSER, `argument --skill: ${why.join("; ")}${choose}`);
}

/** The assistant role's account and model, filling defaults from the catalog. */
function settingsModel(): ModelChoice {
  const { account, model } = selectRequired("assistant");
  return { account: account.id, model };
}

/** The owner's one line to a resumed task, which its next step takes; none for a new one. */
function inboxOf(message: string | null): TaskInbox {
  const lines = message === null ? [] : [message];
  return { hasSteering: () => lines.length > 0, takeSteering: () => lines.splice(0) };
}

/** task.json, kept current: written again whenever what it says changes. */
class Snapshots {
  readonly #dir: string;
  readonly #meter: TaskMeter;
  #snapshot: TaskSnapshot;
  #text = "";
  #writes: Promise<void> = Promise.resolve();
  readonly #read: Set<string>;
  readonly #written: Set<string>;

  constructor(dir: string, snapshot: TaskSnapshot, meter: TaskMeter) {
    this.#dir = dir;
    this.#meter = meter;
    this.#snapshot = snapshot;
    this.#read = new Set(snapshot.files.read);
    this.#written = new Set(snapshot.files.written);
  }

  get written(): readonly string[] {
    return [...this.#written];
  }

  /** Adds the files `entry` read and wrote. */
  note(entry: TaskEntry): void {
    if (entry.type !== "tool-result") return;
    for (const path of entry.files?.read ?? []) this.#read.add(path);
    for (const path of entry.files?.written ?? []) this.#written.add(path);
  }

  /** Queues the snapshot as the task now stands, with `changes`, unless it says nothing new. */
  save(changes: Partial<TaskSnapshot> = {}): void {
    const next: TaskSnapshot = {
      ...this.#snapshot,
      ...changes,
      spentUsd: this.#meter.spentUsd(),
      files: { read: [...this.#read], written: [...this.#written] },
    };
    const text = JSON.stringify(next);
    if (text === this.#text) return;
    this.#snapshot = next;
    this.#text = text;
    this.#writes = this.#writes.then(() => writeSnapshot(this.#dir, next));
    // saved() says so.
    this.#writes.catch(() => {});
  }

  /** Once every snapshot queued is written; throws if one wasn't. */
  saved(): Promise<void> {
    return this.#writes;
  }
}

interface Prepared {
  readonly id: string;
  readonly dir: string;
  readonly brief: TaskBrief;
  readonly model: ModelChoice;
  readonly web: boolean;
  readonly resumed: boolean;
  readonly request: TaskRequest;
  readonly snapshots: Snapshots;
  readonly release: () => void;
}

/**
 * The task's request on `brief`. A folder no task may write, or a mind it can't have, is refused
 * before the folder is made.
 */
async function equip(
  id: string,
  brief: TaskBrief,
  grants: readonly string[],
  choice: ModelChoice,
  meter: UsageMeter,
  web: boolean,
  named: readonly string[],
  deps: TaskDeps,
): Promise<Omit<TaskRequest, "store" | "inbox" | "limits" | "signal">> {
  const home = homedir();
  const policy = new FolderPolicy({
    folder: brief.folder,
    grants: [...assistantSettings().folders, ...grants],
    home,
    dataHome: dataHome(),
    // The one load-env.ts reads: from a worktree, its main checkout's.
    dotenv: findDotenv(import.meta.dirname),
  });
  let folder: string;
  try {
    folder = await policy.resolve(brief.folder, "write");
  } catch (error) {
    if (error instanceof PathRefused) throw parserError(PARSER, error.message);
    // A link in it that leads nowhere on disk, say.
    throw parserError(PARSER, `${brief.folder} can't be the task's folder: ${errorText(error)}`);
  }
  const mind = (deps.createMind ?? createMind)("assistant", {
    tap: meter.tap,
    account: choice.account,
    model: choice.model,
  });
  try {
    await mkdir(folder, { recursive: true });
  } catch (error) {
    throw parserError(PARSER, `${brief.folder} can't be the task's folder: ${errorText(error)}`);
  }
  const search = web ? roleSearcher(meter.charge) : undefined;
  const skills = await loadSkills({
    ...skillFolders(deps),
    folder: brief.folder,
    requested: named,
  });
  const { requested, unreadable } = await taskSkills(
    skills,
    policy,
    assistantSettings().contextTokens,
  );
  if (skills.switchesProblem !== null) {
    logger.warning(visible(`skills.json ${skills.switchesProblem}, so no skill is switched off`));
  }
  for (const { path, message, skipped } of [...skills.problems, ...unreadable]) {
    logger.warning(visible(`${skipped ? "Skipping " : ""}skill ${path}: ${message}`));
  }
  if (skills.unlisted.length > 0) {
    logger.warning(`${skills.unlisted.length} more skills aren't listed: the catalog is full`);
  }
  if (skills.missing.length > 0) {
    logger.warning(`No longer has the skills it was given: ${skills.missing.join(", ")}`);
  }
  const tools = createTaskTools(policy, { web, ...(search === undefined ? {} : { search }) });
  const system = buildTaskPrompt({
    brief,
    tools,
    contextFiles: await loadContextFiles(brief.folder, home, policy),
    skills: skills.skills,
    requested,
    date: taskDate(),
  });
  return {
    id,
    mind,
    system,
    tools,
    meter,
    compaction: { system: COMPACTION_SYSTEM, instructions: COMPACTION_INSTRUCTIONS },
  };
}

async function newTask(
  args: Extract<TaskArgs, { kind: "new" }>,
  deps: TaskDeps,
  signal: AbortSignal,
): Promise<Prepared> {
  const model = args.model ?? settingsModel();
  const { contextTokens, spendPauseUsd } = assistantSettings();
  const { goal, folder, deliverable, check, allow, web } = args;
  const refused = allow.map((path) => grantRefusal(path, homedir())).find((why) => why !== null);
  if (refused !== undefined) throw parserError(PARSER, refused);
  const brief: TaskBrief = {
    goal,
    folder,
    ...(deliverable === null ? {} : { deliverable }),
    ...(check === null ? {} : { check }),
  };
  const skills = await namedSkills(args.skills, deps);
  const id = newTaskId();
  const meter = new UsageMeter(model);
  const equipped = await equip(id, brief, allow, model, meter, web, skills, deps);
  const dir = join(tasksDir(), id);
  const release = acquireLock(taskLockKey(id), PROG);
  try {
    const store = openTaskStore(dir);
    await store.append({ type: "brief", brief });
    const snapshot: TaskSnapshot = {
      v: 1,
      id,
      createdAt: Date.now(),
      status: "running",
      brief,
      model,
      grants: allow,
      spendPauseUsd,
      spentUsd: 0,
      files: { read: [], written: [] },
      ...(skills.length === 0 ? {} : { skills }),
    };
    const snapshots = new Snapshots(dir, snapshot, meter);
    const limits = { contextTokens, spendPauseUsd };
    const request: TaskRequest = { ...equipped, store, inbox: inboxOf(null), limits, signal };
    return { id, dir, brief, model, web, resumed: false, request, snapshots, release };
  } catch (error) {
    release();
    throw error;
  }
}

async function resumedTask(
  args: Extract<TaskArgs, { kind: "resume" }>,
  deps: TaskDeps,
  signal: AbortSignal,
): Promise<Prepared> {
  const { id, web } = args;
  const dir = join(tasksDir(), id);
  const found = await readSnapshot(dir);
  if (found === null) throw parserError(PARSER, `argument --resume: no task ${pyRepr(id)}`);
  // The app's manager runs it, asks its owner there, and reports its end to the chat.
  if (found.chat !== undefined) {
    throw parserError(
      PARSER,
      `argument --resume: task ${id} belongs to a chat in the local app, and goes on there`,
    );
  }
  const release = acquireLock(taskLockKey(id), PROG);
  try {
    // A transcript gone or damaged since can't be resumed; its task stays as it was.
    const store = openTaskStore(dir);
    const entries = await store.entries().catch((error: unknown) => {
      throw parserError(PARSER, `argument --resume: task ${id} can't be read: ${errorText(error)}`);
    });
    if (entries[0]?.type !== "brief") {
      throw parserError(PARSER, `argument --resume: task ${id} has no brief in its transcript`);
    }
    const model = args.model ?? found.model;
    const meter = new UsageMeter({ ...model, spentUsd: found.spentUsd });
    const { brief, grants, skills = [], spendPauseUsd, spentUsd } = found;
    const equipped = await equip(id, brief, grants, model, meter, web, skills, deps);
    const { endedAt: _, outcome: __, held: ___, ...kept } = found;
    const snapshots = new Snapshots(dir, { ...kept, status: "running", model }, meter);
    // A crash can come between a result's entry and task.json: the transcript has its files.
    for (const entry of entries) snapshots.note(entry);
    // Resuming a task that stopped at its spend limit lets it spend past it.
    const { contextTokens } = assistantSettings();
    const limits = { contextTokens, spendPauseUsd, spendOkUsd: spentUsd };
    const inbox = inboxOf(args.message);
    const request: TaskRequest = { ...equipped, store, inbox, limits, signal };
    return { id, dir, brief, model, web, resumed: true, request, snapshots, release };
  } catch (error) {
    release();
    throw error;
  }
}

/** What a run shows: how it starts, each event, and how it ended. */
interface Report {
  start(): void;
  event(event: TaskEvent): void;
  end(ending: Ending): void;
}

/** The command that resumes a task, as this install runs it. */
function resumeCommand({ id, web }: Prepared): string {
  const command = envOptional("EIDOLON_APP_ROOT") ? "eidolon task" : "pnpm laplace-task";
  return `${command} --resume ${id}${web ? " --web" : ""}`;
}

const usd = (amount: number): string => `$${amount.toFixed(2)}`;

function firstLine(text: string): string {
  const line = text.trimStart().split("\n", 1)[0] ?? "";
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

/** A tool's line: what it ran on, and why it failed if it did. */
function toolLine(
  call: MindToolCall | undefined,
  result: Extract<TaskEntry, { type: "tool-result" }>,
): string {
  const { pattern, path } = call?.arguments ?? {};
  const target = [pattern, path]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" in ");
  if (result.isError) {
    return `✗ ${result.name}${target === "" ? "" : ` ${target}`}: ${firstLine(result.content)}`;
  }
  return `· ${result.name} ${target === "" ? firstLine(result.content).replace(/:$/, "") : target}`;
}

/**
 * `text` with its control characters, but newlines and tabs, as \u escapes: a file name, the
 * worker's words or a provider's error could otherwise drive the terminal, as OSC 52 writes the
 * clipboard.
 */
function visible(text: string): string {
  return text.replace(
    /(?![\t\n])\p{Cc}/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** For a person: the worker's words as they stream, a line per tool, then how it ended. */
class HumanReport implements Report {
  readonly #write: (text: string) => void;
  readonly #task: Prepared;
  readonly #calls = new Map<string, MindToolCall>();
  #midLine = false;
  #spoke = false;

  constructor(write: (text: string) => void, task: Prepared) {
    this.#write = (text) => write(visible(text));
    this.#task = task;
  }

  start(): void {
    const { id, dir, model, resumed, brief } = this.#task;
    logger.info(
      visible(
        `${resumed ? "Resuming" : "Starting"} task ${id} in ${brief.folder} on ` +
          `${model.account}/${model.model}; its transcript is in ${dir}`,
      ),
    );
  }

  event(event: TaskEvent): void {
    if (event.type === "delta") {
      this.#write(event.text);
      this.#midLine = !event.text.endsWith("\n");
      this.#spoke = true;
      return;
    }
    // A failed attempt's words stay; its retry, and the warning on stderr, start a line of their own.
    if (event.type === "request" && event.error !== undefined) {
      this.#endLine();
      return;
    }
    if (event.type !== "entry") return;
    const { entry } = event;
    if (entry.type === "assistant") {
      for (const call of entry.calls) this.#calls.set(call.id, call);
    } else if (entry.type === "tool-result") {
      this.#line(toolLine(this.#calls.get(entry.callId), entry));
    } else if (entry.type === "compaction") {
      this.#endLine();
    }
  }

  end(ending: Ending): void {
    const { id, snapshots } = this.#task;
    // A resumed task whose last reply was already its report ends without a request.
    if (ending.status === "succeeded" && !this.#spoke && ending.report !== "") {
      this.#write(ending.report);
      this.#midLine = !ending.report.endsWith("\n");
    }
    this.#endLine();
    const lines = [""];
    if (ending.status === "succeeded") {
      const written = snapshots.written;
      lines.push(`Task ${id} succeeded${written.length === 0 ? "." : ". It wrote:"}`);
      lines.push(...written.map((path) => `  ${path}`));
      lines.push(`Tell it more with: ${resumeCommand(this.#task)} "..."`);
    } else {
      if (ending.status === "failed") lines.push(`Task ${id} failed: ${ending.error}`);
      if (ending.status === "cancelled") lines.push(`Task ${id} was cancelled.`);
      if (ending.status === "interrupted") lines.push(`Task ${id} stopped: ${ending.detail}`);
      lines.push(`Resume it with: ${resumeCommand(this.#task)}`);
    }
    this.#write(`${lines.join("\n")}\n`);
  }

  #endLine(): void {
    if (!this.#midLine) return;
    this.#write("\n");
    this.#midLine = false;
  }

  #line(text: string): void {
    this.#endLine();
    this.#write(`${text}\n`);
  }
}

/** For whatever spawned the command: every event as a JSON line, between the task and its end. */
class JsonReport implements Report {
  readonly #write: (text: string) => void;
  readonly #task: Prepared;

  constructor(write: (text: string) => void, task: Prepared) {
    this.#write = write;
    this.#task = task;
  }

  start(): void {
    const { id, dir, brief, model, resumed } = this.#task;
    this.#line({ type: "task", id, dir, folder: brief.folder, model, resumed });
  }

  event(event: TaskEvent): void {
    this.#line(event);
  }

  end(ending: Ending): void {
    const { id, request, snapshots } = this.#task;
    this.#line({
      type: "outcome",
      id,
      outcome: ending,
      spentUsd: request.meter.spentUsd(),
      written: snapshots.written,
    });
  }

  #line(value: unknown): void {
    this.#write(`${JSON.stringify(value)}\n`);
  }
}

/** Asks on the terminal; anything but y or yes, the end of input or a signal is no. */
async function askOnTerminal(question: string, signal: AbortSignal): Promise<boolean> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: false,
  });
  const ended = new Promise<string>((resolve) => terminal.once("close", () => resolve("")));
  try {
    const answer = await Promise.race([terminal.question(question, { signal }), ended]);
    return /^y(es)?$/i.test(answer.trim());
  } catch {
    return false;
  } finally {
    terminal.close();
  }
}

export type Confirm = (question: string, signal: AbortSignal) => Promise<boolean>;

export interface TaskDeps extends CommandDeps {
  /** createMind, unless a test scripts the task's mind. */
  readonly createMind?: typeof createMind;
  /** The folder of the skills Eidolon ships (builtinSkillsDir), unless a test gives its own. */
  readonly builtinSkills?: string;
  /**
   * Whether a task at its spend limit goes on. Default: the question on the terminal, when stdin
   * and stderr are one; null never asks, and the command exits 3. --json never asks.
   */
  readonly confirm?: Confirm | null;
}

/** Who lets it spend more: no one under --json, else the test's, else a person at a terminal. */
function confirmer(json: boolean, deps: TaskDeps): Confirm | null {
  if (json) return null;
  if (deps.confirm !== undefined) return deps.confirm;
  return process.stdin.isTTY && process.stderr.isTTY ? askOnTerminal : null;
}

async function runInForeground(
  task: Prepared,
  io: CliIo,
  json: boolean,
  confirm: Confirm | null,
): Promise<number> {
  const { snapshots, request } = task;
  const { signal, limits } = request;
  const report: Report = json ? new JsonReport(io.stdout, task) : new HumanReport(io.stdout, task);
  const leave = new AbortController();
  let stopped = "";
  const onSpend = async (spentUsd: number): Promise<undefined> => {
    stopped = `Spent ${usd(spentUsd)}; it asks at every ${usd(limits.spendPauseUsd)}.`;
    if (confirm !== null && (await confirm(`${stopped} Go on? [y/N] `, signal))) return;
    // Ctrl-C at the question cancels the task.
    if (!signal.aborted) leave.abort();
  };
  const onEvent = (event: TaskEvent): void => {
    report.event(event);
    if (event.type === "request" && event.error !== undefined) {
      const retry =
        event.retryInMs === undefined ? "" : `; retrying in ${event.retryInMs / 1000} s`;
      logger.warning(visible(`The task's request failed${retry}: ${event.error}`));
    }
    if (event.type !== "entry") return;
    if (event.entry.type === "compaction") {
      logger.info(`Compacted the task's context of about ${event.entry.tokensBefore} tokens`);
    }
    snapshots.note(event.entry);
    snapshots.save();
  };
  // Before its transcript grows: --resume needs task.json.
  snapshots.save();
  await snapshots.saved();
  report.start();
  const outcome = await runTask({ ...request, onSpend, leave: leave.signal }, onEvent);
  snapshots.save(
    outcome === null
      ? { status: "interrupted" }
      : { status: outcome.status, outcome, endedAt: Date.now() },
  );
  await snapshots.saved();
  const ending: Ending = outcome ?? { status: "interrupted", detail: stopped };
  report.end(ending);
  return EXIT_CODES[ending.status];
}

/** The `laplace-task` command; resolves to its exit code. */
export async function taskMain(argv: readonly string[], deps: TaskDeps = {}): Promise<number> {
  const io = resolveIo(deps);
  const signal = deps.signal ?? new AbortController().signal;
  try {
    const args = parseTaskArgs(argv);
    const task =
      args.kind === "new"
        ? await newTask(args, deps, signal)
        : await resumedTask(args, deps, signal);
    try {
      return await runInForeground(task, io, args.json, confirmer(args.json, deps));
    } finally {
      task.release();
    }
  } catch (error) {
    if (error instanceof ArgparseExit) return reportExit(io, error);
    if (error instanceof ProviderConfigError || error instanceof LockedError) {
      logger.error(error.message);
      return 1;
    }
    throw error;
  }
}
