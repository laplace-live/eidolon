// The commands the owner allowed for good from tasks' cards, each in one folder and one shell:
// Always in This Folder adds one, Settings takes one back. They are approvals rather than settings,
// kept in the data home's tasks/allowed-commands.json, which this process alone writes.
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { COMMAND_SHELLS, replaceJsonFile } from "@eidolon/assistant";
import { errorText, isPlainObject, logger, newId } from "@eidolon/config";
import type { AllowedCommand, CommandShell } from "../api.ts";

export const ALLOWED_COMMANDS_FILE = "allowed-commands.json";

// `eidolon mod` (`eidolon.cmd mod` too, or a checkout's `laplace-mod` or `main.ts mod`) with an
// action that changes a mod, before the command's next separator, and a path into the mods' folder
// or their mods.json.
const CHANGES_MODS: readonly RegExp[] = [
  /\b(?:eidolon(?:\.cmd)?|main\.ts)\s+mods?\b[^;&|\n]*?\b(?:new|add|on|off|remove)\b/i,
  /\blaplace-mod\b[^;&|\n]*?\b(?:new|add|on|off|remove)\b/i,
  /\bui[\\/]+mods\b/i,
  /\bmods\.json\b/i,
];

/**
 * Whether `command` could change the app's mods, code every window of the app runs with the
 * owner's power: it runs `eidolon mod` to change one, or names the data home's ui/mods folder or
 * its mods.json. Such a command asks the owner at every permission level, unreviewed, and is never
 * allowed for good. One that reaches them another way, a script or a path it builds, isn't caught:
 * under Full Access a command can do anything the owner can.
 */
export function changesMods(command: string): boolean {
  // A PowerShell line that ends in a backtick goes on in the next, which may hold the action.
  const joined = command.replace(/`\r?\n/g, " ");
  return CHANGES_MODS.some((pattern) => pattern.test(joined));
}

function isAllowed(value: unknown): value is AllowedCommand {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    typeof value.folder === "string" &&
    (value.shell === undefined || (COMMAND_SHELLS as readonly unknown[]).includes(value.shell)) &&
    typeof value.command === "string" &&
    Number.isFinite(value.addedAt) &&
    typeof value.task === "string"
  );
}

const newestFirst = (a: AllowedCommand, b: AllowedCommand): number =>
  b.addedAt - a.addedAt || b.id.localeCompare(a.id);

export class AllowedCommands {
  readonly #path: string;
  readonly #now: () => number;
  /** What the file holds, once read: none when it is missing or damaged. */
  #commands: readonly AllowedCommand[] | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(path: string, now: () => number = Date.now) {
    this.#path = path;
    this.#now = now;
  }

  /** Newest first. */
  list(): Promise<AllowedCommand[]> {
    return this.#serial(async () => [...(await this.#read())].sort(newestFirst));
  }

  /** Whether `command`, exactly, runs unasked in `shell` in `folder`, the folder's realpath. */
  allows(folder: string, shell: CommandShell, command: string): Promise<boolean> {
    return this.#serial(async () => (await this.#read()).some(matching(folder, shell, command)));
  }

  /**
   * Allows `command` in `shell` in `folder` for good, for task `task`'s card, unless it is already.
   */
  add(folder: string, shell: CommandShell, command: string, task: string): Promise<void> {
    return this.#serial(async () => {
      const commands = await this.#read();
      if (commands.some(matching(folder, shell, command))) return;
      const id = newId();
      await this.#write([...commands, { id, folder, shell, command, addedAt: this.#now(), task }]);
    });
  }

  /** Takes command `id` back; false when none has that id. */
  remove(id: string): Promise<boolean> {
    return this.#serial(async () => {
      const commands = await this.#read();
      const rest = commands.filter((each) => each.id !== id);
      if (rest.length === commands.length) return false;
      await this.#write(rest);
      return true;
    });
  }

  /** Each read and write after the one before, so two answers can't drop each other's grant. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #read(): Promise<readonly AllowedCommand[]> {
    if (this.#commands !== null) return this.#commands;
    let commands: AllowedCommand[] = [];
    try {
      const value: unknown = JSON.parse(await readFile(this.#path, "utf8"));
      if (!isPlainObject(value) || value.v !== 1 || !Array.isArray(value.commands)) {
        throw new Error("it isn't a version 1 list of commands");
      }
      commands = value.commands.filter(isAllowed);
    } catch (error) {
      // Read as none, every command asks again: the safe side.
      if ((error as { code?: unknown }).code !== "ENOENT") {
        logger.warning(`Ignoring ${this.#path}: ${errorText(error)}`);
      }
    }
    this.#commands = commands;
    return commands;
  }

  /** Replaces the file whole, 0600: a reader sees the old list or the new one. */
  async #write(commands: readonly AllowedCommand[]): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    await replaceJsonFile(this.#path, { v: 1, commands });
    this.#commands = commands;
  }
}

function matching(
  folder: string,
  shell: CommandShell,
  command: string,
): (each: AllowedCommand) => boolean {
  // Exactly: a realpath already has a case-insensitive volume's own case, and on a case-sensitive
  // one App and app are two folders. An entry from before PowerShell was allowed in bash.
  return (each) =>
    each.command === command && (each.shell ?? "bash") === shell && each.folder === folder;
}
