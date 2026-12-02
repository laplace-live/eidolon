// Her follow-ups: what a persona in a local chat planned to come back to at a time she named, or a
// mod's server.js planned for her, kept in <chats>/follow-ups.json, and handed to the runner as each
// comes due, which starts her turn once the chat is free. One comes due by the wall clock, which the
// scheduler checks at least once a minute while any is planned: Node's timers run on a clock that
// stops while the computer sleeps, so one long timer would fire late by as long as it slept.
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { replaceJsonFile } from "@eidolon/assistant";
import { isChatId, type MessageSource, type ParticipantId } from "@eidolon/chat";
import { chatFollowUps, errorText, isPlainObject, logger, outsidePersona } from "@eidolon/config";
import { isModName } from "@eidolon/config/ui-mods";

const FILE = "follow-ups.json";

/** The soonest a follow-up may be planned, from now. */
export const FOLLOW_UP_MIN_LEAD_MS = 5 * 60_000;
/** The soonest a mod's may be: a timer's phase can run a minute, and is planned as it starts. */
export const MOD_FOLLOW_UP_MIN_LEAD_MS = 10_000;
/** The furthest a follow-up may be planned, from now. */
export const FOLLOW_UP_MAX_LEAD_MS = 30 * 24 * 60 * 60_000;
/** How many of hers a chat may hold still to come, and as many again of each mod's for her. */
export const MAX_PENDING_FOLLOW_UPS = 3;
export const FOLLOW_UP_NOTE_MAX_CHARS = 200;
/** Later than this when it could fire, as after the app was closed overnight, one is missed. */
export const FOLLOW_UP_MISSED_AFTER_MS = 12 * 60 * 60_000;
/** The most a scheduler sleeps between two looks at the clock. */
export const FOLLOW_UP_CHECK_MS = 60_000;
/** How long an ended follow-up is kept, so a cancel of it can say it ended. */
const ENDED_KEPT_MS = 7 * 24 * 60 * 60_000;

/** A follow-up's id: short, since she names it back in cancel_follow_up. */
export const FOLLOW_UP_ID = /^[0-9a-f]{8}$/;

export type FollowUpStatus = "pending" | "fired" | "missed" | "cancelled";

const STATUSES: readonly FollowUpStatus[] = ["pending", "fired", "missed", "cancelled"];

export interface FollowUp {
  readonly id: string;
  readonly chat: string;
  readonly persona: ParticipantId;
  /** When it is due, ms since the epoch. */
  readonly at: number;
  /** What she means to bring up, as she wrote it for herself, or as the mod wrote it for her. */
  readonly note: string;
  readonly createdAt: number;
  readonly status: FollowUpStatus;
  /** When it fired, was missed or was cancelled. */
  readonly endedAt?: number;
  /** The mod whose server.js planned it; absent when she did. */
  readonly source?: MessageSource;
  /** Her line telling it plays as it arrives: a mod asked. */
  readonly autoPlay?: true;
}

/** Whether two follow-ups were planned by the same hand: hers, or one mod's. */
export function sameSource(a: Pick<FollowUp, "source">, b: Pick<FollowUp, "source">): boolean {
  return a.source?.name === b.source?.name;
}

/** A stored source, or undefined when `value` isn't one. */
function sourceOf(value: unknown): MessageSource | undefined {
  if (!isPlainObject(value) || value.kind !== "mod") return undefined;
  return typeof value.name === "string" && isModName(value.name)
    ? { kind: "mod", name: value.name }
    : undefined;
}

/** A follow-up to plan: hers, or a mod's when `source` names one. */
type FollowUpPlan = Pick<FollowUp, "chat" | "persona" | "at" | "note" | "source" | "autoPlay">;

/** A note as given, its runs of whitespace one space, trimmed; "" when it isn't text. */
export function followUpNote(given: unknown): string {
  return typeof given === "string" ? given.replace(/\s+/g, " ").trim() : "";
}

