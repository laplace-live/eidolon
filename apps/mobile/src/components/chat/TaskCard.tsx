import { useLingui } from "@lingui/react/macro";
import { Alert, View } from "react-native";
import { STATUS_LABELS } from "@/features/tasks/labels";
import {
  useAnswering,
  useApproveTask,
  useChatTask,
  useContinueTask,
  useStopTask,
} from "@/features/tasks/queries";
import { ended, offers, pauseKind, waitingFor } from "@/features/tasks/state";
import type { TaskApproveRequest, TaskSnapshot } from "@/lib/api";
import { Button } from "~/components/ui/Button";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";

function statusIcon(task: TaskSnapshot): IconName {
  switch (task.status) {
    case "succeeded":
      return "checkCircle";
    case "failed":
      return "error";
    case "cancelled":
      return "stop";
    case "paused":
    case "interrupted":
      return "pauseCircle";
    default:
      return "hourglass";
  }
}

/** What the task asks, and what it asks about, as the card says it. */
function useQuestion(
  task: TaskSnapshot,
): { ask: string; about: string | null; caution: string | null } | null {
  const { t } = useLingui();
  const waiting = waitingFor(task);
  if (waiting === null) return null;
  const pending = task.pending;
  switch (waiting.kind) {
    case "start":
      return {
        ask: t`Start this task?`,
        about: waiting.folder,
        caution: t`It works in this folder on its own once you allow it.`,
      };
    case "path":
      return {
        ask:
          waiting.access === "write"
            ? t`Let it write outside its folders?`
            : t`Let it read outside its folders?`,
        about: waiting.folder ?? waiting.path,
        caution: null,
      };
    case "fetch":
      return { ask: t`Let it fetch from ${waiting.host}?`, about: null, caution: null };
    case "command":
      return {
        ask: t`Let it run this command?`,
        about: pending?.kind === "command" ? pending.command : null,
        caution: t`Commands run as you on your computer, with no sandbox.`,
      };
    case "script":
      return {
        ask: t`Let it run this script?`,
        about: pending?.kind === "script" ? pending.head : null,
        caution: t`Scripts run as you on your computer, with no sandbox.`,
      };
    case "mcp":
      return {
        ask: t`Let it run ${waiting.tool} on ${waiting.server}?`,
        about: null,
        caution: null,
      };
    case "trust":
      return {
        ask: t`This folder has skills of its own. Trust them?`,
        about: waiting.folder,
        caution: t`A skill is instructions a task follows: trust a folder only if you trust its files.`,
      };
    case "spend":
      return {
        ask: t`It has spent $${waiting.spentUsd.toFixed(2)} and paused.`,
        about: null,
        caution: null,
      };
    case "stall":
      return {
        ask: t`The same steps came three turns running, so it paused.`,
        about: null,
        caution: null,
      };
    case "unpriced":
      return {
        ask: t`Its spend can't be priced, so its spend pause can't work.`,
        about: null,
        caution: null,
      };
    case "interrupted":
      return { ask: t`Eidolon stopped while this task ran.`, about: null, caution: null };
    case "paused":
      return { ask: t`It paused, and waits for you to let it go on.`, about: null, caution: null };
  }
}

/** A task she started, in the chat: its goal, how it stands, and its question when it waits on the owner. */
export function TaskCard({ chat, id }: { chat: string; id: string }) {
  const { t } = useLingui();
  const task = useChatTask(chat, id);
  if (task === undefined) {
    return (
      <View className="mx-edge my-1.5 flex-row items-center gap-3 rounded-2xl bg-surface-container px-4 py-3">
        <Spinner size="small" />
        <Text variant="subhead" tone="muted">{t`Task`}</Text>
      </View>
    );
  }
  return <Card task={task} />;
}

