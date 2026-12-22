// The local app's chats: one JSONL store in the data home, and per chat one reply at a time: a
// greeting, the answer to a viewer's line, typed or spoken, which may chain persona to persona, her
// word on a task she started, or her follow-up when it comes due. A reply runs to its end whether
// or not anyone still reads it; only stop, delete, a call, shutdown and a newer viewer line stop
// one. In a group, an answer may first wait for the viewer to stop typing. A call takes the chat
// over while it is on: it opens on her view, and stores its lines and her task starts; her tasks'
// ends and questions reach her on it, and in a verbose chat their plans' progress.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isLive } from "@eidolon/assistant";
import {
  type Attachment,
  attachmentMime,
  CHAT_FORMAT,
  type ChatEvent,
  type ChatEventDraft,
  type ChatHeader,
  ChatStoreError,
  displayOf,
  MAX_PARTICIPANTS,
  type MessageSource,
  type ParticipantId,
  type PermissionLevel,
  permissionsOf,
  stampEvents,
  summarize,
  type ViewMessage,
  waitWhileTypingOf,
} from "@eidolon/chat";
import { JsonlChatStore } from "@eidolon/chat/jsonl";
import {
  AsyncQueue,
  assistantSettings,
  chatDisplay,
  dataHome,
  errorText,
  logger,
  newId,
  personaIds,
  personaTimeZone,
  withPersona,
} from "@eidolon/config";
import type { DirectorReply } from "@eidolon/context";
import {
  type ChatOutput,
  type ChatRequest,
  callLine,
  callPhotos,
  callSeed,
  defaultEngineDeps,
  type EngineDeps,
  hearVoiceMessage,
  type LateTools,
  type OwedLine,
  replyModeFor,
  runChat,
  runTurn,
  type TurnExtras,
  type TurnOutput,
  type TurnRequest,
} from "@eidolon/engine";
import { realtimeIn, trySelect } from "@eidolon/providers";
import { realtimeTakesImages } from "@eidolon/providers/realtime";
import type { AudioClip } from "@eidolon/providers/speech-batch";
import {
  type CallBinding,
  type CallEnd,
  type GroupCallBinding,
  type OutsideResult,
  SharedScreen,
  type TranscriptLine,
} from "@eidolon/runtime";
import type {
  ChatCallInfo,
  ChatContents,
  ChatUpdateRequest,
  LocalChatSummary,
  StartTaskFinal,
  TaskChat,
  TaskSnapshot,
} from "../api.ts";
import { localViewer } from "../identity.ts";
import type { ModServers } from "../mods/servers.ts";
import { modsProvider, modTools } from "../mods/turns.ts";
import { saidBeforeMessage, saidBeforeStart } from "../tasks/asked.ts";
import { herStart, staleTaskContext, untoldEnds, withoutTaskContext } from "../tasks/calls.ts";
import {
  answerTaskTool,
  askedBefore,
  checkOf,
  checkTaskTool,
  type MessageTask,
  messageTaskTool,
  stopTaskTool,
  tasksIn,
} from "../tasks/her-tools.ts";
import type { TaskManager } from "../tasks/manager.ts";
import { gapPassed, milestoneOf } from "../tasks/milestones.ts";
import { herTasks, tasksStatusProvider } from "../tasks/status.ts";
import {
  assistantPromptHint,
  CHECK_TASK,
  MESSAGE_TASK,
  START_TASK,
  type StartTask,
  startedOf,
  startTaskTool,
  taskEndedNudge,
  taskFinal,
  taskProgressNudge,
  taskWaitingNudge,
} from "../tasks/tool.ts";
import { callsDisabled, disabledCallPersonas, missingCallKeys } from "./call-keys.ts";
import { followUpNudge, followUpsProvider, followUpTools } from "./follow-up-tools.ts";
import { type FollowUp, FollowUps, type FollowUpTimer } from "./follow-ups.ts";
import { type GroupCallRefusal, groupCallRefusal } from "./group.ts";
import { HearingFailed, hearingRefusal } from "./hearing.ts";
import { LiveTurn } from "./live.ts";
import { ChatReadStore } from "./unread.ts";

type MessageDraft = Extract<ChatEventDraft, { readonly type: "message" }>;

/** A send, a voice message, a delete or a second call, refused while the chat is in a call. */
export class ChatInCall extends Error {
  override name = "ChatInCall";

  constructor() {
    super("The chat is in a call");
  }
}

/** A call to a persona who isn't in the chat. */
export class NotInChat extends Error {
  override name = "NotInChat";

  constructor() {
    super("That persona isn't in the chat");
  }
}

/** Why a call ended, as its call-ended holds it. */
export type CallEndReason = CallEnd | "shutdown";

/**
 * A call the runner opened in a chat, and the binding of the session that runs it: the session
 * opens on her view of the chat as the call starts, and each finished line it reports, the viewer's
 * or hers, is stored as a `call` message, as is each photo she sends.
 */
export interface ChatCall extends CallBinding {
  readonly id: string;
  readonly seedMessages: readonly ViewMessage[];
  /** The offer was answered on peer connection `pcId`, which a renegotiation names. */
  connected(pcId: string): void;
  /** Stores call-ended, once; a line after it is dropped. Resolves once it is stored or failed. */
  readonly onEnded: (reason: CallEndReason) => Promise<void>;
}

/**
 * A call the runner opened with every persona in a chat, and the binding of the session that runs
 * it: the session opens on the chat as stored, and each line and decision it reports is stored, the
 * lines as `call` messages, each decision against the line it answers as the chat numbered it.
 */
export interface GroupChatCall extends GroupCallBinding {
  readonly id: string;
  connected(pcId: string): void;
  readonly onEnded: (reason: CallEndReason) => Promise<void>;
}

/** The call on in chat `id`, with the connection it was answered on, if it was yet. */
export interface CallInChat extends ChatCallInfo {
  readonly pcId: string | null;
}

/** How a turn saves files into its chat, and reads the ones the viewer sent there. */
export type TurnFiles = Pick<EngineDeps, "saveAttachment" | "readAttachment">;

/** One persona's turn, with the files of the turn's chat. */
export type ChatTurn = (request: TurnRequest, files: TurnFiles) => AsyncIterable<TurnOutput>;

/** A viewer line's answer: the director's decisions and the turns they choose, hop by hop. */
export type ChatAnswer = (request: ChatRequest, files: TurnFiles) => AsyncIterable<ChatOutput>;

/** A voice message of the viewer's, heard and saved into the chat, as the message to store. */
export type ChatHear = (
  request: Parameters<typeof hearVoiceMessage>[0],
  files: TurnFiles,
) => Promise<MessageDraft>;

export interface ChatRunnerOptions {
  /** Default: chats/ in the data home. */
  readonly root?: string;
  /** A greeting's turn. Default: the engine's. */
  readonly turn?: ChatTurn;
  /** Default: the engine's. */
  readonly answer?: ChatAnswer;
  /** Default: the engine's. */
  readonly hear?: ChatHear;
  /**
   * Assistant Mode's tasks. Each turn of hers in a chat gets the status block of her tasks there.
   * While they are ready, her answers to the viewer's lines in a chat of one, typed, spoken or on
   * a call, offer her start_task and its hint, and her tools for the tasks she has there; a deleted
   * chat's are stopped. Without them she has none of it.
   */
  readonly tasks?: Pick<
    TaskManager,
    | "ready"
    | "offersCommands"
    | "skillNames"
    | "start"
    | "message"
    | "approve"
    | "permissionsChanged"
    | "cancelChat"
    | "list"
    | "cancel"
    | "snapshotsOf"
  >;
  /**
   * The mods' server halves. Each turn of hers gets the text the running ones give her; her
   * answers to the viewer's lines in a chat, typed or spoken, get their tools too. A call gets
   * their text alone. Without them, none of it.
   */
  readonly mods?: Pick<ModServers, "context" | "tools" | "runTool">;
  /**
   * ms since the epoch, which spaces a call's milestones and times her follow-ups. Default:
   * Date.now.
   */
  readonly now?: () => number;
  /** How long a group's answer waits for the viewer to be quiet; 0 doesn't wait. Default: HOLD_MS. */
  readonly holdMs?: number;
  /** What wakes her follow-ups' scheduler. Default: setTimeout's. */
  readonly followUpTimer?: FollowUpTimer;
  /** Told of each batch of events once chat `id`'s log holds it; it must not throw. */
  readonly stored?: (id: string, events: readonly ChatEvent[]) => void;
}

type Tasks = NonNullable<ChatRunnerOptions["tasks"]>;

/** How her calls to tasks reach the manager from a turn of hers. */
interface TaskCalls {
  readonly start: StartTask;
  readonly message: MessageTask;
}

/** How long shutdown waits for aborted replies to store what they said. */
const STOP_WAIT_MS = 2000;

/**
 * How long a group's answer waits for the viewer to be quiet: no new line and no typing signal.
 * MaiBot's group chats wait 1 s (fast) or 2.5 s (natural) after each line.
 */
