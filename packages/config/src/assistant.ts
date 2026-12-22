// Assistant Mode's settings, beside its role's provider and model, which @eidolon/providers resolves
// with the other roles'.
import { resolve } from "node:path";
import { envChoice, envFlag, envFloat, envInt, envOptional } from "./env.ts";
import { expandUser } from "./paths.ts";
import { pyStrip } from "./py.ts";

export const DEFAULT_ASSISTANT_SPEND_PAUSE_USD = 10;
export const DEFAULT_ASSISTANT_CONTEXT_TOKENS = 0;

/** @eidolon/chat's PERMISSION_LEVELS, which a chat's own level overrides. */
const PERMISSION_LEVELS = ["ask", "auto", "full"] as const;
export type AssistantPermissions = (typeof PERMISSION_LEVELS)[number];
export const DEFAULT_ASSISTANT_PERMISSIONS: AssistantPermissions = "auto";

/**
 * What she says a task is when she starts it. Each kind but `other` may have an account and model
 * of its own; `other` runs on the assistant's.
 */
export const TASK_KINDS = ["quick", "coding", "research", "other"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface AssistantSettings {
  /** Assistant Mode: whether she offers tasks at all. */
  readonly enabled: boolean;
  /** Absolute folders every task may write besides its own. */
  readonly folders: readonly string[];
  /** Tasks may run commands, on macOS and Linux, and on Windows with a shell for them. */
  readonly bash: boolean;
  /** A task asks to go on each time its spend crosses a multiple of this; 0 never. */
  readonly spendPauseUsd: number;
  /** The context window a task's requests are kept within, in tokens; 0 leaves it to the model's. */
  readonly contextTokens: number;
  /** How much a task asks the owner, in a chat that picks no level of its own. */
  readonly permissions: AssistantPermissions;
}

export function assistantSettings(): AssistantSettings {
  const spendPauseUsd = envFloat("ASSISTANT_SPEND_PAUSE_USD", DEFAULT_ASSISTANT_SPEND_PAUSE_USD);
  const contextTokens = envInt("ASSISTANT_CONTEXT_TOKENS", DEFAULT_ASSISTANT_CONTEXT_TOKENS);
  return {
    enabled: envFlag("ASSISTANT_ENABLED", true),
    folders: (envOptional("ASSISTANT_FOLDERS") ?? "")
      .split(",")
      .map((folder) => pyStrip(folder))
      .filter((folder) => folder !== "")
      .map((folder) => resolve(expandUser(folder))),
    bash: envFlag("ASSISTANT_BASH", true),
    // A value that is no amount mustn't turn the spend pauses off: only 0 does.
    spendPauseUsd:
      Number.isFinite(spendPauseUsd) && spendPauseUsd >= 0
        ? spendPauseUsd
        : DEFAULT_ASSISTANT_SPEND_PAUSE_USD,
    contextTokens: contextTokens >= 0 ? contextTokens : DEFAULT_ASSISTANT_CONTEXT_TOKENS,
    // A misspelled level may have been meant as ask, so it asks.
    permissions: envChoice(
      "ASSISTANT_PERMISSIONS",
      PERMISSION_LEVELS,
      envOptional("ASSISTANT_PERMISSIONS") === undefined ? DEFAULT_ASSISTANT_PERMISSIONS : "ask",
    ),
  };
}
