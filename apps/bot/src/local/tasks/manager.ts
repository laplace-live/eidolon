// The local app's tasks, which she starts in a chat with start_task, and may write to, stop or answer
// for the owner there. Each runs in this process under its lock, its task.json kept in step with the
// run. What a task may do is its chat's permission level's to decide; what the level leaves to the
// owner waits inside the run, which goes on with the answer. An ended task is reported back to its
// chat, and goes on from where it was when she writes to it again.
// laplace-task's tasks have no chat and are never touched: that command may be running one.
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  actionKey,
  actionLine,
  BashJobs,
  type BashJobsOptions,
  buildTaskPrompt,
  COMPACTION_INSTRUCTIONS,
  COMPACTION_SYSTEM,
  type CommandShell,
  catalogOf,
  commandShells,
  createTaskTools,
  FolderPolicy,
  givenBy,
  isEnded,
  isLive,
  isTaskId,
  loadContextFiles,
  loadSkills,
  type McpFailure,
  type McpLeftOut,
  McpSession,
  newTaskId,
  openTaskStore,
  PathRefused,
  parseReview,
  pathExists,
  REVIEW_SYSTEM,
  type ReviewedAction,
  type ReviewVerdict,
  readMcpConfig,
  readMcpSecrets,
  readSnapshot,
  readsOutside,
  reviewPrompt,
  type SkillCatalog,
  scanSkills,
  skillNames,
  type TaskChat,
  type TaskPending,
  type TaskProfile,
  type TaskRefusal,
  type TaskSkills,
  type TaskSnapshot,
  type TodoDetails,
  taskDate,
  taskLockKey,
  taskSkills,
  tasksDir,
  tempFolders,
  transcriptPath,
  unreviewed,
  type WebSearcher,
  writeEidolonCommand,
  writeSnapshot,
} from "@eidolon/assistant";
import type { PermissionLevel } from "@eidolon/chat";
import {
  type AssistantSettings,
  abortableSleep,
  binDir,
  builtinSkillsDir,
  errorText,
  expandUser,
  findDotenv,
  isPlainObject,
  logger,
  newId,
  outsidePersona,
  pyStrip,
} from "@eidolon/config";
import { acquireLock, LockedError } from "@eidolon/config/lock";
import {
  completeText,
  createMind,
  isTransient,
  type Mind,
  type MindToolCall,
  runTask,
  type TaskBrief,
  type TaskEntry,
  type TaskEvent,
  type TaskGateDecision,
  type TaskOutcome,
  type TaskRequest,
  UsageMeter,
} from "@eidolon/engine";
import {
  ProviderConfigError,
  roleSearcher,
  selectTask,
  type UsageRecord,
  type UsageSink,
} from "@eidolon/providers";
import manifest from "../../../package.json" with { type: "json" };
import {
  type ErrorCode,
  type McpServerChange,
  type McpServersResponse,
  type SkillCreate,
  type SkillsResponse,
  STEER_PREFIX,
  type TaskApproveRequest,
  type TaskModel,
  type TasksQuery,
} from "../api.ts";
import { followLines } from "../jobs/events.ts";
import { type Considered, consider } from "./actions.ts";
import { MCP_FOLDER, McpFile, mcpServersView } from "./mcp.ts";
import { doneOf } from "./milestones.ts";
import { OwnerSkills } from "./skills.ts";
import { SnapshotFile } from "./snapshot-file.ts";

/** start_task's arguments. */
export interface TaskInput {
  readonly goal: string;
  /** Absolute, or under ~; the home folder when absent. */
  readonly folder?: string;
  /** The kind of task she says it is, whose model it runs on; Assistant Mode's own when absent. */
  readonly profile?: TaskProfile;
  /** The owner's skills she named for it, whose SKILL.md its prompt carries whole. */
  readonly skills?: readonly string[];
}

/** Her line to a task: the call it is, and what was said in the chat before it (`asked`). */
export interface TaskMessage {
  readonly text: string;
  readonly call: string;
  readonly asked?: string;
}

export interface TaskManagerOptions {
  /** The data home: the tasks are in its tasks/. */
  readonly dataHome: string;
  /** Assistant Mode's settings as they stand. */
  readonly settings: () => AssistantSettings;
  /** Why createMind("assistant") would throw now, without sending anything; null when it wouldn't. */
  readonly problem: () => string | null;
  /** Default: the engine's. */
  readonly createMind?: typeof createMind;
  /** ms since the epoch: createdAt, endedAt, a question's time and the worker's date. Default: Date.now. */
  readonly now?: () => number;
  /**
   * Stores an ended task's `final` in its chat: called at each end, and at boot for each ended task
   * not yet reported. Once it resolves the task is `reported`; a throw is logged, and the next boot
   * calls it again.
   */
  readonly report: (snapshot: TaskSnapshot) => Promise<void>;
  /** Told when a task starts to wait for the owner, once task.json says so. A throw is logged. */
  readonly waiting?: (snapshot: TaskSnapshot) => void;
  /**
   * Told when a todo result raises the done count of a task's plan, once the snapshot holds it;
   * never for one a resume reads back. A throw is logged.
   */
  readonly progress?: (snapshot: TaskSnapshot) => void;
  /** Told of a new task's snapshot, then of each change to it; it must not throw. */
  readonly changed?: (snapshot: TaskSnapshot) => void;
  /**
   * How a run's web_search searches, billing each search through `charge`; undefined when the
   * search role can't search. Default: the search role's account, as it stands at the run's start.
   */
  readonly searcher?: (charge: UsageSink) => WebSearcher | undefined;
  /** How each task's commands run: tests shorten the yield. Default: BashJobs' own. */
  readonly bash?: Omit<BashJobsOptions, "onChange">;
  /** The shells tasks' commands run in, each with its tool. Default: commandShells(). */
  readonly shells?: readonly CommandShell[];
  /**
   * The permission level a task of `chat` acts under: the chat's own, else the app's. Read at each
   * action it decides; a throw reads as `ask`. Default: the app's.
   */
  readonly permissions?: (chat: TaskChat) => Promise<PermissionLevel>;
  /** How long Approve for Me's review may take before the owner is asked instead: tests shorten it. */
  readonly reviewTimeoutMs?: number;
  /** The folder of the skills Eidolon ships. Default: builtinSkillsDir(); tests give their own. */
  readonly builtinSkills?: string;
  /** The folders every task may write scratch files in. Default: tempFolders(). */
  readonly temp?: readonly string[];
}

type RefusalStatus = 400 | 404 | 409 | 416;

type RefusalCode = Extract<
  ErrorCode,
  | "assistant-off"
  | "assistant-not-ready"
  | "unknown-task"
  | "task-locked"
  | "nothing-pending"
  | "not-interrupted"
  | "range-not-satisfiable"
  | "bad-request"
  | "invalid-path"
  | "unknown-mcp-server"
  | "invalid-mcp-config"
  | "linked-mcp-config"
  | "unknown-skill"
  | "skill-exists"
>;

/**
 * A request the manager turns down: a route answers `status` with `code`, and her tools hand
 * `message` to her, so it is plain English she can retell.
 */
export class TaskRefused extends Error {
  override name = "TaskRefused";
  readonly status: RefusalStatus;
  readonly code: RefusalCode;

