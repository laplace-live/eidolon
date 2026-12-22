// The 后台的活 block: her tasks in a chat, rebuilt at each of her turns there and set just before the
// line she answers. It holds runtime facts and her own words alone: what the worker wrote may quote
// a page it read, so her view holds it only as tool output (check_task, her calls' finals).
import { homedir } from "node:os";
import { isLive } from "@eidolon/assistant";
import type { ParticipantId } from "@eidolon/chat";
import { activePersona, errorText, isPlainObject, raceAbort } from "@eidolon/config";
import type { PersonaParts } from "@eidolon/engine";
import { STEER_PREFIX, type TaskAction, type TaskSnapshot } from "../api.ts";
import type { TaskManager } from "./manager.ts";
import { doneOf } from "./milestones.ts";
import { homed } from "./places.ts";
import { ANSWER_TASK, CHECK_TASK, MESSAGE_TASK, START_TASK, STOP_TASK } from "./tool.ts";

export const TASKS_BLOCK_NAME = "后台的活";
/** How the block starts: its provider, and a call's seed, find it by this. */
export const TASKS_BLOCK_PREFIX = `${TASKS_BLOCK_NAME}：`;

const LINES_MAX = 5;
/** The ended tasks she has told of that stay listed, for her to take up again. */
const TOLD_MAX = 3;
const GOAL_CHARS = 30;
const FOLDER_CHARS = 60;

/** The worker's tools, as she would say what it was doing. */
const ACTIONS: Readonly<Record<string, string>> = {
  read: "读文件",
  write: "写文件",
  edit: "改文件",
  ls: "看文件夹",
  find: "找文件",
  grep: "在文件里搜",
  bash: "运行命令",
  powershell: "运行命令",
  bash_output: "看命令的输出",
  bash_kill: "停掉命令",
  web_fetch: "上网看网页",
  web_search: "上网搜索",
  todo: "排计划",
  codemode: "跑脚本",
};

/** A task of hers and its number in the chat, which her task tools take. */
export interface NumberedTask {
  readonly n: number;
  readonly snapshot: TaskSnapshot;
}

/** Persona `persona`'s tasks in chat `chatId`, ended ones too, numbered from 1 as they started. */
export function herTasks(
  snapshots: readonly TaskSnapshot[],
  chatId: string,
  persona: ParticipantId,
): NumberedTask[] {
  return snapshots
    .filter(({ chat }) => chat?.id === chatId && chat.persona === persona)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map((snapshot, at) => ({ n: at + 1, snapshot }));
}

/** Her lines the task's run hasn't read yet. */
export function unreadOf(snapshot: TaskSnapshot): number {
  return snapshot.inbox?.filter((line) => line.startsWith(STEER_PREFIX)).length ?? 0;
}

const usd = (amount: number): string => `$${amount.toFixed(2)}`;

/** `text` cut at `max` characters. */
export function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

/** `text` on one line, cut at `max` characters. */
export function clip(text: string, max: number): string {
  return cut(text.replace(/\s+/g, " ").trim(), max);
}

function progress({ todo, files, step, background, spentUsd }: TaskSnapshot): string {
  const parts: string[] = [];
  if (todo !== undefined && todo.length > 0) {
    parts.push(`计划 ${todo.length} 步做完 ${doneOf(todo)} 步`);
  }
  if (files.written.length > 0) parts.push(`写了 ${files.written.length} 个文件`);
  if (step !== undefined) {
    parts.push(`刚才在${Object.hasOwn(ACTIONS, step.tool) ? ACTIONS[step.tool] : "用工具"}`);
  }
  if (background !== undefined && background.length > 0) {
    parts.push(`后台有 ${background.length} 条命令在跑`);
  }
  if (spentUsd > 0) parts.push(`花了 ${usd(spentUsd)}`);
  return parts.map((part) => `，${part}`).join("");
}

/** What a task waits for the owner to allow, as she would say it. */
const WAITS_TO: Readonly<Record<TaskAction["kind"], string>> = {
  command: "运行一条命令",
  script: "运行一段脚本",
  write: "改任务文件夹外面的一个文件",
  mcp: "用一个外接的工具",
  fetch: "打开一个网页",
};

function waitingPhrase({ pending, spentUsd }: TaskSnapshot): string {
  return pending?.kind === "approval"
    ? `停着，在等对方答应它${WAITS_TO[pending.action.kind]}`
    : `停着，已经花了 ${usd(spentUsd)}，在等对方说要不要接着做`;
}

