// The owner's answers to tasks' trust questions, one for each folder: Trust or Don't Trust on a
// task's card saves one, Settings forgets one. They are kept in the data home's
// tasks/trusted-folders.json, which this process alone writes and laplace-task reads.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import {
  readTrustedFolders,
  replaceJsonFile,
  type TrustedFolder,
  trustedFoldersPath,
  trustOf,
} from "@eidolon/assistant";
import { logger, newId } from "@eidolon/config";

const newestFirst = (a: TrustedFolder, b: TrustedFolder): number =>
  b.addedAt - a.addedAt || b.id.localeCompare(a.id);

export class TrustedFolders {
  readonly #path: string;
  readonly #dataHome: string;
  readonly #now: () => number;
  /** What the file holds, once read: none when it is missing or damaged. */
  #folders: readonly TrustedFolder[] | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(dataHome: string, now: () => number = Date.now) {
    this.#path = trustedFoldersPath(dataHome);
    this.#dataHome = dataHome;
    this.#now = now;
  }

  /** Newest first. */
  list(): Promise<TrustedFolder[]> {
    return this.#serial(async () => [...(await this.#read())].sort(newestFirst));
  }

  /** The answer that decides for `folder`, a realpath: its own, else the closest saved above it. */
  decision(folder: string): Promise<TrustedFolder | null> {
    return this.#serial(async () => trustOf(await this.#read(), folder));
  }

  /** Saves the owner's answer for `folder`, from task `task`'s card, in place of its own before. */
  save(folder: string, trusted: boolean, task: string): Promise<void> {
    return this.#serial(async () => {
      const others = (await this.#read()).filter((each) => each.folder !== folder);
      await this.#write([...others, { id: newId(), folder, trusted, addedAt: this.#now(), task }]);
    });
  }

  /** Forgets answer `id`; false when none has that id. */
  remove(id: string): Promise<boolean> {
    return this.#serial(async () => {
      const folders = await this.#read();
      const rest = folders.filter((each) => each.id !== id);
      if (rest.length === folders.length) return false;
      await this.#write(rest);
      return true;
    });
  }

  /** Each read and write after the one before, so two answers can't drop each other's. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #read(): Promise<readonly TrustedFolder[]> {
    if (this.#folders !== null) return this.#folders;
    const { folders, problem } = await readTrustedFolders(this.#dataHome);
    // Read as none, every folder with skills asks again: the safe side.
    if (problem !== null) logger.warning(`${this.#path} ${problem}, so no folder is trusted`);
    this.#folders = folders;
    return folders;
  }

  /** Replaces the file whole, 0600: a reader sees the old answers or the new ones. */
  async #write(folders: readonly TrustedFolder[]): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    await replaceJsonFile(this.#path, { v: 1, folders });
    this.#folders = folders;
  }
}
