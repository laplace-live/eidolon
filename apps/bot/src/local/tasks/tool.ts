// start_task, her one way to use the owner's computer, the line her persona prefix gives it, and the
// nudges her turns answer about a task. It hands her goal to the task manager, where the task runs
// at once, and answers; the task's end reaches the chat later, as her call's `final`.
import { isEnded } from "@eidolon/assistant";
import type { PermissionLevel } from "@eidolon/chat";
import { logger, TASK_KINDS } from "@eidolon/config";
import type { BackgroundTool } from "@eidolon/engine";
import type {
  AnswerTaskToolName,
  CheckTaskToolName,
  MessageTaskToolName,
  StartTaskFinal,
  StartTaskStarted,
  StartTaskToolName,
  StopTaskToolName,
  TaskProfile,
  TaskSnapshot,
} from "../api.ts";
import { type TaskInput, TaskRefused } from "./manager.ts";

export const START_TASK: StartTaskToolName = "start_task";
export const MESSAGE_TASK: MessageTaskToolName = "message_task";
export const STOP_TASK: StopTaskToolName = "stop_task";
export const CHECK_TASK: CheckTaskToolName = "check_task";
export const ANSWER_TASK: AnswerTaskToolName = "answer_task";

/**
 * Starts the task her call `callId` asks for: the manager's start, with that call as its origin.
 * `args` are her arguments as she gave them.
 */
