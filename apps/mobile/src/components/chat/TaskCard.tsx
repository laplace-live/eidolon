import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { Text as NativeText, View } from "react-native";
import {
  MCP_HINT_TEXT,
  REVIEW_TEXT,
  STATUS_LABELS,
  shellName,
  visibleCommand,
} from "@/features/tasks/labels";
import {
  useAnswering,
  useApproveTask,
  useChatTask,
  useContinueTask,
  useStopTask,
} from "@/features/tasks/queries";
import { ended, questionOf } from "@/features/tasks/state";
import { callOf, scriptCodeOf, wholeText } from "@/features/tasks/transcript";
import { useTaskEvents } from "@/features/tasks/use-task-events";
import type { McpArgument, TaskAction, TaskSnapshot, TaskStatus } from "@/lib/api";
import { formatSpend } from "@/lib/format";
import { Button } from "~/components/ui/Button";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { alpha, type ColorRole } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import { confirm } from "~/lib/confirm";
import { haptics } from "~/lib/haptics";
import type { Locale } from "~/lib/i18n";

const CARD =
  "mx-edge my-2 rounded-[20px] border border-outline-variant bg-surface dark:bg-surface-container";
/** A card lifted a hair off the page, as the system's own cards are. */
const CARD_STYLE = {
  borderCurve: "continuous",
  boxShadow: "0 1px 2px rgba(0, 0, 0, 0.04), 0 8px 24px rgba(0, 0, 0, 0.05)",
} as const;

/** Each status's icon and color on the card's badge; a running task has a spinner. */
const BADGE: Readonly<Record<TaskStatus, readonly [IconName | null, ColorRole]>> = {
  running: [null, "primary"],
  waiting: ["hourglass", "warning"],
  interrupted: ["pauseCircle", "warning"],
  succeeded: ["checkCircle", "success"],
  failed: ["error", "error"],
  cancelled: ["stop", "onSurfaceVariant"],
};

/** A question's answers in the card's order, each with its button's look. */
const ANSWERS = [
  ["allow", "filled"],
  ["allow-all", "tonal"],
  ["deny", "outlined"],
] as const;

function Note({ children }: { children: string }) {
  return (
    <Text variant="footnote" tone="muted">
      {children}
    </Text>
  );
}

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

/** Show All where `cut`, and once pressed, the call `callId` whole, read from the task's transcript. */
function useWholeCall(task: TaskSnapshot, callId: string, cut: boolean) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  // The transcript to where the task waits, and its stream while this is open.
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
function ScriptCode({
  task,
  call: callId,
  script,
}: {
  task: TaskSnapshot;
  call: string;
  script: Extract<TaskAction, { readonly kind: "script" }>;
}) {
  const cut = script.head.length < script.chars;
  const { call, toggle } = useWholeCall(task, callId, cut);
  const whole = call === null ? null : scriptCodeOf(call);
  return (
    <>
      <Code text={whole ?? `${script.head}${cut ? "…" : ""}`} />
      {toggle}
    </>
  );
}