export function Card({ task }: { task: TaskSnapshot }) {
  const { t, i18n } = useLingui();
  const colors = useColors();
  const id = task.id;
  const approve = useApproveTask(id);
  const go = useContinueTask(id);
  const stop = useStopTask(id);
  const answering = useAnswering(id);

  const question = useQuestion(task);
  const can = offers(task);
  const pending = task.pending;
  const answer = (value: TaskApproveRequest["answer"]) => {
    haptics.tap();
    approve.mutate({ answer: value, pending });
  };
  // Always is left out where the web app leaves it out: a script, a command that could change
  // the app's mods, and a path it could only read or that names no folder.
  const always =
    pending === undefined ||
    pending.kind === "script" ||
    (pending.kind === "command" && pending.mods === true) ||
    (pending.kind === "path" && (pending.folder === undefined || pending.access === "read"))
      ? null
      : pending.kind === "fetch"
        ? t`Allow Any Site`
        : pending.kind === "command"
          ? t`Always in This Folder`
          : pending.kind === "mcp"
            ? t`Always Allow This Tool`
            : pending.kind === "trust"
              ? null
              : t`Always Allow This Folder`;
  const runs = pending?.kind === "command" || pending?.kind === "script" || pending?.kind === "mcp";
  const live = task.status === "running";
  const tone =
    task.status === "failed"
      ? colors.error
      : task.status === "succeeded"
        ? colors.success
        : colors.onSurfaceVariant;
  return (
    <View
      testID={`task-${task.id}`}
      className="mx-edge my-1.5 gap-2 rounded-2xl bg-surface-container px-4 py-3"
    >
      <View className="flex-row items-center gap-2">
        {live ? <Spinner size="small" /> : <Icon name={statusIcon(task)} size={18} color={tone} />}
        <Text variant="footnote" tone="muted" className="flex-1 font-medium" testID="task-status">
          {i18n._(STATUS_LABELS[task.status])}
          {live && task.step ? ` · ${task.step.tool}` : ""}
        </Text>
        {can.stop ? (
          <Button
            label={t`Stop`}
            variant="text"
            size="sm"
            disabled={answering}
            onPress={() =>
              Alert.alert(t`Stop this task?`, task.brief.goal, [
                { text: t`Cancel`, style: "cancel" },
                { text: t`Stop`, style: "destructive", onPress: () => stop.mutate() },
              ])
            }
          />
        ) : null}
      </View>
      <Text numberOfLines={ended(task.status) ? 2 : 6}>{task.brief.goal}</Text>
      {task.outcome?.status === "failed" ? (
        <Text variant="subhead" tone="error" numberOfLines={4}>
          {task.outcome.error}
        </Text>
      ) : null}
      {question ? (
        <View className="mt-1 gap-2 rounded-xl bg-surface-container-highest p-3">
          <Text variant="headline" testID="task-question">
            {question.ask}
          </Text>
          {question.about ? (
            <Text variant="footnote" className="font-mono" numberOfLines={8}>
              {question.about}
            </Text>
          ) : null}
          {question.caution ? (
            <Text variant="footnote" tone="muted">
              {question.caution}
            </Text>
          ) : null}
          {can.approve ? (
            <View className="mt-1 flex-row flex-wrap gap-2">
              {pending?.kind === "trust" ? (
                <>
                  <Button
                    testID="task-deny"
                    label={t`Don't Trust`}
                    variant="outlined"
                    disabled={answering}
                    onPress={() => answer("deny")}
                  />
                  <Button
                    testID="task-always"
                    label={t`Trust`}
                    disabled={answering}
                    onPress={() => answer("always")}
                  />
                </>
              ) : (
                <>
                  <Button
                    testID="task-deny"
                    label={t`Deny`}
                    variant="outlined"
                    disabled={answering}
                    onPress={() => answer("deny")}
                  />
                  <Button
                    testID="task-once"
                    label={runs ? t`Run Once` : t`Allow Once`}
                    loading={approve.isPending}
                    disabled={answering}
                    onPress={() => answer("once")}
                  />
                  {always ? (
                    <Button
                      testID="task-always"
                      label={always}
                      variant="tonal"
                      disabled={answering}
                      onPress={() => answer("always")}
                    />
                  ) : null}
                </>
              )}
            </View>
          ) : can.continue ? (
            <View className="mt-1 flex-row">
              <Button
                testID="task-continue"
                label={t`Continue`}
                loading={go.isPending}
                disabled={answering}
                onPress={() =>
                  go.mutate(
                    pauseKind(task) === "spend" ? { spendPauseUsd: task.spendPauseUsd } : {},
                  )
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
