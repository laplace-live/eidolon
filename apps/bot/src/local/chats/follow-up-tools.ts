// schedule_follow_up and cancel_follow_up, her hands on the follow-ups she plans in a chat of the
// local app; the 约好再找对方的事 block listing hers there; and the nudge her turn answers when they
// come due. Her texts are Chinese, as her other tools' are; what a refusal tells her is English.
import {
  activePersona,
  daysInMonth,
  errorText,
  isPlainObject,
  personaTimeZone,
  raceAbort,
  zonedClock,
} from "@eidolon/config";
import type { LlmTool, PersonaParts } from "@eidolon/engine";
import {
  FOLLOW_UP_MAX_LEAD_MS,
  FOLLOW_UP_MIN_LEAD_MS,
  FOLLOW_UP_NOTE_MAX_CHARS,
  type FollowUp,
  type FollowUpStatus,
  type FollowUps,
  followUpNote,
  MAX_PENDING_FOLLOW_UPS,
} from "./follow-ups.ts";

type ToolResult = Awaited<ReturnType<LlmTool["run"]>>;

export const SCHEDULE_FOLLOW_UP = "schedule_follow_up";
export const CANCEL_FOLLOW_UP = "cancel_follow_up";

export const FOLLOW_UPS_BLOCK_NAME = "约好再找对方的事";
/** How the block starts: its provider, and a call's seed, find it by this. */
export const FOLLOW_UPS_BLOCK_PREFIX = `${FOLLOW_UPS_BLOCK_NAME}：`;
/** How each nudge of hers on a follow-up starts: a call's seed drops them by it. */
export const FOLLOW_UP_NUDGE_LEAD = "你之前约好";
/** How a nudge on a mod's follow-up starts, the mod's name next. */
export const MOD_FOLLOW_UP_NUDGE_LEAD = "对方用模组 ";

/** Fired this long or more past its time, her nudge says it's later than planned. */
export const FOLLOW_UP_LATE_AFTER_MS = 15 * 60_000;

const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/** YYYY-MM-DD HH:MM, with a T for the space or seconds after it taken too. */
const WALL_TIME = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?\s*$/;

const pad = (n: number): string => String(n).padStart(2, "0");

/** `at` in `timeZone` as YYYY-MM-DD HH:MM, as she writes a time for these tools. */
export function wallTime(at: number, timeZone: string): string {
  const clock = zonedClock(timeZone, new Date(at));
  return `${clock.isoDate} ${pad(clock.hour)}:${pad(clock.minute)}`;
}

/** `at` in `timeZone` with its weekday, as her block lists it. */
function wallDay(at: number, timeZone: string): string {
  const clock = zonedClock(timeZone, new Date(at));
  return `${clock.isoDate} ${WEEKDAYS[clock.weekday]} ${pad(clock.hour)}:${pad(clock.minute)}`;
}

/** How far `timeZone`'s clock runs ahead of UTC at `at`, in ms. */
function offsetAt(at: number, timeZone: string): number {
  const c = zonedClock(timeZone, new Date(at));
  const wall = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second);
  return wall - Math.floor(at / 1000) * 1000;
}

/** `text`, a date and time on `timeZone`'s clock, in ms since the epoch; null when it names none. */
export function parseWallTime(text: string, timeZone: string): number | null {
  const match = WALL_TIME.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // The offset at the wall time read as UTC, then at the instant that gives: the second look
  // settles a time on the far side of a change of the clocks.
  return wall - offsetAt(wall - offsetAt(wall, timeZone), timeZone);
}

const NOTE_PARAMETER =
  "到时候要聊的事，写给到时候的自己看，200 字以内：对方说了什么，你想问什么或者说什么。" +
  "日子写具体，别写「明天」这种到时候就不对的词，比如「对方 12 月 1 日上午考高数，问问考得怎么样」。";

const ENDED: Readonly<Record<Exclude<FollowUpStatus, "pending">, string>> = {
  fired: "already came due",
  missed: "was missed",
  cancelled: "was already cancelled",
};

/** Her follow-up's id as she gave it: trimmed, any case. */
function idOf(given: unknown): string | null {
  if (typeof given !== "string") return null;
  const id = given.trim().toLowerCase();
  return id === "" ? null : id;
}

/**
 * Her schedule_follow_up and cancel_follow_up for a turn in chat `chatId`, each acting for the
 * persona the turn runs as. Both run on when her turn is interrupted, so what they did is stored.
 */
