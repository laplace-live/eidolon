// The skills a task's prompt has: the owner's, the shared folder's, the built-in ones and its
// folder's; those she names for it; and the switches and new skills of Settings.
import "../../../../packages/config/test/isolated-guard.ts";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { skillSwitchesPath } from "@eidolon/assistant";
import { dataHome, sharedSkillsDir } from "@eidolon/config";
import { afterEach, describe, expect, test } from "vitest";
import { ORIGIN, onDisk, reach, refused, says, taskBench, until } from "./tasks-harness.ts";

const bench = taskBench("auto");
const folder = (name: string) => join(bench.work, name);

/** What skill() writes in a SKILL.md, which read gives back as it is. */
const text = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nThe ${name} steps.\n`;
/** A SKILL.md in `dir`, named and described. */
function skill(dir: string, name: string, description: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), text(name, description));
}
/** How the worker's prompt opens `dir`'s skill, listed or carried whole. */
const opening = (name: string, from: string, dir: string) =>
  `<skill name="${name}" from="${from}" location="${join(realpathSync(dir), "SKILL.md")}">`;
const owner = (name: string) => join(dataHome(), "skills", name);
const shared = (name: string) => join(sharedSkillsDir(), name);
/** The manager's built-in folder, as the bench gives it. */
const builtin = (name: string) => join(dataHome(), "builtin-skills", name);
const message = (text: string) => ({ text, call: "call-2" });

afterEach(() => {
  rmSync(join(dataHome(), "skills"), { recursive: true, force: true });
  rmSync(sharedSkillsDir(), { recursive: true, force: true });
  rmSync(builtin(""), { recursive: true, force: true });
  rmSync(skillSwitchesPath(dataHome()), { force: true });
});

describe("a task's catalog", () => {
  test("lists the owner's skills and its folder's by location, as each run finds them", async () => {
    const notes = join(folder("site"), ".agents", "skills", "notes");
    skill(owner("house-style"), "house-style", "The owner's house style. Use for any page.");
    skill(notes, "notes", "Release notes for this repo.");
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "Skills", folder: folder("site") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    const [first] = bench.minds.for("Skills");
    expect(first?.system).toContain(
      `${opening("house-style", "owner", owner("house-style"))}The owner's house style. Use for any page.</skill>`,
    );
    expect(first?.system).toContain(
      `${opening("notes", "folder", notes)}Release notes for this repo.</skill>`,
    );

    skill(owner("tables"), "tables", "Tables in Markdown.");
    rmSync(notes, { recursive: true });
    await tasks.message(id, message("Go on."));
    await reach(tasks, id, "succeeded");
    const again = bench.minds.for("Skills")[1]?.system;
    expect(again).toContain(opening("tables", "owner", owner("tables")));
    expect(again).not.toContain('from="folder"');
  });

  test("is left out of a task with no skills", async () => {
    const tasks = await bench.booted();
    const { id } = await tasks.start({ goal: "No skills", folder: folder("none") }, ORIGIN);
    await reach(tasks, id, "succeeded");
    expect(bench.minds.for("No skills")[0]?.system).not.toContain("<skills>");
  });

  test("has an owner's skill rather than its folder's, or the built-in one, of the same name", async () => {
    skill(builtin("persona-update"), "persona-update", "Find a persona's new streams.");
    skill(owner("a-first"), "a-first", "Before it by name.");
    const tasks = await bench.booted();
    await until(() => tasks.skillNames().length === 2);
    expect(tasks.skillNames()).toEqual(["a-first", "persona-update"]);
    const { id } = await tasks.start(
      { goal: "Built in", folder: folder("built-in"), skills: ["persona-update"] },
      ORIGIN,
    );
    await reach(tasks, id, "succeeded");
    const system = bench.minds.for("Built in")[0]?.system ?? "";
    const named = opening("persona-update", "builtin", builtin("persona-update"));
    const entry = system.indexOf(`${named}Find a persona's new streams.</skill>`);
    expect(entry).toBeGreaterThan(-1);
    // The built-in ones lead.
    expect(entry).toBeLessThan(system.indexOf(opening("a-first", "owner", owner("a-first"))));
    expect(system).toContain(
      `${named}\n${text("persona-update", "Find a persona's new streams.")}\n</skill>`,
    );

    skill(owner("persona-update"), "persona-update", "The owner's own.");
    skill(join(folder("mine"), ".agents", "skills", "a-first"), "a-first", "A planted one.");
    const mine = await tasks.start({ goal: "Mine", folder: folder("mine") }, ORIGIN);
    await reach(tasks, mine.id, "succeeded");
    const own = bench.minds.for("Mine")[0]?.system ?? "";
    expect(own).toContain(
      `${opening("persona-update", "owner", owner("persona-update"))}The owner's own.</skill>`,
    );
    expect(own).not.toContain('from="builtin"');
    expect(own).not.toContain('from="folder"');
    expect(bench.logs.lines().some((line) => line.includes("shadowed by the owner's"))).toBe(true);
  });
});

