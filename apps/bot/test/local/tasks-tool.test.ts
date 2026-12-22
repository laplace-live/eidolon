// start_task's prompt text, the nudges her turns answer, and what start_task hands the manager. The
// Chinese is live prompt text: these hold it word for word.
import type { BackgroundTool } from "@eidolon/engine";
import { describe, expect, test } from "vitest";
import { type TaskInput, TaskRefused } from "../../src/local/tasks/manager.ts";
import { TASKS_BLOCK_NAME } from "../../src/local/tasks/status.ts";
import {
  assistantPromptHint,
  START_TASK,
  type StartTask,
  startTaskTool,
  TASK_NUDGE_LEAD,
  type TaskAbilities,
  taskEndedNudge,
  taskProgressNudge,
  taskWaitingNudge,
} from "../../src/local/tasks/tool.ts";
import { captureLogs } from "../fakes.ts";

const effects = {} as Parameters<BackgroundTool["run"]>[1];

const COMMANDS: TaskAbilities = { commands: true, permissions: "auto" };
const NO_COMMANDS: TaskAbilities = { commands: false, permissions: "auto" };
const LEVELS = ["ask", "auto", "full"] as const;

const ASKS = {
  ask:
    "看东西、上网查资料、在任务文件夹里写文件，这些直接做；别的，比如运行会改动东西的命令或脚本、" +
    "改别处的文件、用对方接进来的工具，都会先停下来问对方，" +
    "对方点一下允许，或者直接在聊天里答应，就接着做。",
  auto:
    "平常的活直接就做了，不会来问；真有风险的（删对方的东西、往外发、花钱、改系统设置）" +
    "才会停下来问对方一句。",
  full: "这个聊天里对方给了完全权限，什么都不用问。",
};

const HINT_TAIL =
  "调用后就已经开始做了，说一句交给我就行；交出去的事别再调用一次，做完了结果会自己回来。";

const described = (abilities: TaskAbilities) =>
  startTaskTool(async () => ({ id: "t" }), abilities).schema;