export type StartTask = (
  input: TaskInput,
  callId: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<Pick<TaskSnapshot, "id">>;

/** How much of the worker's last text her call's `final` carries. */
const REPORT_MAX_CHARS = 4000;

/** How many of the files it wrote her call's `final` names: it stays in each later turn's view. */
const FILES_MAX = 50;

/** How each nudge about a task starts, before her call's id: a call's seed drops them by it. */
export const TASK_NUDGE_LEAD = `你用 ${START_TASK} 在电脑上做的事（调用 `;

/** What her tasks can do on this computer beyond files and the web, which her texts tell her. */
export interface TaskAbilities {
  /** Run commands: the manager's offersCommands. */
  readonly commands: boolean;
  /** The names of the owner's skills she may give a task: the manager's skillNames. */
  readonly skills?: readonly string[];
  /** How much the chat's tasks ask the owner, which her texts follow. */
  readonly permissions: PermissionLevel;
}

/** When a task stops to ask the owner, at each level, as her texts say it. */
const ASKS: Readonly<Record<PermissionLevel, string>> = {
  ask:
    "看东西、上网查资料、在任务文件夹里写文件，这些直接做；别的，比如运行会改动东西的命令或脚本、" +
    "改别处的文件、用对方接进来的工具，都会先停下来问对方，" +
    "对方点一下允许，或者直接在聊天里答应，就接着做。",
  auto:
    "平常的活直接就做了，不会来问；真有风险的（删对方的东西、往外发、花钱、改系统设置）" +
    "才会停下来问对方一句。",
  full: "这个聊天里对方给了完全权限，什么都不用问。",
};

/**
 * What her hint says of the app she and the owner chat in, while the built-in skills that change it
 * are on: she otherwise takes "an Eidolon mod" for a mod of whatever else the owner names, and
 * briefs a task to build it there, or to search the disk for something called eidolon. It names
 * the app as their medium, never as where she is, which her role keeps.
 */
function appHint(skills: readonly string[]): string {
  const mods = skills.includes("ui-mod");
  const look = skills.includes("customize-ui");
  if (!mods && !look) return "";
  return (
    "你和对方聊天用的这个应用叫 LAPLACE Eidolon（也叫 Eidolon）。" +
    (mods
      ? "对方说 Eidolon 的模组（mod），是给这个应用自己加东西：一个页面、主页上的一块、样式，" +
        "或者用 server.js 每次给你一段话和几个工具；对方要做或要装这种模组，就调用 start_task，" +
        "goal 里写明是给 Eidolon 这个应用做的，skills 填 ui-mod。"
      : "") +
    (look ? "对方要改这个应用的配色或侧边栏，就调用 start_task，skills 填 customize-ui。" : "")
  );
}

function startTaskSchema({
  commands,
  skills = [],
  permissions,
}: TaskAbilities): BackgroundTool["schema"] {
  const what = commands
    ? "在这台电脑上动手做一件事：写代码、做网页、写和改文件、找东西、整理文件、上网查资料、运行命令和程序" +
      "（跑测试、装依赖、用 git），也能打开文件、网页和软件给对方看，查看和操作对方的邮件、日历这些软件。" +
      "对方要你在电脑上做什么就调用，马上就开始做，不用先问能不能做。只有看图片的内容它做不到。"
    : "在这台电脑上动手做一件事：写代码、做网页、写和改文件、在文件夹里找东西、上网查资料。" +
      "对方要你在电脑上做这些时调用，马上就开始做，不用先问能不能做。" +
      "打开文件、网页或软件给对方看，运行程序或命令，删除、移动或重命名文件，看图片，" +
      "这些都做不到，别调用，直接跟对方说现在还做不到。";
  return {
    name: START_TASK,
    description:
      `${what}${ASKS[permissions]}活在后台做，做完结果会自己回来。` +
      "后台干活的只看得到最近几句聊天和这几个参数，所以要把要求写完整。",
    properties: {
      goal: {
        type: "string",
        description:
          "要做成什么，写完整：对方说过的要求、内容和细节都写进去，要交付什么、怎么算做好也写上",
      },
      folder: {
        type: "string",
        description:
          "在哪个文件夹里做：绝对路径或 ~ 开头。对方说了在哪儿就填哪儿；改现成的项目就填那个项目的文件夹；" +
          "要做出新东西就给它新起一个，例如 ~/Desktop/todo；" +
          "只是看看、查一查、开个软件，不产生文件的，就不填",
      },
      profile: {
        type: "string",
        enum: [...TASK_KINDS],
        description:
          "这是哪一类活：coding 是写代码、做网页或小程序、改代码；research 是上网查资料、比较、整理成报告；" +
          "quick 是几分钟就能做完的小活，比如写个清单、改几处文字、在文件夹里找东西；" +
          "三类都不像就选 other。拿不准就选最接近的",
      },
      // Only while the owner has a skill to name: an empty enum draws names no task has.
      ...(skills.length === 0
        ? {}
        : {
            skills: {
              type: "array",
              items: { type: "string", enum: [...skills] },
              description:
                "对方点名要你用的技能（skill），或者提示里说了该填的，照这里的名字填，可以填几个；" +
                "不然就不填，后台干活时会自己挑合适的",
            },
          }),
    },
    required: ["goal", "profile"],
  };
}

/**
 * Her `profile` as a kind of task with a model of its own; none for `other`. One that is missing or
 * no kind starts the task anyway, on Assistant Mode's own model: her chat tools aren't checked
 * against their schema, and starting the task matters more than where it runs.
 */
function profileOf(given: unknown): TaskProfile | undefined {
  const value = typeof given === "string" ? given.trim().toLowerCase() : given;
  if (value === "other") return undefined;
  const kind = TASK_KINDS.find((each) => each === value);
  if (kind !== undefined) return kind as TaskProfile;
  logger.warning(
    given === undefined || given === null
      ? "start_task came without a profile: the task runs on Assistant Mode's own model"
      : `start_task's profile ${JSON.stringify(given)} is no kind of task: it runs on Assistant Mode's own model`,
  );
  return undefined;
}

/**
 * Her `skills`, trimmed and each once; one name alone is taken as a list of one. The manager checks
 * them against the owner's skills, since her chat tools aren't checked against their schema.
 */
function skillsOf(given: unknown): string[] | string {
  if (given === undefined || given === null) return [];
  const names = typeof given === "string" ? [given] : given;
  if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) {
    return "start_task's skills is a list of skill names";
  }
  return [...new Set(names.map((name) => name.trim()).filter((name) => name !== ""))];
}

/** Her arguments as the manager takes them, or why they can't be; null stands for an absent field. */
function inputOf(args: Readonly<Record<string, unknown>>): TaskInput | string {
  const { goal, folder } = args;
  if (typeof goal !== "string") return "start_task needs a goal, as text";
  if (folder !== undefined && folder !== null && typeof folder !== "string") {
    return "start_task's folder is text";
  }
  const skills = skillsOf(args.skills);
  if (typeof skills === "string") return skills;
  const profile = profileOf(args.profile);
  return {
    goal,
    ...(folder ? { folder } : {}),
    ...(profile === undefined ? {} : { profile }),
    ...(skills.length === 0 ? {} : { skills }),
  };
}

/**
 * What `work` gives; a refusal the manager explains, such as a folder no task may work in, is an
 * error result she can tell the owner.
 */
export async function orRefusal<T>(work: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TaskRefused) return { error: error.message };
    throw error;
  }
}

/**
 * start_task over `start`, its description naming what her tasks can do. Her turn's interruption
 * never reaches the task.
 */