/** Why a follow-up couldn't be planned. */
export type PlanRefusal =
  | { readonly refused: "soon" | "far" }
  | { readonly refused: "full"; readonly pending: readonly FollowUp[] };

/** Calls `fire` once, about `ms` from now; what it returns cancels it. */
export type FollowUpTimer = (fire: () => void, ms: number) => () => void;

const realTimer: FollowUpTimer = (fire, ms) => {
  // schedule_follow_up arms it during her turn: outside her scope, each look reads the settings as
  // saved since, chats.followUps among them.
  const handle = outsidePersona(() => setTimeout(fire, ms));
  handle.unref();
  return () => clearTimeout(handle);
};

export interface FollowUpsOptions {
  /** The chats' root, which holds follow-ups.json. */
  readonly root: string;
  /** ms since the epoch. Default: Date.now. */
  readonly now?: () => number;
  /** Default: setTimeout's, which keeps no process running. */
  readonly timer?: FollowUpTimer;
  /** Whether they are on, read as each comes due. Default: the app's chats.followUps. */
  readonly enabled?: () => boolean;
}

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A stored follow-up, or null when `value` isn't one. */
function followUpOf(value: unknown): FollowUp | null {
  if (!isPlainObject(value)) return null;
  const { id, chat, persona, at, note, createdAt, status, endedAt } = value;
  if (typeof id !== "string" || !FOLLOW_UP_ID.test(id)) return null;
  if (typeof chat !== "string" || !isChatId(chat)) return null;
  if (typeof persona !== "string" || persona === "" || typeof note !== "string") return null;
  if (!isTime(at) || !isTime(createdAt) || (endedAt !== undefined && !isTime(endedAt))) return null;
  const known = STATUSES.find((each) => each === status);
  if (known === undefined) return null;
  const source = sourceOf(value.source);
  if (value.source !== undefined && source === undefined) return null;
  if (value.autoPlay !== undefined && value.autoPlay !== true) return null;
  return {
    id,
    chat,
    persona,
    at,
    note,
    createdAt,
    status: known,
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(source === undefined ? {} : { source }),
    ...(value.autoPlay === true ? { autoPlay: true as const } : {}),
  };
}

const soonestFirst = (a: FollowUp, b: FollowUp): number => a.at - b.at || a.id.localeCompare(b.id);

/**
 * The app's follow-ups: planned by her tools, cancelled by her or the owner, and fired through the
 * runner. One process writes the file, the server holding the `local-server` lock; each write
 * replaces it whole through a temporary file, 0600 in a 0700 folder.
 */
export class FollowUps {
  readonly #root: string;
  readonly #path: string;
  readonly #timer: FollowUpTimer;
  /** ms since the epoch: the clock each follow-up is planned and fired by. */
  readonly now: () => number;
  /** Whether they are on now. */
  readonly enabled: () => boolean;
  #records: FollowUp[] = [];
  #loading: Promise<void> | null = null;
  /** False once the file couldn't be read: it is left as it was, and these live in memory. */
  #writable = true;
  #writes: Promise<void> = Promise.resolve();
  /** The changes, one at a time: none sees another's state before its write settles. */
  #changes: Promise<unknown> = Promise.resolve();
  #dirty = false;
  #fire: ((due: FollowUp) => Promise<void>) | null = null;
  #stopped = false;
  #cancelTimer: (() => void) | null = null;
  /** Handed to the runner and not yet settled: each is handed once. */
  readonly #firing = new Set<string>();

  constructor(options: FollowUpsOptions) {
    this.#root = options.root;
    this.#path = join(options.root, FILE);
    this.now = options.now ?? Date.now;
    this.#timer = options.timer ?? realTimer;
    this.enabled = options.enabled ?? chatFollowUps;
  }

