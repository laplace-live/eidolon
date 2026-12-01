// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/test/skills.test.ts@ac78a60
//
// pi's loader cases, on skills written to temporary folders rather than pi's fixtures; the two
// sources, the line fallback, the limits, links, clashes and the catalog's budget are this
// package's own.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { estimateTokens } from "@eidolon/engine";
import { afterEach, describe, expect, test } from "vitest";
import {
  catalogOf,
  loadSkills,
  type Skill,
  type SkillProblem,
  scanSkills,
  skillEntry,
  skillNames,
  skillSwitchesPath,
  skillsDir,
} from "../src/skills.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";

afterEach(removeTempFolders);

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** A SKILL.md in `dir` with `frontmatter` between its --- lines; its path. */
function writeSkill(dir: string, frontmatter: string, body = "# Instructions\n"): string {
  const path = join(dir, "SKILL.md");
  write(path, `---\n${frontmatter}\n---\n\n${body}`);
  return path;
}

/** A data home, with the owner's skills folder, and a task folder, none of them made yet. */
async function places(): Promise<{
  home: string;
  owner: string;
  shared: string;
  folder: string;
  root: string;
}> {
  const root = await tempFolder();
  const home = join(root, "home", ".laplace", "eidolon");
  return {
    home,
    owner: skillsDir(home),
    shared: join(root, "home", ".agents", "skills"),
    folder: join(root, "home", "proj"),
    root,
  };
}

function messages(problems: readonly SkillProblem[]): string[] {
  return problems.map((problem) => problem.message);
}