export function followUpTools(followUps: FollowUps, chatId: string): LlmTool[] {
  const schedule: LlmTool = {
    schema: {
      name: SCHEDULE_FOLLOW_UP,
      description:
        "约好到某个时间再来找对方：时间一到，你会自己先给对方发消息，不用等对方开口。" +
        "对方说到之后要发生、值得到时候关心一下的事（明天考试、下周去旅行、过几天面试），" +
        "或者叫你到时候提醒一下，" +
        "或者你答应了过一阵再来问问，就调用。平常闲聊、没说到以后的事就别用；" +
        `『${FOLLOW_UPS_BLOCK_NAME}』里已经有的事别再约一次，这个聊天里最多同时约 ${MAX_PENDING_FOLLOW_UPS} 件。` +
        "约好了就像平时一样接着聊，不用念时间。",
      properties: {
        when: {
          type: "string",
          description:
            "什么时候来找对方：你这边的本地时间，格式 YYYY-MM-DD HH:MM，比如 2026-12-01 09:30。" +
            "照系统提示里「现在是」的日期和时间来算，至少 5 分钟以后，最多 30 天以内；" +
            "挑对方方便的时候，比如考完试以后、出发那天早上。",
        },
        note: { type: "string", description: NOTE_PARAMETER },
      },
      required: ["when", "note"],
    },
    cancelOnInterruption: false,
    timeoutSecs: null,
    async run({ arguments: args }) {
      const timeZone = personaTimeZone();
      const now = followUps.now();
      const { when } = args;
      const note = followUpNote(args.note);
      if (note === "") return { error: "`note` says what you mean to bring up, as text." };
      const length = [...note].length;
      if (length > FOLLOW_UP_NOTE_MAX_CHARS) {
        return {
          error: `The note is ${length} characters: keep it to ${FOLLOW_UP_NOTE_MAX_CHARS}.`,
        };
      }
      const at = typeof when === "string" ? parseWallTime(when, timeZone) : null;
      const there = `in your time zone (${timeZone}), where it is ${wallTime(now, timeZone)} now`;
      if (at === null) {
        return { error: `\`when\` is a local date and time as YYYY-MM-DD HH:MM, ${there}.` };
      }
      const persona = activePersona().id;
      const planned = await followUps.schedule({ chat: chatId, persona, at, note });
      if ("id" in planned) {
        return { id: planned.id, when: wallTime(planned.at, timeZone), status: "scheduled" };
      }
      const named = wallTime(at, timeZone);
      switch (planned.refused) {
        case "soon":
          return {
            error: `${named} is less than ${FOLLOW_UP_MIN_LEAD_MS / 60_000} minutes ahead, ${there}: plan it later.`,
          };
        case "far":
          return {
            error: `${named} is more than ${FOLLOW_UP_MAX_LEAD_MS / 86_400_000} days ahead, ${there}: plan it sooner.`,
          };
        case "full": {
          const ids = planned.pending.map((each) => each.id).join(", ");
          return {
            error:
              `You already have ${MAX_PENDING_FOLLOW_UPS} follow-ups planned in this chat (${ids}), ` +
              `the most there can be: cancel one with ${CANCEL_FOLLOW_UP} before planning another.`,
          };
        }
      }
    },
  };

  const cancel: LlmTool = {
    schema: {
      name: CANCEL_FOLLOW_UP,
      description:
        "取消一件约好再找对方的事：对方说不用了、别提醒了，或者事情变了、提前聊过了，就调用。" +
        "只能取消你自己在这个聊天里约的。",
      properties: {
        id: {
          type: "string",
          description: `要取消的那件事的编号（id），看『${FOLLOW_UPS_BLOCK_NAME}』`,
        },
      },
      required: ["id"],
    },
    cancelOnInterruption: false,
    timeoutSecs: null,
    async run({ arguments: args }): Promise<ToolResult> {
      const id = idOf(args.id);
      if (id === null) {
        return { error: `\`id\` names a follow-up of yours in this chat, as text.` };
      }
      const found = await followUps.cancel(chatId, id, activePersona().id);
      if (found === null) return { error: `You have no follow-up ${id} planned in this chat.` };
      const { followUp, cancelled } = found;
      if (!cancelled && followUp.status !== "pending") {
        return { error: `Follow-up ${id} ${ENDED[followUp.status]}: there is nothing to cancel.` };
      }
      return { id, status: "cancelled" };
    },
  };

  return [schedule, cancel];
}

