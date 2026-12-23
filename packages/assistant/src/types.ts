import type { TaskTool } from "@eidolon/engine";

/** What a task's file tools may touch. */
export interface PathGuard {
  /** The task's folder, absolute. */
  readonly folder: string;
  /**
   * `path`, resolved against the folder with ~ expanded, once `access` to it is allowed. Throws
   * PathRefused.
   */
  resolve(path: string, access: "read" | "write"): Promise<string>;
}

export class PathRefused extends Error {
  override name = "PathRefused";
  readonly path: string;
  readonly access: "read" | "write";
  /**
   * "outside": it is in no place the task may write, where a write is its permission level's to
   * allow and a file that goes by a key's name isn't read; "denied": it is never a task's, whatever
   * the level.
   */
  readonly why: "outside" | "denied";

  constructor(path: string, access: "read" | "write", why: "outside" | "denied") {
    const outside =
      access === "write"
        ? `${path} is outside the folders this task may write`
        : `${path} may hold keys, and is outside the folders this task may write`;
    super(why === "outside" ? outside : `No task may ${access} ${path}`);
    this.path = path;
    this.access = access;
    this.why = why;
  }
}

/**
 * A task tool with its line in the script tool's list (pi's promptSnippet) and its rules in the
 * worker's prompt (promptGuidelines).
 */
export interface AssistantTool extends TaskTool {
  readonly snippet: string;
  readonly guidelines: readonly string[];
}