  constructor(status: RefusalStatus, code: RefusalCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The holder laplace-task's LockedError names. */
const LOCK_HOLDER = "eidolon";
const MESSAGE_MAX_CHARS = 8000;
/** The chat excerpts a task keeps: the first, which its prompt has, and the latest of the rest. */
const ASKED_KEPT = 20;
const STEP_HEAD_CHARS = 120;
/** What names a call's step, in this order, before the JSON of all its arguments. */
const STEP_KEYS = ["path", "url", "pattern", "glob", "query", "command", "name", "code"] as const;

/** What a call the owner didn't let through gets. */
const REFUSED =
  "The owner refused this. Don't do it this way or another: go on without it, or, if the task " +
  "can't be done without it, end with a report that says so.";
const NESTED =
  "This call needs the owner's OK, which a script can't wait for: make it on its own, outside a " +
  "script.";
const MESSAGE_FIRST =
  "The owner sent a message before this was allowed, so it wasn't done. Read the message, then " +
  "make the call again if it still fits.";

const ANSWERS: ReadonlySet<unknown> = new Set(["allow", "allow-all", "deny"]);
/** Approve for Me's default deadline, its retries included: a review took 0.6 to 8 s. */
const REVIEW_TIMEOUT_MS = 60_000;
/** The waits before a review that failed for a transient reason, or said nothing, is tried again. */
const REVIEW_RETRY_MS: readonly number[] = [500, 2_000];

/** A snapshot's fields to change; one set to undefined is dropped. */
type Changes = { -readonly [K in keyof TaskSnapshot]?: TaskSnapshot[K] };

type Answer = TaskApproveRequest["answer"];

/**
 * What a question came to: the owner's answer, `message` when they wrote to the task instead, or
 * `again` when the level it was asked under changed.
 */
type Settled = "allow" | "deny" | "message" | "again";

/** The question a run waits on. */
interface Asking {
  /** What an answer changes of the task. */
  readonly changes: (answer: Answer) => Changes;
  /** The permission level an action was asked about under; none for a spend. */
  readonly level?: PermissionLevel;
  readonly settle: (as: Settled) => void;
}

/** What a run needs, made before anything about its task changes. */
interface Equipped {
  readonly mind: Mind;
  readonly meter: UsageMeter;
  /** The task's lock. */
  readonly release: () => void;
}

interface Run extends Equipped {
  /** The owner's Stop: the loop stores end(cancelled). */
  readonly cancel: AbortController;
  /** The server stopping: the run is left where it stands, storing nothing more. */
  readonly leave: AbortController;
  settled: Promise<void>;
  asking: Asking | null;
  /**
   * The texts a URL may come from: her brief and lines, and what the web answered. Never a file's,
   * AGENTS.md in the prompt included: the worker could have written the URL there itself.
   */
  readonly given: string[];
  /** The calls of the latest reply: stored before the run, or made in it. */
  calls: readonly MindToolCall[];
}

interface Task {
  snapshot: TaskSnapshot;
  readonly dir: string;
  readonly file: SnapshotFile;
  /** The owner's answers, her lines and Stop, one at a time. */
  queue: Promise<unknown>;
  run: Run | null;
  /** Kept while the server runs, unless the model changes. */
  meter: UsageMeter | null;
  /** Its commands, across its runs: opened by its first run with bash, or at the server's start. */
  jobs: BashJobs | null;
  /** Its MCP servers: started by each run, closed as the task ends. */
  mcp: McpSession | null;
  /** Wakes each events stream following the task. */
  readonly readers: Set<() => void>;
}

function withChanges(snapshot: TaskSnapshot, changes: Changes): TaskSnapshot {
  const next: Record<string, unknown> = { ...snapshot, ...changes };
  for (const key of Object.keys(changes)) if (next[key] === undefined) delete next[key];
  return next as unknown as TaskSnapshot;
}

/** The brief's folder with ~ expanded; a relative one names no one place, so it is refused. */
function folderOf(given: string): string {
  const path = expandUser(given);
  if (!isAbsolute(path)) {
    const start = process.platform === "win32" ? "a drive, such as C:\\," : "/";
    throw new TaskRefused(
      400,
      "invalid-path",
      `${given} isn't a folder's full path: start it with ${start} or ~`,
    );
  }
  return resolve(path);
}

function adding<T>(list: readonly T[], more: readonly T[] | undefined): readonly T[] {
  return more === undefined || more.every((each) => list.includes(each))
    ? list
    : [...new Set([...list, ...more])];
}

/** A call's step as the snapshot names it: the first of STEP_KEYS it has, else its JSON. */
function stepHead(args: Readonly<Record<string, unknown>>): string {
  const named = STEP_KEYS.map((key) => args[key]).find((value) => typeof value === "string");
  const head = [...(typeof named === "string" ? named : JSON.stringify(args))];
  return head.length > STEP_HEAD_CHARS
    ? `${head.slice(0, STEP_HEAD_CHARS).join("")}…`
    : head.join("");
}

function endedChanges(outcome: TaskOutcome, endedAt: number): Changes {
  return {
    status: outcome.status,
    outcome,
    endedAt,
    pending: undefined,
    ...(outcome.status === "cancelled" ? { inbox: undefined } : {}),
  };
}

/** A task's chat excerpts with `more`, the latest. */
function askedWith(asked: readonly string[] = [], more: string): readonly string[] {
  const [first, ...rest] = [...asked, more];
  return first === undefined ? [] : [first, ...rest.slice(1 - ASKED_KEPT)];
}

/** What the task's card says of its MCP servers; undefined while there is nothing. */
function mcpNotes(failed: readonly McpFailure[], left: readonly McpLeftOut[]): TaskSnapshot["mcp"] {
  if (failed.length === 0 && left.length === 0) return undefined;
  return {
    ...(failed.length === 0 ? {} : { failed }),
    ...(left.length === 0 ? {} : { left }),
  };
}

/** `files` with each file the tool results among `entries` read or wrote. */
function filesHeld(
  files: TaskSnapshot["files"],
  entries: readonly TaskEntry[],
): TaskSnapshot["files"] {
  let { read, written } = files;
  for (const entry of entries) {
    if (entry.type !== "tool-result") continue;
    read = adding(read, entry.files?.read);
    written = adding(written, entry.files?.written);
  }
  return read === files.read && written === files.written ? files : { read, written };
}

/** What a run's skills left out, and why: Settings shows the owner's, the log the rest. */
function logSkills(
  id: string,
  { problems, unlisted, missing, switchesProblem }: SkillCatalog,
  { unreadable }: TaskSkills,
): void {
  if (switchesProblem !== null) {
    logger.warning(`Task ${id}: skills.json ${switchesProblem}, so no skill is switched off`);
  }
  for (const { path, message, skipped } of [...problems, ...unreadable]) {
    logger.warning(`Task ${id}: ${skipped ? "skipping " : ""}skill ${path}: ${message}`);
  }
  if (unlisted.length > 0) {
    logger.warning(`Task ${id}: ${unlisted.length} more skills aren't listed: its catalog is full`);
  }
  if (missing.length > 0) {
    logger.warning(`Task ${id}: no longer has the skills it was given: ${missing.join(", ")}`);
  }
}

/** The log's name for an action: its kind, as its text may be private. */
function actionKind(action: ReviewedAction): string {
  return action.kind === "mcp" ? `${action.tool} on the MCP server ${action.server}` : action.kind;
}

export class TaskManager {
  readonly #root: string;
  readonly #dataHome: string;
  readonly #home = homedir();
  readonly #settings: () => AssistantSettings;
  readonly #problem: () => string | null;
  readonly #createMind: typeof createMind;
  readonly #now: () => number;
  readonly #report: (snapshot: TaskSnapshot) => Promise<void>;
  readonly #waiting: ((snapshot: TaskSnapshot) => void) | undefined;
  readonly #progress: ((snapshot: TaskSnapshot) => void) | undefined;
  readonly #changed: ((snapshot: TaskSnapshot) => void) | undefined;
  readonly #searcher: (charge: UsageSink) => WebSearcher | undefined;
  readonly #bash: Omit<BashJobsOptions, "onChange">;
  readonly #shells: readonly CommandShell[];
  readonly #permissions: (chat: TaskChat) => Promise<PermissionLevel>;
  readonly #reviewTimeoutMs: number;
  readonly #temp: readonly string[];
  /** Aborted once the server stops. */
  readonly #stopping = new AbortController();
  readonly #mcpFile: McpFile;
  /** The owner's skills and the built-in ones, and their switches. */
  readonly #skills: OwnerSkills;
  readonly #tasks = new Map<string, Task>();
  readonly #streams = new Set<() => void>();
  #loaded: Promise<void> | null = null;
  #starts: Promise<unknown> = Promise.resolve();
  #dotenv: string | null | undefined;

  constructor(options: TaskManagerOptions) {
    this.#dataHome = options.dataHome;
    this.#root = tasksDir(options.dataHome);
    this.#settings = options.settings;
    this.#problem = options.problem;
    this.#createMind = options.createMind ?? createMind;
    this.#now = options.now ?? Date.now;
    this.#report = options.report;
    this.#waiting = options.waiting;
    this.#progress = options.progress;
    this.#changed = options.changed;
    this.#searcher = options.searcher ?? roleSearcher;
    this.#bash = options.bash ?? {};
    this.#shells = options.shells ?? commandShells();
    this.#permissions = options.permissions ?? (async () => this.#settings().permissions);
    this.#reviewTimeoutMs = options.reviewTimeoutMs ?? REVIEW_TIMEOUT_MS;
    this.#temp = options.temp ?? tempFolders();
    this.#mcpFile = new McpFile(options.dataHome);
    this.#skills = new OwnerSkills(options.dataHome, options.builtinSkills ?? builtinSkillsDir());
    // Scanned now, so her first turn's start_task can name them.
    this.#skills.names();
  }

  /**
   * The server's start: writes the `eidolon` command tasks run, loads the app's tasks, resumes each
   * interrupted one while Assistant Mode is on and ready, and, in the background, reports each
   * ended one its chat doesn't have yet.
   */
  async boot(): Promise<void> {
    if (this.#shells.length > 0) {
      try {
        await writeEidolonCommand(this.#dataHome);
      } catch (error) {
        logger.warning(`Tasks' eidolon command wasn't written: ${errorText(error)}`);
      }
    }
    await this.#load();
    if (this.ready()) {
      for (const task of this.#oldestFirst()) {
        const { id, status, held } = task.snapshot;
        if (status !== "interrupted" || held === true) continue;
        try {
          await this.#exclusive(task, () => this.#resume(task));
        } catch (error) {
          logger.warning(`Task ${id} stays interrupted: ${errorText(error)}`);
        }
      }
    }
    // Each end as it stands now: a line may have its task running again before its turn comes.
    const unreported = this.#oldestFirst()
      .map((task) => ({ task, ended: task.snapshot }))
      .filter(({ ended }) => isEnded(ended.status) && ended.reported !== true);
    void (async () => {
      for (const { task, ended } of unreported)
        if (!this.#stopping.signal.aborted) await this.#reportEnd(task, ended);
    })();
  }

  /**
   * The server's stop: every run is left, interrupted, for the next start to resume, every command
   * killed, which that run then hears of, and every MCP server closed.
   */
  async stop(): Promise<void> {
    this.#stopping.abort();
    for (const close of [...this.#streams]) close();
    for (const task of this.#tasks.values()) task.run?.leave.abort();
    await this.#starts;
    const tasks = [...this.#tasks.values()];
    await Promise.all(tasks.map((task) => task.queue));
    // A run launched meanwhile was left as it launched.
    await Promise.all(tasks.map((task) => task.run?.settled));
    // After the runs are left: a run still going would take the ends as told, storing nothing.
    await Promise.all(tasks.map((task) => task.jobs?.killAll("shutdown")));
    // After too, so that servers a run was still starting are closed with the rest.
    await Promise.all(tasks.map((task) => this.#closeMcp(task)));
    await Promise.all(tasks.map((task) => task.file.flush()));
  }

  /** Assistant Mode is on, and a task's mind can be made. */
  ready(): boolean {
    return this.#settings().enabled && this.#problem() === null;
  }

  /** Tasks run commands: assistant.bash is on, and they have a shell to run in. */
  offersCommands(): boolean {
    return this.#settings().bash && this.#shells.length > 0;
  }

  /** The MCP servers mcp.json gives tasks, as the file stands now. */
  async mcpServers(): Promise<McpServersResponse> {
    return mcpServersView(
      await readMcpConfig(this.#dataHome),
      await readMcpSecrets(this.#dataHome),
    );
  }

  /**
   * The owner's switch for MCP server `name`, or a tool taken out of its `alwaysAllow`, answering
   * with the servers. A task's next call to a server turned off is refused.
   */
  async changeMcpServer(name: string, change: McpServerChange): Promise<McpServersResponse> {
    const result = await this.#mcpFile.change(name, change);
    if (result === "unknown-server") {
      throw new TaskRefused(404, "unknown-mcp-server", "mcp.json has no server by that name");
    }
    if (result === "invalid-config") {
      throw new TaskRefused(
        409,
        "invalid-mcp-config",
        "mcp.json doesn't parse, so it isn't changed: fix it, then try again",
      );
    }
    if (result === "linked") {
      throw new TaskRefused(
        409,
        "linked-mcp-config",
        "mcp.json is a link, so it isn't changed: change the file it leads to",
      );
    }
    return this.mcpServers();
  }

  /** The names of the owner's skills she may give start_task, without waiting on a scan. */
  skillNames(): readonly string[] {
    return this.#skills.names();
  }

  /** The owner's skills as their folders hold them now, with their switches. */
  skills(): Promise<SkillsResponse> {
    return this.#skills.view();
  }

  /**
   * The owner's switch for the skills named `name`, answering with the skills. A task's next run
   * leaves a skill switched off out, and her next turn can't name it.
   */
  async changeSkill(name: string, enabled: boolean): Promise<SkillsResponse> {
    const result = await this.#skills.change(name, enabled);
    if (result === null) {
      throw new TaskRefused(404, "unknown-skill", "No skill of yours has that name");
    }
    return result;
  }

  /** A new skill of the owner's, in the data home's skills folder, answering with the skills. */
  async createSkill(input: SkillCreate): Promise<SkillsResponse> {
    const result = await this.#skills.create(input);
    if (result === "exists") {
      throw new TaskRefused(409, "skill-exists", "The skills folder has one by that name already");
    }
    if ("invalid" in result) throw new TaskRefused(400, "bad-request", result.invalid);
    return result;
  }

  /** The app's tasks whose status is `running`. */
  running(): number {
    let count = 0;
    for (const { snapshot } of this.#tasks.values()) if (snapshot.status === "running") count++;
    return count;
  }

  /** The app's tasks, or one chat's, newest first. */
  async list(query: TasksQuery = {}): Promise<TaskSnapshot[]> {
    await this.#load();
    return [...this.#tasks.values()]
      .map((task) => task.snapshot)
      .filter((snapshot) => query.chat === undefined || snapshot.chat?.id === query.chat)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }

  /**
   * Chat `chatId`'s tasks as they stand, oldest first, for a caller that can't wait: none before
   * the first load.
   */
  snapshotsOf(chatId: string): readonly TaskSnapshot[] {
    return this.#oldestFirst().flatMap(({ snapshot }) =>
      snapshot.chat?.id === chatId ? [snapshot] : [],
    );
  }

  async get(id: string): Promise<TaskSnapshot> {
    await this.#load();
    return this.#find(id).snapshot;
  }

  /**
   * The task's transcript.jsonl from byte `after`, whole lines only, then each line stored while it
   * runs; the stream ends once its run does, or waits for the owner.
   */
  async events(id: string, after: number): Promise<ReadableStream<Uint8Array>> {
    await this.#load();
    const task = this.#find(id);
    if (!Number.isSafeInteger(after) || after < 0) {
      throw new TaskRefused(400, "bad-request", "`after` is a byte offset into the transcript");
    }
    const size = await stat(transcriptPath(task.dir)).then(
      (found) => found.size,
      () => 0,
    );
    if (after > size) {
      throw new TaskRefused(416, "range-not-satisfiable", "`after` is past the transcript's end");
    }
    return this.#stream(task, after);
  }

  /** Her start_task: the task runs at once. `asked`: what was said in the chat before it. */
  async start(input: TaskInput, origin: TaskChat, asked?: string): Promise<TaskSnapshot> {
    await this.#load();
    // One at a time, so they are numbered in the order she made them.
    const started = this.#starts.then(() => this.#start(input, origin, asked));
    this.#starts = started.catch(() => {});
    return started;
  }

  /** The owner's answer to what the task waits on, which its run goes on with. */
  async approve(id: string, body: TaskApproveRequest): Promise<TaskSnapshot> {
    await this.#load();
    const task = this.#find(id);
    if (!isPlainObject(body) || !ANSWERS.has(body.answer)) {
      throw new TaskRefused(
        400,
        "bad-request",
        "Send {answer: allow, allow-all or deny, pending?}",
      );
    }
    const { answer } = body;
    const stops = await this.#exclusive(task, async () => {
      const { pending } = task.snapshot;
      const asking = task.run?.asking;
      if (task.run === null || !asking || pending === undefined) {
        throw new TaskRefused(409, "nothing-pending", "The task isn't waiting for an answer");
      }
      if (body.pending !== undefined && body.pending !== pending.id) {
        throw new TaskRefused(409, "nothing-pending", "The task asks something else now");
      }
      if (pending.kind === "spend" && answer === "deny") return true;
      const as = answer === "deny" ? "deny" : "allow";
      await this.#settleAsking(task, task.run, as, asking.changes(answer));
      return false;
    });
    return stops ? this.cancel(id) : task.snapshot;
  }

  /** Runs an interrupted task again. */
  async continue(id: string): Promise<TaskSnapshot> {
    await this.#load();
    const task = this.#find(id);
    return this.#exclusive(task, async () => {
      if (task.run !== null || task.snapshot.status !== "interrupted") {
        throw new TaskRefused(409, "not-interrupted", "The task isn't interrupted");
      }
      return this.#resume(task);
    });
  }

  /**
   * Her message_task: `text` joins the task's inbox in task.json at once. A running task reads it
   * before its next step. One waiting for an OK does without it and reads the line first, and one
   * waiting to spend more goes on. An interrupted task resumes with it, and so does an ended one,
   * its whole context kept: `continued` then, as the task's next end is this call's.
   */
  async message(
    id: string,
    { text, call, asked }: TaskMessage,
  ): Promise<{ readonly snapshot: TaskSnapshot; readonly continued: boolean }> {
    await this.#load();
    const task = this.#find(id);
    const line = pyStrip(text);
    if (line === "") throw new TaskRefused(400, "bad-request", "There is no text to pass on.");
    if ([...line].length > MESSAGE_MAX_CHARS) {
      throw new TaskRefused(400, "bad-request", "The text to pass on is over 8,000 characters.");
    }
    return this.#exclusive(task, async () => {
      // One being stopped ends first, and then goes on.
      if (task.run?.cancel.signal.aborted) await task.run.settled;
      const { run, snapshot } = task;
      const { status, inbox = [], chat } = snapshot;
      const told: Changes = {
        inbox: [...inbox, `${STEER_PREFIX}${line}`],
        // What they refused stands only until they say more.
        refused: undefined,
        ...(asked === undefined ? {} : { asked: askedWith(snapshot.asked, asked) }),
      };
      if (run !== null) {
        const { asking } = run;
        if (asking === null) await this.#change(task, told, true);
        else if (snapshot.pending?.kind === "spend") {
          await this.#settleAsking(task, run, "allow", { ...asking.changes("allow"), ...told });
        } else await this.#settleAsking(task, run, "message", told);
        return { snapshot: task.snapshot, continued: false };
      }
      const continued = isEnded(status) && chat !== undefined;
      const again: Changes = continued
        ? { chat: { ...chat, call }, outcome: undefined, endedAt: undefined, reported: undefined }
        : {};
      return { snapshot: await this.#resume(task, { ...told, ...again }), continued };
    });
  }

  /** The card's Stop: a live task ends cancelled, an ended one comes back as it is. */
  async cancel(id: string): Promise<TaskSnapshot> {
    await this.#load();
    const task = this.#find(id);
    const run = await this.#exclusive(task, async () => {
      if (!isLive(task.snapshot.status)) return null;
      if (task.run === null) {
        await this.#end(task);
        return null;
      }
      const { run } = task;
      run.cancel.abort();
      // What it hadn't read is dropped now, not as it ends: a start after a crash in between would
      // go on with it.
      if (task.snapshot.inbox !== undefined) await this.#change(task, { inbox: undefined }, true);
      return run;
    });
    await run?.settled;
    // A run the server's stop left first is interrupted, and still to end.
    if (run !== null && isLive(task.snapshot.status)) return this.cancel(id);
    return task.snapshot;
  }

  /** Stops every live task of a chat, which is being deleted. */
  async cancelChat(chatId: string): Promise<void> {
    await this.#load();
    await this.#cancelWhere((snapshot) => snapshot.chat?.id === chatId);
  }

  /** The settings route's word that assistant.enabled was written: off stops every live task. */
  async modeChanged(enabled: boolean): Promise<void> {
    if (enabled) return;
    await this.#load();
    // A start past its check of the mode is tracked only once made; any later one is refused.
    await this.#starts;
    await this.#cancelWhere(() => true);
  }

  /**
   * The permission level of `chat`, or the app's, changed: what a task waits to be allowed is
   * decided anew, unless its chat's level is still the one it was asked under.
   */
  permissionsChanged(chat?: string): void {
    for (const task of this.#tasks.values()) {
      const { run, snapshot } = task;
      const asking = run?.asking;
      if (!asking?.level || (chat !== undefined && snapshot.chat?.id !== chat)) continue;
      void this.#levelOf(snapshot).then((level) => {
        if (level === asking.level || run?.asking !== asking) return;
        return this.#settleAsking(task, run, "again", {});
      });
    }
  }

  #load(): Promise<void> {
    this.#loaded ??= this.#readAll();
    return this.#loaded;
  }

  async #readAll(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.#root);
    } catch (error) {
      // None yet is no tasks; anything else leaves them on disk for the next start.
      if ((error as { code?: unknown }).code !== "ENOENT") {
        logger.warning(`Tasks weren't read from ${this.#root}: ${errorText(error)}`);
      }
      return;
    }
    for (const name of names.filter(isTaskId)) {
      const dir = join(this.#root, name);
      try {
        const snapshot = await readSnapshot(dir);
        if (snapshot?.chat === undefined) continue;
        if (snapshot.id !== name) throw new Error(`its task.json is task ${snapshot.id}'s`);
        const task = this.#track(dir, snapshot);
        const { status } = snapshot;
        // Unless another holder still runs it.
        if ((status === "running" || status === "waiting") && !(await this.#crashed(task))) {
          continue;
        }
        await this.#reopenCommands(task);
      } catch (error) {
        logger.warning(`Skipping task ${name}: ${errorText(error)}`);
      }
    }
  }

  #track(dir: string, snapshot: TaskSnapshot): Task {
    const task: Task = {
      snapshot,
      dir,
      file: new SnapshotFile(dir, snapshot),
      queue: Promise.resolve(),
      run: null,
      meter: null,
      jobs: null,
      mcp: null,
      readers: new Set(),
    };
    this.#tasks.set(snapshot.id, task);
    return task;
  }

  /**
   * A task's commands as the server starts, when it ran any: none still runs for this server, so a
   * crash's are ended `lost`, which its next run hears of, and its card stops listing them.
   */
  async #reopenCommands(task: Task): Promise<void> {
    if (await pathExists(join(task.dir, "bash"))) {
      try {
        task.jobs = await this.#openCommands(task);
      } catch (error) {
        logger.warning(`Task ${task.snapshot.id}'s commands weren't read: ${errorText(error)}`);
      }
    }
    if (task.snapshot.background !== undefined) {
      await this.#change(task, { background: undefined }, true);
    }
  }

  /**
   * The task's registry of commands, which keeps task.json's list of those in the background. Its
   * commands find the `eidolon` command first on their PATH, and the persona whose chat it is in
   * EIDOLON_TASK_PERSONA.
   */
  #openCommands(task: Task): Promise<BashJobs> {
    const persona = task.snapshot.chat?.persona;
    return BashJobs.open(task.dir, {
      bin: binDir(this.#dataHome),
      ...(persona === undefined ? {} : { variables: { EIDOLON_TASK_PERSONA: persona } }),
      ...this.#bash,
      onChange: (background) => {
        void this.#change(task, { background: background.length === 0 ? undefined : background });
      },
    });
  }

  /**
   * A task task.json calls running or waiting, at load: a crash left it so. False when another
   * process runs it.
   */
  async #crashed(task: Task): Promise<boolean> {
    let release: () => void;
    try {
      release = acquireLock(taskLockKey(task.snapshot.id), LOCK_HOLDER);
    } catch (error) {
      if (error instanceof LockedError) return false;
      throw error;
    }
    try {
      const last = (await openTaskStore(task.dir).entries()).at(-1);
      let changes: Changes = { status: "interrupted", pending: undefined };
      // The crash came between the run's last entry and task.json. After an end, a line still
      // waiting had the task going on, and the crash came before that run stored anything.
      if (last?.type === "end") {
        if (!task.snapshot.inbox?.length) changes = endedChanges(last.outcome, last.at);
      } else if (last?.type === "pause") changes = { ...changes, held: true };
      await this.#change(task, changes, true);
    } finally {
      release();
    }
    return true;
  }