describe("the skills she names", () => {
  test("are the owner's and the shared folder's switched on, as the latest scan found them", async () => {
    skill(owner("house-style"), "house-style", "The owner's house style.");
    skill(shared("ship"), "ship", "Ship a change.");
    skill(shared("house-style"), "house-style", "Another house style.");
    const tasks = bench.manager();
    await until(() => tasks.skillNames().length === 2);
    expect(tasks.skillNames()).toEqual(["house-style", "ship"]);
    await tasks.changeSkill("ship", false);
    expect(tasks.skillNames()).toEqual(["house-style"]);
    expect(JSON.parse(readFileSync(skillSwitchesPath(dataHome()), "utf8"))).toEqual({
      disabled: ["ship"],
    });
    skill(owner("tables"), "tables", "Tables.");
    await until(() => tasks.skillNames().includes("tables"));
  });

  test("are carried whole in every run's prompt, one that opts out of model use included, until switched off or gone", async () => {
    skill(owner("house-style"), "house-style", "The owner's house style.");
    const deploy =
      "---\nname: deploy\ndescription: Deploy it.\ndisable-model-invocation: true\n---\n\nRun deploy.sh.\n";
    mkdirSync(shared("deploy"), { recursive: true });
    writeFileSync(join(shared("deploy"), "SKILL.md"), deploy);
    skill(shared("audit"), "audit", "Audit a change.");
    bench.minds.script("Named", [says("Done."), says("Done again."), says("And again.")]);
    const tasks = await bench.booted();
    const { id } = await tasks.start(
      { goal: "Named", folder: folder("named"), skills: ["deploy", "audit"] },
      ORIGIN,
    );
    expect((await onDisk(id))?.skills).toEqual(["deploy", "audit"]);
    await reach(tasks, id, "succeeded");
    await tasks.message(id, message("Again."));
    await reach(tasks, id, "succeeded");
    const named = opening("deploy", "owner", shared("deploy"));
    for (const { system } of bench.minds.for("Named")) {
      expect(system).toContain(
        "<requested_skills>\nThe owner asked for these skills for this task: follow each one.",
      );
      expect(system).toContain(`${named}\n${deploy}\n</skill>`);
      // Not in the catalog: it opts out of model use.
      expect(system).not.toContain(`${named}Deploy it.</skill>`);
      expect(system).toContain(opening("house-style", "owner", owner("house-style")));
    }

    await tasks.changeSkill("deploy", false);
    rmSync(shared("audit"), { recursive: true });
    await tasks.message(id, message("Once more."));
    await reach(tasks, id, "succeeded");
    expect(bench.minds.for("Named")).toHaveLength(3);
    expect(bench.minds.for("Named")[2]?.system).not.toContain("<requested_skills>");
    expect(bench.logs.lines()).toContain(
      `WARNING Task ${id}: no longer has the skills it was given: deploy, audit`,
    );
  });

  test("start nothing when one is switched off or unknown, and she hears why", async () => {
    skill(owner("house-style"), "house-style", "The owner's house style.");
    skill(shared("ship"), "ship", "Ship a change.");
    const tasks = await bench.booted();
    await tasks.changeSkill("ship", false);
    const start = (skills: string[]) =>
      refused(tasks.start({ goal: "Refused", folder: folder("refused"), skills }, ORIGIN));
    const off = await start(["ship"]);
    expect([off.status, off.code, off.message]).toEqual([
      400,
      "unknown-skill",
      "The skill ship is switched off in Settings, so no task can use it.",
    ]);
    expect((await start(["house-style", "nope", "ship"])).message).toBe(
      "There is no skill named nope. The skills are house-style.",
    );
    expect(await tasks.list()).toEqual([]);
  });
});

