// The data home's ui folder, the local app's look and layout on this computer: where it is, and how
// its files are read and written. theme.json is @eidolon/config/ui-theme's and layout.json
// @eidolon/config/ui-layout's; the local server writes the folder's AGENTS.md at each start. A
// subpath of its own (@eidolon/config/ui), so production never loads it.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome } from "./home.ts";

/** A hand-written file here is a few dozen lines; anything near this is something else. */
export const MAX_UI_FILE_BYTES = 64 * 1024;

/** `<home>/ui`: the app's look and layout, and the AGENTS.md the local server writes there. */
export function uiDir(home: string = dataHome()): string {
  return join(home, "ui");
}

/** `name`'s text in `dir`, null without one, or why it can't be read. */
export function readUiFile(
  dir: string,
  name: string,
): { readonly text: string | null } | { readonly problem: string } {
  const path = join(dir, name);
  try {
    if (statSync(path).size > MAX_UI_FILE_BYTES) {
      return { problem: `${name} is over ${MAX_UI_FILE_BYTES / 1024} KiB` };
    }
    return { text: readFileSync(path, "utf8") };
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return { text: null };
    return { problem: `${name} can't be read: ${(error as Error).message}` };
  }
}

/** `text` read as JSON, past the byte-order mark an editor can put first, or why it isn't. */
export function parseUiJson(
  name: string,
  text: string,
): { readonly value: unknown } | { readonly problem: string } {
  try {
    return { value: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { problem: `${name} is not JSON: ${(error as Error).message}` };
  }
}

/** Replaces `name` in `dir` with `text`, through a temporary file, so no reader sees half. */
export function writeUiFile(dir: string, name: string, text: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, text, { flag: "wx", mode: 0o644 });
    renameSync(temp, join(dir, name));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Removes `name` from `dir`: whether there was one. */
export function removeUiFile(dir: string, name: string): boolean {
  try {
    rmSync(join(dir, name));
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw error;
  }
}