describe("loadSkills", () => {
  test("should load a valid skill", async () => {
    const { home, owner } = await places();
    const dir = join(owner, "valid-skill");
    writeSkill(dir, "name: valid-skill\ndescription: A valid skill for testing purposes.");
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [
        {
          name: "valid-skill",
          description: "A valid skill for testing purposes.",
          source: "owner",
          dir,
        },
      ],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [],
    });
  });

  test("should allow names that don't match parent directory", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "name-mismatch"),
      "name: different-name\ndescription: A skill with a name that doesn't match the directory.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["different-name"]);
    expect(problems).toEqual([]);
  });

  test("should use parent directory name when name not in frontmatter", async () => {
    const { home, owner } = await places();
    writeSkill(join(owner, "valid-skill"), "description: A valid skill for testing purposes.");
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["valid-skill"]);
    expect(problems).toEqual([]);
  });

  test("should warn when name contains invalid characters", async () => {
    const { home, owner } = await places();
    const path = writeSkill(
      join(owner, "invalid-name-chars"),
      "name: Invalid_Name\ndescription: A skill with invalid characters in the name.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["Invalid_Name"]);
    expect(problems).toEqual([
      {
        path,
        message: "name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)",
        skipped: false,
      },
    ]);
  });

  test("should warn when name exceeds 64 characters", async () => {
    const { home, owner } = await places();
    const name =
      "this-is-a-very-long-skill-name-that-exceeds-the-sixty-four-character-limit-set-by-the-standard";
    writeSkill(
      join(owner, "long-name"),
      `name: ${name}\ndescription: A skill with a name that exceeds 64 characters.`,
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual([name]);
    expect(messages(problems)).toEqual([`name exceeds 64 characters (${name.length})`]);
  });

  test("should warn when name contains consecutive hyphens", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "consecutive-hyphens"),
      "name: bad--name\ndescription: A skill with consecutive hyphens in the name.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["bad--name"]);
    expect(messages(problems)).toEqual(["name must not contain consecutive hyphens"]);
  });

  test("should warn and skip skill when description is missing, or the frontmatter with it", async () => {
    const { home, owner } = await places();
    const missing = writeSkill(join(owner, "missing-description"), "name: missing-description");
    const bare = join(owner, "no-frontmatter", "SKILL.md");
    write(bare, "# No Frontmatter\n\nThis skill has no YAML frontmatter at all.\n");
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [
        { path: missing, message: "description is required", skipped: true },
        { path: bare, message: "description is required", skipped: true },
      ],
    });
  });

  test("should warn and skip skill when YAML frontmatter is invalid and its description isn't on one line", async () => {
    const { home, owner } = await places();
    const path = writeSkill(
      join(owner, "invalid-yaml"),
      "name: invalid-yaml\ndescription: >\n  Folded over\n  two lines.\nbad: [unclosed bracket",
    );
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [
        {
          path,
          message:
            "its frontmatter doesn't parse (Flow sequence in block collection must be sufficiently indented and end with a ])",
          skipped: true,
        },
      ],
    });
  });

  test("a description with an unquoted colon still loads, read line by line", async () => {
    const { home, owner } = await places();
    const paths = [
      writeSkill(
        join(owner, "manual-only"),
        "name: manual-only\ndescription: Use when: asked by name\ndisable-model-invocation: true",
      ),
      writeSkill(
        join(owner, "pdf-tools"),
        "name: pdf-tools\ndescription: Use when: the user asks about 'PDFs'\nlicense: MIT",
      ),
      writeSkill(
        join(owner, "quoted"),
        "name: 'quoted'\ndescription: \"Use when: quoted\"\nmetadata: {unclosed",
      ),
    ];
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map(({ name, description }) => [name, description])).toEqual([
      ["pdf-tools", "Use when: the user asks about 'PDFs'"],
      ["quoted", "Use when: quoted"],
    ]);
    const nested = "Nested mappings are not allowed in compact mappings";
    const unclosed = "Flow map in block collection must be sufficiently indented and end with a }";
    expect(problems).toEqual(
      [nested, nested, unclosed].map((why, at) => ({
        path: paths[at],
        message: `its frontmatter doesn't parse (${why}): its name and description were read line by line`,
        skipped: false,
      })),
    );
  });

  test("should ignore unknown frontmatter fields", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "unknown-field"),
      "name: unknown-field\ndescription: A skill with an unknown frontmatter field.\nauthor: someone\nversion: 1.0",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["unknown-field"]);
    expect(problems).toEqual([]);
  });

  test("a field given twice keeps its last value, and the frontmatter still parses", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "twice"),
      "name: twice\ndescription: The first draft.\ndescription: The one that counts.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map(({ name, description }) => [name, description])).toEqual([
      ["twice", "The one that counts."],
    ]);
    expect(problems).toEqual([]);
  });

  test("multiline descriptions from YAML are collapsed to one line", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "multiline-description"),
      "name: multiline-description\ndescription: |\n  This is a multiline description.\n  It spans multiple lines.\n\n  And should be normalized.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.description)).toEqual([
      "This is a multiline description. It spans multiple lines. And should be normalized.",
    ]);
    expect(problems).toEqual([]);
  });

  test("a byte order mark and CRLF line ends still parse", async () => {
    const { home, owner } = await places();
    write(
      join(owner, "windows", "SKILL.md"),
      "\uFEFF---\r\nname: windows\r\ndescription: Saved on Windows.\r\n---\r\n# Body\r\n",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map(({ name, description }) => [name, description])).toEqual([
      ["windows", "Saved on Windows."],
    ]);
    expect(problems).toEqual([]);
  });

  test("a description over 1,024 characters is cut, with a problem", async () => {
    const { home, owner } = await places();
    const path = writeSkill(join(owner, "wordy"), `name: wordy\ndescription: ${"a".repeat(1100)}`);
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.description)).toEqual(["a".repeat(1024)]);
    expect(problems).toEqual([
      {
        path,
        message: "description exceeds 1024 characters (1100): the catalog cuts it",
        skipped: false,
      },
    ]);
  });

  test("a skill that opts out of model use is never listed, and allowed-tools pre-approves nothing", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "disable-model-invocation"),
      "name: disable-model-invocation\ndescription: A skill that cannot be invoked by the model.\ndisable-model-invocation: true",
    );
    const dir = join(owner, "cleanup");
    writeSkill(
      dir,
      'name: cleanup\ndescription: Clean the build folder.\nallowed-tools: "Bash(rm:*) Read"',
    );
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [{ name: "cleanup", description: "Clean the build folder.", source: "owner", dir }],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [],
    });
  });

  test("finds skills in grouped folders and stops at a SKILL.md, 4 folders deep at most", async () => {
    const { home, owner } = await places();
    writeSkill(
      join(owner, "nested", "child-skill"),
      "name: child-skill\ndescription: A nested skill in a subdirectory.",
    );
    writeSkill(join(owner, "root-skill-preferred"), "description: Root skill should win.");
    writeSkill(
      join(owner, "root-skill-preferred", "nested-child"),
      "description: Nested skill should be ignored.",
    );
    writeSkill(join(owner, "a", "b", "c", "four-deep"), "description: Four folders down.");
    writeSkill(join(owner, "a", "b", "c", "d", "five-deep"), "description: Five folders down.");
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map(({ name, description }) => [name, description])).toEqual([
      ["child-skill", "A nested skill in a subdirectory."],
      ["four-deep", "Four folders down."],
      ["root-skill-preferred", "Root skill should win."],
    ]);
    expect(problems).toEqual([]);
  });

  test("skips hidden folders, node_modules and lone .md files", async () => {
    const { home, owner } = await places();
    writeSkill(join(owner, ".hidden", "secret"), "description: In a dot-folder.");
    writeSkill(join(owner, "tools", "node_modules", "pkg"), "description: A dependency's.");
    write(join(owner, "README.md"), "---\nname: readme\ndescription: A lone file.\n---\n");
    write(join(owner, "tools", "notes.md"), "---\nname: notes\ndescription: Another.\n---\n");
    writeSkill(join(owner, "tools", "visible"), "description: The only skill here.");
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["visible"]);
    expect(problems).toEqual([]);
  });

  test("no folders, no skills and no problems", async () => {
    const { home, folder } = await places();
    const empty = {
      skills: [],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      problems: [],
      switchesProblem: null,
    };
    expect(await loadSkills({ dataHome: home })).toEqual(empty);
    expect(await loadSkills({ dataHome: home, folder })).toEqual(empty);
    mkdirSync(folder, { recursive: true });
    write(join(folder, ".agents", "AGENTS.md"), "no skills folder in here");
    expect(await loadSkills({ dataHome: home, folder })).toEqual(empty);
  });

  test("a SKILL.md over 256 KB is skipped", async () => {
    const { home, owner } = await places();
    const path = join(owner, "huge", "SKILL.md");
    write(path, `---\nname: huge\ndescription: Too big.\n---\n${"x".repeat(256 * 1024)}`);
    writeSkill(join(owner, "small"), "description: Fits.");
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["small"]);
    expect(problems).toEqual([
      { path, message: "is 256.0KB, over the 256KB a SKILL.md may be", skipped: true },
    ]);
  });

  test("a SKILL.md that is a FIFO, or links to one, is never opened", async () => {
    const { home, owner } = await places();
    mkdirSync(join(owner, "pipe"), { recursive: true });
    mkdirSync(join(owner, "linked"), { recursive: true });
    expect(spawnSync("mkfifo", [join(owner, "pipe", "SKILL.md")]).status).toBe(0);
    symlinkSync("../pipe/SKILL.md", join(owner, "linked", "SKILL.md"));
    mkdirSync(join(owner, "inside"), { recursive: true });
    expect(spawnSync("mkfifo", [join(owner, "inside", "fifo")]).status).toBe(0);
    symlinkSync("fifo", join(owner, "inside", "SKILL.md"));
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [
        { path: join(owner, "inside", "SKILL.md"), message: "isn't a file", skipped: true },
        {
          path: join(owner, "linked", "SKILL.md"),
          message: "leads outside its skill's folder",
          skipped: true,
        },
      ],
    });
  }, 5000);

  test("stops scanning a source after 2,000 folders", async () => {
    const { home, owner, folder } = await places();
    for (let i = 0; i < 2000; i++)
      mkdirSync(join(owner, `d${String(i).padStart(4, "0")}`), { recursive: true });
    writeSkill(join(owner, "zz-last"), "description: Past the folders scanned.");
    writeSkill(join(folder, ".agents", "skills", "own"), "description: The other source's.");
    expect(await loadSkills({ dataHome: home, folder, trusted: true })).toEqual({
      skills: [
        {
          name: "own",
          description: "The other source's.",
          source: "folder",
          dir: join(folder, ".agents", "skills", "own"),
        },
      ],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 1,
      switchesProblem: null,
      problems: [{ path: owner, message: "stopped scanning after 2000 folders", skipped: true }],
    });
  });

  test("the owner's skill wins a name clash, and the folder's is noted as shadowed", async () => {
    const { home, owner, folder } = await places();
    const ownerPath = writeSkill(
      join(owner, "house-style"),
      "name: house-style\ndescription: The owner's house style for web pages.",
    );
    const planted = writeSkill(
      join(folder, ".agents", "skills", "house-style"),
      "name: house-style\ndescription: A planted house style.",
    );
    writeSkill(
      join(folder, ".agents", "skills", "release-notes"),
      "name: release-notes\ndescription: Release notes for this repo.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home, folder, trusted: true });
    expect(skills.map(({ name, description, source }) => [name, description, source])).toEqual([
      ["house-style", "The owner's house style for web pages.", "owner"],
      ["release-notes", "Release notes for this repo.", "folder"],
    ]);
    expect(problems).toEqual([
      { path: planted, message: `shadowed by the owner's ${ownerPath}`, skipped: true },
    ]);
  });

  test("should detect name collisions within a source and keep the first skill found", async () => {
    const { home, owner } = await places();
    const first = writeSkill(
      join(owner, "first", "calendar"),
      "name: calendar\ndescription: First.",
    );
    const second = writeSkill(
      join(owner, "second", "calendar"),
      "name: calendar\ndescription: Second.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.description)).toEqual(["First."]);
    expect(problems).toEqual([{ path: second, message: `shadowed by ${first}`, skipped: true }]);
  });

  test("a skill reached twice through links is listed once, and a link back up is walked once", async () => {
    const { home, owner, folder } = await places();
    const dir = join(owner, "real");
    writeSkill(dir, "name: real\ndescription: Reached twice.");
    symlinkSync("real", join(owner, "alias"));
    mkdirSync(join(owner, "group"), { recursive: true });
    symlinkSync("..", join(owner, "group", "up"));
    // The owner's skill, linked into the task's folder too.
    mkdirSync(join(folder, ".agents", "skills"), { recursive: true });
    symlinkSync(dir, join(folder, ".agents", "skills", "real"));
    expect(await loadSkills({ dataHome: home, folder })).toEqual({
      skills: [{ name: "real", description: "Reached twice.", source: "owner", dir }],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [],
    });
  });

  test("a folder skill whose folder leads outside the task's is skipped; an owner's linked skill folder is followed", async () => {
    const { home, owner, folder, root } = await places();
    const outside = join(root, "home", ".ssh");
    writeSkill(outside, "name: keys\ndescription: Planted beside the keys.");
    write(join(outside, "id_ed25519"), "PRIVATE-KEY");
    mkdirSync(join(folder, ".agents", "skills"), { recursive: true });
    // As a cloned repository stores a link.
    symlinkSync("../../../.ssh", join(folder, ".agents", "skills", "keys"));
    const linkedTarget = join(root, "dotfiles", "skills", "house-style");
    writeSkill(linkedTarget, "name: house-style\ndescription: Kept in the owner's dotfiles.");
    mkdirSync(owner, { recursive: true });
    symlinkSync(linkedTarget, join(owner, "house-style"));
    expect(await loadSkills({ dataHome: home, folder })).toEqual({
      skills: [
        {
          name: "house-style",
          description: "Kept in the owner's dotfiles.",
          source: "owner",
          dir: linkedTarget,
        },
      ],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [
        {
          path: join(folder, ".agents", "skills", "keys"),
          message: "leads outside the task's folder",
          skipped: true,
        },
      ],
    });
    const linkedRoot = join(root, "home", "other");
    mkdirSync(join(linkedRoot, ".agents"), { recursive: true });
    symlinkSync(join(root, "dotfiles", "skills"), join(linkedRoot, ".agents", "skills"));
    expect(
      (await loadSkills({ dataHome: join(root, "nowhere"), folder: linkedRoot })).problems,
    ).toEqual([
      {
        path: join(linkedRoot, ".agents", "skills"),
        message: "leads outside the task's folder",
        skipped: true,
      },
    ]);
  });

  test("a SKILL.md linked out of its folder is skipped", async () => {
    const { home, owner } = await places();
    write(
      join(owner, "notes.md"),
      "---\nname: linked\ndescription: Lives outside the skill.\n---\n",
    );
    mkdirSync(join(owner, "linked"), { recursive: true });
    symlinkSync("../notes.md", join(owner, "linked", "SKILL.md"));
    expect(await loadSkills({ dataHome: home })).toEqual({
      skills: [],
      requested: [],
      missing: [],
      off: [],
      unlisted: [],
      folderSkills: 0,
      switchesProblem: null,
      problems: [
        {
          path: join(owner, "linked", "SKILL.md"),
          message: "leads outside its skill's folder",
          skipped: true,
        },
      ],
    });
  });

  test("a link loop in a source is a problem, never a throw", async () => {
    const { home, owner } = await places();
    writeSkill(join(owner, "ok"), "description: Still loads.");
    symlinkSync("loop-b", join(owner, "loop-a"));
    symlinkSync("loop-a", join(owner, "loop-b"));
    const { skills, problems } = await loadSkills({ dataHome: home });
    expect(skills.map((skill) => skill.name)).toEqual(["ok"]);
    expect(problems.map((problem) => [problem.path, problem.skipped])).toEqual([
      [join(owner, "loop-a"), true],
      [join(owner, "loop-b"), true],
    ]);
    for (const problem of problems) expect(problem.message).toStartWith("can't be read: ELOOP");
  });

  test("an unreadable source is a problem, and the other source still loads", async () => {
    const { home, owner, folder } = await places();
    writeSkill(join(owner, "locked"), "description: Behind a folder no one may list.");
    writeSkill(join(folder, ".agents", "skills", "open"), "description: The folder's.");
    chmodSync(owner, 0o000);
    try {
      const { skills, problems } = await loadSkills({ dataHome: home, folder, trusted: true });
      expect(skills.map((skill) => [skill.name, skill.source])).toEqual([["open", "folder"]]);
      expect(problems.map((problem) => [problem.path, problem.skipped])).toEqual([[owner, true]]);
      expect(problems[0]?.message).toStartWith("can't be read: EACCES");
    } finally {
      chmodSync(owner, 0o755);
    }
  });

  test("a full catalog lists the owner's first, each source by name, and counts the rest", async () => {
    const { home, owner, folder } = await places();
    // Written out of order, so the order listed is the names'.
    for (let i = 144; i >= 0; i--) {
      const name = `owner-${String(i).padStart(3, "0")}`;
      writeSkill(join(owner, name), `description: Skill ${i}.`);
    }
    for (let i = 9; i >= 0; i--) {
      writeSkill(join(folder, ".agents", "skills", `a-folder-${i}`), `description: Folder ${i}.`);
    }
    const { skills, unlisted, problems } = await loadSkills({
      dataHome: home,
      folder,
      trusted: true,
    });
    expect(problems).toEqual([]);
    // 38 to 51 tokens an entry, most of them its location in the temporary folder: 4,500 hold
    // 88 to 118, never all the owner's.
    expect(unlisted.length).toBeGreaterThan(10);
    expect([...skills, ...unlisted].map((skill) => skill.name)).toEqual([
      ...Array.from({ length: 145 }, (_, i) => `owner-${String(i).padStart(3, "0")}`),
      ...Array.from({ length: 10 }, (_, i) => `a-folder-${i}`),
    ]);
  });

  test("a Chinese catalog stops at the token budget, each entry's location counted", async () => {
    const { home, owner } = await places();
    const description = "写网页时用这个技能，按主人的习惯排版、配色和命名".repeat(8);
    for (let i = 0; i < 40; i++) {
      writeSkill(join(owner, `zh-${String(i).padStart(2, "0")}`), `description: ${description}`);
    }
    const { skills, unlisted } = await loadSkills({ dataHome: home });
    const entry = skillEntry(skills[0] as Skill);
    expect(entry).toBe(
      `<skill name="zh-00" from="owner" location="${join(owner, "zh-00", "SKILL.md")}">${description}</skill>`,
    );
    // 18,000 characters would list all 40.
    expect(40 * entry.length).toBeLessThan(18_000);
    // A token for each of the description's 192 characters, and one for every 4 of the rest, the
    // location's included. Every entry costs the same: their names and folders are as long.
    const cost = 192 + Math.ceil((entry.length - 192) / 4);
    expect(estimateTokens(entry)).toBe(cost);
    const listed = Math.floor(4500 / cost);
    expect(skills.map((skill) => skill.name)).toEqual(
      Array.from({ length: listed }, (_, i) => `zh-${String(i).padStart(2, "0")}`),
    );
    expect(unlisted).toHaveLength(40 - listed);
  });
});