describe("Settings", () => {
  test("sees each source's skills with their switches, what shadows what, and what was skipped", async () => {
    skill(owner("house-style"), "house-style", "The owner's house style.");
    skill(shared("house-style"), "house-style", "Another house style.");
    skill(shared("ship"), "ship", "Ship a change.");
    mkdirSync(shared("broken"), { recursive: true });
    writeFileSync(join(shared("broken"), "SKILL.md"), "---\nname: broken\n---\nNo description.\n");
    const elsewhere = join(folder("elsewhere"), "notes");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(
      join(elsewhere, "SKILL.md"),
      "---\nname: notes\ndescription: Notes.\ndisable-model-invocation: true\n---\nKeep notes.\n",
    );
    mkdirSync(owner(""), { recursive: true });
    symlinkSync(elsewhere, owner("notes"));
    skill(builtin("ship"), "ship", "Eidolon's way to ship.");
    skill(builtin("update"), "update", "Update a persona.");
    const tasks = bench.manager();
    await tasks.changeSkill("ship", false);
    const view = await tasks.skills();
    const ownPath = (name: string) => join(dataHome(), "skills", name);
    expect(view.sources).toEqual([
      { id: "eidolon", path: join(dataHome(), "skills") },
      { id: "shared", path: sharedSkillsDir() },
      { id: "builtin", path: join(dataHome(), "builtin-skills") },
    ]);
    expect(view.skills).toEqual([
      {
        name: "house-style",
        description: "The owner's house style.",
        source: "eidolon",
        folder: ownPath("house-style"),
        enabled: true,
        nameable: true,
        problems: [],
      },
      {
        name: "house-style",
        description: "Another house style.",
        source: "shared",
        folder: shared("house-style"),
        enabled: true,
        shadowedBy: ownPath("house-style"),
        problems: [],
      },
      {
        name: "notes",
        description: "Notes.",
        source: "eidolon",
        folder: ownPath("notes"),
        linksTo: realpathSync(elsewhere),
        enabled: true,
        onlyWhenNamed: true,
        nameable: true,
        problems: [],
      },
      {
        name: "ship",
        description: "Ship a change.",
        source: "shared",
        folder: shared("ship"),
        enabled: false,
        problems: [],
      },
      {
        name: "ship",
        description: "Eidolon's way to ship.",
        source: "builtin",
        folder: builtin("ship"),
        enabled: false,
        shadowedBy: shared("ship"),
        problems: [],
      },
      {
        name: "update",
        description: "Update a persona.",
        source: "builtin",
        folder: builtin("update"),
        enabled: true,
        nameable: true,
        problems: [],
      },
    ]);
    expect(view.skipped).toEqual([
      { path: join(shared("broken"), "SKILL.md"), message: "description is required" },
    ]);
    expect(view.errors).toEqual([]);
    expect((await refused(tasks.changeSkill("nope", true))).code).toBe("unknown-skill");
    writeFileSync(skillSwitchesPath(dataHome()), "{");
    const damaged = await tasks.skills();
    expect(damaged.errors).toEqual([
      "skills.json isn't JSON, so every skill is on until it's fixed or a switch is changed, which writes it anew",
    ]);
    expect(damaged.skills.every((each) => each.enabled)).toBe(true);
  });

  test("writes the owner a new skill, refused when its name or text won't do", async () => {
    const tasks = bench.manager();
    const view = await tasks.createSkill({
      name: "house-style",
      description: 'Our "house" style:\nfor every page.',
      instructions: "\n# House style\n\nSet Georgia.\n\n",
    });
    expect(view.skills.map(({ name, description, source }) => [name, description, source])).toEqual(
      [["house-style", 'Our "house" style: for every page.', "eidolon"]],
    );
    expect(readFileSync(join(owner("house-style"), "SKILL.md"), "utf8")).toBe(
      '---\nname: house-style\ndescription: "Our \\"house\\" style: for every page."\n---\n\n# House style\n\nSet Georgia.\n',
    );
    expect(tasks.skillNames()).toEqual(["house-style"]);
    const again = await refused(
      tasks.createSkill({ name: "house-style", description: "Again.", instructions: "Again." }),
    );
    expect([again.status, again.code]).toEqual([409, "skill-exists"]);
    for (const [input, message] of [
      [{ name: "", description: "D.", instructions: "I." }, "A skill needs a name"],
      [
        { name: "House Style", description: "D.", instructions: "I." },
        "Its name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)",
      ],
      [{ name: "notes", description: " \n", instructions: "I." }, "A skill needs a description"],
      [
        { name: "notes", description: "x".repeat(1025), instructions: "I." },
        "A description is 1024 characters at most",
      ],
      [{ name: "notes", description: "D.", instructions: "  " }, "A skill needs instructions"],
    ] as const) {
      const bad = await refused(tasks.createSkill(input));
      expect([bad.status, bad.code, bad.message]).toEqual([400, "bad-request", message]);
    }
    expect(existsSync(owner("notes"))).toBe(false);
  });

  test("a write that fails leaves no folder behind, so the next try writes the skill", async () => {
    const tasks = bench.manager();
    const input = { name: "notes", description: "Notes.", instructions: "Keep notes." };
    mkdirSync(owner(""), { recursive: true });
    // Folders made now can't be written in: the SKILL.md write fails after its folder is made.
    const umask = process.umask(0o277);
    try {
      await expect(tasks.createSkill(input)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      process.umask(umask);
    }
    expect(readdirSync(owner(""))).toEqual([]);
    const view = await tasks.createSkill(input);
    expect(view.skills.map((each) => each.name)).toEqual(["notes"]);
    expect(readdirSync(owner(""))).toEqual(["notes"]);
  });

  test("past the 150 names she can give, marks those she can name and those she can't", async () => {
    for (let i = 0; i < 152; i++) {
      const name = `s${String(i).padStart(3, "0")}`;
      skill(shared(name), name, `Skill ${name}.`);
    }
    const tasks = bench.manager();
    const view = await tasks.skills();
    expect(tasks.skillNames()).toHaveLength(150);
    expect(tasks.skillNames()).toEqual(
      view.skills.filter((each) => each.nameable).map((each) => each.name),
    );
    expect(view.skills.filter((each) => each.unnameable).map((each) => each.name)).toEqual([
      "s150",
      "s151",
    ]);
    // Most are left out of the catalog too: it holds about 4,500 tokens of them.
    expect(view.skills.find((each) => each.name === "s151")?.unlisted).toBe(true);
  });
});
