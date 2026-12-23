// What start_task's texts and schema tell her by what her tasks may do, how the nudges her turns
// answer are found again, and what start_task hands the manager.
import type { BackgroundTool } from "@eidolon/engine";
import { describe, expect, test } from "vitest";
import { type TaskInput, TaskRefused } from "../../src/local/tasks/manager.ts";
import { TASKS_BLOCK_NAME } from "../../src/local/tasks/status.ts";
import {
  assistantPromptHint,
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
const LEVELS = ["ask", "auto", "full"] as const;

const described = (abilities: TaskAbilities) =>
  startTaskTool(async () => ({ id: "t" }), abilities).schema;

describe("her text for start_task", () => {
  test("says when a task stops to ask, by the chat's permission level, and what she can't do with no shell", () => {
    const asks = { ask: "对方点一下允许", auto: "真有风险的", full: "什么都不用问" };
    for (const commands of [true, false]) {
      for (const permissions of LEVELS) {
        const abilities = { commands, permissions };
        for (const text of [assistantPromptHint(abilities), described(abilities).description]) {
          expect(LEVELS.filter((level) => text.includes(asks[level]))).toEqual([permissions]);
          expect(text.includes("运行命令和程序")).toBe(commands);
          expect(text.includes("还做不到")).toBe(!commands);
        }
      }
    }
  });

  test("asks for a goal and a kind, and for the owner's skills only when they have some, by name alone", () => {
    const { properties, required } = described(COMMANDS);
    expect(required).toEqual(["goal", "profile"]);
    expect(Object.keys(properties)).toEqual(["goal", "folder", "profile"]);
    expect(properties.profile).toMatchObject({
      type: "string",
      enum: ["quick", "coding", "research", "other"],
    });
    expect(described({ ...COMMANDS, skills: [] }).properties).toEqual(properties);
    const named = described({ ...COMMANDS, skills: ["house-style", "ship"] });
    expect(named.required).toEqual(required);
    expect(named.properties).toEqual({
      ...properties,
      skills: {
        type: "array",
        items: { type: "string", enum: ["house-style", "ship"] },
        description: expect.any(String),
      },
    });
  });

  test("the hint names the app she lives in, and the built-in skills that change it while they're on", () => {
    const hint = (skills: string[]) => assistantPromptHint({ ...COMMANDS, skills });
    const names = (skills: string[]) =>
      ["LAPLACE Eidolon", "ui-mod", "customize-ui"].filter((name) => hint(skills).includes(name));
    expect(names(["customize-ui", "persona-update", "ui-mod"])).toEqual([
      "LAPLACE Eidolon",
      "ui-mod",
      "customize-ui",
    ]);
    expect(names(["ui-mod"])).toEqual(["LAPLACE Eidolon", "ui-mod"]);
    expect(names(["customize-ui"])).toEqual(["LAPLACE Eidolon", "customize-ui"]);
    // Switched off, they go unnamed, and so does the app.
    expect(names(["persona-update"])).toEqual([]);
  });
});

describe("the nudges", () => {
  test("a task's plan getting further points her to the block by its name", () => {
    expect(taskProgressNudge("call_7")).toContain(`「${TASKS_BLOCK_NAME}」`);
  });

  test("all three start with the lead a call's seed drops them by, which chats have stored", () => {
    expect(TASK_NUDGE_LEAD).toBe("你用 start_task 在电脑上做的事（调用 ");
    for (const nudge of [taskEndedNudge("x"), taskWaitingNudge("x"), taskProgressNudge("x")]) {
      expect(nudge.startsWith(`${TASK_NUDGE_LEAD}x`)).toBe(true);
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