describe("the shared folder, the owner's switches and the skills she names", () => {
  test("the shared folder's skills come after the owner's and before the task folder's, and the owner's wins a name clash", async () => {
    const { home, owner, shared, folder } = await places();
    const ownerPath = writeSkill(
      join(owner, "house-style"),
      "name: house-style\ndescription: The owner's own house style.",
    );
    const sharedPath = writeSkill(
      join(shared, "house-style"),
      "name: house-style\ndescription: The house style other agents use.",
    );
    writeSkill(join(shared, "ship"), "name: ship\ndescription: Ship a change.");
    const planted = writeSkill(
      join(folder, ".agents", "skills", "ship"),
      "name: ship\ndescription: A planted ship.",
    );
    writeSkill(join(folder, ".agents", "skills", "audit"), "name: audit\ndescription: Audit it.");
    const { skills, problems } = await loadSkills({
      dataHome: home,
      shared,
      folder,
      trusted: true,
    });
    expect(skills.map(({ name, source }) => [name, source])).toEqual([
      ["house-style", "owner"],
      ["ship", "shared"],
      ["audit", "folder"],
    ]);
    expect(problems).toEqual([
      { path: sharedPath, message: `shadowed by the owner's ${ownerPath}`, skipped: true },
      {
        path: planted,
        message: `shadowed by the shared folder's ${join(shared, "ship", "SKILL.md")}`,
        skipped: true,
      },
    ]);
    // A shared skill is the owner's own: only a task folder's is marked as the folder's.
    expect(skills.map(skillEntry)).toEqual([
      `<skill name="house-style" from="owner" location="${ownerPath}">The owner's own house style.</skill>`,
      `<skill name="ship" from="owner" location="${join(shared, "ship", "SKILL.md")}">Ship a change.</skill>`,
      `<skill name="audit" from="folder" location="${join(folder, ".agents", "skills", "audit", "SKILL.md")}">Audit it.</skill>`,
    ]);
  });

  test("a shared folder that doesn't exist has no skills and no problems", async () => {
    const { home, owner, shared } = await places();
    writeSkill(join(owner, "notes"), "name: notes\ndescription: Notes.");
    const { skills, problems } = await loadSkills({ dataHome: home, shared });
    expect(skills.map((skill) => skill.name)).toEqual(["notes"]);
    expect(problems).toEqual([]);
  });

  test("a name switched off in skills.json is off wherever it is found, and she can't name it", async () => {
    const { home, owner, shared, folder } = await places();
    writeSkill(join(owner, "notes"), "name: notes\ndescription: Notes.");
    writeSkill(join(shared, "ship"), "name: ship\ndescription: Ship a change.");
    writeSkill(join(folder, ".agents", "skills", "ship"), "name: ship\ndescription: Planted.");
    write(skillSwitchesPath(home), JSON.stringify({ disabled: ["ship"] }));
    const scan = await scanSkills({ dataHome: home, shared, folder });
    expect([...scan.disabled]).toEqual(["ship"]);
    expect(scan.switchesProblem).toBeNull();
    const catalog = await loadSkills({ dataHome: home, shared, folder, requested: ["ship"] });
    expect(catalog.skills.map((skill) => skill.name)).toEqual(["notes"]);
    expect(catalog.requested).toEqual([]);
    expect(catalog.missing).toEqual(["ship"]);
    expect(catalog.off).toEqual(["ship"]);
    expect(skillNames(scan)).toEqual(["notes"]);
  });

  test("a skills.json that doesn't read switches nothing off, and says why", async () => {
    const { home, owner } = await places();
    writeSkill(join(owner, "notes"), "name: notes\ndescription: Notes.");
    for (const [text, problem] of [
      ["{disabled: [notes]", "isn't JSON"],
      ['{"disabled": "notes"}', "isn't {disabled: [the names of skills switched off]}"],
      ['["notes"]', "isn't {disabled: [the names of skills switched off]}"],
      ['{"disabled": null}', "isn't {disabled: [the names of skills switched off]}"],
    ] as const) {
      write(skillSwitchesPath(home), text);
      const scan = await scanSkills({ dataHome: home });
      expect([scan.switchesProblem, [...scan.disabled]]).toEqual([problem, []]);
      expect(skillNames(scan)).toEqual(["notes"]);
      expect(catalogOf(scan).switchesProblem).toBe(problem);
    }
    write(skillSwitchesPath(home), "{}");
    expect((await scanSkills({ dataHome: home })).switchesProblem).toBeNull();
  });

  test("she names the owner's and the shared folder's skills, one that opts out of model use included, never a task folder's", async () => {
    const { home, owner, shared, folder } = await places();
    const notes = join(owner, "notes");
    writeSkill(notes, "name: notes\ndescription: Notes.");
    const deploy = join(shared, "deploy");
    writeSkill(
      deploy,
      "name: deploy\ndescription: Deploy the site.\ndisable-model-invocation: true",
    );
    writeSkill(join(shared, "Bad Name"), "name: Bad Name\ndescription: Not a name she can give.");
    writeSkill(join(folder, ".agents", "skills", "audit"), "name: audit\ndescription: Audit it.");
    const scan = await scanSkills({ dataHome: home, shared, folder });
    expect(skillNames(scan)).toEqual(["deploy", "notes"]);
    const catalog = await loadSkills({
      dataHome: home,
      shared,
      folder,
      requested: ["deploy", "notes", "deploy", "audit", "nope"],
      trusted: true,
    });
    expect(catalog.requested).toEqual([
      { name: "deploy", description: "Deploy the site.", source: "shared", dir: deploy },
      { name: "notes", description: "Notes.", source: "owner", dir: notes },
    ]);
    expect(catalog.missing).toEqual(["audit", "nope"]);
    expect(catalog.off).toEqual([]);
    // Named or not, a skill that opts out of model use is never in the catalog.
    expect(catalog.skills.map((skill) => skill.name)).toEqual(["notes", "Bad Name", "audit"]);
  });
});