/** The block for her `pending` follow-ups in a chat, soonest first; "" when there are none. */
export function followUpsBlock(
  pending: readonly Pick<FollowUp, "id" | "at" | "note" | "source">[],
  options: {
    /** The turn offers her cancel_follow_up, which the block's last line names. */
    readonly tools: boolean;
    readonly timeZone: string;
  },
): string {
  if (pending.length === 0) return "";
  return [
    FOLLOW_UPS_BLOCK_PREFIX,
    "你在这个聊天里约好了到时候自己先来找对方（以这里为准，比前面聊天记录里的新）：",
    ...pending.map(
      ({ id, at, note, source }) =>
        `${id}：${wallDay(at, options.timeZone)}，${note}` +
        (source === undefined ? "" : `（对方用模组 ${source.name} 约的）`),
    ),
    options.tools
      ? "时间到了你会自己先开口。同一件事别再约第二次；" +
        `对方说不用了，或者这件事已经聊过了，就用 ${CANCEL_FOLLOW_UP} 取消。`
      : "时间到了你会自己先开口。",
  ].join("\n");
}

function isFollowUpsBlock(message: unknown): boolean {
  return (
    isPlainObject(message) &&
    message.role === "developer" &&
    typeof message.content === "string" &&
    message.content.startsWith(FOLLOW_UPS_BLOCK_PREFIX)
  );
}

/** Whether a developer block is her follow-ups' block or a nudge on one. */
export function isFollowUpContext(content: string): boolean {
  return (
    content.startsWith(FOLLOW_UPS_BLOCK_PREFIX) ||
    content.startsWith(FOLLOW_UP_NUDGE_LEAD) ||
    content.startsWith(MOD_FOLLOW_UP_NUDGE_LEAD)
  );
}

/**
 * The block's provider for a turn of hers in chat `chatId`, listing the follow-ups of the persona
 * the turn runs as, while they are on: it takes out its earlier block, then puts the new one just
 * before the view's last user message (at the end when there is none), unless nothing is listed.
 * `tools`: the turn offers her follow-up tools.
 */
export function followUpsProvider(
  followUps: FollowUps,
  chatId: string,
  options: { readonly tools: boolean },
): PersonaParts["providers"][number] {
  return {
    label: "FollowUps",
    provider: {
      async onContext({ context, signal }) {
        const persona = activePersona().id;
        const pending = followUps.enabled()
          ? await raceAbort(followUps.pending(chatId, persona), signal)
          : [];
        const text = followUpsBlock(pending, { tools: options.tools, timeZone: personaTimeZone() });
        const messages = context.getMessages().filter((message) => !isFollowUpsBlock(message));
        if (text !== "") {
          const last = messages.findLastIndex(
            (message) => isPlainObject(message) && message.role === "user",
          );
          messages.splice(last === -1 ? messages.length : last, 0, {
            role: "developer",
            content: text,
          });
        }
        context.setMessages(messages);
      },
      errorMessage: (error) => `Follow-ups: ${errorText(error)}`,
    },
  };
}

/**
 * What her turn answers when her follow-ups in a chat come due, soonest first, all planned by one
 * hand: the notes, and when it fires FOLLOW_UP_LATE_AFTER_MS or more past the first one's time,
 * that time, so she knows it is later than planned. A mod's were the owner's asking, such as a
 * timer's: she may say what it is.
 */
export function followUpNudge(
  due: readonly Pick<FollowUp, "at" | "note" | "source">[],
  now: number,
  timeZone: string,
): string {
  const [first] = due;
  const late = first !== undefined && now - first.at >= FOLLOW_UP_LATE_AFTER_MS ? first : null;
  const notes = due.map(({ note }) => note.replace(/[\s。．.！!？?；;，,]+$/u, ""));
  const what = notes.length > 1 ? `，要聊这几件：${notes.join("；")}。` : `：${notes[0] ?? ""}。`;
  const when = late === null ? "这个时候" : `在 ${wallTime(late.at, timeZone)} `;
  const mod = first?.source?.name;
  const [lead, close] =
    mod === undefined
      ? [FOLLOW_UP_NUDGE_LEAD, "像平时聊天一样自然地开口，不要说这是提醒或者定时的。"]
      : [`${MOD_FOLLOW_UP_NUDGE_LEAD}${mod} 约你`, "像平时聊天一样自然地开口。"];
  return (
    `${lead}${when}来找对方${what}` +
    (late === null ? "" : "现在已经过了约好的时间，比原来晚了一些。") +
    close
  );
}