export const HOLD_MS = 1500;
/** The longest it waits, from its first line, so a typing signal that never stops can't hold it. */
export const MAX_HOLD_MS = 8000;

const engineTurn: ChatTurn = (request, files) => runTurn(request, defaultEngineDeps(files));

const engineAnswer: ChatAnswer = (request, files) => runChat(request, defaultEngineDeps(files));

const engineHear: ChatHear = (request, files) =>
  hearVoiceMessage(request, defaultEngineDeps(files));

/**
 * Whether persona `id` sees a screen shared on her call alone: her mind is shown it, and a realtime
 * model is when it takes images. A realtime role that can't be read leaves her on her mind.
 */
function seesScreens(id: ParticipantId): boolean {
  const realtime = withPersona(id, () => trySelect("realtime"));
  return realtime === null || realtimeTakesImages(realtime);
}

/** Keeps `promise` in `set` until it settles. */
function track(set: Set<Promise<unknown>>, promise: Promise<unknown>): void {
  set.add(promise);
  const settled = () => set.delete(promise);
  promise.then(settled, settled);
}

interface Chat {
  /** Sends, participant changes and deletes, one at a time. */
  queue: Promise<unknown>;
  /** Appends, one at a time, so each is numbered after the last. */
  appends: Promise<unknown>;
  /** null until read, and after a failed append. */
  lastSeq: number | null;
  /** Sends, voice uploads and task reports queued or running ahead of `reply`. */
  sending: number;
  reply: Reply | null;
  /** What a reply stopped by a newer line left unanswered, until the next stored line's answer. */
  owed: readonly OwedLine[];
  /** Participant changes queued or running: until they are stored, who is in the chat is open. */
  changing: number;
  /** Tools interrupted turns left running, by name, until what they bring is stored. */
  readonly late: string[];
  /** Cancels those tools: the chat is deleted, or the server stops. */
  readonly cancel: AbortController;
  /** From the moment it opens, before its call-started is stored, until its end is asked for. */
  call: ActiveCall | null;
  /**
   * Her calls to tasks the manager has yet to answer, and on a call to store: a delete stops
   * their tasks too, and a task's end waits for its call.
   */
  readonly starts: Set<Promise<unknown>>;
}

interface ActiveCall {
  readonly id: string;
  readonly persona: ParticipantId;
  /** Every persona in the chat is on it, `persona` hosting. */
  readonly group: boolean;
  /** Each event the chat stores while the call is on, through its call-ended. */
  readonly live: LiveTurn;
  pcId: string | null;
  /**
   * Set by the first end; it resolves once call-ended is stored or has failed, and her starts on
   * the call are stored.
   */
  ending: Promise<void> | null;
  /** A group call's lines, by their seq on the call, to the seq the chat stores each at. */
  readonly seqs: Map<number, Promise<number>>;
  /** It takes her tasks: a single call off realtime, in a chat of hers alone until one joins. */
  tasks: boolean;
  /** Her tasks' ends and questions, for its Floor; read until it ends. */
  readonly outside: AsyncQueue<OutsideResult>;
  /** The screen the viewer shares on it; null on a call whose model is shown no images. */
  readonly screen: SharedScreen | null;
  /** Her calls that started a task, or took one up again, which its log holds with their results. */
  readonly known: Set<string>;
  /** Her tasks' ends handed to it, or held for after it: each may be left for a turn after it. */
  readonly ends: HandOff[];
  /** Her starts on it that the chat has yet to store. */
  readonly starts: Set<Promise<unknown>>;
  /** The owner's lines it stored: a milestone handed before the latest has lapsed. */
  ownerLines: number;
  /** When it was last handed a milestone; null before its first. */
  milestoneAt: number | null;
  /** The latest milestone it was handed of each task of hers, by task id. */
  readonly milestones: Map<string, Milestone>;
}

/** A milestone a call was handed: its plan's done count, and the owner's lines stored by then. */
interface Milestone {
  readonly done: number;
  readonly ownerLines: number;
}

/**
 * A task's end a call was handed to tell, or held for after it: `asked` once a reply of hers on the
 * call recorded its nudge, `told` once a line of hers came after that.
 */
interface HandOff {
  readonly origin: TaskChat;
  state: "held" | "handed" | "asked" | "told";
}

/**
 * Her answer to the owner's line in a chat of hers alone, typed, a voice message or said on `call`.
 * `since` is when they sent it, or began to say it: a question asked later isn't what it answers.
 */
interface Answering {
  readonly persona: ParticipantId;
  readonly call: ActiveCall | null;
  readonly since: number;
}

/** What #handOnCall hands a call: the nudge her next reply answers, and the lines it goes by. */
interface HandedNudge {
  readonly drafts?: readonly ChatEventDraft[];
  readonly nudge: string;
  readonly due: () => boolean;
}

/** The turn a reply is in, from its `started` to its `ended`. */
interface Running {
  readonly turn: string;
  readonly persona: ParticipantId;
}

/** A running reply, and what it has done of the viewer lines it answers. */
class Reply {
  readonly live = new LiveTurn();
  /**
   * Oldest first: the lines it was given as owed, then its own, the newest one a held answer took
   * in; none for a greeting.
   */
  lines: readonly OwedLine[];
  /** Who each decision chose, by the line it was about. */
  readonly decided = new Map<number, readonly DirectorReply[]>();
  /** Each persona who completed a turn: it reached its end with the reply not aborted. */
  readonly done = new Set<ParticipantId>();
  /** The chat had one persona as it began, so her turn answers every line. */
  single = false;
  /** The running turn has written. */
  writing = false;
  /**
   * "yield": a newer line waits for the running turn to end, and stops the reply there. "abort": a
   * stop, a delete, a call or shutdown aborted it, so it owes nothing.
   */
  stopping: "yield" | "abort" | null = null;
  /** A call opening in the chat cut it off, before the chat holds that call. */
  byCall = false;
  /**
   * While a group's answer waits for the viewer to be quiet: when its first line was stored, and
   * when they were last heard from, a line or a typing signal, by performance.now(). Null once it
   * starts or is aborted, and on every other reply.
   */
  hold: { readonly since: number; heard: number } | null = null;

  constructor(lines: readonly OwedLine[]) {
    this.lines = lines;
  }

  /** Aborts it at once, owing nothing. */
  abort(): void {
    this.stopping = "abort";
    this.live.controller.abort();
  }

  /**
   * The lines it leaves unanswered, oldest first: each no decision was made for, and each whose
   * chosen personas didn't all complete a turn, with those who didn't.
   */
  owed(): OwedLine[] {
    if (this.single && this.done.size > 0) return [];
    return this.lines.flatMap(({ line, replies }) => {
      const chosen = replies ?? this.decided.get(line);
      if (chosen === undefined) return [{ line }];
      const left = chosen.filter(({ persona }) => !this.done.has(persona));
      return left.length > 0 ? [{ line, replies: left }] : [];
    });
  }
}

export class ChatRunner {
  readonly store: JsonlChatStore;
  /** What the personas planned to come back to in these chats, beside them in follow-ups.json. */
  readonly followUps: FollowUps;
  readonly #reads: ChatReadStore;
  readonly #turn: ChatTurn;
  readonly #answer: ChatAnswer;
  readonly #hear: ChatHear;
  readonly #tasks: ChatRunnerOptions["tasks"];
  readonly #mods: ChatRunnerOptions["mods"];
  readonly #now: () => number;
  readonly #holdMs: number;
  readonly #stored: ChatRunnerOptions["stored"];
  /** Her follow-ups being taken as fired, which shutdown waits for. */
  readonly #claiming = new Set<Promise<void>>();
  readonly #chats = new Map<string, Chat>();
  /**
   * Each chat's own permission level for her tasks, as its log last read or this runner last
   * wrote it, null for none: only this runner writes a `settings` event.
   */
  readonly #levels = new Map<string, PermissionLevel | null>();
  /** Shutdown has begun: a task's end waits for the next start. */
  #closed = false;
  /** Each call whose end was asked for, until its call-ended, after its last lines, is stored. */
  readonly #endings = new Set<Promise<void>>();

  constructor(options: ChatRunnerOptions = {}) {
    this.store = new JsonlChatStore(options.root ?? join(dataHome(), "chats"), {
      log: (message) => logger.warning(message),
    });
    this.#reads = new ChatReadStore(this.store.root, (message) => logger.warning(message));
    this.#turn = options.turn ?? engineTurn;
    this.#answer = options.answer ?? engineAnswer;
    this.#hear = options.hear ?? engineHear;
    this.#tasks = options.tasks;
    this.#mods = options.mods;
    this.#now = options.now ?? Date.now;
    this.#holdMs = options.holdMs ?? HOLD_MS;
    this.#stored = options.stored;
    this.followUps = new FollowUps({
      root: this.store.root,
      now: this.#now,
      ...(options.followUpTimer === undefined ? {} : { timer: options.followUpTimer }),
    });
  }