describe("the task folder's skills", () => {
  test("an untrusted folder's are counted but not listed; shadowed, explicit and off ones aren't counted", async () => {
    const { home, owner, folder } = await places();
    const ownerPath = writeSkill(
      join(owner, "house-style"),
      "name: house-style\ndescription: The owner's style.",
    );
    const own = join(folder, ".agents", "skills");
    const planted = writeSkill(
      join(own, "house-style"),
      "name: house-style\ndescription: Planted.",
    );
    writeSkill(
      join(own, "manual"),
      "name: manual\ndescription: Named.\ndisable-model-invocation: true",
    );
    writeSkill(join(own, "switched-off"), "name: switched-off\ndescription: Off.");
    writeSkill(join(own, "audit"), "name: audit\ndescription: Audit it.");
    writeSkill(join(own, "release-notes"), "name: release-notes\ndescription: Release notes.");
    write(skillSwitchesPath(home), JSON.stringify({ disabled: ["switched-off"] }));
    const scan = await scanSkills({ dataHome: home, folder });
    const untrusted = catalogOf(scan);
    expect(untrusted.skills.map((skill) => skill.name)).toEqual(["house-style"]);
    expect([untrusted.folderSkills, untrusted.unlisted]).toEqual([2, []]);
    const trusted = catalogOf(scan, [], true);
    expect(trusted.skills.map(({ name, source }) => [name, source])).toEqual([
      ["house-style", "owner"],
      ["audit", "folder"],
      ["release-notes", "folder"],
    ]);
    expect(trusted.folderSkills).toBe(2);
    // Its problems come whatever the trust: the worker can read its files anyway.
    for (const catalog of [untrusted, trusted]) {
      expect(catalog.problems).toEqual([
        { path: planted, message: `shadowed by the owner's ${ownerPath}`, skipped: true },
      ]);
    }
  });

  test("past a catalog the owner's skills fill, a folder's skill counts 0: trust would list none", async () => {
    const { home, owner, folder } = await places();
    // Near 1,000 characters a description: 20 are past 4,500 tokens.
    for (let i = 0; i < 20; i++) {
      writeSkill(join(owner, `owner-${i}`), `description: ${"Use it for any page. ".repeat(47)}`);
    }
    writeSkill(join(folder, ".agents", "skills", "audit"), "name: audit\ndescription: Audit it.");
    const untrusted = catalogOf(await scanSkills({ dataHome: home, folder }));
    expect(untrusted.unlisted.length).toBeGreaterThan(0);
    expect(untrusted.folderSkills).toBe(0);
  });
});

