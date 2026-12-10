// Push notices for the owner's paired phones, decided in the server by the rules the desktop app's
// watchers poll for (apps/desktop/src/main/chat-notices.ts and task-notices.ts): a new reply of hers
// outside a call, and a task that newly waits on the owner or ended. Each is sealed for one phone
// and handed to the Subspace Relay, which passes Apple or Google ciphertext alone.
import { isEnded } from "@eidolon/assistant";
import type { ChatEvent, ChatSummary } from "@eidolon/chat";
import { errorText, logger } from "@eidolon/config";
import type {
  SubspaceHost,
  SubspacePushOutcome,
  SubspacePushRegistration,
} from "@eidolon/subspace";
import type { PushNotice, TaskSnapshot, TaskStatus } from "../api.ts";
import {
  isPushMessage,
  messageNotice,
  type PersonaNames,
  type PushMessage,
  type PushReader,
  taskNotice,
} from "./notice.ts";
import { sealPush } from "./seal.ts";

/**
 * How long a notice waits before it goes, so the phone doesn't buzz for what the owner is looking
 * at: an open chat marks her reply read, and a task's card takes its answer, well within it.
 */
export const PUSH_DELAY_MS = 8_000;

export interface PushNotifierOptions {
  readonly registrations: () => readonly SubspacePushRegistration[];
  /** Forgets the registration that still holds `token`, which Apple or Google no longer knows. */
  readonly remove: (grantId: string, token: string) => void;
  readonly send: SubspaceHost["sendPush"];
  /** Whether event `seq` of chat `chat` is still past the viewer's read mark. */
  readonly unread: (chat: string, seq: number) => Promise<boolean>;
  readonly chat: (id: string) => Promise<Pick<ChatSummary, "id" | "title" | "participants">>;
  readonly names: PersonaNames;
  /** Tests' clock. */
  readonly timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

/** The statuses that wait on the owner, as the desktop's watch has them. */
const WAITING: ReadonlySet<TaskStatus> = new Set(["awaiting-approval", "paused", "interrupted"]);

/** A task as it last stood: whether it had ended, and what it waited on the owner for. */
interface Seen {
  readonly ended: boolean;
  readonly key: string | null;
}

const UNSEEN: Seen = { ended: false, key: null };

function seenOf(task: TaskSnapshot): Seen {
  return {
    ended: isEnded(task.status),
    key: WAITING.has(task.status)
      ? JSON.stringify([task.status, task.pending ?? null, task.pause ?? null])
      : null,
  };
}

const WHY: Readonly<Record<Exclude<SubspacePushOutcome, "sent" | "unregistered">, string>> = {
  offline: "this computer isn't connected to a Subspace Relay",
  unconfigured: "the Relay has no credentials for the phone's platform",
  rejected: "the Relay or the push service refused it",
  "rate-limited": "too many went out in a short time",
  failed: "the Relay couldn't reach the push service",
};

export class PushNotifier {
  readonly #options: PushNotifierOptions;
  readonly #clock: NonNullable<PushNotifierOptions["timers"]>;
  readonly #waiting = new Set<ReturnType<typeof setTimeout>>();
  /** Null until start(): a task's state before it is the baseline, which tells nothing. */
  #tasks: Map<string, Seen> | null = null;
  /** Why each phone's last notice didn't go, by grant: logged once until one goes again. */
  readonly #trouble = new Map<string, SubspacePushOutcome>();
  #stopped = false;

  constructor(options: PushNotifierOptions) {
    this.#options = options;
    this.#clock = options.timers ?? globalThis;
  }

  /** The tasks as the server's start left them. */
  start(tasks: readonly TaskSnapshot[]): void {
    this.#tasks = new Map(tasks.map((task) => [task.id, seenOf(task)]));
  }

  stop(): void {
    this.#stopped = true;
    for (const timer of this.#waiting) this.#clock.clearTimeout(timer);
    this.#waiting.clear();
  }

  /** Events chat `chat`'s log now holds. */
  chatStored(chat: string, events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isPushMessage(event)) this.#later(() => this.#message(chat, event));
    }
  }

  /** A task's snapshot as it now stands, each time it changes. */
  taskChanged(task: TaskSnapshot): void {
    const tasks = this.#tasks;
    if (tasks === null) return;
    const now = seenOf(task);
    const was = tasks.get(task.id) ?? UNSEEN;
    tasks.set(task.id, now);
    if (now.ended && !was.ended) {
      this.#later(() =>
        this.#deliver((reader) => taskNotice(task, "ended", this.#options.names, reader)),
      );
    } else if (now.key !== null && now.key !== was.key) {
      const { key } = now;
      this.#later(async () => {
        if (tasks.get(task.id)?.key !== key) return;
        await this.#deliver((reader) => taskNotice(task, "waiting", this.#options.names, reader));
      });
    }
  }

  #later(notify: () => Promise<void>): void {
    if (this.#stopped) return;
    const timer = this.#clock.setTimeout(() => {
      this.#waiting.delete(timer);
      void notify().catch((error: unknown) => {
        logger.warning(`A push notification wasn't sent: ${errorText(error)}`);
      });
    }, PUSH_DELAY_MS);
    timer.unref?.();
    this.#waiting.add(timer);
  }

  async #message(chat: string, message: PushMessage): Promise<void> {
    const registrations = this.#options.registrations();
    if (registrations.length === 0) return;
    if (!(await this.#options.unread(chat, message.seq))) return;
    const summary = await this.#options.chat(chat);
    await this.#deliver(
      (reader) => messageNotice(message, summary, this.#options.names, reader),
      registrations,
    );
  }

  async #deliver(
    noticeFor: (reader: PushReader) => PushNotice,
    registrations = this.#options.registrations(),
  ): Promise<void> {
    await Promise.all(
      registrations.map(async (registration) => {
        const { grantId, platform, token, environment } = registration;
        const e = sealPush(Buffer.from(registration.keyB64, "base64"), noticeFor(registration));
        const outcome = await this.#options.send({
          grantId,
          platform,
          token,
          ...(environment === undefined ? {} : { environment }),
          e,
        });
        this.#took(registration, outcome);
      }),
    );
  }

  #took({ grantId, token }: SubspacePushRegistration, outcome: SubspacePushOutcome): void {
    if (outcome === "unregistered") {
      this.#trouble.delete(grantId);
      this.#options.remove(grantId, token);
      logger.info("Push notifications: a paired phone's token is no longer registered; forgot it");
      return;
    }
    if (outcome === "sent") {
      if (this.#trouble.delete(grantId)) logger.info("Push notifications go out again");
      return;
    }
    if (this.#trouble.get(grantId) === outcome) return;
    this.#trouble.set(grantId, outcome);
    logger.warning(`Push notifications aren't going out: ${WHY[outcome]}`);
  }
}