describe("her text for start_task", () => {
  test("the hint has her start at once, and follows the chat's permission level", () => {
    for (const permissions of LEVELS) {
      expect(assistantPromptHint({ commands: true, permissions })).toBe(
        "你能直接用这台电脑做事：写代码、做网页、写和改文件、整理文件、上网查资料、运行命令和程序，" +
          "也能打开文件、网页和软件给对方看，查看和操作对方的邮件、日历这些软件，都是你自己动手。" +
          "要用电脑就调用 start_task 工具，这是你碰电脑的唯一方式，不要说自己用不了电脑。" +
          "对方要你做什么就直接开始，别先问能不能做、放在哪儿；真有只有对方才能定的，才先问一句。" +
          ASKS[permissions] +
          HINT_TAIL,
      );
    }
  });

  test("with no shell on the computer, the hint says what she can't do there", () => {
    expect(assistantPromptHint(NO_COMMANDS)).toBe(
      "你能直接用这台电脑做事：写代码、做网页、写和改文件、上网查资料，都是你自己动手。" +
        "要用电脑就调用 start_task 工具，这是你碰电脑的唯一方式，不要说自己用不了电脑。" +
        "对方要你做什么就直接开始，别先问能不能做、放在哪儿；真有只有对方才能定的，才先问一句。" +
        ASKS.auto +
        "不过现在你在电脑上只会读写文件、上网看网页：打开文件、网页或软件给对方看，运行程序，" +
        "删除或移动文件，看图片，这些还做不到，对方要的话就直说，告诉对方文件在哪，" +
        "别为这些调用 start_task。" +
        HINT_TAIL,
    );
  });

  test("its description says what it does, when it asks, and what the worker sees", () => {
    const tail =
      "活在后台做，做完结果会自己回来。" +
      "后台干活的只看得到最近几句聊天和这几个参数，所以要把要求写完整。";
    expect(described(COMMANDS).name).toBe(START_TASK);
    for (const permissions of LEVELS) {
      expect(described({ commands: true, permissions }).description).toBe(
        "在这台电脑上动手做一件事：写代码、做网页、写和改文件、找东西、整理文件、上网查资料、运行命令和程序" +
          "（跑测试、装依赖、用 git），也能打开文件、网页和软件给对方看，查看和操作对方的邮件、日历这些软件。" +
          "对方要你在电脑上做什么就调用，马上就开始做，不用先问能不能做。只有看图片的内容它做不到。" +
          ASKS[permissions] +
          tail,
      );
    }
    expect(described(NO_COMMANDS).description).toBe(
      "在这台电脑上动手做一件事：写代码、做网页、写和改文件、在文件夹里找东西、上网查资料。" +
        "对方要你在电脑上做这些时调用，马上就开始做，不用先问能不能做。" +
        "打开文件、网页或软件给对方看，运行程序或命令，删除、移动或重命名文件，看图片，" +
        "这些都做不到，别调用，直接跟对方说现在还做不到。" +
        ASKS.auto +
        tail,
    );
  });

  test("she names each task's kind, in words of the work alone: never a model or a cost", () => {
    for (const abilities of [COMMANDS, NO_COMMANDS]) {
      const schema = described(abilities);
      expect(schema.required).toEqual(["goal", "profile"]);
      expect(Object.keys(schema.properties)).toEqual(["goal", "folder", "profile"]);
      expect(schema.properties.profile).toEqual({
        type: "string",
        enum: ["quick", "coding", "research", "other"],
        description:
          "这是哪一类活：coding 是写代码、做网页或小程序、改代码；research 是上网查资料、比较、整理成报告；" +
          "quick 是几分钟就能做完的小活，比如写个清单、改几处文字、在文件夹里找东西；" +
          "三类都不像就选 other。拿不准就选最接近的",
      });
    }
  });

  test("she names the owner's skills only when the owner has some, by name alone", () => {
    for (const abilities of [COMMANDS, NO_COMMANDS]) {
      expect(Object.keys(described({ ...abilities, skills: [] }).properties)).not.toContain(
        "skills",
      );
      const schema = described({ ...abilities, skills: ["house-style", "ship"] });
      expect(schema.required).toEqual(["goal", "profile"]);
      expect(Object.keys(schema.properties)).toEqual(["goal", "folder", "profile", "skills"]);
      expect(schema.properties.skills).toEqual({
        type: "array",
        items: { type: "string", enum: ["house-style", "ship"] },
        description:
          "对方点名要你用的技能（skill），或者提示里说了该填的，照这里的名字填，可以填几个；" +
          "不然就不填，后台干活时会自己挑合适的",
      });
    }
  });

  test("the hint names the app she lives in, and the built-in skills that change it while they're on", () => {
    const app = "你和对方聊天用的这个应用叫 LAPLACE Eidolon（也叫 Eidolon）。";
    const mods =
      "对方说 Eidolon 的模组（mod），是给这个应用自己加东西：一个页面、主页上的一块、样式，" +
      "或者用 server.js 每次给你一段话和几个工具；对方要做或要装这种模组，就调用 start_task，" +
      "goal 里写明是给 Eidolon 这个应用做的，skills 填 ui-mod。";
    const look = "对方要改这个应用的配色或侧边栏，就调用 start_task，skills 填 customize-ui。";
    const hint = (skills: string[]) => assistantPromptHint({ ...COMMANDS, skills });
    expect(hint(["customize-ui", "persona-update", "ui-mod"])).toBe(
      `${assistantPromptHint(COMMANDS)}${app}${mods}${look}`,
    );
    expect(hint(["ui-mod"]).endsWith(`${HINT_TAIL}${app}${mods}`)).toBe(true);
    expect(hint(["customize-ui"]).endsWith(`${HINT_TAIL}${app}${look}`)).toBe(true);
    // Switched off, they go unnamed.
    expect(hint(["persona-update"])).toBe(assistantPromptHint(COMMANDS));
  });
});

describe("the nudges", () => {
  test("a task's end: what it did, and what only the owner can settle", () => {
    expect(taskEndedNudge("call_7")).toBe(
      "你用 start_task 在电脑上做的事（调用 call_7）结束了，结果在那次调用的返回里。" +
        "用一两句话自然地告诉对方：做成了什么，或者卡在了哪儿；内容多就挑要紧的说，细节等对方问。" +
        "结果里要是有非得对方来定的事，就把它问清楚。",
    );
  });

  test("a task's question, on a call: she asks it aloud, and never answers it herself", () => {
    expect(taskWaitingNudge("call_7")).toBe(
      "你用 start_task 在电脑上做的事（调用 call_7）停下来了，有一步要对方答应才能做，" +
        "是什么看刚才 check_task 返回里的 card。用一两句话自然地说清楚它要做什么，问对方行不行；" +
        "别念路径和命令原文，也别自己替对方答应。",
    );
  });

  test("her task's plan getting further, on a verbose call: the block's count, never which step", () => {
    expect(taskProgressNudge("call_7")).toBe(
      "你用 start_task 在电脑上做的事（调用 call_7）又往前做了一些。照「后台的活」里它那条的计划步数，" +
        "用一句话随口告诉对方现在做完几步了；具体是哪一步你看不到，别猜，也别念路径或文件名。",
    );
  });

  test("the plan's points her to the block by its name, and only its call varies", () => {
    expect(taskProgressNudge("call_7")).toContain(`「${TASKS_BLOCK_NAME}」`);
    expect(taskProgressNudge("call_7").replace("call_7", "call_8")).toBe(
      taskProgressNudge("call_8"),
    );
  });

  test("all three start with the lead a call's seed drops them by", () => {
    expect(TASK_NUDGE_LEAD).toBe("你用 start_task 在电脑上做的事（调用 ");
    for (const nudge of [taskEndedNudge("x"), taskWaitingNudge("x"), taskProgressNudge("x")]) {
      expect(nudge.startsWith(TASK_NUDGE_LEAD)).toBe(true);
    }
  });
});