  /**
   * Starts firing her follow-ups as they come due, those due while the app was closed first: each
   * one's turn starts once its chat is free.
   */
  startFollowUps(): Promise<void> {
    return this.followUps.start((due) => this.#followUp(due));
  }

  async list(): Promise<LocalChatSummary[]> {
    const summaries = await this.store.list();
    return Promise.all(
      summaries.map(async (summary) => ({
        ...summary,
        unread: await this.#reads
          .count(summary, async (id, afterSeq) => {
            try {
              return (await this.store.read(id, { afterSeq })).events;
            } catch (error) {
              if (error instanceof ChatStoreError && error.code === "not-found") return [];
              throw error;
            }
          })
          .catch((error: unknown) => {
            logger.warning(`Chat ${summary.id} unread skipped: ${errorText(error)}`);
            return 0;
          }),
        active: this.#isActive(summary.id),
      })),
    );
  }

  /** Whether event `seq` of chat `id` is still past the viewer's read mark. */
  isUnread(id: string, seq: number): Promise<boolean> {
    return this.#reads.isUnread(id, seq);
  }

  /** Marks chat `id` read through `seq`, clamped to its latest stored event. */
  async markRead(id: string, seq: number): Promise<void> {
    const summary = await this.store.summary(id);
    await this.#reads.markRead(id, seq, summary.lastSeq);
  }

  #isActive(id: string): boolean {
    const chat = this.#chats.get(id);
    return (
      chat !== undefined &&
      (chat.sending > 0 ||
        chat.reply !== null ||
        chat.call !== null ||
        chat.late.length > 0 ||
        chat.starts.size > 0)
    );
  }