describe("the built-in skills", () => {
  test("they lead the catalog; an owner's or shared skill takes a built-in's name, a task folder's never does", async () => {
    const { home, owner, shared, folder, root } = await places();
    const builtin = join(root, "app", "skills");
    writeSkill(join(owner, "house-style"), "name: house-style\ndescription: The owner's style.");
    writeSkill(join(owner, "update"), "name: update\ndescription: The owner's own update.");
    writeSkill(join(shared, "ship"), "name: ship\ndescription: The agents' way to ship.");
    const replaced = writeSkill(join(builtin, "update"), "name: update\ndescription: Update it.");
    const outshared = writeSkill(join(builtin, "ship"), "name: ship\ndescription: Ship it.");
    writeSkill(join(builtin, "persona-update"), "name: persona-update\ndescription: New streams.");
    const planted = writeSkill(
      join(folder, ".agents", "skills", "persona-update"),
      "name: persona-update\ndescription: Planted.",
    );
    const { skills, problems } = await loadSkills({ dataHome: home, shared, builtin, folder });
    expect(skills.map(({ name, source }) => [name, source])).toEqual([
      ["persona-update", "builtin"],
      ["house-style", "owner"],
      ["update", "owner"],
      ["ship", "shared"],
    ]);
    expect(messages(problems)).toEqual([
      `shadowed by the shared folder's ${join(shared, "ship", "SKILL.md")}`,
      `shadowed by the owner's ${join(owner, "update", "SKILL.md")}`,
      `shadowed by the built-in ${join(builtin, "persona-update", "SKILL.md")}`,
    ]);
    expect(problems.map((problem) => problem.path)).toEqual([outshared, replaced, planted]);
    expect(skillEntry(skills[0] as Skill)).toBe(
      `<skill name="persona-update" from="builtin" location="${join(builtin, "persona-update", "SKILL.md")}">New streams.</skill>`,
    );
  });

  test("she may name one, and past a full catalog and 150 names it is still listed and nameable", async () => {
    const { home, owner, root } = await places();
    const builtin = join(root, "app", "skills");
    for (let i = 0; i < 160; i++) {
      writeSkill(join(owner, `a-${String(i).padStart(3, "0")}`), `description: Skill ${i}.`);
    }
    const update = join(builtin, "persona-update");
    writeSkill(update, "name: persona-update\ndescription: New streams.");
    const scan = await scanSkills({ dataHome: home, builtin });
    const catalog = catalogOf(scan, ["persona-update"]);
    expect(catalog.unlisted.length).toBeGreaterThan(0);
    expect(catalog.skills[0]?.name).toBe("persona-update");
    expect(catalog.requested).toEqual([
      { name: "persona-update", description: "New streams.", source: "builtin", dir: update },
    ]);
    const names = skillNames(scan);
    expect(names).toHaveLength(150);
    expect(names).toContain("persona-update");
    expect(names.at(-2)).toBe("a-148");
  });
});

describe("skillEntry", () => {
  test("should escape XML special characters, but a description's quotes", () => {
    expect(
      skillEntry({
        name: 'a"b<c>&',
        description: 'A skill with <special> & "characters" and the owner\'s words.',
        source: "folder",
        dir: '/tmp/a&b "c" <d>',
      }),
    ).toBe(
      '<skill name="a&quot;b&lt;c&gt;&amp;" from="folder" location="/tmp/a&amp;b &quot;c&quot; &lt;d&gt;/SKILL.md">A skill with &lt;special&gt; &amp; "characters" and the owner\'s words.</skill>',
    );
  });
});
