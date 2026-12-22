// What a task waiting on the owner asks, whole, with its answers: an OK for a command, a script, a
// file outside its folders, an MCP server's tool or a page, whether to go on spending, and Continue
// for one that was interrupted. The waiting bar shows it, and nothing else does.

import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { CircleExclamationPointIcon, CirclePauseIcon, ShieldCheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type {
  AssistantStatus,
  McpArgument,
  TaskAction,
  TaskApproveRequest,
  TaskPending,
  TaskSnapshot,
} from "@/lib/api";
import { formatSpend } from "@/lib/format";
import { statusQuery } from "@/lib/query";
import { useLang } from "@/locales/i18n";
import { MCP_HINT_TEXT, REVIEW_TEXT, shellName } from "./labels";
import { ASSISTANT_SETTINGS, CommandText, Escaped, useSizeText } from "./parts";
import { useAnswering, useApproveTask, useContinueTask } from "./queries";
import { questionOf } from "./state";
import { callOf, scriptCodeOf, wholeText } from "./transcript";
import { useTaskEvents } from "./use-task-events";

type Approval = Extract<TaskPending, { readonly kind: "approval" }>;
type Spend = Extract<TaskPending, { readonly kind: "spend" }>;
type ActionOf<Kind extends TaskAction["kind"]> = Extract<TaskAction, { readonly kind: Kind }>;
type Answer = TaskApproveRequest["answer"];

/** What a waiting task waits for, in a line: the Tasks list's rows say it. */
export function useWaitingText(task: TaskSnapshot): string | null {
  const { t } = useLingui();
  const lang = useLang();
  if (task.status === "interrupted") return t`Waiting for you to continue it`;
  const pending = questionOf(task);
  if (pending === null) return null;
  if (pending.kind === "spend") {
    const spent = formatSpend(pending.spentUsd, lang);
    return t`Waiting for your OK to spend more than ${ph({ spent })}`;
  }
  const { action } = pending;
  const { folder } = task.brief;
  switch (action.kind) {
    // The waiting bar shows the command, or the code, in a box that can't cut it off.
    case "command":
      return t`Waiting for your OK to run a command in ${ph({ folder })}`;
    case "script":
      return t`Waiting for your OK to run a script in ${ph({ folder })}`;
    case "write":
      return t`Waiting for your OK to write ${ph({ path: action.path })}`;
    case "mcp":
      return t`Waiting for your OK to run ${ph({ tool: action.tool })} on ${ph({ server: action.server })}`;
    case "fetch":
      return t`Waiting for your OK to open a page on ${ph({ host: new URL(action.url).host })}`;
  }
}

/** Why Assistant Mode keeps the task from going on, with the way to Settings. */
function ModeNote({ assistant }: { readonly assistant: AssistantStatus }) {
  const { t } = useLingui();
  return (
    <p className="text-muted-foreground text-xs">
      {assistant.enabled
        ? t`Assistant Mode isn't ready, so this can't go on yet.`
        : t`Assistant Mode is off, so this task can't go on. You can still stop it.`}{" "}
      <Link to={ASSISTANT_SETTINGS} className="underline underline-offset-4 hover:text-foreground">
        {t`Open Settings`}
      </Link>
    </p>
  );
}

/** The question, what it is about, which scrolls when it is tall, and the answers, always in view. */
function Frame({
  icon,
  title,
  children,
  note,
  actions,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly children?: ReactNode;
  /** Beside the answers: what one of them does. */
  readonly note?: string;
  readonly actions: ReactNode;
}) {
  return (
    <>
      <p className="flex shrink-0 items-start gap-2 font-medium text-sm">
        <span className="mt-0.5 shrink-0 text-warning [&_svg]:size-4">{icon}</span>
        <span className="min-w-0 wrap-anywhere">{title}</span>
      </p>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto empty:hidden">{children}</div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {note !== undefined && (
          <p className="min-w-0 flex-1 basis-56 text-muted-foreground text-xs">{note}</p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
      </div>
    </>
  );
}

/**
 * The three answers to a question, each sent with its id: one the task no longer asks is refused,
 * so an old page never answers a newer question.
 */
function Answers({
  task,
  pending,
  labels,
}: {
  readonly task: TaskSnapshot;
  readonly pending: TaskPending;
  readonly labels: Readonly<Record<Answer, string>>;
}) {
  const approve = useApproveTask(task.id);
  const busy = useAnswering(task.id);
  const button = (answer: Answer, variant: "default" | "outline") => (
    <Button
      variant={variant}
      size="sm"
      data-answer={answer}
      disabled={busy}
      onClick={() => approve.mutate({ answer, pending: pending.id })}
    >
      {approve.isPending && approve.variables.answer === answer && <Spinner />}
      {labels[answer]}
    </Button>
  );
  return (
    <>
      {button("deny", "outline")}
      {button("allow-all", "outline")}
      {button("allow", "default")}
    </>
  );
}

/** What Approve for Me's review says the action could do, when the review asked. */
function ReviewNote({ pending }: { readonly pending: Approval }) {
  const { t } = useLingui();
  if (pending.review === undefined) return null;
  return (
    <p className="flex items-start gap-2 text-xs" data-review={pending.review}>
      <ShieldCheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <span>{t(REVIEW_TEXT[pending.review])}</span>
    </p>
  );
}

function Note({ children }: { readonly children: string }) {
  return <p className="wrap-anywhere text-muted-foreground text-xs">{children}</p>;
}

/** A question's Show All, Show Less once pressed, and then the call `callId` whole, as it was sent. */
function useWholeCall(task: TaskSnapshot, callId: string, action: string) {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  // The transcript to where the task waits, and its stream while this is open.
  const events = useTaskEvents(task.id, false, all);
  const call = all ? callOf(events.view, callId) : null;
  const toggle = (
    <Button
      variant="link"
      size="xs"
      className="h-auto p-0"
      aria-expanded={all}
      data-action={action}
      onClick={() => setAll(!all)}
    >
      {all && call === null && !events.loaded && <Spinner />}
      {all ? t`Show Less` : t`Show All`}
    </Button>
  );
  return { call, toggle };
}

/**
 * Every argument a tool call sends, each with its size and its head, or with Show All, its whole
 * value, read from the task's transcript: an owner approves only what was shown.
 */
function McpArguments({
  task,
  call: callId,
  args,
}: {
  readonly task: TaskSnapshot;
  readonly call: string;
  readonly args: readonly McpArgument[];
}) {
  const { t } = useLingui();
  const sizeText = useSizeText();
  const { call, toggle } = useWholeCall(task, callId, "arguments");
  const whole = call?.arguments;
  if (args.length === 0) return <Note>{t`It sends no arguments.`}</Note>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Note>{t`It sends these:`}</Note>
        {toggle}
      </div>
      <dl className="flex flex-col gap-2">
        {args.map((arg) => {
          const full = whole !== undefined && Object.hasOwn(whole, arg.name);
          const cut = !full && arg.head.length < arg.chars;
          return (
            <div key={arg.name} className="flex flex-col gap-1" data-argument={arg.name}>
              <dt className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="wrap-anywhere font-medium font-mono">
                  <Escaped text={arg.name} />
                </span>
                <span className="text-muted-foreground">{sizeText(arg)}</span>
              </dt>
              <dd>
                <CommandText
                  command={full ? wholeText(whole[arg.name]) : `${arg.head}${cut ? "…" : ""}`}
                  className={full ? "max-h-80" : "max-h-24"}
                />
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/**
 * A script's code with the whole code's size: its head, and where that is cut, Show All for the
 * whole code, read from the task's transcript.
 */
function ScriptCode({
  task,
  call: callId,
  script,
}: {
  readonly task: TaskSnapshot;
  readonly call: string;
  readonly script: ActionOf<"script">;
}) {
  const sizeText = useSizeText();
  const { call, toggle } = useWholeCall(task, callId, "code");
  const whole = call === null ? null : scriptCodeOf(call);
  const cut = script.head.length < script.chars;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <Note>{sizeText(script)}</Note>
        {cut && toggle}
      </div>
      <CommandText
        command={whole ?? `${script.head}${cut ? "…" : ""}`}
        className={whole === null ? undefined : "max-h-80"}
      />
    </div>
  );
}

/** What an action would do, whole. */
function ActionView({
  task,
  pending,
}: {
  readonly task: TaskSnapshot;
  readonly pending: Approval;
}) {
  const { t } = useLingui();
  const { action, call } = pending;
  const { folder } = task.brief;
  // A new question mounts the view anew, its Show All closed: a provider may reuse a call's id.
  switch (action.kind) {
    case "command":
      return (
        <>
          <CommandText command={action.command} sized />
          <Note>{t`It runs as you in ${ph({ folder })}, with ${ph({ shell: shellName(action.shell) })} and no sandbox.`}</Note>
        </>
      );
    case "script":
      return (
        <>
          <ScriptCode key={pending.id} task={task} call={call} script={action} />
          <Note>{t`It runs as you in ${ph({ folder })}, with Node and no sandbox.`}</Note>
        </>
      );
    case "write":
      return (
        <>
          <CommandText command={action.path} />
          {action.folder !== undefined && (
            <Note>{t`Allow also lets it write anything else in ${ph({ folder: action.folder })} for the rest of this task.`}</Note>
          )}
        </>
      );
    case "mcp":
      return (
        <>
          {action.hint !== undefined && <Note>{t(MCP_HINT_TEXT[action.hint])}</Note>}
          <McpArguments key={pending.id} task={task} call={call} args={action.args} />
        </>
      );
    case "fetch": {
      const site = new URL(action.url).hostname;
      return (
        <>
          <CommandText command={action.url} />
          <Note>{t`It put this address together itself, so the address could carry your data away. Allow also lets it open anything else on ${ph({ site })} for the rest of this task.`}</Note>
        </>
      );
    }
  }
}

function ApprovalQuestion({
  task,
  pending,
}: {
  readonly task: TaskSnapshot;
  readonly pending: Approval;
}) {
  const { t } = useLingui();
  const { action } = pending;
  const question = (): string => {
    switch (action.kind) {
      case "command":
        return t`Let it run this command?`;
      case "script":
        return t`Let it run this script?`;
      case "write":
        return t`Let it write outside its folders?`;
      case "mcp":
        return t`Let it run ${ph({ tool: action.tool })} on ${ph({ server: action.server })}?`;
      case "fetch":
        return t`Let it open this page?`;
    }
  };
  const labels = { deny: t`Deny`, "allow-all": t`Allow All`, allow: t`Allow` };
  return (
    <Frame
      icon={<CircleExclamationPointIcon />}
      title={question()}
      note={t`Allow All lets it do this and whatever it would ask about later in this task.`}
      actions={<Answers task={task} pending={pending} labels={labels} />}
    >
      <ReviewNote pending={pending} />
      <ActionView task={task} pending={pending} />
    </Frame>
  );
}

function SpendQuestion({
  task,
  pending,
}: {
  readonly task: TaskSnapshot;
  readonly pending: Spend;
}) {
  const { t } = useLingui();
  const lang = useLang();
  const spent = formatSpend(pending.spentUsd, lang);
  const step = formatSpend(task.spendPauseUsd, lang);
  const labels = {
    deny: t`Stop Task`,
    "allow-all": t`Don't Ask Again`,
    allow: t`Go On`,
  };
  return (
    <Frame
      icon={<CirclePauseIcon />}
      title={t`It has spent ${ph({ spent })}. Let it go on?`}
      note={t`It asks each time it spends another ${ph({ step })}. Settings has the amount.`}
      actions={<Answers task={task} pending={pending} labels={labels} />}
    />
  );
}

function ContinueQuestion({ task }: { readonly task: TaskSnapshot }) {
  const { t } = useLingui();
  const assistant = useQuery(statusQuery).data?.assistant;
  const resume = useContinueTask(task.id);
  const busy = useAnswering(task.id);
  const blocked = assistant !== undefined && (!assistant.enabled || !assistant.ready);
  return (
    <Frame
      icon={<CirclePauseIcon />}
      title={t`This task stopped partway. Continue picks it up where it left off.`}
      actions={
        <Button
          size="sm"
          data-answer="continue"
          disabled={busy || blocked}
          onClick={() => resume.mutate()}
        >
          {resume.isPending && <Spinner />}
          {t`Continue`}
        </Button>
      }
    >
      {blocked && <ModeNote assistant={assistant} />}
    </Frame>
  );
}

/** What `task` asks the owner, with its answers; nothing while it asks nothing. */
export function TaskQuestion({ task }: { readonly task: TaskSnapshot }) {
  if (task.status === "interrupted") return <ContinueQuestion task={task} />;
  const pending = questionOf(task);
  if (pending === null) return null;
  return pending.kind === "spend" ? (
    <SpendQuestion task={task} pending={pending} />
  ) : (
    <ApprovalQuestion task={task} pending={pending} />
  );
}