  /**
   * Loads the file, then hands `fire` each follow-up due, now and as each comes due, once: one
   * later by FOLLOW_UP_MISSED_AFTER_MS, or due while they are off, is marked missed instead.
   */
  async start(fire: (due: FollowUp) => Promise<void>): Promise<void> {
    if (this.#fire !== null || this.#stopped) return;
    this.#fire = fire;
    await this.#ready();
    this.#check();
  }

  /** Hands nothing more to the runner: shutdown. */
  stop(): void {
    this.#stopped = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
  }

  /** Resolves once every write asked for so far is done, one that failed tried again. */
  async flush(): Promise<void> {
    await this.#writes;
    if (this.#dirty) await this.#persist();
  }

  /** The follow-ups in chat `chat` still to come, `persona`'s alone when named, soonest first. */
  async pending(chat: string, persona?: ParticipantId): Promise<FollowUp[]> {
    await this.#ready();
    return this.#pendingIn(chat, persona);
  }

  #pendingIn(chat: string, persona?: ParticipantId): FollowUp[] {
    return this.#records
      .filter(
        (each) =>
          each.status === "pending" &&
          each.chat === chat &&
          (persona === undefined || each.persona === persona),
      )
      .sort(soonestFirst);
  }

  /**
   * Plans her follow-up in `chat` at `at`, a mod's when `source` names one, or says why it can't
   * be: sooner than FOLLOW_UP_MIN_LEAD_MS (a mod's MOD_FOLLOW_UP_MIN_LEAD_MS) or further than
   * FOLLOW_UP_MAX_LEAD_MS from now, or MAX_PENDING_FOLLOW_UPS of hers there, or of that mod's for
   * her, are still to come.
   */
  async schedule(plan: FollowUpPlan): Promise<FollowUp | PlanRefusal> {
    return this.#change(() => this.#schedule(plan));
  }

  async #schedule(plan: FollowUpPlan): Promise<FollowUp | PlanRefusal> {
    await this.#ready();
    const now = this.now();
    const lead = plan.source === undefined ? FOLLOW_UP_MIN_LEAD_MS : MOD_FOLLOW_UP_MIN_LEAD_MS;
    if (plan.at - now < lead) return { refused: "soon" };
    if (plan.at - now > FOLLOW_UP_MAX_LEAD_MS) return { refused: "far" };
    // Counted and added in one step: two calls in one round mustn't both find room.
    const hers = this.#pendingIn(plan.chat, plan.persona).filter((each) => sameSource(each, plan));
    if (hers.length >= MAX_PENDING_FOLLOW_UPS) return { refused: "full", pending: hers };
    const planned: FollowUp = { id: this.#newId(), ...plan, createdAt: now, status: "pending" };
    this.#records.push(planned);
    if (!(await this.#persist())) {
      this.#records = this.#records.filter((each) => each.id !== planned.id);
      throw new Error("follow-ups.json couldn't be written, so nothing was planned");
    }
    this.#arm();
    return planned;
  }

  /**
   * Cancels follow-up `id` in `chat`, `persona`'s alone when named: the one cancelled, or the one
   * with that id that had ended already; null when there is none.
   */
  async cancel(
    chat: string,
    id: string,
    persona?: ParticipantId,
  ): Promise<{ readonly followUp: FollowUp; readonly cancelled: boolean } | null> {
    return this.#change(async () => {
      await this.#ready();
      return this.#cancel(chat, id, persona);
    });
  }

