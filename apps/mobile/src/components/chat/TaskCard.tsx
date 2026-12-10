import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { Text as NativeText, View } from "react-native";
import { MCP_HINT_TEXT, pathGrant, STATUS_LABELS, visibleCommand } from "@/features/tasks/labels";
import {
  useAnswering,
  useApproveTask,
  useChatTask,
  useContinueTask,
  useStopTask,
} from "@/features/tasks/queries";
import { ended, offers, pauseKind, waitingFor } from "@/features/tasks/state";
import { callOf, scriptCodeOf } from "@/features/tasks/transcript";
import { useTaskEvents } from "@/features/tasks/use-task-events";
import type { TaskApproveRequest, TaskPending, TaskSnapshot } from "@/lib/api";
import { Button } from "~/components/ui/Button";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import { confirm } from "~/lib/confirm";
import { haptics } from "~/lib/haptics";

const CARD =
  "mx-edge my-2 rounded-[20px] border border-outline-variant bg-surface dark:bg-surface-container";
/** A card lifted a hair off the page, as the system's own cards are. */
const CARD_STYLE = {
  borderCurve: "continuous",
  boxShadow: "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.05)",
} as const;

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

type McpPending = Extract<TaskPending, { readonly kind: "mcp" }>;
type ScriptPending = Extract<TaskPending, { readonly kind: "script" }>;

/** Worker-written text with each hidden character spelled out and marked, as the web's card has it. */
function spelled(text: string, warning: string): ReactNode[] {
  return visibleCommand(text).map((part) => (
    <NativeText
      key={part.at}
      style={part.escaped ? { color: warning, backgroundColor: alpha(warning, 0.15) } : undefined}
    >
      {part.text}
    </NativeText>
  ));
}

/** Code, a path or an argument's value, whole and set apart in type that shows every character. */
function Code({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View
      className="self-start rounded-lg bg-surface-container-high px-2.5 py-1.5 dark:bg-surface-container-highest"
      style={{ borderCurve: "continuous" }}
    >
      <Text variant="footnote" className="font-mono">
        {spelled(text, colors.warning)}
      </Text>
    </View>
  );
}

/** An argument's whole value: a string as it is, anything else as indented JSON. */
function wholeText(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
}

/**
 * A new question keys its whole-call view, which then starts closed and reads the transcript anew:
 * some providers reuse call ids, and a card can go from one question to the next while mounted.
 */
const questionKey = (pending: { readonly call: string; readonly key: string }) =>
  `${pending.call}:${pending.key}`;

/** Show All where `cut`, and once pressed, the call `callId` whole, read from the task's transcript. */
function useWholeCall(task: TaskSnapshot, callId: string, cut: boolean) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  // A task waiting on its card doesn't run, so this reads its transcript once, to its end.
  const events = useTaskEvents(task.id, false, all);
  const call = all ? callOf(events.view, callId) : null;
  const toggle = cut ? (
    <Button
      label={all ? t`Show Less` : t`Show All`}
      variant="text"
      size="sm"
      loading={all && call === null && !events.loaded}
      onPress={() => setAll(!all)}
    />
  ) : null;
  return { call, toggle };
}

/** A script's code: its head, and with Show All the whole code it would run. */
function ScriptCode({ task, pending }: { task: TaskSnapshot; pending: ScriptPending }) {
  const cut = pending.head.length < pending.chars;
  const { call, toggle } = useWholeCall(task, pending.call, cut);
  const whole = call === null ? null : scriptCodeOf(call);
  return (
    <>
      <Code text={whole ?? `${pending.head}${cut ? "…" : ""}`} />
      {toggle}
    </>
  );
}

/** Every argument a tool call sends, each by its name: its head, or with Show All its whole value. */
function McpArguments({ task, pending }: { task: TaskSnapshot; pending: McpPending }) {
  const colors = useColors();
  const { call, toggle } = useWholeCall(
    task,
    pending.call,
    pending.args.some((arg) => arg.head.length < arg.chars),
  );
  const whole = call?.arguments;
  return (
    <>
      {pending.args.map((arg) => {
        const full = whole !== undefined && Object.hasOwn(whole, arg.name);
        const cut = !full && arg.head.length < arg.chars;
        return (
          <View key={arg.name} className="gap-1">
            <Text variant="footnote" tone="muted" className="font-mono">
              {spelled(arg.name, colors.warning)}
            </Text>
            <Code text={full ? wholeText(whole[arg.name]) : `${arg.head}${cut ? "…" : ""}`} />
          </View>
        );
      })}
      {toggle}
    </>
  );
}

/** What the task asks, and what it asks about, as the card says it. */
function useQuestion(
  task: TaskSnapshot,
): { ask: string; about: string | null; caution: string | null } | null {
  const { t, i18n } = useLingui();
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
        about: waiting.path,
        // What Allow Once grants: everything in its folder, or the path alone.
        caution: i18n._(pathGrant(waiting).allow),
      };
    case "fetch":
      return { ask: t`Let it fetch from ${waiting.host}?`, about: null, caution: null };
    case "command":
      return {
        ask: t`Let it run this command?`,
        about: pending?.kind === "command" ? pending.command : null,
        caution: t`Commands run as you on your computer, with no sandbox.`,
      };
    // The card shows a script's code and a tool call's arguments under the question.
    case "script":
      return {
        ask: t`Let it run this script?`,
        about: null,
        caution: t`Scripts run as you on your computer, with no sandbox.`,
      };
    case "mcp":
      return {
        ask: t`Let it run ${waiting.tool} on ${waiting.server}?`,
        about: null,
        caution:
          pending?.kind === "mcp" && pending.hint !== undefined
            ? i18n._(MCP_HINT_TEXT[pending.hint])
            : null,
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
      <View className={`${CARD} flex-row items-center gap-3 px-4 py-3.5`} style={CARD_STYLE}>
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
  // the app's mods, and a path it could only read or that names no folder. Trust has its own.
  const always =
    pending === undefined ||
    (pending.kind === "command" && pending.mods === true) ||
    (pending.kind === "path" && (pending.folder === undefined || pending.access === "read"))
      ? null
      : {
          start: t`Always Allow This Folder`,
          path: t`Always Allow This Folder`,
          fetch: t`Allow Any Site`,
          command: t`Always in This Folder`,
          mcp: t`Always Allow This Tool`,
          script: null,
          trust: null,
        }[pending.kind];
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
    <View testID={`task-${task.id}`} className={`${CARD} overflow-hidden`} style={CARD_STYLE}>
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
          {/* Shown whole: Run Once runs all of it, not only what fits. */}
          {question.about ? <Code text={question.about} /> : null}
          {can.approve && pending?.kind === "script" ? (
            <ScriptCode key={questionKey(pending)} task={task} pending={pending} />
          ) : null}
          {can.approve && pending?.kind === "mcp" ? (
            <McpArguments key={questionKey(pending)} task={task} pending={pending} />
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