  #oldestFirst(): Task[] {
    return [...this.#tasks.values()].sort(
      (a, b) =>
        a.snapshot.createdAt - b.snapshot.createdAt || a.snapshot.id.localeCompare(b.snapshot.id),
    );
  }

  #find(id: string): Task {
    const task = this.#tasks.get(id);
    if (task === undefined) throw new TaskRefused(404, "unknown-task", "No task has that id");
    return task;
  }

  #exclusive<T>(task: Task, work: () => Promise<T>): Promise<T> {
    const result = task.queue.then(work, work);
    task.queue = result.catch(() => {});
    return result;
  }

  /** Changes the snapshot and writes it: `now`, or within a second while a run streams. */
  #change(task: Task, changes: Changes, now = false): Promise<void> {
    task.snapshot = withChanges(task.snapshot, changes);
    this.#changed?.(task.snapshot);
    return task.file.save(task.snapshot, !now);
  }

  #requireMode(): void {
    if (!this.#settings().enabled) {
      throw new TaskRefused(409, "assistant-off", "Assistant Mode is off");
    }
    const problem = this.#problem();
    if (problem !== null) throw new TaskRefused(409, "assistant-not-ready", problem);
  }

  /** What a task in `folder` may write: there, assistant.folders as they stand now, and `grants`. */
  #policy(folder: string, grants: readonly string[]): FolderPolicy {
    // The one load-env.ts reads: from a worktree, its main checkout's.
    this.#dotenv ??= findDotenv(import.meta.dirname);
    return new FolderPolicy({
      folder,
      grants: [...this.#settings().folders, ...this.#temp, ...grants],
      home: this.#home,
      dataHome: this.#dataHome,
      dotenv: this.#dotenv,
    });
  }

  /**
   * What task `id`'s run needs, made before anything about the task changes: its mind on `model`,
   * billed through `meter`, and its lock.
   */
  #equip(id: string, model: TaskModel, meter: UsageMeter): Equipped {
    let mind: Mind;
    try {
      mind = this.#createMind("assistant", { ...model, tap: meter.tap });
    } catch (error) {
      if (error instanceof ProviderConfigError) {
        throw new TaskRefused(409, "assistant-not-ready", error.message);
      }
      throw error;
    }
    return { mind, meter, release: this.#lock(id) };
  }

  #lock(id: string): () => void {
    try {
      return acquireLock(taskLockKey(id), LOCK_HOLDER);
    } catch (error) {
      if (error instanceof LockedError) throw new TaskRefused(409, "task-locked", error.message);
      throw error;
    }
  }

  /** The meter a run on `model` bills through: the task's own while its model stays. */
  #meter(task: Task, model: TaskModel): UsageMeter {
    const { account, model: current } = task.snapshot.model;
    if (task.meter !== null && model.account === account && model.model === current) {
      return task.meter;
    }
    return new UsageMeter({ ...model, spentUsd: task.snapshot.spentUsd });
  }

  /** The account and model a task of kind `profile` runs on, as Settings has them now. */
  #modelFor(profile: TaskProfile | undefined): TaskModel {
    try {
      const { selection, fallback } = selectTask(profile);
      if (fallback !== null) {
        logger.warning(`A ${profile} task runs on the assistant's model: ${fallback}`);
      }
      return { account: selection.account.id, model: selection.model };
    } catch (error) {
      if (error instanceof ProviderConfigError) {
        throw new TaskRefused(409, "assistant-not-ready", error.message);
      }
      throw error;
    }
  }

  async #start(
    input: TaskInput,
    origin: TaskChat,
    asked: string | undefined,
  ): Promise<TaskSnapshot> {
    this.#requireMode();
    const goal = pyStrip(input.goal);
    if (goal === "") throw new TaskRefused(400, "bad-request", "A task needs a goal");
    const brief: TaskBrief = { goal, folder: await this.#folder(input.folder) };
    const skills = await this.#named(input.skills ?? []);
    const { profile } = input;
    const model = this.#modelFor(profile);
    const id = newTaskId();
    const dir = join(this.#root, id);
    const snapshot: TaskSnapshot = {
      v: 1,
      id,
      createdAt: this.#now(),
      status: "running",
      chat: origin,
      brief,
      model,
      grants: [],
      spendPauseUsd: this.#settings().spendPauseUsd,
      spentUsd: 0,
      files: { read: [], written: [] },
      ...(profile === undefined ? {} : { profile }),
      ...(skills.length === 0 ? {} : { skills }),
      ...(asked === undefined ? {} : { asked: [asked] }),
    };
    const equipped = this.#equip(id, model, new UsageMeter(model));
    try {
      await openTaskStore(dir).append({ type: "brief", brief });
      await writeSnapshot(dir, snapshot);
    } catch (error) {
      equipped.release();
      throw error;
    }
    const task = this.#track(dir, snapshot);
    this.#changed?.(snapshot);
    this.#launch(task, equipped);
    return task.snapshot;
  }

  /** The folder a task works in: home when she named none, else one that is there or can be made. */
  async #folder(given: string | undefined): Promise<string> {
    const named = pyStrip(given ?? "");
    if (named === "") return this.#home;
    const folder = folderOf(named);
    try {
      const place = await this.#policy(folder, []).resolve(folder, "read");
      const found = await stat(place).catch((error: unknown) => {
        if ((error as { code?: unknown }).code === "ENOENT") return null;
        throw error;
      });
      if (found !== null && !found.isDirectory()) throw new Error("it is a file");
    } catch (error) {
      const message =
        error instanceof PathRefused
          ? error.message
          : `${folder} can't be a task's folder: ${errorText(error)}`;
      throw new TaskRefused(400, "invalid-path", message);
    }
    return folder;
  }

  /**
   * The owner's and the built-in skills `names` gives, as a task keeps them. Refused, so she can
   * tell the owner, when one is switched off or there is none by that name.
   */
  async #named(names: readonly string[]): Promise<readonly string[]> {
    if (names.length === 0) return [];
    const scan = await scanSkills(this.#skills.folders());
    const { requested, missing, off } = catalogOf(scan, names);
    if (missing.length === 0) return requested.map((skill) => skill.name);
    const unknown = missing.filter((name) => !off.includes(name));
    if (unknown.length === 0) {
      const one = off.length === 1;
      throw new TaskRefused(
        400,
        "unknown-skill",
        `The skill${one ? "" : "s"} ${off.join(", ")} ${one ? "is" : "are"} switched off in Settings, so no task can use ${one ? "it" : "them"}.`,
      );
    }
    const offered = skillNames(scan);
    throw new TaskRefused(
      400,
      "unknown-skill",
      `There is no skill named ${unknown.join(" or ")}. ` +
        (offered.length === 0 ? "There are no skills." : `The skills are ${offered.join(", ")}.`),
    );
  }

  /**
   * Runs a task no run of this server holds again, with `changes` made to it, on the model Settings
   * has for it now.
   */
  async #resume(task: Task, changes: Changes = {}): Promise<TaskSnapshot> {
    this.#requireMode();
    const { id, profile, held, spentUsd } = task.snapshot;
    const model = this.#modelFor(profile);
    const equipped = this.#equip(id, model, this.#meter(task, model));
    await this.#change(
      task,
      {
        ...changes,
        // An earlier version may have left it at a spend question: going on is the answer.
        ...(held === true ? { held: undefined, spendOkUsd: spentUsd } : {}),
        model,
        status: "running",
        pending: undefined,
      },
      true,
    );
    this.#launch(task, equipped);
    return task.snapshot;
  }

  /** Ends a task no run of this server holds as cancelled. */
  async #end(task: Task): Promise<void> {
    const release = this.#lock(task.snapshot.id);
    try {
      const outcome: TaskOutcome = { status: "cancelled" };
      // Stop works on a damaged transcript too: task.json is what says the task is over.
      await openTaskStore(task.dir)
        .append({ type: "end", outcome })
        .catch((error: unknown) => {
          logger.warning(`Task ${task.snapshot.id}'s end wasn't stored: ${errorText(error)}`);
        });
      await this.#change(task, endedChanges(outcome, this.#now()), true);
    } finally {
      release();
    }
    void this.#reportEnd(task);
  }

  async #cancelWhere(which: (snapshot: TaskSnapshot) => boolean): Promise<void> {
    const live = [...this.#tasks.values()].filter(
      ({ snapshot }) => isLive(snapshot.status) && which(snapshot),
    );
    await Promise.all(
      live.map(async ({ snapshot }) => {
        try {
          await this.cancel(snapshot.id);
        } catch (error) {
          logger.warning(`Task ${snapshot.id} wasn't stopped: ${errorText(error)}`);
        }
      }),
    );
  }

  #launch(task: Task, equipped: Equipped): void {
    const run: Run = {
      ...equipped,
      cancel: new AbortController(),
      leave: new AbortController(),
      settled: Promise.resolve(),
      asking: null,
      given: [],
      calls: [],
    };
    task.meter = run.meter;
    task.run = run;
    if (this.#stopping.signal.aborted) run.leave.abort();
    // It outlives her turn, where every setting stays as it was when the turn began.
    run.settled = outsidePersona(() => this.#follow(task, run));
  }

  async #follow(task: Task, run: Run): Promise<void> {
    let outcome: TaskOutcome | null = null;
    try {
      const request = await this.#request(task, run);
      if (!run.leave.signal.aborted) {
        outcome = await runTask(request, (event) => this.#onEvent(task, run, event));
        // A line that came as the run stored its end: the task goes on with it.
        if (outcome !== null && !run.cancel.signal.aborted && task.snapshot.inbox?.length) {
          this.#launch(task, run);
          return;
        }
      }
    } catch (error) {
      if (!run.leave.signal.aborted) {
        outcome = { status: "failed", error: errorText(error) };
        await openTaskStore(task.dir)
          .append({ type: "end", outcome })
          .catch(() => {});
      }
    }
    await this.#settle(task, run, outcome);
  }

  async #request(task: Task, run: Run): Promise<TaskRequest> {
    const { id, brief, grants, spendPauseUsd, spendOkUsd, asked } = task.snapshot;
    const { contextTokens, bash } = this.#settings();
    const store = openTaskStore(task.dir);
    this.#caughtUp(task, run, await store.entries());
    // Only one that isn't there: no task may write home, which one may work in.
    if (!(await pathExists(brief.folder))) await mkdir(brief.folder, { recursive: true });
    const policy = this.#policy(brief.folder, grants);
    const left = run.leave.signal;
    const search = this.#searcher(run.meter.charge);
    const commands = this.offersCommands();
    if (commands) task.jobs ??= await this.#openCommands(task);
    // Read at each run, so a resumed task finds a skill added since, and none switched off since.
    const catalog = await loadSkills({
      ...this.#skills.folders(),
      folder: brief.folder,
      requested: task.snapshot.skills,
    });
    const named = await taskSkills(catalog, policy, contextTokens);
    logSkills(id, catalog, named);
    const mcp = await this.#mcpOf(task, run, policy);
    const tools = createTaskTools(policy, {
      web: true,
      ...(search === undefined ? {} : { search }),
      ...(commands && task.jobs !== null ? { bash: task.jobs, shells: this.#shells } : {}),
      mcp: mcp?.tools ?? [],
      // With no shell too: a script runs on the app's own Node.
      codemode: bash,
    });
    const system = buildTaskPrompt({
      brief,
      ...(asked?.[0] === undefined ? {} : { asked: asked[0] }),
      tools,
      contextFiles: await loadContextFiles(brief.folder, this.#home, policy),
      skills: catalog.skills,
      requested: named.requested,
      date: taskDate(new Date(this.#now())),
    });
    return {
      id,
      mind: run.mind,
      system,
      tools,
      store,
      // A line stays in task.json until the transcript holds it (#onEvent).
      inbox: {
        hasSteering: () => (task.snapshot.inbox?.length ?? 0) > 0,
        takeSteering: () => task.snapshot.inbox ?? [],
      },
      meter: run.meter,
      gate: (call, { nested, signal }) => this.#gate(task, run, policy, call, nested, signal),
      // It hears of a script's own calls too, which no entry stores.
      afterToolCall: async ({ name }, { isError, content }) => {
        const text = givenBy(name, isError === true, content);
        if (text !== null) run.given.push(text);
        return undefined;
      },
      onSpend: (spentUsd) => this.#spent(task, run, spentUsd),
      limits: {
        contextTokens,
        spendPauseUsd,
        ...(spendOkUsd === undefined ? {} : { spendOkUsd }),
      },
      compaction: { system: COMPACTION_SYSTEM, instructions: COMPACTION_INSTRUCTIONS },
      // A run that was left takes no ends: they wait in runs.json for the run that resumes it.
      ...(task.jobs === null ? {} : { background: task.jobs.forRun(left) }),
      signal: run.cancel.signal,
      leave: left,
    };
  }

  /** What the stored `entries` say that task.json lags behind, and what a resume goes on from. */
  #caughtUp(task: Task, run: Run, entries: readonly TaskEntry[]): void {
    let external = task.snapshot.external === true;
    for (const entry of entries) {
      if (entry.type === "assistant") run.calls = entry.calls;
      if (entry.type === "brief") run.given.push(...Object.values(entry.brief));
      if (entry.type === "steer") run.given.push(entry.text);
      if (entry.type !== "tool-result") continue;
      external ||= readsOutside(entry.name, entry.isError, entry.details);
      const text = givenBy(entry.name, entry.isError, entry.content);
      if (text !== null) run.given.push(text);
    }
    const files = filesHeld(task.snapshot.files, entries);
    const changes: Changes = {
      ...(files === task.snapshot.files ? {} : { files }),
      ...(external && task.snapshot.external !== true ? { external } : {}),
    };
    if (Object.keys(changes).length > 0) void this.#change(task, changes);
  }

  /**
   * The task's MCP servers, started by each run; null when the run was stopped or left as
   * they started, or they couldn't be, and it goes on without them.
   */
  async #mcpOf(task: Task, run: Run, policy: FolderPolicy): Promise<McpSession | null> {
    if (task.mcp !== null) return task.mcp;
    const { id } = task.snapshot;
    // A server stuck starting, or an npx download, must not hold up a Stop or the server's stop.
    const signal = AbortSignal.any([run.cancel.signal, run.leave.signal]);
    let failed: readonly McpFailure[];
    try {
      task.mcp = await McpSession.open({
        config: await readMcpConfig(this.#dataHome),
        secrets: await readMcpSecrets(this.#dataHome),
        cwd: join(this.#dataHome, MCP_FOLDER),
        guard: policy,
        version: manifest.version,
        signal,
      });
      failed = task.mcp.failed;
    } catch (error) {
      // The run then ends as the Stop or the server's stop says.
      if (signal.aborted) return null;
      failed = [{ error: errorText(error) }];
    }
    for (const { server, error } of failed) {
      logger.warning(`Task ${id} works without ${server ?? "its MCP servers"}: ${error}`);
    }
    await this.#change(task, { mcp: mcpNotes(failed, task.mcp?.left ?? []) });
    return task.mcp;
  }

  /** Closes the task's MCP servers, process groups and all; resolves once they are gone. */
  #closeMcp(task: Task): Promise<void> {
    const session = task.mcp;
    task.mcp = null;
    return session?.close() ?? Promise.resolve();
  }

  /**
   * The gate before each call. One that only looks, or that the owner always allows, runs. For any
   * other the task's level decides: Full Access lets it through, Approve for Me lets through what
   * its review allows, and what is left waits for the owner here. What they refused is refused
   * again, whatever the level, until they write to the task.
   */
  async #gate(
    task: Task,
    run: Run,
    policy: FolderPolicy,
    call: MindToolCall,
    nested: boolean,
    signal: AbortSignal,
  ): Promise<TaskGateDecision> {
    const weigh = () =>
      consider(call, {
        snapshot: task.snapshot,
        policy,
        mcp: task.mcp,
        dataHome: this.#dataHome,
        commands: this.#settings().bash,
        given: [...run.given, ...(task.snapshot.asked ?? [])],
      });
    const found = await weigh();
    if (found === null || "block" in found) return found;
    if (found.known !== true) {
      const block = await this.#decide(task, run, policy, call, found, nested, signal);
      if (block !== null) return { block };
      // Commands, or its MCP server, may have been turned off while it waited.
      const now = await weigh();
      if (now !== null && "block" in now) return now;
    }
    // Before it runs, so no stop can leave what it reads unmarked.
    if (found.outside && task.snapshot.external !== true) {
      await this.#change(task, { external: true }, true);
    }
    return null;
  }

  /** The level's word on the action `found`: null once it may run, else what the worker is told. */
  async #decide(
    task: Task,
    run: Run,
    policy: FolderPolicy,
    call: MindToolCall,
    { action, shown, makes, opens }: Considered,
    nested: boolean,
    signal: AbortSignal,
  ): Promise<string | null> {
    const key = actionKey(action);
    for (;;) {
      if (task.snapshot.refused?.some((each) => each.key === key)) return REFUSED;
      const level = await this.#levelOf(task.snapshot);
      const verdict: ReviewVerdict | null =
        level === "auto" ? await this.#review(task, run, action, signal) : null;
      // It changed while the review ran.
      if (level !== (await this.#levelOf(task.snapshot))) continue;
      // Its run was stopped meanwhile: nothing here may change the task again.
      signal.throwIfAborted();
      if (level === "full" || verdict?.allow) {
        if (makes !== undefined) {
          policy.grant(makes);
          await this.#change(task, { grants: adding(task.snapshot.grants, [makes]) });
        }
        return null;
      }
      if (nested) return NESTED;
      if (task.snapshot.inbox?.length) return MESSAGE_FIRST;
      const settled = await this.#ask(
        task,
        run,
        {
          kind: "approval",
          id: newId(),
          at: this.#now(),
          call: call.id,
          action: shown,
          ...(verdict === null ? {} : { review: verdict.reason }),
        },
        {
          level,
          changes: (answer) =>
            this.#answered(task.snapshot, answer, { key, line: actionLine(action) }, opens),
        },
      );
      if (settled === "again") continue;
      if (settled === "message") return MESSAGE_FIRST;
      if (settled === "deny") return REFUSED;
      if (opens !== undefined && "grant" in opens) policy.grant(opens.grant);
      return null;
    }
  }

  /** What the owner's `answer` about an action changes of its task. */
  #answered(
    { grants, sites = [], refused = [] }: TaskSnapshot,
    answer: Answer,
    refusal: TaskRefusal,
    opens: Considered["opens"],
  ): Changes {
    if (answer === "deny") return { refused: [...refused, refusal] };
    const changes: Changes = answer === "allow-all" ? { full: true } : {};
    if (opens === undefined) return changes;
    return "grant" in opens
      ? { ...changes, grants: adding(grants, [opens.grant]) }
      : { ...changes, sites: adding(sites, [opens.site]) };
  }

  /**
   * The spend reached another multiple of the task's pause: the owner says whether it goes on, and
   * false comes back once they don't want to be asked again.
   */
  async #spent(task: Task, run: Run, spentUsd: number): Promise<boolean> {
    await this.#ask(
      task,
      run,
      { kind: "spend", id: newId(), at: this.#now(), spentUsd },
      {
        changes: (answer) =>
          answer === "allow-all" ? { spendPauseUsd: 0 } : { spendOkUsd: spentUsd },
      },
    );
    return task.snapshot.spendPauseUsd !== 0;
  }

  /** Waits for the owner's answer to `pending`; a Stop or the server's stop leaves it. */
  async #ask(
    task: Task,
    run: Run,
    pending: TaskPending,
    asking: Omit<Asking, "settle">,
  ): Promise<Settled> {
    const { promise, resolve: settle } = Promise.withResolvers<Settled>();
    run.asking = { ...asking, settle };
    // What a review of it cost isn't in the snapshot yet.
    const spentUsd = run.meter.spentUsd();
    await this.#change(task, { status: "waiting", pending, spentUsd }, true);
    for (const wake of task.readers) wake();
    // Unless it was answered, or the run stopped, before task.json was written.
    if (task.snapshot.pending === pending) this.#tell(task, this.#waiting, "question");
    return promise;
  }

  /** Settles the question `run` waits on, once task.json has what it `changes`. */
  async #settleAsking(task: Task, run: Run, as: Settled, changes: Changes): Promise<void> {
    const { asking } = run;
    run.asking = null;
    await this.#change(task, { ...changes, status: "running", pending: undefined }, true);
    asking?.settle(as);
  }

  /** The level a task acts under now; `ask` when its chat's can't be read. */
  async #levelOf({ id, chat, full }: TaskSnapshot): Promise<PermissionLevel> {
    if (full === true) return "full";
    if (chat === undefined) return "ask";
    try {
      return await this.#permissions(chat);
    } catch (error) {
      logger.warning(
        `Chat ${chat.id}'s permission level wasn't read, so task ${id} asks: ${errorText(error)}`,
      );
      return "ask";
    }
  }

  /**
   * Approve for Me's word on `action`, on the task's own model and billed to it: an allow, or why
   * the owner is asked. A review that can't be had asks, as `failed`.
   */
  async #review(
    task: Task,
    run: Run,
    action: ReviewedAction,
    signal: AbortSignal,
  ): Promise<ReviewVerdict> {
    const { id, brief, model, asked = [], refused = [], files, external } = task.snapshot;
    const kind = actionKind(action);
    const reason = unreviewed(action);
    if (reason !== null) {
      logger.info(`Task ${id}: Approve for Me asks about (${reason}) the ${kind}, unreviewed`);
      return { allow: false, reason };
    }
    const prompt = reviewPrompt({
      brief,
      asked,
      refused: refused.map((each) => each.line),
      made: files.written,
      external: external === true,
      action,
    });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.#reviewTimeoutMs)]);
    const { meter } = run;
    let verdict: ReviewVerdict = { allow: false, reason: "failed" };
    for (let tries = 0; ; tries++) {
      try {
        let reported = false;
        // `charge`, never `tap`: a review is no worker request, and its size isn't the context's.
        const charge = (record: UsageRecord) => {
          reported = true;
          meter.charge(record);
        };
        const mind = this.#createMind("assistant", { ...model, tap: charge });
        verdict = parseReview(
          await completeText(mind, { system: REVIEW_SYSTEM, prompt, signal: deadline }),
        );
        // A server may ignore the request for usage, as the worker's requests hear of.
        if (!reported) meter.unreported();
        if (verdict.allow || verdict.reason !== "failed") break;
      } catch (error) {
        if (!deadline.aborted && !isTransient(error)) tries = REVIEW_RETRY_MS.length;
        logger.warning(
          `Task ${id}: Approve for Me couldn't review the ${kind}: ${errorText(error)}`,
        );
      }
      const wait = REVIEW_RETRY_MS[tries];
      if (wait === undefined || deadline.aborted) break;
      await abortableSleep(wait, deadline).catch(() => {});
    }
    logger.info(
      `Task ${id}: Approve for Me ${verdict.allow ? "allowed" : `asks about (${verdict.reason})`} the ${kind}`,
    );
    return verdict;
  }

  #onEvent(task: Task, run: Run, event: TaskEvent): void {
    const ended = event.type === "request" && event.state === "end";
    if (!ended && event.type !== "entry") return;
    const changes: Changes = { spentUsd: run.meter.spentUsd() };
    const unpriced = run.meter.unpriced();
    if (unpriced !== null) changes.unpriced = unpriced;
    if (event.type !== "entry") {
      void this.#change(task, changes);
      return;
    }
    const { entry } = event;
    if (entry.type === "assistant") run.calls = entry.calls;
    if (entry.type === "steer") {
      run.given.push(entry.text);
      const rest = task.snapshot.inbox?.slice(1) ?? [];
      changes.inbox = rest.length === 0 ? undefined : rest;
    }
    if (entry.type === "tool-start") {
      const made = run.calls.find((each) => each.id === entry.callId);
      changes.step = { tool: entry.name, head: made === undefined ? "" : stepHead(made.arguments) };
    }
    if (entry.type === "tool-result") {
      changes.files = filesHeld(task.snapshot.files, [entry]);
      if (entry.name === "todo" && !entry.isError && entry.details !== undefined) {
        changes.todo = (entry.details as TodoDetails).items;
      }
      if (readsOutside(entry.name, entry.isError, entry.details)) changes.external = true;
    }
    const furthered =
      changes.todo !== undefined && doneOf(changes.todo) > doneOf(task.snapshot.todo);
    // A line leaves task.json as the transcript takes it: a restart would give it twice.
    void this.#change(task, changes, entry.type === "steer");
    for (const wake of task.readers) wake();
    if (furthered) this.#tell(task, this.#progress, "progress");
  }

  /** What a run that stopped makes of its task: `outcome`, or interrupted when it was left. */
  async #settle(task: Task, run: Run, outcome: TaskOutcome | null): Promise<void> {
    if (outcome !== null) {
      // Not awaited: the ends are recorded after the task's own.
      void task.jobs?.killAll("stopped");
      void this.#closeMcp(task);
    }
    // Released first: a line the new status lets in may start the next run at once. Nothing may
    // await from here to the write: what that line changed would be undone by it.
    run.release();
    task.run = null;
    const written = this.#change(
      task,
      outcome === null
        ? { status: "interrupted", pending: undefined }
        : endedChanges(outcome, this.#now()),
      true,
    );
    // A line may have it running again before this is on disk.
    const ended = task.snapshot;
    for (const wake of task.readers) wake();
    await written;
    if (outcome !== null) void this.#reportEnd(task, ended);
  }

  #tell(task: Task, hook: ((snapshot: TaskSnapshot) => void) | undefined, what: string): void {
    try {
      hook?.(task.snapshot);
    } catch (error) {
      logger.exception(`Task ${task.snapshot.id}'s ${what} wasn't told to its chat`, error);
    }
  }

  async #reportEnd(task: Task, snapshot = task.snapshot): Promise<void> {
    try {
      await this.#report(snapshot);
    } catch (error) {
      logger.exception(
        `Task ${snapshot.id}'s end didn't reach its chat; the next start reports it again`,
        error,
      );
      return;
    }
    // Unless a line has it running again, whose own end is still to come.
    if (!this.#stopping.signal.aborted && task.snapshot.endedAt === snapshot.endedAt) {
      await this.#change(task, { reported: true }, true);
    }
  }

  #stream(task: Task, after: number): ReadableStream<Uint8Array> {
    // A browser keeps six connections to the server: streams open for as long as the owner takes to
    // answer would leave none to answer with.
    const running = () => task.run !== null && task.snapshot.status !== "waiting";
    const follow = followLines(transcriptPath(task.dir), after, running, {
      onClose: () => {
        task.readers.delete(follow.wake);
        this.#streams.delete(follow.close);
      },
    });
    task.readers.add(follow.wake);
    this.#streams.add(follow.close);
    return follow.stream;
  }
}
