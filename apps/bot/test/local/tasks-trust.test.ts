// The owner's answers to tasks' trust questions: one for each folder, which decides for the folders
// inside it too, and the file they live in.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { TrustedFolders } from "../../src/local/tasks/trust.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";

let root = "";
let path = "";
let clock = 0;
let logs: CapturedLogs;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eidolon-trust-"));
  path = join(root, "tasks", "trusted-folders.json");
  clock = 1_700_000_000_000;
  logs = captureLogs();
});

afterEach(() => {
  logs.restore();
  rmSync(root, { recursive: true, force: true });
});

function store(): TrustedFolders {
  return new TrustedFolders(root, () => clock++);
}

describe("trusted folders", () => {
  test("keep one answer for each folder, newest first; the closest at or above a folder decides; one forgotten decides nothing", async () => {
    const trusted = store();
    await trusted.save("/work", false, "task-1");
    await trusted.save("/work/site", true, "task-2");
    await trusted.save("/work", true, "task-3");
    const listed = await trusted.list();
    expect(
      listed.map(({ folder, trusted, task, addedAt }) => [folder, trusted, task, addedAt]),
    ).toEqual([
      ["/work", true, "task-3", 1_700_000_000_002],
      ["/work/site", true, "task-2", 1_700_000_000_001],
    ]);
    // A second store on the file, as at the next start, reads the same.
    expect(await store().list()).toEqual(listed);
    const [work, site] = listed;
    expect(await trusted.decision("/work/site/src")).toEqual(site);
    expect(await trusted.decision("/work/other")).toEqual(work);
    expect(await trusted.decision("/work-old")).toBeNull();

    expect(await trusted.remove(newId())).toBe(false);
    expect(await trusted.remove(site?.id as string)).toBe(true);
    expect(await trusted.list()).toEqual([work]);
    expect(await store().decision("/work/site")).toEqual(work);
  });

  test("live in one file, 0600 in a 0700 folder, written whole; a damaged one is none until the next answer replaces it", async () => {
    // So the modes the code asks for show: a umask of 077 makes every file 0600 whatever it asks.
    const umask = process.umask(0o022);
    try {
      await store().save("/work", true, "task-1");
    } finally {
      process.umask(umask);
    }
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "tasks")).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(root, "tasks"))).toEqual(["trusted-folders.json"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      v: 1,
      folders: [
        {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          folder: "/work",
          trusted: true,
          addedAt: 1_700_000_000_000,
          task: "task-1",
        },
      ],
    });

    writeFileSync(path, "{");
    const damaged = store();
    expect(await damaged.decision("/work")).toBeNull();
    expect(logs.lines()).toContain(`WARNING ${path} isn't JSON, so no folder is trusted`);
    await damaged.save("/site", false, "task-2");
    expect((await store().list()).map(({ folder, trusted }) => [folder, trusted])).toEqual([
      ["/site", false],
    ]);
  });
});
