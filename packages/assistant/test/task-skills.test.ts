// What a task's prompt carries for the skills she named, read by read under the policy the task
// runs with, its skills' folders granted.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { FolderPolicy, type FolderPolicyOptions } from "../src/policy.ts";
import {
  loadSkills,
  SKILL_LEFT_TO_LOAD,
  type SkillCatalog,
  skillGrants,
  skillsDir,
  taskSkills,
} from "../src/skills.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";

afterEach(removeTempFolders);

const HOUSE_STYLE =
  "---\nname: house-style\ndescription: The owner's house style for web pages. Use when making any HTML page.\n---\n\n" +
  "Every page starts with the comment `<!-- house-style -->` and sets `font-family: Georgia`.\n";

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** An owner's skill, house-style, in a data home under a stand-in home, and a task's folder there. */
async function fixture() {
  const root = await tempFolder();
  const home = join(root, "home");
  const dataHome = join(home, ".laplace", "eidolon");
  const folder = join(home, "proj");
  const ownerDir = join(skillsDir(dataHome), "house-style");
  write(join(ownerDir, "SKILL.md"), HOUSE_STYLE);
  mkdirSync(folder, { recursive: true });
  const options: FolderPolicyOptions = {
    folder,
    grants: [],
    home,
    dataHome,
    appRoot: join(home, "Git", "laplace-eidolon"),
  };
  return { dataHome, folder, ownerDir, options };
}

/** The policy a run with `catalog` gets. */
function runGuard(options: FolderPolicyOptions, catalog: SkillCatalog): FolderPolicy {
  return new FolderPolicy({ ...options, skills: skillGrants(catalog) });
}

describe("taskSkills", () => {
  test("a skill she named is carried whole, as read reads it, though no catalog lists it", async () => {
    const { dataHome, folder, ownerDir, options } = await fixture();
    const deployDir = join(skillsDir(dataHome), "deploy");
    const deploy =
      "---\nname: deploy\ndescription: Deploy the site.\ndisable-model-invocation: true\n---\n\nRun the deploy script.\n";
    write(join(deployDir, "SKILL.md"), deploy);
    const catalog = await loadSkills({ dataHome, folder, requested: ["deploy", "house-style"] });
    expect(catalog.skills.map((skill) => skill.name)).toEqual(["house-style"]);
    expect(skillGrants(catalog)).toEqual([ownerDir, deployDir]);
    const { requested, unreadable } = await taskSkills(
      catalog,
      runGuard(options, catalog),
      128_000,
    );
    expect(unreadable).toEqual([]);
    expect(requested.map(({ skill, text }) => [skill.name, text])).toEqual([
      ["deploy", deploy],
      ["house-style", HOUSE_STYLE],
    ]);
  });

  test("a long SKILL.md is carried cut where read cuts it, saying where to read on; past a quarter of the context, a skill is named to read", async () => {
    const { dataHome, folder, options } = await fixture();
    const rules = Array.from({ length: 2105 }, (_, i) => `- Rule ${i + 1}.`).join("\n");
    write(
      join(skillsDir(dataHome), "long-rules", "SKILL.md"),
      `---\nname: long-rules\ndescription: Many rules.\ndisable-model-invocation: true\n---\n${rules}\n`,
    );
    const catalog = await loadSkills({
      dataHome,
      folder,
      requested: ["long-rules", "house-style"],
    });
    const guard = runGuard(options, catalog);
    const roomy = await taskSkills(catalog, guard, 128_000);
    const [long, house] = roomy.requested;
    expect(long?.text.includes("- Rule 1995.")).toBe(true);
    expect(long?.text.includes("- Rule 2105.")).toBe(false);
    expect(
      long?.text.endsWith("\n\n[Showing lines 1-2000 of 2111. Use offset=2001 to continue.]"),
    ).toBe(true);
    expect(house?.text).toBe(HOUSE_STYLE);
    // Cut, the long one is about 6,200 tokens: past a quarter of 20,000, so it is named to read.
    const tight = await taskSkills(catalog, guard, 20_000);
    expect(tight.requested.map(({ skill, text }) => [skill.name, text])).toEqual([
      ["long-rules", SKILL_LEFT_TO_LOAD],
      ["house-style", HOUSE_STYLE],
    ]);
    // With contextTokens at 0 (unlimited), requested skills use the 32,000-token inline budget.
    const unlimited = await taskSkills(catalog, guard, 0);
    expect(unlimited.requested.map(({ skill, text }) => [skill.name, text])).toEqual([
      ["long-rules", long?.text],
      ["house-style", HOUSE_STYLE],
    ]);
  });

  test("a named skill whose SKILL.md is gone since the scan is unreadable, with read's own error", async () => {
    const { dataHome, folder, ownerDir, options } = await fixture();
    const catalog = await loadSkills({ dataHome, folder, requested: ["house-style"] });
    renameSync(join(ownerDir, "SKILL.md"), join(ownerDir, "SKILL.md.old"));
    const { requested, unreadable } = await taskSkills(
      catalog,
      runGuard(options, catalog),
      128_000,
    );
    expect(requested).toEqual([]);
    const path = join(ownerDir, "SKILL.md");
    expect(unreadable).toEqual([
      { path, message: `ENOENT: no such file or directory, open '${path}'`, skipped: true },
    ]);
  });
});