/** Every argument a tool call sends, each by its name: its head, or with Show All its whole value. */
function McpArguments({
  task,
  call: callId,
  args,
}: {
  task: TaskSnapshot;
  call: string;
  args: readonly McpArgument[];
}) {
  const { t } = useLingui();
  const colors = useColors();
  const { call, toggle } = useWholeCall(
    task,
    callId,
    args.some((arg) => arg.head.length < arg.chars),
  );
  const whole = call?.arguments;
  if (args.length === 0) return <Note>{t`It sends no arguments.`}</Note>;
  return (
    <>
      {args.map((arg) => {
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

/** What the task asks, what it asks about, and what to know before answering. */
function useQuestion(task: TaskSnapshot): { ask: string; about?: ReactNode; note?: string } | null {
  const { t, i18n } = useLingui();
  if (task.status === "interrupted")
    return { ask: t`This task stopped partway. Continue picks it up where it left off.` };
  const pending = questionOf(task);
  if (pending === null) return null;
  if (pending.kind === "spend") {
    const lang = i18n.locale as Locale;
    return {
      ask: t`It has spent ${ph({ spent: formatSpend(pending.spentUsd, lang) })}. Let it go on?`,
      note: t`It asks each time it spends another ${ph({ step: formatSpend(task.spendPauseUsd, lang) })}. Settings on your computer has the amount.`,
    };
  }
  const { id, action, call } = pending;
  const { folder } = task.brief;
  // A new question mounts its view anew, its Show All closed: a provider may reuse a call's id.
  switch (action.kind) {
    case "command":
      return {
        ask: t`Let it run this command?`,
        about: <Code text={action.command} />,
        note: t`It runs as you in ${ph({ folder })}, with ${ph({ shell: shellName(action.shell) })} and no sandbox.`,
      };
    case "script":
      return {
        ask: t`Let it run this script?`,
        about: <ScriptCode key={id} task={task} call={call} script={action} />,
        note: t`It runs as you in ${ph({ folder })}, with Node and no sandbox.`,
      };
    case "write":
      return {
        ask: t`Let it write outside its folders?`,
        about: <Code text={action.path} />,
        note:
          action.folder &&
          t`Allow also lets it write anything else in ${ph({ folder: action.folder })} for the rest of this task.`,
      };
    case "mcp":
      return {
        ask: t`Let it run ${ph({ tool: action.tool })} on ${ph({ server: action.server })}?`,
        about: <McpArguments key={id} task={task} call={call} args={action.args} />,
        note: action.hint && t(MCP_HINT_TEXT[action.hint]),
      };
    case "fetch": {
      const site = new URL(action.url).hostname;
      return {
        ask: t`Let it open this page?`,
        about: <Code text={action.url} />,
        note: t`It put this address together itself, so the address could carry your data away. Allow also lets it open anything else on ${ph({ site })} for the rest of this task.`,
      };
    }
  }
}

/** The question with its answers, each sent with its id, so an old card never answers a newer one. */
function Question({ task }: { task: TaskSnapshot }) {
  const { t } = useLingui();
  const approve = useApproveTask(task.id);
  const go = useContinueTask(task.id);
  const answering = useAnswering(task.id);
  const question = useQuestion(task);
  if (question === null) return null;
  const pending = questionOf(task);
  const approval = pending?.kind === "approval" ? pending : null;
  const labels = approval
    ? { allow: t`Allow`, "allow-all": t`Allow All`, deny: t`Deny` }
    : { allow: t`Go On`, "allow-all": t`Don't Ask Again`, deny: t`Stop Task` };
  return (
    <View className="gap-2.5 border-outline-variant border-t bg-surface-container-low px-4 pt-3.5 pb-4 dark:bg-surface-container-high">
      <Text variant="headline" testID="task-question">
        {question.ask}
      </Text>
      {approval?.review ? <Text variant="footnote">{t(REVIEW_TEXT[approval.review])}</Text> : null}
      {/* Shown whole: Allow runs all of it, not only what fits. */}
      {question.about}
      {question.note ? <Note>{question.note}</Note> : null}
      {approval ? (
        <Note>{t`Allow All lets it do this and whatever it would ask about later in this task.`}</Note>
      ) : null}
      <View className="mt-1 flex-row flex-wrap gap-2">
        {pending ? (
          ANSWERS.map(([answer, variant]) => (
            <Button
              key={answer}
              testID={`task-${answer}`}
              label={labels[answer]}
              variant={variant}
              loading={approve.isPending && approve.variables.answer === answer}
              disabled={answering}
              onPress={() => {
                haptics.tap();
                approve.mutate({ answer, pending: pending.id });
              }}
            />
          ))
        ) : (
          <Button
            testID="task-continue"
            label={t`Continue`}
            loading={go.isPending}
            disabled={answering}
            onPress={() => go.mutate()}
          />
        )}
      </View>
    </View>
  );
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
  const { t } = useLingui();
  const colors = useColors();
  const stop = useStopTask(task.id);
  const answering = useAnswering(task.id);
  const [icon, role] = BADGE[task.status];
  const tone = colors[role];
  const over = ended(task.status);
  return (
    <View testID={`task-${task.id}`} className={`${CARD} overflow-hidden`} style={CARD_STYLE}>
      <View className="gap-2 px-4 pt-3.5 pb-3.5">
        <View className="flex-row items-center gap-2.5">
          <View
            className="size-7 items-center justify-center rounded-full"
            style={{ backgroundColor: alpha(tone, 0.14) }}
          >
            {icon ? <Icon name={icon} size={16} color={tone} /> : <Spinner size="small" />}
          </View>
          <Text
            variant="footnote"
            tone="none"
            className="flex-1 font-semibold"
            style={{ color: tone }}
            numberOfLines={1}
            testID="task-status"
          >
            {t(STATUS_LABELS[task.status])}
            {task.status === "running" && task.step ? ` · ${task.step.tool}` : ""}
          </Text>
          {over ? null : (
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
          )}
        </View>
        <Text variant="callout" className="font-medium" numberOfLines={over ? 2 : 6}>
          {task.brief.goal}
        </Text>
        {task.outcome?.status === "failed" ? (
          <Text variant="subhead" tone="error" numberOfLines={4}>
            {task.outcome.error}
          </Text>
        ) : null}
        {task.full && !over ? (
          <Note>{t`You let this task do anything without asking.`}</Note>
        ) : null}
      </View>
      <Question task={task} />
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