function phrase(snapshot: TaskSnapshot): string {
  const told = snapshot.reported === true;
  switch (snapshot.status) {
    case "running":
      return `正在做${progress(snapshot)}`;
    case "waiting":
      return waitingPhrase(snapshot);
    case "interrupted":
      return "中断了，程序重启时停在半路，对方点一下继续就接着做";
    case "succeeded":
      return told ? "做完了" : "刚做完，结果会出现在那次调用的返回里";
    case "failed":
      return told ? "没做成" : "刚失败了，原因会出现在那次调用的返回里";
    case "cancelled":
      return "被停掉了";
  }
}

function lineOf({ n, snapshot }: NumberedTask, home: string): string {
  const { brief, chat, status } = snapshot;
  const unread = isLive(status) ? unreadOf(snapshot) : 0;
  const folder = clip(homed(brief.folder, home), FOLDER_CHARS);
  return (
    `任务${n}「${clip(brief.goal, GOAL_CHARS)}」（调用 ${chat?.call ?? ""}，在 ${folder}）：` +
    `${phrase(snapshot)}${unread > 0 ? `；你转告的话还有 ${unread} 句没送到` : ""}。`
  );
}

export interface TasksBlockOptions {
  /** The names of the tools the turn offers her, whose use the block's last line tells. */
  readonly tools: ReadonlySet<string>;
  /** Shown as ~ at a folder's start. */
  readonly home: string;
}

/** The block's last line: what she does with it, by the tools her turn offers. */
function usage(tools: ReadonlySet<string>): string {
  const has = (tool: string, text: string): string => (tools.has(tool) ? text : "");
  return (
    "对方问进度就照这里说" +
    has(CHECK_TASK, `，要具体的计划、文件或刚才那一步就调用 ${CHECK_TASK} 看`) +
    "。" +
    has(
      MESSAGE_TASK,
      `对方要改要求、加要求、要它接着做，或者要在做完的上面接着改，就用 ${MESSAGE_TASK} 带话，别重开。`,
    ) +
    has(STOP_TASK, `明确说不要了才用 ${STOP_TASK}。`) +
    has(
      ANSWER_TASK,
      "在等对方答应的，它要做什么就显示在对方眼前：对方说可以或者不行，" +
        `就直接用 ${ANSWER_TASK} 转达，别再问一遍；你不能替对方答应。`,
    )
  );
}

/**
 * The block for her numbered `tasks`: each live one, then each ended one not yet reported, then
 * the last ones that ended, at most five in all, the newest kept; "" when there are none.
 */
export function tasksBlock(tasks: readonly NumberedTask[], options: TasksBlockOptions): string {
  if (tasks.length === 0) return "";
  const live = tasks.filter(({ snapshot }) => isLive(snapshot.status));
  const ended = tasks
    .filter(({ snapshot }) => !isLive(snapshot.status))
    .sort((a, b) => (a.snapshot.endedAt ?? 0) - (b.snapshot.endedAt ?? 0));
  const untold = ended.filter(({ snapshot }) => snapshot.reported !== true);
  const told = ended.filter(({ snapshot }) => snapshot.reported === true).slice(-TOLD_MAX);
  const kept = new Set(
    [live, untold, told].flatMap((each) => each.toReversed()).slice(0, LINES_MAX),
  );
  const more = tasks.length - kept.size;
  return [
    TASKS_BLOCK_PREFIX,
    `你在这个聊天里用 ${START_TASK} 在电脑上做的事，现在是这样（以这里为准，比前面聊天记录里的新）：`,
    ...tasks.filter((each) => kept.has(each)).map((each) => lineOf(each, options.home)),
    ...(more > 0 ? [`还有 ${more} 个更早的没列出来。`] : []),
    usage(options.tools),
  ].join("\n");
}

function isTasksBlock(message: unknown): boolean {
  return (
    isPlainObject(message) &&
    message.role === "developer" &&
    typeof message.content === "string" &&
    message.content.startsWith(TASKS_BLOCK_PREFIX)
  );
}

/**
 * The block's provider for a turn of hers in chat `chatId` that offers her `tools`, listing the
 * tasks of the persona the turn runs as: it takes out its earlier block, then puts the new one just
 * before the view's last user message (at the end when there is none), unless nothing is listed.
 */
export function tasksStatusProvider(
  tasks: Pick<TaskManager, "list">,
  chatId: string,
  tools: ReadonlySet<string> = new Set(),
): PersonaParts["providers"][number] {
  const home = homedir();
  return {
    label: "TasksStatus",
    provider: {
      async onContext({ context, signal }) {
        const persona = activePersona().id;
        const snapshots = await raceAbort(tasks.list({ chat: chatId }), signal);
        const text = tasksBlock(herTasks(snapshots, chatId, persona), { tools, home });
        const messages = context.getMessages().filter((message) => !isTasksBlock(message));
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
      errorMessage: (error) => `Tasks status: ${errorText(error)}`,
    },
  };
}