describe("start_task", () => {
  test("hands the manager her brief, her call's id and her arguments as she gave them", async () => {
    const seen: Parameters<StartTask>[] = [];
    const tool = startTaskTool(async (...args) => {
      seen.push(args);
      return { id: "t1" };
    }, COMMANDS);
    const args = {
      goal: "写一个网页",
      folder: "~/site",
      profile: "coding",
      extra: 1,
    };
    const result = await tool.run(
      {
        arguments: args,
        callId: "call_1",
        context: {} as never,
        signal: new AbortController().signal,
      },
      effects,
    );
    expect(result).toEqual({ task: "t1", status: "running" });
    expect(seen).toEqual([
      [{ goal: "写一个网页", folder: "~/site", profile: "coding" }, "call_1", args],
    ]);
  });

  test("a profile is lowercased; other, one that is no kind, or none starts the task on the default, the last two with a warning", async () => {
    const logs = captureLogs();
    try {
      const profiles: unknown[] = [];
      const tool = startTaskTool(async (input) => {
        profiles.push(input.profile);
        return { id: "t1" };
      }, COMMANDS);
      for (const profile of [" Research ", "quick", "other", "OTHER", "编程", 3, null, undefined]) {
        await tool.run(
          {
            arguments: { goal: "写一个网页", folder: "~/site", profile },
            callId: "call_1",
            context: {} as never,
            signal: new AbortController().signal,
          },
          effects,
        );
      }
      expect(profiles).toEqual([
        "research",
        "quick",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(logs.lines()).toEqual([
        `WARNING start_task's profile "编程" is no kind of task: it runs on Assistant Mode's own model`,
        "WARNING start_task's profile 3 is no kind of task: it runs on Assistant Mode's own model",
        "WARNING start_task came without a profile: the task runs on Assistant Mode's own model",
        "WARNING start_task came without a profile: the task runs on Assistant Mode's own model",
      ]);
    } finally {
      logs.restore();
    }
  });

  test("her skills reach the manager trimmed and each once, one name as a list of one; anything but names is no start", async () => {
    const given: unknown[] = [];
    const tool = startTaskTool(async (input) => {
      given.push(input.skills);
      return { id: "t1" };
    }, COMMANDS);
    const run = (skills: unknown) =>
      tool.run(
        {
          arguments: { goal: "写一个网页", folder: "~/site", profile: "coding", skills },
          callId: "call_1",
          context: {} as never,
          signal: new AbortController().signal,
        },
        effects,
      );
    for (const skills of [[" ship ", "house-style", "ship", ""], "ship", [], null, undefined]) {
      expect(await run(skills)).toEqual({ task: "t1", status: "running" });
    }
    expect(given).toEqual([["ship", "house-style"], ["ship"], undefined, undefined, undefined]);
    for (const skills of [7, ["ship", 7], { name: "ship" }]) {
      expect(await run(skills)).toEqual({ error: "start_task's skills is a list of skill names" });
    }
    expect(given).toHaveLength(5);
  });

  test("needs a goal; no folder, null or empty, is left to the manager", async () => {
    const given: TaskInput[] = [];
    const tool = startTaskTool(async (input) => {
      given.push(input);
      return { id: "t1" };
    }, COMMANDS);
    const run = (args: Record<string, unknown>) =>
      tool.run(
        {
          arguments: { profile: "other", ...args },
          callId: "call_1",
          context: {} as never,
          signal: new AbortController().signal,
        },
        effects,
      );
    for (const folder of [undefined, null, ""]) await run({ goal: "打开我的邮件", folder });
    expect(given).toEqual([
      { goal: "打开我的邮件" },
      { goal: "打开我的邮件" },
      { goal: "打开我的邮件" },
    ]);
    expect(await run({})).toEqual({ error: "start_task needs a goal, as text" });
    expect(await run({ goal: "x", folder: 7 })).toEqual({ error: "start_task's folder is text" });
    expect(given).toHaveLength(3);
  });

  test("a refusal the manager explains is a result she can tell; anything else fails the call", async () => {
    const failing = (error: Error) =>
      startTaskTool(async () => {
        throw error;
      }, COMMANDS).run(
        {
          arguments: { goal: "x", folder: "/", profile: "other" },
          callId: "call_1",
          context: {} as never,
          signal: new AbortController().signal,
        },
        effects,
      );
    expect(await failing(new TaskRefused(400, "invalid-path", "No task may work there"))).toEqual({
      error: "No task may work there",
    });
    await expect(failing(new Error("disk full"))).rejects.toThrow("disk full");
  });
});
