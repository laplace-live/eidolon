// The owner's answers to tasks' trust questions: whether tasks in a folder, and in the folders
// inside it, load the skills in its .agents/skills. The local app writes them to the data home's
// tasks/trusted-folders.json; laplace-task only reads them.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorText, isPlainObject } from "@eidolon/config";
import { isMissing } from "./policy.ts";
import { tasksDir } from "./transcript.ts";

export const TRUSTED_FOLDERS_FILE = "trusted-folders.json";

export interface TrustedFolder {
  /** A UUIDv7. */
  readonly id: string;
  /** The folder's realpath when it was asked. */
  readonly folder: string;
  /** Trust, or Don't Trust. */
  readonly trusted: boolean;
  /** ms since the epoch. */
  readonly addedAt: number;
  /** The task whose card it answered. */
  readonly task: string;
}

export function trustedFoldersPath(dataHome: string): string {
  return join(tasksDir(dataHome), TRUSTED_FOLDERS_FILE);
}

function isTrustedFolder(value: unknown): value is TrustedFolder {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    typeof value.folder === "string" &&
    typeof value.trusted === "boolean" &&
    Number.isFinite(value.addedAt) &&
    typeof value.task === "string"
  );
}

/**
 * The answers saved in `dataHome`: none while the file is missing, and none, with why, while it
 * can't be read or isn't a version 1 list of folders. An entry that doesn't check out is dropped.
 */
export async function readTrustedFolders(
  dataHome: string,
): Promise<{ readonly folders: readonly TrustedFolder[]; readonly problem: string | null }> {
  const none = (problem: string | null) => ({ folders: [], problem });
  let text: string;
  try {
    text = await readFile(trustedFoldersPath(dataHome), "utf8");
  } catch (error) {
    return none(isMissing(error) ? null : `can't be read: ${errorText(error)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return none("isn't JSON");
  }
  if (!isPlainObject(value) || value.v !== 1 || !Array.isArray(value.folders)) {
    return none("isn't a version 1 list of folders");
  }
  return { folders: value.folders.filter(isTrustedFolder), problem: null };
}

/**
 * The answer that decides for `folder`, a realpath: its own, else the closest saved folder's above
 * it; null when none is saved. Names match exactly, as a realpath has the disk's own letter case.
 */
export function trustOf(folders: readonly TrustedFolder[], folder: string): TrustedFolder | null {
  for (let at = folder; ; at = dirname(at)) {
    const saved = folders.find((each) => each.folder === at);
    if (saved !== undefined) return saved;
    if (dirname(at) === at) return null;
  }
}
