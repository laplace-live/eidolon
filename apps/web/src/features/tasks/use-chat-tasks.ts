// The open chat's tasks, for its page: read while her log holds any, polled while one is live, the
// one the waiting bar asks about, and when it saw one end whose report isn't in the log yet.
import type { ChatEvent } from "@eidolon/chat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TaskSnapshot, TaskStatus } from "@/lib/api";
import { latestCall, reportStored, taskCalls } from "./calls";
import { chatTasksQuery, tasksQuery } from "./queries";
import { barChoice, ended, endedSince, tasksPoll } from "./state";

export interface ChatTasks {
  /** The task the waiting bar asks about, and how many more wait. */
  readonly bar: { readonly task: TaskSnapshot; readonly others: number } | null;
  /** When the page saw a task end whose report isn't in the log yet, the latest; null for none. */
  readonly awaitingReport: number | null;
}

export function useChatTasks(chatId: string, events: readonly ChatEvent[]): ChatTasks {
  const queryClient = useQueryClient();
  const calls = useMemo(() => taskCalls(events), [events]);
  const query = useQuery({
    ...chatTasksQuery(chatId),
    enabled: calls.some((call) => call.task !== null),
    refetchInterval: (read) => tasksPoll(read.state.data?.tasks, false),
  });
  const tasks = query.data?.tasks;

  // A call of hers that set a task going shows it live from the next read, once: a new task isn't
  // listed yet, and one she took up again is listed as it ended, which no poll looks at.
  const behind =
    tasks === undefined
      ? ""
      : calls
          .filter(
            ({ task, final }) =>
              task !== null &&
              final === null &&
              !tasks.some((each) => each.id === task && !ended(each.status)),
          )
          .map((call) => call.callId)
          .join();
  const { refetch } = query;
  useEffect(() => {
    if (behind === "") return;
    void refetch();
    void queryClient.invalidateQueries({ queryKey: tasksQuery.queryKey, exact: true });
  }, [behind, refetch, queryClient]);

  const seen = useRef<ReadonlyMap<string, TaskStatus> | null>(null);
  // Tasks whose report the page waits for, each with when it saw the end.
  const [watch, setWatch] = useState<ReadonlyMap<string, number>>(() => new Map());
  useEffect(() => {
    if (tasks === undefined) return;
    const before = seen.current;
    seen.current = new Map(tasks.map((task) => [task.id, task.status]));
    const started =
      before === null
        ? // Ended while no page watched, with no final stored for her yet.
          tasks
            .filter((task) => ended(task.status) && latestCall(calls, task.id)?.final === null)
            .map((task) => task.id)
        : endedSince(before, tasks);
    if (started.length === 0) return;
    const at = Date.now();
    setWatch((current) => new Map([...current, ...started.map((id) => [id, at] as const)]));
  }, [tasks, calls]);

  const awaitingReport = useMemo(() => {
    let latest: number | null = null;
    for (const [id, at] of watch) {
      // One she took up again has no report to come before it ends again.
      if (tasks?.some((task) => task.id === id && !ended(task.status))) continue;
      const call = latestCall(calls, id);
      if (call === undefined || !reportStored(events, call)) latest = Math.max(latest ?? at, at);
    }
    return latest;
  }, [watch, tasks, calls, events]);

  const bar = useMemo(() => (tasks === undefined ? null : barChoice(tasks)), [tasks]);
  return { bar, awaitingReport };
}
