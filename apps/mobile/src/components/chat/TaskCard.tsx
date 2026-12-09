import { useLingui } from "@lingui/react/macro";
import { View } from "react-native";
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
import { Touchable } from "~/components/ui/Touchable";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import { confirm } from "~/lib/confirm";
import { haptics } from "~/lib/haptics";

/** A card lifted a hair off the page, as the system's own cards are. */
const CARD_SHADOW = "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.05)";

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
      <View
        className="mx-edge my-2 flex-row items-center gap-3 rounded-[20px] border border-outline-variant bg-surface px-4 py-3.5 dark:bg-surface-container"
        style={{ borderCurve: "continuous", boxShadow: CARD_SHADOW }}
      >
        <Spinner size="small" />
        <Text variant="subhead" tone="muted">{t`Task`}</Text>
      </View>
    );
  }
  return <Card task={task} />;
}

/** `onOpenChat` adds a row that leads to the chat she started it in, where the card is shown elsewhere. */
export function Card({ task, onOpenChat }: { task: TaskSnapshot; onOpenChat?: () => void }) {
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
  // What the card's badge says at a glance: done, failed, waiting on the owner, or under way.
  const tone =
    task.status === "failed"
      ? colors.error
      : task.status === "succeeded"
        ? colors.success
        : question
          ? colors.warning
          : live
            ? colors.primary
            : colors.onSurfaceVariant;
  return (
    <View
      testID={`task-${task.id}`}
      className="mx-edge my-2 overflow-hidden rounded-[20px] border border-outline-variant bg-surface dark:bg-surface-container"
      style={{ borderCurve: "continuous", boxShadow: CARD_SHADOW }}
    >
      <View className="gap-2 px-4 pt-3.5 pb-3.5">
        <View className="flex-row items-center gap-2.5">
          <View
            className="size-7 items-center justify-center rounded-full"
            style={{ backgroundColor: alpha(tone, 0.14) }}
          >
            {live ? (
              <Spinner size="small" />
            ) : (
              <Icon name={statusIcon(task)} size={16} color={tone} />
            )}
          </View>
          <Text
            variant="footnote"
            tone="none"
            className="flex-1 font-semibold"
            style={{ color: tone }}
            numberOfLines={1}
            testID="task-status"
          >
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
                void confirm({
                  title: t`Stop this task?`,
                  message: task.brief.goal,
                  confirmLabel: t`Stop`,
                  destructive: true,
                }).then((yes) => {
                  if (yes) stop.mutate();
                })
              }
            />
          ) : null}
        </View>
        <Text variant="callout" className="font-medium" numberOfLines={ended(task.status) ? 2 : 6}>
          {task.brief.goal}
        </Text>
        {task.outcome?.status === "failed" ? (
          <Text variant="subhead" tone="error" numberOfLines={4}>
            {task.outcome.error}
          </Text>
        ) : null}
      </View>
      {question ? (
        <View className="gap-2.5 border-outline-variant border-t bg-surface-container-low px-4 pt-3.5 pb-4 dark:bg-surface-container-high">
          <Text variant="headline" testID="task-question">
            {question.ask}
          </Text>
          {question.about ? (
            <View
              className="self-start rounded-lg bg-surface-container-high px-2.5 py-1.5 dark:bg-surface-container-highest"
              style={{ borderCurve: "continuous" }}
            >
              <Text variant="footnote" className="font-mono" numberOfLines={8}>
                {question.about}
              </Text>
            </View>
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
                    testID="task-always"
                    label={t`Trust`}
                    disabled={answering}
                    onPress={() => answer("always")}
                  />
                  <Button
                    testID="task-deny"
                    label={t`Don't Trust`}
                    variant="outlined"
                    disabled={answering}
                    onPress={() => answer("deny")}
                  />
                </>
              ) : (
                <>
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
                  <Button
                    testID="task-deny"
                    label={t`Deny`}
                    variant="outlined"
                    disabled={answering}
                    onPress={() => answer("deny")}
                  />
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
      {onOpenChat ? (
        <Touchable
          testID="task-open-chat"
          accessibilityRole="button"
          onPress={onOpenChat}
          className="flex-row items-center justify-between border-outline-variant border-t px-4 py-3"
        >
          <Text variant="subhead" tone="primary" className="font-medium">{t`Open Chat`}</Text>
          <Icon name="chevronRight" size={13} color={colors.outline} />
        </Touchable>
      ) : null}
    </View>
  );
}