  async #cancel(
    chat: string,
    id: string,
    persona: ParticipantId | undefined,
  ): Promise<{ readonly followUp: FollowUp; readonly cancelled: boolean } | null> {
    const found = this.#records.find(
      (each) =>
        each.id === id && each.chat === chat && (persona === undefined || each.persona === persona),
    );
    if (found === undefined) return null;
    if (found.status !== "pending") return { followUp: found, cancelled: false };
    const cancelled = this.#end(found, "cancelled");
    if (!(await this.#persist())) {
      this.#records = this.#records.map((each) => (each.id === found.id ? found : each));
      // A look while it read as cancelled passed it over.
      this.#arm();
      throw new Error("follow-ups.json couldn't be written, so it is still planned");
    }
    this.#arm();
    return { followUp: cancelled, cancelled: true };
  }

  /** Forgets every follow-up of chat `chat`: it was deleted. */
  async dropChat(chat: string): Promise<void> {
    await this.#change(() => this.#drop((each) => each.chat === chat));
  }

  /** Forgets those of `personas` in chat `chat`: they left it. */
  async dropPersonas(chat: string, personas: readonly ParticipantId[]): Promise<void> {
    await this.#change(() =>
      this.#drop((each) => each.chat === chat && personas.includes(each.persona)),
    );
  }

  /**
   * Takes `due` and every other of hers in its chat due by now, planned by the same hand, as fired,
   * and resolves with those, soonest first, once that is written: none when `due` is no longer
   * pending, when she is no longer among `participants` (hers there are forgotten), or when they
   * are off now. One later by FOLLOW_UP_MISSED_AFTER_MS is marked missed instead.
   */
  async claim(due: FollowUp, participants: readonly ParticipantId[]): Promise<FollowUp[]> {
    return this.#change(() => this.#claim(due, participants));
  }

  async #claim(due: FollowUp, participants: readonly ParticipantId[]): Promise<FollowUp[]> {
    await this.#ready();
    if (this.#stopped) return [];
    const record = this.#records.find((each) => each.id === due.id);
    if (record === undefined || record.status !== "pending") return [];
    const { chat, persona } = record;
    if (!participants.includes(persona)) {
      await this.#drop((each) => each.chat === chat && each.persona === persona);
      return [];
    }
    const now = this.now();
    const on = this.enabled();
    const fired: FollowUp[] = [];
    for (const each of this.#records) {
      // One turn tells one hand's: her line is marked as the mod's that set it off.
      const hers =
        each.status === "pending" &&
        each.chat === chat &&
        each.persona === persona &&
        sameSource(each, record);
      if (!hers || (each.at > now && each !== record)) continue;
      const missed = !on || now - each.at > FOLLOW_UP_MISSED_AFTER_MS;
      const ended = this.#end(each, missed ? "missed" : "fired");
      if (!missed) fired.push(ended);
    }
    // Fired even when the write fails: saying it twice after a restart beats never saying it.
    await this.#persist();
    this.#arm();
    return fired.sort(soonestFirst);
  }

  /** Puts `fired` back as planned, due again at once: her turn for them stored no line. */
  async release(fired: readonly FollowUp[]): Promise<void> {
    await this.#change(() => this.#release(fired));
  }

  async #release(fired: readonly FollowUp[]): Promise<void> {
    const ids = new Set(fired.map((each) => each.id));
    this.#records = this.#records.map((each) => {
      if (!ids.has(each.id) || each.status !== "fired") return each;
      const { endedAt: _, ...planned } = each;
      return { ...planned, status: "pending" };
    });
    await this.#persist();
    this.#arm();
  }

  #change<T>(change: () => Promise<T>): Promise<T> {
    const run = this.#changes.then(change);
    this.#changes = run.catch(() => {});
    return run;
  }

  /** Hands the runner each follow-up due now, marks the missed ones, and sets the next look. */
  #check(): void {
    const fire = this.#fire;
    if (this.#stopped || fire === null) return;
    const now = this.now();
    let changed = false;
    for (const record of this.#records) {
      if (record.status !== "pending" || record.at > now || this.#firing.has(record.id)) continue;
      if (!this.enabled() || now - record.at > FOLLOW_UP_MISSED_AFTER_MS) {
        this.#end(record, "missed");
        changed = true;
        logger.info(`Chat ${record.chat}: ${record.persona}'s follow-up ${record.id} was missed`);
        continue;
      }
      this.#firing.add(record.id);
      void fire(record)
        .catch(async (error: unknown) => {
          logger.exception(`Chat ${record.chat}: follow-up ${record.id} didn't fire`, error);
          const current = this.#records.find((each) => each.id === record.id);
          if (current?.status !== "pending") return;
          this.#end(current, "missed");
          await this.#persist();
        })
        .finally(() => {
          this.#firing.delete(record.id);
          this.#arm();
        });
    }
    if (changed) void this.#persist();
    this.#arm();
  }

  /** Sets the next look at the clock: at the soonest one's time, a minute from now at most. */
  #arm(): void {
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    if (this.#stopped || this.#fire === null) return;
    let soonest: number | null = null;
    for (const each of this.#records) {
      if (each.status !== "pending" || this.#firing.has(each.id)) continue;
      if (soonest === null || each.at < soonest) soonest = each.at;
    }
    if (soonest === null) return;
    const wait = Math.min(Math.max(0, soonest - this.now()), FOLLOW_UP_CHECK_MS);
    this.#cancelTimer = this.#timer(() => {
      this.#cancelTimer = null;
      this.#check();
    }, wait);
  }

  /** `record` replaced by its ended self. */
  #end(record: FollowUp, status: Exclude<FollowUpStatus, "pending">): FollowUp {
    const ended: FollowUp = { ...record, status, endedAt: this.now() };
    this.#records = this.#records.map((each) => (each.id === record.id ? ended : each));
    return ended;
  }

  async #drop(gone: (each: FollowUp) => boolean): Promise<void> {
    await this.#ready();
    const kept = this.#records.filter((each) => !gone(each));
    if (kept.length === this.#records.length) return;
    this.#records = kept;
    await this.#persist();
    this.#arm();
  }

  #newId(): string {
    for (;;) {
      const id = randomBytes(4).toString("hex");
      if (!this.#records.some((each) => each.id === id)) return id;
    }
  }

  #ready(): Promise<void> {
    this.#loading ??= this.#load();
    return this.#loading;
  }

  async #load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.#path, "utf8");
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") return;
      this.#unwritable(errorText(error));
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      this.#unwritable(errorText(error));
      return;
    }
    const listed = isPlainObject(parsed) ? parsed.followUps : undefined;
    if (!Array.isArray(listed)) {
      this.#unwritable("it holds no list of follow-ups");
      return;
    }
    const records = listed.map(followUpOf);
    const kept = records.filter((record): record is FollowUp => record !== null);
    if (kept.length < records.length) {
      logger.warning(`${this.#path}: ${records.length - kept.length} follow-ups left out, unread`);
    }
    this.#records = kept;
  }

  #unwritable(why: string): void {
    this.#writable = false;
    logger.warning(
      `Follow-ups aren't kept: ${this.#path} can't be read (${why}), so it is left as it is, and ` +
        "those planned now last until the app stops",
    );
  }

  /**
   * Writes the records, the ended ones kept ENDED_KEPT_MS; one write at a time, the latest last.
   * False when the write failed: the records stay to be written by the next write or flush, and a
   * cancel or plan the owner waits on is undone rather than reported as done.
   */
  #persist(): Promise<boolean> {
    this.#dirty = true;
    const write = this.#writes.then(async () => {
      if (!this.#dirty || !this.#writable) return true;
      this.#dirty = false;
      const since = this.now() - ENDED_KEPT_MS;
      this.#records = this.#records.filter(
        (each) => each.status === "pending" || (each.endedAt ?? each.at) > since,
      );
      try {
        await mkdir(this.#root, { recursive: true, mode: 0o700 });
        await replaceJsonFile(this.#path, { v: 1, followUps: this.#records });
        return true;
      } catch (error) {
        this.#dirty = true;
        logger.warning(`${this.#path} not written: ${errorText(error)}`);
        return false;
      }
    });
    this.#writes = write.then(() => {});
    return write;
  }
}