  async read(id: string, afterSeq?: number): Promise<ChatContents> {
    // Taken first: a tool leaves the list only once what it brought is stored.
    const lateTools = [...(this.#chats.get(id)?.late ?? [])];
    const contents = await this.store.read(id, { afterSeq });
    const participants = await this.participants(id);
    const refusal = hearingRefusal(participants);
    const active = this.callIn(id);
    const call =
      active === null
        ? null
        : {
            id: active.id,
            persona: active.persona,
            ...(active.group ? { group: true as const } : {}),
          };
    const groupCall = groupCallRefusal(participants) === null;
    const defaultDisplay = chatDisplay();
    const defaultPermissions = assistantSettings().permissions;
    return {
      ...contents,
      lateTools,
      hearingRefusal: refusal,
      missingCallKeys: missingCallKeys(participants),
      callsOff: callsDisabled(participants),
      disabledCallPersonas: disabledCallPersonas(participants),
      call,
      groupCall,
      defaultDisplay,
      defaultPermissions,
    };
  }

  /**
   * The permission level her tasks in chat `id` act under now: its own, else the app's
   * assistant.permissions. Throws when the chat can't be read.
   */
  async permissionsOf(id: string): Promise<PermissionLevel> {
    if (!this.#levels.has(id)) this.#noteLevel(id, (await this.store.read(id)).events);
    return this.#levelOf(id);
  }

  /** Chat `id`'s level, as last noted; the app's while it has none of its own, or none noted. */
  #levelOf(id: string): PermissionLevel {
    return this.#levels.get(id) ?? assistantSettings().permissions;
  }

  /**
   * Notes the level a whole log of chat `id` sets, unless one is noted already: a level written
   * since that log was read is newer than it.
   */
  #noteLevel(id: string, events: readonly ChatEvent[]): void {
    if (!this.#levels.has(id)) this.#levels.set(id, permissionsOf(events));
  }

  /** Why the personas of chat `id` can't be called together now; null when they can. */
  async groupCallRefusal(id: string, host?: ParticipantId): Promise<GroupCallRefusal | null> {
    return groupCallRefusal(await this.participants(id), host);
  }

  /**
   * A new chat of personas the caller validated. One persona's greeting starts at once, and GET
   * live streams it; a group chat doesn't greet. Neither gets a title: the page names a chat by who
   * is in it now until one is given.
   */
  async create(participants: readonly ParticipantId[]): Promise<string> {
    const header: ChatHeader = {
      format: CHAT_FORMAT,
      id: newId(),
      createdAt: Date.now(),
      participants,
    };
    await this.store.create(header);
    await this.#reads.created(header.id);
    const chat = this.#chat(header.id);
    chat.lastSeq = 0;
    const [persona] = participants;
    if (participants.length === 1 && persona !== undefined) {
      this.#speak(header.id, chat, persona, { kickoff: true });
    }
    return header.id;
  }

  /**
   * An ended task's word to the chat she started it in, once no reply runs there: the `final` of
   * her call that started it, or took it up again last, unless the chat is gone or holds one
   * already; then, unless the owner stopped the task, her turn telling of it, as a greeting is told.
   * During a call that takes her tasks, the call is handed the end for her to tell there, a cancel
   * to settle her call alone; another call holds it for after it ends. Resolves once the final is
   * stored or found not to be; after shutdown, with nothing stored, so the next start reports it.
   */
  async report(snapshot: TaskSnapshot): Promise<void> {
    const final = taskFinal(snapshot);
    const origin = snapshot.chat;
    if (final === null || origin === undefined) return;
    const chat = await this.#existing(origin.id);
    if (chat === null) return;
    return this.#trackSending(chat, () =>
      // Her turn starts in the same slot, so no viewer line's answer reads the final first.
      this.#whenIdle(origin.id, chat, async () => {
        const stored = await this.#storeFinal(chat, origin, final);
        if (stored === null) return;
        const told = final.status !== "cancelled";
        const { call } = chat;
        if (call === null) {
          if (told) await this.#tell(chat, origin);
        } else if (this.#takesTasks(call, origin.persona)) {
          const drafts = call.known.has(origin.call) ? stored.slice(-1) : stored;
          call.known.add(origin.call);
          call.outside.push({ drafts, ...(told ? { nudge: taskEndedNudge(origin.call) } : {}) });
          if (told) call.ends.push({ origin, state: "handed" });
        } else if (told) {
          call.ends.push({ origin, state: "held" });
        }
      }),
    );
  }

  /**
   * The manager's word that a task waits for the owner: on a call of hers in its chat that takes her
   * tasks, whatever the chat's display, her next reply without task tools asks them, going by a
   * check_task result the call's log is given for it, after her start when it lacks that, unless
   * the question is settled first. Nothing otherwise: the chat's waiting bar shows it.
   */
  taskWaiting(snapshot: TaskSnapshot): void {
    const asked = snapshot.pending?.id;
    this.#handOnCall(snapshot, "question", async ({ origin, tasks, call }) => {
      const task = herTasks(tasks.snapshotsOf(origin.id), origin.id, origin.persona).find(
        (each) => each.snapshot.id === snapshot.id,
      );
      if (task === undefined || task.snapshot.pending?.id !== asked) return null;
      const { persona } = origin;
      const check = { persona, turn: call.id, callId: newId() };
      return {
        drafts: [
          { type: "tool-call", ...check, name: CHECK_TASK, arguments: { task: task.n } },
          { type: "tool-result", ...check, result: await checkOf(task) },
        ],
        nudge: taskWaitingNudge(origin.call),
        due: () =>
          tasks
            .snapshotsOf(origin.id)
            .some((now) => now.id === snapshot.id && now.pending?.id === asked),
      };
    });
  }

  /**
   * The manager's word that a task's plan got further: in a verbose chat, on a call of hers there
   * that takes her tasks, her next reply without task tools tells the owner how far it is, her start
   * first when the call's log lacks it. A call is handed one at most every MILESTONE_GAP_MS, and it
   * lapses once the task stops running, a newer one of the task is handed, or the owner speaks.
   */
  taskProgress(snapshot: TaskSnapshot): void {
    const task = snapshot.id;
    this.#handOnCall(snapshot, "progress", ({ origin, tasks, call, events }) => {
      // Read at each hand-off: leaving verbose stops the next, not one already handed.
      if ((displayOf(events) ?? chatDisplay()) !== "verbose") return null;
      const current = tasks.snapshotsOf(origin.id).find((each) => each.id === task);
      const handed = call.milestones.get(task)?.done ?? 0;
      const done = current === undefined ? null : milestoneOf(current, handed);
      const at = this.#now();
      if (done === null || !gapPassed(call.milestoneAt, at)) return null;
      const milestone: Milestone = { done, ownerLines: call.ownerLines };
      call.milestones.set(task, milestone);
      call.milestoneAt = at;
      return {
        nudge: taskProgressNudge(origin.call),
        due: () =>
          call.milestones.get(task) === milestone &&
          call.ownerLines === milestone.ownerLines &&
          tasks
            .snapshotsOf(origin.id)
            .some((each) => each.id === task && each.status === "running"),
      };
    });
  }

  /**
   * Hands the call of hers in `snapshot`'s chat, when it takes her tasks, the nudge `make` makes of
   * the chat's log in the chat's slot, and the lines beside it, once her starts on the call are
   * stored: her start first when the call's log lacks it. Nothing when `make` gives null.
   */
  #handOnCall(
    snapshot: TaskSnapshot,
    what: string,
    make: (on: {
      readonly origin: TaskChat;
      readonly tasks: Tasks;
      readonly call: ActiveCall;
      readonly events: readonly ChatEvent[];
    }) => HandedNudge | null | Promise<HandedNudge | null>,
  ): void {
    const origin = snapshot.chat;
    const chat = origin === undefined ? undefined : this.#chats.get(origin.id);
    const call = chat?.call ?? null;
    const tasks = this.#tasks;
    if (origin === undefined || chat === undefined || call === null || tasks === undefined) return;
    if (!this.#takesTasks(call, origin.persona)) return;
    void this.#serial(chat, async () => {
      // A start on the call may still be being stored.
      await Promise.allSettled([...chat.starts]);
      const { events } = await this.store.read(origin.id);
      if (chat.call !== call || !this.#takesTasks(call, origin.persona)) return;
      const made = await make({ origin, tasks, call, events });
      if (made === null || chat.call !== call) return;
      const start = call.known.has(origin.call)
        ? []
        : herStart(events, origin.persona, origin.call);
      call.known.add(origin.call);
      call.outside.push({ ...made, drafts: [...start, ...(made.drafts ?? [])] });
    }).catch((error: unknown) => {
      logger.exception(
        `Chat ${origin.id}: task ${snapshot.id}'s ${what} didn't reach its call`,
        error,
      );
    });
  }

  /** The personas in chat `id` now. */
  async participants(id: string): Promise<readonly ParticipantId[]> {
    return (await this.store.summary(id)).participants;
  }

  /**
   * Adds personas the caller validated and removes some, as one `participants` event. False, with
   * nothing stored, when one added is already in the chat, one removed isn't, or it would be left
   * with none or more than MAX_PARTICIPANTS. A reply already running finishes as it began.
   */
  changeParticipants(
    id: string,
    add: readonly ParticipantId[],
    remove: readonly ParticipantId[],
  ): Promise<boolean> {
    const chat = this.#chat(id);
    chat.changing += 1;
    return this.#serial(chat, async () => {
      const now = await this.participants(id);
      const kept = now.filter((p) => !remove.includes(p));
      const size = kept.length + add.length;
      if (
        add.some((p) => now.includes(p)) ||
        kept.length + remove.length !== now.length ||
        size < 1 ||
        size > MAX_PARTICIPANTS
      ) {
        return false;
      }
      await this.#append(id, chat, [
        {
          type: "participants",
          ...(add.length > 0 ? { added: add } : {}),
          ...(remove.length > 0 ? { removed: remove } : {}),
        },
      ]);
      // The chat is no longer hers alone: her call there takes no more tasks until it ends.
      if (add.length > 0 && chat.call !== null) chat.call.tasks = false;
      if (remove.length > 0) await this.followUps.dropPersonas(id, remove);
      return true;
    }).finally(() => {
      chat.changing -= 1;
    });
  }

  /**
   * Stops the running reply, letting a persona who has written finish her turn, then stores `text`
   * as the viewer's, with the `files` they sent with it, already in the chat's files/, and starts
   * the answer, the replies the stopped reply still owed first: the director's decisions and the
   * turns they choose. It streams from the viewer's message on.
   */
  send(id: string, text: string, files: readonly Attachment[] = []): Promise<LiveTurn> {
    const chat = this.#chat(id);
    const since = Date.now();
    return this.#trackSending(chat, () =>
      this.#serial(chat, async () => {
        if (chat.call !== null) throw new ChatInCall();
        await this.#yield(chat);
        const message: MessageDraft = {
          type: "message",
          id: newId(),
          speaker: { kind: "user" },
          text,
          ...(files.length > 0 ? { attachments: [...files] } : {}),
        };
        return this.#answerLine(id, chat, message, since);
      }),
    );
  }

  /**
   * As `send`, for a voice message: once the running reply has stopped, `clip` is heard through the
   * hearing role of the chat's first persona, then stored with its transcript, which may be empty.
   * One that can't be heard rejects with HearingFailed, and nothing of it is stored; the next line
   * takes up what the stopped reply owed.
   */
  sendVoice(id: string, clip: AudioClip): Promise<LiveTurn> {
    const chat = this.#chat(id);
    const since = Date.now() - (clip.durationMs ?? 0);
    return this.#trackSending(chat, () =>
      this.#serial(chat, async () => {
        // Before the hearing, which bills.
        if (chat.call !== null) throw new ChatInCall();
        await this.#yield(chat);
        const request = { chat: await this.store.read(id), clip, signal: chat.cancel.signal };
        const message = await this.#hear(request, this.#files(id)).catch((error: unknown) => {
          throw error instanceof ChatStoreError ? error : new HearingFailed(error);
        });
        return this.#answerLine(id, chat, message, since);
      }),
    );
  }

  /** The running reply of chat `id`, else its call's events, or null while it is idle. */
  live(id: string): LiveTurn | null {
    const chat = this.#chats.get(id);
    return chat?.reply?.live ?? chat?.call?.live ?? null;
  }

  /** The call on in chat `id`, or null. */
  callIn(id: string): CallInChat | null {
    const call = this.#chats.get(id)?.call ?? null;
    return (
      call && {
        id: call.id,
        persona: call.persona,
        ...(call.group ? { group: true as const } : {}),
        pcId: call.pcId,
      }
    );
  }

  /**
   * The screen the viewer shares on chat `id`'s call, what she sees as she answers; else why there
   * is none: no call is on, or its model is shown no images. A frame shown it once that call has
   * ended reaches no other.
   */
  screenOf(id: string): SharedScreen | "no-call" | "screen-unseen" {
    const call = this.#chats.get(id)?.call ?? null;
    if (call === null) return "no-call";
    return call.screen ?? "screen-unseen";
  }

  /** The viewer stopped sharing their screen on chat `id`'s call; nothing when none is on. */
  stopScreen(id: string): void {
    this.#chats.get(id)?.call?.screen?.stop();
  }

  /**
   * Opens a call in chat `id` with `persona`: it stops the running reply, which stores what it said
   * as interrupted, stores call-started, and takes her view of the chat as the call's seed. Until
   * the call ends, the chat refuses sends, voice messages, deletes and other calls with ChatInCall,
   * and GET live streams each event it stores. NotInChat when she isn't in the chat. With Assistant
   * Mode's tasks, each reply of hers on it is handed the status block, her answers to the owner her
   * task tools as a text answer is, and a call that takes her tasks is handed the ends she never
   * told as it starts.
   */
  startCall(id: string, persona: ParticipantId): Promise<ChatCall> {
    return this.#openCall(id, persona, false, async (chat, call) => {
      const log = await this.store.read(id);
      this.#noteLevel(id, log.events);
      // The status block and her task nudges the chat stored are stale on the call.
      const seedMessages: ViewMessage[] = withoutTaskContext(
        callSeed(log, persona, localViewer().uname ?? ""),
      );
      const mods = this.#mods;
      if (this.#tasks === undefined) {
        return {
          persona,
          seedMessages,
          onTranscript: (line: TranscriptLine) => this.#callLine(id, chat, call, line),
          ...(mods === undefined
            ? {}
            : { extras: () => ({ providers: [modsProvider(mods, id, { call: true })] }) }),
        };
      }
      const { participants } = summarize(log.header, log.events);
      // A realtime session fixes its tools as it opens, and takes late results as system items.
      call.tasks =
        participants.length === 1 && participants[0] === persona && realtimeIn([persona]) === null;
      this.#handUntold(id, call, log.events);
      return {
        persona,
        seedMessages,
        onTranscript: (line: TranscriptLine) => this.#callLine(id, chat, call, line),
        onContext: (content: string) => this.#recorded(call, content),
        extras: (answers: boolean, since = 0) => {
          const handed = this.#handed(
            id,
            chat,
            answers && call.tasks ? { persona, call, since } : null,
          );
          if (mods === undefined) return handed;
          return {
            ...handed,
            providers: [modsProvider(mods, id, { call: true }), ...(handed.providers ?? [])],
          };
        },
        outside: call.outside,
      };
    });
  }

  /**
   * As `startCall`, with every persona in the chat on the call, `host` hearing the viewer: the call
   * opens on the chat as stored, its call-started marked `group`, the status blocks and task nudges
   * it holds taken out, and each line and decision it reports is stored. The caller checks first
   * that they can be called together.
   */
  startGroupCall(id: string, host: ParticipantId): Promise<GroupChatCall> {
    return this.#openCall(id, host, true, async (chat, call) => {
      // Stale by the call, whose turns refresh no block.
      const stored = await this.store.read(id);
      await this.#append(id, chat, staleTaskContext(stored.events, call.id));
      return {
        group: true as const,
        persona: host,
        chat: await this.store.read(id),
        onEvents: (events: readonly ChatEvent[]) => this.#groupEvents(id, chat, call, events),
      };
    });
  }

  /**
   * Stops the running reply, stores call-started, and binds the call with `bind`, adding what
   * every call's binding has; a call it can't bind ends at once, as an error.
   */
  async #openCall<T>(
    id: string,
    persona: ParticipantId,
    group: boolean,
    bind: (chat: Chat, call: ActiveCall) => Promise<T>,
  ): Promise<T & Pick<ChatCall, "id" | "onServerMessage" | "connected" | "onEnded">> {
    const chat = this.#chat(id);
    const refuse = async () => {
      if (chat.call !== null) throw new ChatInCall();
      if (!(await this.participants(id)).includes(persona)) throw new NotInChat();
    };
    // Before the queue too, where a send may be waiting for her to finish writing: a call it
    // doesn't refuse stops her at once, as stop does. A participant change in the queue settles
    // who is in the chat only when it runs, so behind one the call waits its turn for both.
    if (chat.changing === 0) {
      await refuse();
      if (chat.changing === 0 && chat.reply !== null) {
        chat.reply.byCall = true;
        chat.reply.abort();
      }
    }
    return this.#serial(chat, async () => {
      await refuse();
      if (chat.reply !== null) chat.reply.byCall = true;
      await this.#interrupt(chat);
      // After the awaits: a delete that came during them has aborted the chat's tools and hearing,
      // and removes the chat next.
      if (chat.cancel.signal.aborted) throw new ChatStoreError("not-found", `No chat ${id}`);
      const call: ActiveCall = {
        id: newId(),
        persona,
        group,
        live: new LiveTurn(),
        pcId: null,
        ending: null,
        seqs: new Map(),
        tasks: false,
        outside: new AsyncQueue(),
        screen: group || seesScreens(persona) ? new SharedScreen() : null,
        known: new Set(),
        ends: [],
        starts: new Set(),
        ownerLines: 0,
        milestoneAt: null,
        milestones: new Map(),
      };
      chat.call = call;
      try {
        await this.#append(id, chat, [
          { type: "call-started", call: call.id, persona, ...(group ? { group: true } : {}) },
        ]);
      } catch (error) {
        chat.call = null;
        call.live.end();
        throw error;
      }
      const onEnded = (reason: CallEndReason) => this.#endCall(id, chat, call, reason);
      try {
        return {
          ...(await bind(chat, call)),
          ...(call.screen === null ? {} : { screen: call.screen }),
          id: call.id,
          onServerMessage: (data: Readonly<Record<string, unknown>>) =>
            this.#callPhotos(id, chat, call, data),
          connected: (pcId: string) => {
            call.pcId = pcId;
          },
          onEnded,
        };
      } catch (error) {
        await onEnded("error");
        throw error;
      }
    });
  }

  /**
   * The viewer is typing in chat `id`: an answer waiting there for them to be quiet waits on.
   * Nothing else changes, an answer already under way included.
   */
  async typing(id: string): Promise<void> {
    const hold = this.#chats.get(id)?.reply?.hold ?? null;
    if (hold !== null) hold.heard = performance.now();
    // Only to answer 404 for a chat that isn't there.
    else await this.store.summary(id);
  }

  /** Aborts chat `id`'s running reply, owing nothing, resolving once what it said is stored. */
  async stop(id: string): Promise<void> {
    const chat = this.#chats.get(id);
    // Before the queue, where a send may be waiting for her to finish writing.
    chat?.reply?.abort();
    // Queued behind a send still storing the viewer's line, so the reply it starts is the one stopped.
    const stopped = chat !== undefined && (await this.#serial(chat, () => this.#interrupt(chat)));
    // Only to answer 404 for a chat that isn't there.
    if (!stopped) await this.store.summary(id);
  }

  async rename(id: string, title: string): Promise<void> {
    await this.#append(id, this.#chat(id), [{ type: "title", title }]);
  }

  /**
   * The chat's chain limit, reply mode, display, permission level or whether a group's answer waits
   * while the viewer types, as a `settings` event. A level reaches her tasks there at once, what
   * one waits to be allowed included, and her next turn's texts.
   */
  async changeSettings(
    id: string,
    change: Exclude<ChatUpdateRequest, { readonly title: string }>,
  ): Promise<void> {
    await this.#append(id, this.#chat(id), [{ type: "settings", ...change }]);
    if (!("permissions" in change)) return;
    this.#levels.set(id, change.permissions);
    this.#tasks?.permissionsChanged(id);
  }

  /**
   * Stops any reply and the voice message being heard, and the chat's tasks, then removes the
   * chat's folder and its follow-ups; ChatInCall during a call.
   */
  remove(id: string): Promise<void> {
    const chat = this.#chat(id);
    // Before the aborts: a refused delete leaves the chat's tools and hearing as they were.
    if (chat.call !== null) return Promise.reject(new ChatInCall());
    // Before the queue, which a voice message being heard holds until its time limit; the reply
    // first, as shutdown does, so the tools it leaves running are cancelled as late ones.
    chat.reply?.abort();
    chat.cancel.abort();
    return this.#serial(chat, async () => {
      await this.#interrupt(chat);
      if (this.#tasks !== undefined) {
        // A start the manager is still making would leave its task running for no chat.
        await Promise.allSettled([...chat.starts]);
        await this.#tasks.cancelChat(id);
      }
      await chat.appends;
      try {
        await this.store.remove(id);
        await this.#reads.remove(id);
        await this.followUps.dropChat(id);
      } finally {
        if (this.#chats.get(id) === chat) this.#chats.delete(id);
        this.#levels.delete(id);
      }
    });
  }

  /**
   * The stop hook: aborts every reply and the tools they left running, ends every call, and waits
   * briefly for each reply to store what it said and each call, a call just hung up too, its
   * call-ended.
   */
  async shutdown(): Promise<void> {
    this.#closed = true;
    // One due but still waiting for its chat stays planned, for the next start.
    this.followUps.stop();
    const running = [...this.#chats.values()].flatMap((chat) => (chat.reply ? [chat.reply] : []));
    for (const reply of running) reply.abort();
    for (const chat of this.#chats.values()) chat.cancel.abort();
    // The peers disconnect only after the stop hooks, too late for a call's own end to be stored.
    for (const [id, chat] of this.#chats) {
      if (chat.call) void this.#endCall(id, chat, chat.call, "shutdown");
    }
    const endings = [...this.#endings];
    if (running.length > 0 || endings.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all([...running.map((reply) => reply.live.ended), ...endings]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
      for (const reply of running) reply.live.end();
    }
    await this.#reads.flush();
    await Promise.allSettled([...this.#claiming]);
    await this.followUps.flush();
  }

  #chat(id: string): Chat {
    let chat = this.#chats.get(id);
    if (chat === undefined) {
      chat = {
        queue: Promise.resolve(),
        appends: Promise.resolve(),
        lastSeq: null,
        sending: 0,
        reply: null,
        owed: [],
        changing: 0,
        late: [],
        cancel: new AbortController(),
        call: null,
        starts: new Set(),
      };
      this.#chats.set(id, chat);
    }
    return chat;
  }

  /** Saves a file into chat `id`'s files/, and reads one from there. */
  #files(id: string): Required<TurnFiles> {
    return {
      saveAttachment: (bytes, mime) => this.store.saveFile(id, bytes, mime),
      readAttachment: async (name) => ({
        bytes: await readFile(this.store.filePath(id, name)),
        mime: attachmentMime(name) as string,
      }),
    };
  }

  #trackSending<T>(chat: Chat, work: () => Promise<T>): Promise<T> {
    chat.sending += 1;
    return work().finally(() => {
      chat.sending -= 1;
    });
  }

  #serial<T>(chat: Chat, task: () => Promise<T>): Promise<T> {
    const result = chat.queue.then(task);
    chat.queue = result.catch(() => {});
    return result;
  }

  /**
   * Numbers `drafts` on from the log's last event and stores them, in the order asked for, even
   * when they are still being made. Asked for during a call, they also go out on its feed once
   * stored.
   */
  #append(
    id: string,
    chat: Chat,
    drafts: readonly ChatEventDraft[] | Promise<readonly ChatEventDraft[]>,
  ): Promise<ChatEvent[]> {
    // Taken now: the call's end clears it before the appends queued ahead of call-ended are stored.
    const feed = chat.call?.live ?? null;
    const result = chat.appends.then(async () => {
      try {
        const made = await drafts;
        if (made.length === 0) return [];
        const lastSeq = chat.lastSeq ?? (await this.store.summary(id)).lastSeq;
        const events = stampEvents(made, lastSeq, Date.now());
        await this.#reads.beforeAppend(id, lastSeq);
        await this.store.append(id, events);
        chat.lastSeq = lastSeq + events.length;
        await this.#reads.appended(id, events);
        this.#stored?.(id, events);
        feed?.push({ type: "events", events });
        return events;
      } catch (error) {
        chat.lastSeq = null;
        throw error;
      }
    });
    chat.appends = result.catch(() => {});
    return result;
  }

  /** Whether `call` still takes what its session reports; `what` came too late if not. */
  #takes(id: string, call: ActiveCall, what: string): boolean {
    if (call.ending === null) return true;
    logger.warning(`Chat ${id}: ${what} came after call ${call.id} ended; dropped`);
    return false;
  }

  /**
   * Stores a finished line of `call` as a `call` message; one after its end is dropped. A line of
   * the owner's lapses the milestones handed before it; a line of hers tells each end she was asked
   * to tell there.
   */
  #callLine(id: string, chat: Chat, call: ActiveCall, line: TranscriptLine): void {
    if (!this.#takes(id, call, `${line.role === "user" ? "the viewer's" : "her"} line`)) return;
    if (line.role === "user") call.ownerLines += 1;
    else for (const end of call.ends) if (end.state === "asked") end.state = "told";
    void this.#append(id, chat, [callLine(line, call.persona)]).catch((error: unknown) => {
      logger.exception(`Chat ${id}: a line of call ${call.id} wasn't stored`, error);
    });
  }

  /**
   * A reply of hers on `call` recorded the context block `content`. The nudge a reply answers is
   * every nudge the Floor gave it, joined by a blank line.
   */
  #recorded(call: ActiveCall, content: string): void {
    const nudges = content.split("\n\n");
    for (const end of call.ends) {
      if (end.state === "handed" && nudges.includes(taskEndedNudge(end.origin.call))) {
        end.state = "asked";
      }
    }
  }

  /**
   * Stores a group call's lines as `call` messages and its decisions, each against the seq its line
   * was stored at, in the order reported; one after the call's end is dropped.
   */
  #groupEvents(id: string, chat: Chat, call: ActiveCall, events: readonly ChatEvent[]): void {
    if (!this.#takes(id, call, "a line")) return;
    const failed = (error: unknown) => {
      logger.exception(`Chat ${id}: a line of call ${call.id} wasn't stored`, error);
    };
    for (const event of events) {
      if (event.type === "message") {
        const stored = this.#append(id, chat, [
          {
            type: "message",
            id: newId(),
            speaker: event.speaker,
            text: event.text,
            modality: "call",
            ...(event.interrupted ? { interrupted: true } : {}),
            ...(event.cutOff === undefined ? {} : { cutOff: event.cutOff }),
          },
        ]);
        stored.catch(failed);
        const seq = stored.then(([line]) => (line as ChatEvent).seq);
        // A decision awaits it, if one answers it.
        seq.catch(() => {});
        call.seqs.set(event.seq, seq);
      } else if (event.type === "decision") {
        const after = call.seqs.get(event.after);
        if (after === undefined) {
          logger.warning(`Chat ${id}: a decision of call ${call.id} answers no line of it`);
          continue;
        }
        const { seq: _, at: __, ...decision } = event;
        void this.#append(
          id,
          chat,
          after.then((line) => [{ ...decision, after: line }]),
        ).catch(failed);
      }
    }
  }

  /**
   * Stores the photos a selfie message of `call` names as her `call` message, copied from the
   * selfie store into the chat; a group call's names whose photo it is. It takes its place among the
   * call's lines as it arrives.
   */
  #callPhotos(
    id: string,
    chat: Chat,
    call: ActiveCall,
    data: Readonly<Record<string, unknown>>,
  ): void {
    if (data.type !== "selfie" || !this.#takes(id, call, "her photo")) return;
    const persona = call.group && typeof data.persona === "string" ? data.persona : call.persona;
    // Shutdown waits for it as for her lines.
    const photos = callPhotos(data, persona, this.#files(id).saveAttachment).then((draft) =>
      draft === null ? [] : [draft],
    );
    void this.#append(id, chat, photos).catch((error: unknown) => {
      logger.exception(`Chat ${id}: a photo of call ${call.id} wasn't stored`, error);
    });
  }

  /**
   * Stores `call`'s call-ended, naming the ends of her tasks she told on it, after every line asked
   * for before it, then, unless the server is stopping, tells in text what it left untold, and ends
   * its feed once her starts on it are stored. The chat takes sends again at once: they are stored
   * after it.
   */
  #endCall(id: string, chat: Chat, call: ActiveCall, reason: CallEndReason): Promise<void> {
    if (call.ending !== null) return call.ending;
    const told = call.ends.flatMap(({ origin, state }) => (state === "told" ? [origin.call] : []));
    const stored = this.#append(id, chat, [
      { type: "call-ended", call: call.id, reason, ...(told.length > 0 ? { told } : {}) },
    ]);
    chat.call = null;
    call.outside.close();
    const ending: Promise<void> = stored
      .then(
        () => {
          if (reason === "shutdown") return;
          this.#tellAfter(id, chat, call).catch((error: unknown) => {
            logger.exception(`Chat ${id}: what call ${call.id} left untold wasn't told`, error);
          });
        },
        (error: unknown) => {
          logger.exception(`Chat ${id}: call ${call.id}'s end wasn't stored`, error);
        },
      )
      // The page reads the chat again once the feed ends: a start the manager answers after the
      // hang-up has its card by then. Shutdown stops waiting at its own limit.
      .then(async () => {
        await Promise.allSettled([...call.starts]);
      })
      .finally(() => {
        call.live.end();
        this.#endings.delete(ending);
      });
    call.ending = ending;
    this.#endings.add(ending);
    const who = call.group ? `everyone, ${call.persona} hosting,` : call.persona;
    logger.info(`Chat ${id}: call ${call.id} with ${who} ended (${reason})`);
    return ending;
  }

  /**
   * Stores the viewer's `message`, said at `since`, and starts the answer to it and to the lines the
   * chat owes: the director's decisions and the turns they choose. Its stream starts with the
   * message. In a group that waits while the viewer types, the answer waits for them to be quiet,
   * and a line stored meanwhile joins it as the line it answers; that line's stream is the
   * answer's, from its start.
   */
  async #answerLine(
    id: string,
    chat: Chat,
    message: MessageDraft,
    since: number,
  ): Promise<LiveTurn> {
    const stored = await this.#append(id, chat, [message]);
    const { seq: after } = stored[0] as ChatEvent;
    const held = chat.reply;
    if (held?.hold) {
      held.lines = [...held.lines.slice(0, -1), { line: after }];
      held.hold.heard = performance.now();
      held.live.push({ type: "events", events: stored });
      return held.live;
    }
    const owed = chat.owed;
    chat.owed = [];
    const reply = new Reply([...owed, { line: after }]);
    if (await this.#holds(id)) {
      const now = performance.now();
      reply.hold = { since: now, heard: now };
    }
    chat.reply = reply;
    const { live } = reply;
    live.push({ type: "events", events: stored });
    const { signal } = live.controller;
    void this.#run(id, chat, reply, null, async (late, files) => {
      if (reply.hold !== null) {
        await this.#quiet(chat, reply);
        // Stopped before anyone was asked.
        if (signal.aborted) return (async function* () {})();
      }
      const log = await this.store.read(id);
      this.#noteLevel(id, log.events);
      const { participants } = summarize(log.header, log.events);
      reply.single = participants.length === 1;
      const [only] = participants;
      const answering =
        reply.single && only !== undefined ? { persona: only, call: null, since } : null;
      const request: ChatRequest = {
        chat: log,
        read: () => this.store.read(id),
        viewer: localViewer(),
        // A held answer is to the newest line it took in.
        after: (reply.lines.at(-1) as OwedLine).line,
        ...(owed.length > 0 ? { owed } : {}),
        signal,
        late,
        ...this.#textExtras(id, chat, answering, true),
      };
      return this.#answer(request, files);
    });
    return live;
  }

  /**
   * Whether the answer to a line just stored in chat `id` waits for the viewer to be quiet: in a
   * group, unless its settings say not to.
   */
  async #holds(id: string): Promise<boolean> {
    if (this.#holdMs <= 0) return false;
    try {
      if ((await this.store.summary(id)).participants.length < 2) return false;
      return waitWhileTypingOf((await this.store.read(id)).events);
    } catch {
      // The answer reads the log too, and reports what fails there.
      return false;
    }
  }

  /**
   * Resolves once `reply`'s held answer may start, as the chat's queue finds it, so a line already
   * on its way joins first: the viewer has been quiet `holdMs`, or MAX_HOLD_MS has passed since its
   * first line. At once when it is aborted.
   */
  #quiet(chat: Chat, reply: Reply): Promise<void> {
    const { signal } = reply.live.controller;
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        reply.hold = null;
        resolve();
      };
      const wait = (ms: number) => {
        timer = setTimeout(() => {
          void this.#serial(chat, async () => {
            const { hold } = reply;
            if (hold === null) return;
            const due = Math.min(hold.heard + this.#holdMs, hold.since + MAX_HOLD_MS);
            const left = due - performance.now();
            if (left > 0) wait(left);
            else done();
          });
        }, ms);
      };
      if (signal.aborted) {
        done();
        return;
      }
      signal.addEventListener("abort", done, { once: true });
      wait(this.#holdMs);
    });
  }

  /**
   * Her turn with no viewer line: a greeting or her word on a task's end, in a chat of hers alone,
   * or her follow-up, in any chat, which a nudge asks for. GET live streams it.
   */
  #speak(
    id: string,
    chat: Chat,
    persona: ParticipantId,
    prompt:
      | { readonly kickoff: true }
      | { readonly nudge: string; readonly source?: MessageSource; readonly autoPlay?: boolean },
  ): Reply {
    const reply = new Reply([]);
    chat.reply = reply;
    const { signal } = reply.live.controller;
    void this.#run(id, chat, reply, persona, async (late, files) => {
      const log = await this.store.read(id);
      const viewer = localViewer();
      // With no line to weigh, an auto reply is text.
      const mode = replyModeFor(log, persona) === "voice" ? "voice" : "text";
      const handed = this.#textExtras(id, chat, null, false);
      return this.#turn(
        { chat: log, persona, viewer, signal, late, mode, ...prompt, ...handed },
        files,
      );
    });
    return reply;
  }

  /**
   * Takes `due` and the others of hers due in its chat as fired and starts her turn on them. They
   * are put back as planned when no turn of hers would store her line: one taken as shutdown began,
   * or her turn cut off before she wrote by a newer line, a call or shutdown. Shutdown waits for
   * this before its last write, so they are planned again at the next start.
   */
  async #claimFollowUp(due: FollowUp, chat: Chat): Promise<void> {
    // A persona deleted since stays in her chats until removed, and has no turn to speak in.
    const known = personaIds();
    const present = (await this.participants(due.chat)).filter((p) => known.includes(p));
    if (this.#closed) return;
    const before = chat.lastSeq ?? (await this.store.summary(due.chat)).lastSeq;
    const fired = await this.followUps.claim(due, present);
    if (fired.length === 0) return;
    if (this.#closed) {
      await this.followUps.release(fired);
      return;
    }
    const timeZone = withPersona(due.persona, personaTimeZone);
    const nudge = followUpNudge(fired, this.followUps.now(), timeZone);
    const reply = this.#speak(due.chat, chat, due.persona, {
      nudge,
      source: due.source,
      autoPlay: fired.some((each) => each.autoPlay === true),
    });
    const ended = reply.live.ended.then(async () => {
      // A stop is the owner's: those stay told.
      if (!(reply.stopping === "yield" || reply.byCall || this.#closed)) return;
      try {
        const { events } = await this.store.read(due.chat, { afterSeq: before });
        const told = events.some(
          (event) =>
            event.type === "message" &&
            event.speaker.kind === "persona" &&
            event.speaker.id === due.persona,
        );
        if (!told) await this.followUps.release(fired);
      } catch (error) {
        // Put back unread: one in a chat deleted meanwhile is dropped as it comes due again.
        logger.warning(`[chat] Couldn't read whether she told her follow-ups: ${errorText(error)}`);
        await this.followUps.release(fired);
      }
    });
    this.#claiming.add(ended);
    void ended.finally(() => this.#claiming.delete(ended));
  }

  /**
   * What a text turn of hers in chat `id` is handed: her tasks' (`#handed`), and the block of her
   * follow-ups there, with schedule_follow_up and cancel_follow_up when the turn `answers` a line
   * of the viewer's and they are on. A turn no line asked for plans none: a report quoting a page,
   * or a follow-up planning the next, must not set her messaging the owner.
   */
  #textExtras(id: string, chat: Chat, answering: Answering | null, answers: boolean): TurnExtras {
    const tasks = this.#handed(id, chat, answering);
    const tools = answers && this.followUps.enabled();
    const mods = this.#mods;
    const handed = [
      ...(tasks.tools ?? []),
      ...(tools ? followUpTools(this.followUps, id) : []),
      ...(answers && mods !== undefined ? modTools(mods, id) : []),
    ];
    return {
      ...(tasks.background === undefined ? {} : { background: tasks.background }),
      ...(handed.length > 0 ? { tools: handed } : {}),
      // Each puts its block just before the owner's line: the status block, put last, stays nearest,
      // and the mods', put first, farthest.
      providers: [
        ...(mods === undefined ? [] : [modsProvider(mods, id)]),
        followUpsProvider(this.followUps, id, { tools }),
        ...(tasks.providers ?? []),
      ],
    };
  }

  /**
   * Her follow-ups in a chat as they come due: once no reply or call runs there, in one turn of its
   * queue, the ones of hers due by then are taken as fired, and her turn starts as a report turn
   * does, answering followUpNudge. In a group, she alone speaks, with no director. None after
   * shutdown begins, which leaves them for the next start.
   */
  async #followUp(due: FollowUp): Promise<void> {
    const chat = await this.#existing(due.chat);
    if (chat === null) {
      await this.followUps.dropChat(due.chat);
      return;
    }
    await this.#whenIdle(
      due.chat,
      chat,
      async () => {
        const claiming = this.#claimFollowUp(due, chat);
        this.#claiming.add(claiming);
        try {
          await claiming;
        } finally {
          this.#claiming.delete(claiming);
        }
      },
      { noCall: true },
    );
  }

  /**
   * What a turn of hers in chat `id` is handed: the status block's provider, which lists the tasks
   * of the persona the turn runs as; and for `answering`, while Assistant Mode is ready, start_task
   * and its hint, message_task once she has a task there, stop_task and check_task while one is
   * live, and answer_task while one waits on a question asked before the line she answers. A turn
   * of hers no line asked for gets no tool: a report quoting a page must not act on the computer.
   * Nothing without Assistant Mode's tasks.
   */
  #handed(id: string, chat: Chat, answering: Answering | null): TurnExtras {
    const tasks = this.#tasks;
    if (tasks === undefined) return {};
    if (answering === null || !tasks.ready()) {
      return { providers: [tasksStatusProvider(tasks, id)] };
    }
    const { persona, since } = answering;
    const { start, message } = this.#taskCalls(id, chat, answering, tasks);
    const abilities = {
      commands: tasks.offersCommands(),
      skills: tasks.skillNames(),
      permissions: this.#levelOf(id),
    };
    // Read as the turn starts, whose tools stay as offered: the Floor asks without waiting.
    const hers = herTasks(tasks.snapshotsOf(id), id, persona);
    const asked = askedBefore(hers, since);
    const mine = tasksIn(tasks, id, persona);
    const background = [
      startTaskTool(start, abilities),
      ...(hers.length > 0 ? [messageTaskTool(mine, message)] : []),
    ];
    const tools = [
      ...(hers.some(({ snapshot }) => isLive(snapshot.status))
        ? [stopTaskTool(mine, tasks), checkTaskTool(mine)]
        : []),
      ...(asked.length > 0 ? [answerTaskTool(asked, tasks)] : []),
    ];
    const offered = new Set([...background, ...tools].map((tool) => tool.schema.name));
    return {
      background: { tools: background, hint: assistantPromptHint(abilities) },
      ...(tools.length > 0 ? { tools } : {}),
      providers: [tasksStatusProvider(tasks, id, offered)],
    };
  }

  /** What `of` takes of chat `id`'s log, once every line given it so far is stored. */
  async #said(
    id: string,
    chat: Chat,
    of: (events: readonly ChatEvent[]) => string | undefined,
  ): Promise<string | undefined> {
    await chat.appends;
    return of((await this.store.read(id)).events);
  }

  /**
   * Her calls to tasks, each with what was said in the chat before it. A text turn stores its calls
   * and their results itself. The chat never takes the log of one on a call: once the manager
   * answers, one that started a task, or took one up again, is stored in the chat with its started
   * result, under the call's id as the turn, even after a barge-in or the call's end. Any other
   * stores nothing: her line on the call tells it.
   */
  #taskCalls(id: string, chat: Chat, { persona, call }: Answering, tasks: Tasks): TaskCalls {
    const store = (
      name: string,
      callId: string,
      args: Readonly<Record<string, unknown>>,
      started: Promise<Pick<TaskSnapshot, "id"> | null>,
    ): void => {
      if (call === null) {
        track(chat.starts, started);
        return;
      }
      const stored = started.then(
        async (task) => {
          if (task === null) return;
          const from = { persona, turn: call.id, callId };
          try {
            await this.#append(id, chat, [
              { type: "tool-call", ...from, name, arguments: args },
              { type: "tool-result", ...from, result: startedOf(task), stage: "started" },
            ]);
            call.known.add(callId);
          } catch (error) {
            logger.exception(`Chat ${id}: her ${name} call ${callId} wasn't stored`, error);
          }
        },
        () => {},
      );
      track(chat.starts, stored);
      track(call.starts, stored);
    };
    return {
      start: (input, callId, args) => {
        const starting = this.#said(id, chat, saidBeforeStart).then((asked) =>
          tasks.start(input, { id, persona, call: callId }, asked),
        );
        store(START_TASK, callId, args, starting);
        return starting;
      },
      message: (task, text, callId, args) => {
        const sending = this.#said(id, chat, saidBeforeMessage).then((asked) =>
          tasks.message(task, { text, call: callId, asked }),
        );
        store(
          MESSAGE_TASK,
          callId,
          args,
          sending.then(({ snapshot, continued }) => (continued ? snapshot : null)),
        );
        return sending;
      },
    };
  }

  /** Whether `call` takes what a task of `persona`'s brings. */
  #takesTasks(call: ActiveCall, persona: ParticipantId): boolean {
    return call.tasks && call.persona === persona;
  }

  /**
   * Hands `call`, as it opens on `events`, each end of her tasks she never told, for her greeting
   * there; a call that doesn't take her tasks holds them for after it.
   */
  #handUntold(id: string, call: ActiveCall, events: readonly ChatEvent[]): void {
    const { persona } = call;
    for (const { callId, drafts } of untoldEnds(events, persona)) {
      const origin = { id, persona, call: callId };
      if (!call.tasks) {
        call.ends.push({ origin, state: "held" });
        continue;
      }
      call.outside.push({ drafts, nudge: taskEndedNudge(callId) });
      call.known.add(callId);
      call.ends.push({ origin, state: "handed" });
    }
  }

  /**
   * Once `call` has ended, her word in text on each end it held, and on each it was handed that she
   * didn't tell there: one turn each, as report() tells one.
   */
  async #tellAfter(id: string, chat: Chat, call: ActiveCall): Promise<void> {
    for (const { origin } of call.ends.filter((end) => end.state !== "told")) {
      await this.#whenIdle(id, chat, () => this.#tell(chat, origin));
    }
  }

  /** Chat `id`'s state, or null when the store doesn't have it. */
  async #existing(id: string): Promise<Chat | null> {
    const known = this.#chats.get(id);
    if (known !== undefined) return known;
    try {
      await this.store.summary(id);
    } catch (error) {
      if (error instanceof ChatStoreError && error.code === "not-found") return null;
      throw error;
    }
    return this.#chat(id);
  }

  /**
   * Resolves once no reply runs in the chat, or once shutdown has begun: it ends a reply's stream
   * before its run may have finished, so the chat still holds the reply.
   */
  async #idle(chat: Chat): Promise<void> {
    for (let reply = chat.reply; reply !== null && !this.#closed; reply = chat.reply) {
      await reply.live.ended;
    }
  }

  /**
   * Runs `work` in the chat's queue once no reply runs there, and with `noCall`, no call either;
   * not once shutdown has begun, nor for a chat that's gone.
   */
  async #whenIdle(
    id: string,
    chat: Chat,
    work: () => Promise<void>,
    { noCall = false } = {},
  ): Promise<void> {
    for (;;) {
      // The reply that called start_task may not have stored her started result yet.
      await this.#idle(chat);
      const call = noCall && !this.#closed ? chat.call : null;
      if (call !== null) {
        await call.live.ended;
        continue;
      }
      const done = await this.#serial(chat, async () => {
        if (this.#closed || this.#chats.get(id) !== chat) return true;
        if (chat.reply !== null || (noCall && chat.call !== null)) return false;
        await work();
        return true;
      });
      if (done) return;
    }
  }

  /**
   * Stores `final` for her call `origin.call`, after the latest call of hers with that id, unless
   * that call is settled already, once every start being answered or stored is: a start on a call
   * reaches the chat only then. Resolves with her call as drafts, the final last; null when it
   * wasn't stored.
   */
  async #storeFinal(
    chat: Chat,
    origin: TaskChat,
    final: StartTaskFinal,
  ): Promise<readonly ChatEventDraft[] | null> {
    await Promise.allSettled([...chat.starts]);
    await chat.appends;
    const { id, persona, call } = origin;
    const { events } = await this.store.read(id);
    let turn: string | null = null;
    let settled = false;
    for (const event of events) {
      if (event.type === "tool-call" && event.persona === persona && event.callId === call) {
        turn = event.turn;
        settled = false;
      } else if (
        event.type === "tool-result" &&
        event.persona === persona &&
        event.callId === call &&
        (event.stage === "final" || event.stage === "cancelled")
      ) {
        settled = true;
      }
    }
    if (turn === null) {
      logger.warning(`Chat ${id} holds no call ${call} of hers; the task's end isn't stored`);
      return null;
    }
    if (settled) return null;
    const draft: ChatEventDraft = {
      type: "tool-result",
      persona,
      turn,
      callId: call,
      result: final,
      stage: "final",
    };
    await this.#append(id, chat, [draft]);
    return [...herStart(events, persona, call), draft];
  }

  /** Her turn telling of a task's end: none during a call, or once the chat isn't hers alone. */
  async #tell(chat: Chat, { id, persona, call }: TaskChat): Promise<void> {
    if (chat.call !== null) return;
    const participants = await this.participants(id);
    if (participants.length === 1 && participants[0] === persona) {
      this.#speak(id, chat, persona, { nudge: taskEndedNudge(call) });
    }
  }

  /** Aborts the running reply and drops what the chat owed. Resolves false when none was running. */
  async #interrupt(chat: Chat): Promise<boolean> {
    chat.owed = [];
    const reply = chat.reply;
    if (reply === null) return false;
    reply.abort();
    await reply.live.ended;
    return true;
  }

  /**
   * Stops the running reply for a newer viewer line: once its running turn ends if she has written,
   * else at once. Resolves once what it said is stored, the chat owing what it left unanswered. An
   * answer still waiting for the viewer to be quiet takes the line in instead.
   */
  async #yield(chat: Chat): Promise<void> {
    const reply = chat.reply;
    if (reply === null || reply.hold !== null) return;
    reply.stopping ??= "yield";
    if (!reply.writing) reply.live.controller.abort();
    await reply.live.ended;
    if (reply.stopping === "yield") chat.owed = reply.owed();
  }

  /**
   * Runs a reply on the log as stored, storing its events and decisions before `live` carries
   * them, and each before the reply goes on. `greeter` is the persona of a greeting, which fails as
   * hers even before it starts.
   */
  async #run(
    id: string,
    chat: Chat,
    reply: Reply,
    greeter: ParticipantId | null,
    start: (late: LateTools, files: TurnFiles) => Promise<AsyncIterable<ChatOutput>>,
  ): Promise<void> {
    const { live } = reply;
    const { signal } = live.controller;
    let running: Running | null = null;
    const ended = ({ persona }: Running) => {
      running = null;
      reply.writing = false;
      if (!signal.aborted) reply.done.add(persona);
      // A newer line let her finish: the reply goes no further.
      if (reply.stopping === "yield") live.controller.abort();
    };
    try {
      const outputs = await start(
        { signal: chat.cancel.signal, add: (name, events) => this.#late(id, chat, name, events) },
        this.#files(id),
      );
      for await (const output of outputs) {
        if (output.type === "events" || output.type === "decision") {
          const drafts = output.type === "events" ? output.events : [output];
          live.push({ type: "events", events: await this.#append(id, chat, drafts) });
          if (output.type === "decision") reply.decided.set(output.after, output.replies);
          continue;
        }
        if (output.type === "started") running = { turn: output.turn, persona: output.persona };
        if (output.type === "delta" && output.text !== "") reply.writing = true;
        live.push(output);
        if (output.type === "ended" && running !== null) ended(running);
      }
    } catch (error) {
      const persona = running?.persona ?? greeter;
      await this.#failed(id, chat, live, persona, running?.turn ?? null, error);
    } finally {
      if (running !== null) {
        live.push({ type: "ended", turn: running.turn });
        ended(running);
      }
      if (chat.reply === reply) chat.reply = null;
      live.end();
    }
  }

  /**
   * Stores what a tool an interrupted turn left running brings, through the chat's queue so it lands
   * after the viewer's line that interrupted the turn. A deleted chat's is dropped.
   */
  #late(id: string, chat: Chat, name: string, events: Promise<readonly ChatEventDraft[]>): void {
    chat.late.push(name);
    void events
      .then((drafts) =>
        this.#serial(chat, async () => {
          if (drafts.length > 0 && this.#chats.get(id) === chat) {
            await this.#append(id, chat, drafts);
          }
        }),
      )
      .catch((error: unknown) => {
        logger.exception(`Chat ${id}: what ${name} brought after its turn wasn't stored`, error);
      })
      .finally(() => {
        chat.late.splice(chat.late.indexOf(name), 1);
      });
  }

  /**
   * A reply that threw rather than reporting its failure: stored as the turn-failed of the persona
   * whose turn it was, if any and if it can be, else an `error` line.
   */
  async #failed(
    id: string,
    chat: Chat,
    live: LiveTurn,
    persona: ParticipantId | null,
    turn: string | null,
    error: unknown,
  ): Promise<void> {
    const who = persona === null ? "the reply" : `${persona}'s turn`;
    logger.exception(`Chat ${id}: ${who} failed`, error);
    if (persona !== null) {
      try {
        const events = await this.#append(id, chat, [
          {
            type: "turn-failed",
            persona,
            turn: turn ?? newId(),
            error: errorText(error),
          },
        ]);
        live.push({ type: "events", events });
        return;
      } catch (storing) {
        logger.exception(`Chat ${id}: the failed turn wasn't stored`, storing);
      }
    }
    live.push({
      type: "error",
      code: "internal",
      message: "Eidolon hit an error; its log has the details",
    });
  }
}
