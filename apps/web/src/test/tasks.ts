import type { TaskSnapshot, TaskStatus } from "@/lib/api";

export const TASK_STATUSES = [
  "running",
  "waiting",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
] as const satisfies readonly TaskStatus[];

/** The chat's task `n`, created `n` ms in, with `more`. */
export function task(
  n: number,
  status: TaskStatus,
  more: Partial<TaskSnapshot> = {},
): TaskSnapshot {
  return {
    v: 1,
    id: `0190f5c8-0000-7000-8000-00000000a00${n}`,
    createdAt: n,
    status,
    chat: { id: "chat-1", persona: "milky-green", call: `c${n}` },
    brief: { goal: `goal ${n}`, folder: "/Users/me/site" },
    model: { account: "openrouter", model: "test/model" },
    grants: [],
    spendPauseUsd: 1,
    spentUsd: 0,
    files: { read: [], written: [] },
    ...more,
  };
}