export function startTaskTool(start: StartTask, abilities: TaskAbilities): BackgroundTool {
  return {
    schema: startTaskSchema(abilities),
    cancelOnInterruption: false,
    timeoutSecs: null,
    async run({ arguments: args, callId }) {
      const input = inputOf(args);
      if (typeof input === "string") return { error: input };
      return orRefusal(async () => startedOf(await start(input, callId, args)));
    },
  };
}

/** Her call's `started` result, for the task it started or took up again. */
export function startedOf({ id }: Pick<TaskSnapshot, "id">): StartTaskStarted {
  return { task: id, status: "running" };
}

/** Her persona-prefix line for start_task, naming what her tasks can do. */
export function assistantPromptHint({ commands, skills = [], permissions }: TaskAbilities): string {
  const what = commands
    ? "你能直接用这台电脑做事：写代码、做网页、写和改文件、整理文件、上网查资料、运行命令和程序，" +
      "也能打开文件、网页和软件给对方看，查看和操作对方的邮件、日历这些软件，都是你自己动手。"
    : "你能直接用这台电脑做事：写代码、做网页、写和改文件、上网查资料，都是你自己动手。";
  const cannot = commands
    ? ""
    : "不过现在你在电脑上只会读写文件、上网看网页：打开文件、网页或软件给对方看，运行程序，" +
      "删除或移动文件，看图片，这些还做不到，对方要的话就直说，告诉对方文件在哪，" +
      `别为这些调用 ${START_TASK}。`;
  return (
    `${what}要用电脑就调用 ${START_TASK} 工具，这是你碰电脑的唯一方式，不要说自己用不了电脑。` +
    "对方要你做什么就直接开始，别先问能不能做、放在哪儿；真有只有对方才能定的，才先问一句。" +
    `${ASKS[permissions]}${cannot}` +
    "调用后就已经开始做了，说一句交给我就行；交出去的事别再调用一次，做完了结果会自己回来。" +
    appHint(skills)
  );
}

/**
 * What her report turn on her call `callId` answers: words of ours alone, since the worker's report,
 * which may quote a page it read, stays in that call's result.
 */
export function taskEndedNudge(callId: string): string {
  return (
    `${TASK_NUDGE_LEAD}${callId}）结束了，结果在那次调用的返回里。` +
    "用一两句话自然地告诉对方：做成了什么，或者卡在了哪儿；内容多就挑要紧的说，细节等对方问。" +
    "结果里要是有非得对方来定的事，就把它问清楚。"
  );
}

/**
 * What her reply on a call answers when task `callId` waits for the owner: a check_task result
 * beside it says what for.
 */
export function taskWaitingNudge(callId: string): string {
  return (
    `${TASK_NUDGE_LEAD}${callId}）停下来了，有一步要对方答应才能做，是什么看刚才 ${CHECK_TASK} 返回里的 card。` +
    "用一两句话自然地说清楚它要做什么，问对方行不行；别念路径和命令原文，也别自己替对方答应。"
  );
}

/**
 * What her reply on a verbose chat's call answers when task `callId`'s plan gets further. A count
 * here would be stale by the time she speaks, and nothing she sees names the step that finished.
 */
export function taskProgressNudge(callId: string): string {
  return (
    `${TASK_NUDGE_LEAD}${callId}）又往前做了一些。照「后台的活」里它那条的计划步数，` +
    "用一句话随口告诉对方现在做完几步了；具体是哪一步你看不到，别猜，也别念路径或文件名。"
  );
}

/** `text`, cut at REPORT_MAX_CHARS characters with a note. */
function cut(text: string): string {
  const chars = [...text];
  if (chars.length <= REPORT_MAX_CHARS) return text;
  const omitted = chars.length - REPORT_MAX_CHARS;
  return `${chars.slice(0, REPORT_MAX_CHARS).join("")}\n\n[... ${omitted} more characters truncated]`;
}

/**
 * Her call's `final` for a task that ended: the runtime's outcome, the worker's report or why it
 * failed, and the first files its tool log shows it wrote. Null while it is live.
 */
export function taskFinal(snapshot: TaskSnapshot): StartTaskFinal | null {
  const { status, outcome } = snapshot;
  if (!isEnded(status)) return null;
  let report = "";
  if (outcome?.status === "succeeded") report = outcome.report;
  else if (outcome?.status === "failed") report = outcome.error;
  const { written } = snapshot.files;
  return {
    status,
    report: cut(report),
    files: written.slice(0, FILES_MAX),
    ...(written.length > FILES_MAX ? { moreFiles: written.length - FILES_MAX } : {}),
    spentUsd: snapshot.spentUsd,
  };
}
