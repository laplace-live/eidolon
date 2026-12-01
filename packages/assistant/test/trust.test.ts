import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  readTrustedFolders,
  type TrustedFolder,
  trustedFoldersPath,
  trustOf,
} from "../src/trust.ts";
import { removeTempFolders, tempFolder } from "./tool-folder.ts";

afterEach(removeTempFolders);

function answer(id: string, folder: string, trusted: boolean): TrustedFolder {
  return { id, folder, trusted, addedAt: 1_764_547_200_000, task: "task-1" };
}

describe("trustOf", () => {
  test("the closest saved folder at or above a folder decides; a sibling sharing its prefix doesn't", () => {
    const work = join("/", "Users", "me", "work");
    const folders = [
      answer("a", work, true),
      answer("b", join(work, "vendor"), false),
      answer("c", join(work, "site"), true),
    ];
    expect(trustOf(folders, work)?.id).toBe("a");
    expect(trustOf(folders, join(work, "app", "src"))?.id).toBe("a");
    expect(trustOf(folders, join(work, "vendor", "lib"))?.id).toBe("b");
    expect(trustOf(folders, join(work, "site"))?.id).toBe("c");
    expect(trustOf(folders, `${work}-old`)).toBeNull();
    expect(trustOf(folders, join("/", "Users", "me"))).toBeNull();
    expect(trustOf([], work)).toBeNull();
  });
});

describe("readTrustedFolders", () => {
  test("a missing file is none; one that doesn't read is none, with why; a bad entry is dropped", async () => {
    const dataHome = await tempFolder();
    expect(await readTrustedFolders(dataHome)).toEqual({ folders: [], problem: null });
    const path = trustedFoldersPath(dataHome);
    expect(path).toBe(join(dataHome, "tasks", "trusted-folders.json"));
    mkdirSync(dirname(path), { recursive: true });
    const saved = answer("a", "/Users/me/work", true);
    for (const [text, problem] of [
      ["{", "isn't JSON"],
      ['{"v": 2, "folders": []}', "isn't a version 1 list of folders"],
    ] as const) {
      writeFileSync(path, text);
      expect(await readTrustedFolders(dataHome)).toEqual({ folders: [], problem });
    }
    writeFileSync(path, JSON.stringify({ v: 1, folders: [saved, { ...saved, trusted: "yes" }] }));
    expect(await readTrustedFolders(dataHome)).toEqual({ folders: [saved], problem: null });
  });
});
