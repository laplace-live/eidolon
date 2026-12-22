// Pieces the task card, the waiting bar and the Tasks list share: a task's status, model, spend,
// plan and files, and a command as it runs.

import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  CircleCheckIcon,
  CircleDotIcon,
  CircleExclamationPointIcon,
  CircleIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleXIcon,
  LoaderCircleIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { accountsQuery } from "@/lib/accounts";
import type { TaskModel, TaskSnapshot, TaskStatus, TaskTodoItem } from "@/lib/api";
import { formatSpend } from "@/lib/format";
import { providerName } from "@/lib/providers";
import { cn } from "@/lib/utils";
import { useLang } from "@/locales/i18n";
import { STATUS_LABELS, TODO_STATUS_LABELS, visibleCommand } from "./labels";
import { nextPauseAt, pathIn } from "./state";

/** Where Settings sets Assistant Mode up. */
export const ASSISTANT_SETTINGS = "/settings?tab=assistant";

const STATUS_ICONS = {
  running: LoaderCircleIcon,
  waiting: CircleExclamationPointIcon,
  interrupted: CirclePauseIcon,
  succeeded: CircleCheckIcon,
  failed: CircleXIcon,
  cancelled: CircleSlashIcon,
} as const satisfies Record<TaskStatus, unknown>;

/** Green for done, red for failed, amber for what waits on the owner, gray otherwise. */
const STATUS_CLASS: Record<TaskStatus, string> = {
  running: "bg-card",
  waiting: "border-transparent bg-warning/10 text-warning",
  interrupted: "border-transparent bg-warning/10 text-warning",
  succeeded: "border-transparent bg-success/10 text-success",
  failed: "border-transparent bg-destructive/10 text-destructive dark:bg-destructive/20",
  cancelled: "border-transparent bg-muted text-muted-foreground",
};

export function StatusBadge({ status }: { readonly status: TaskStatus }) {
  const { t } = useLingui();
  const Icon = STATUS_ICONS[status];
  return (
    <Badge variant="outline" data-status={status} className={STATUS_CLASS[status]}>
      <Icon className={cn(status === "running" && "animate-spin text-muted-foreground")} />
      {t(STATUS_LABELS[status])}
    </Badge>
  );
}

/** "anthropic/claude-sonnet-5.5 · OpenRouter": the account as Settings names it, else its provider. */
export function ModelText({
  model,
  className,
}: {
  readonly model: TaskModel;
  readonly className?: string;
}) {
  const accounts = useQuery(accountsQuery).data?.accounts;
  const account = accounts?.find((entry) => entry.id === model.account)?.name;
  return (
    <span className={cn("min-w-0 break-words", className)}>
      <span className="font-mono">{model.model}</span>
      <span className="text-muted-foreground"> · {account ?? providerName(model.account)}</span>
    </span>
  );
}

/** What it spent, the spend it asks at next, and whether some of it couldn't be counted. */
export function SpendText({
  task,
}: {
  readonly task: Pick<TaskSnapshot, "spentUsd" | "spendPauseUsd" | "unpriced">;
}) {
  const { t } = useLingui();
  const lang = useLang();
  const { spentUsd, spendPauseUsd, unpriced } = task;
  const next = nextPauseAt(spentUsd, spendPauseUsd);
  const notes = [
    next !== null && t`asks at ${ph({ amount: formatSpend(next, lang) })}`,
    unpriced !== undefined && t`some of it has no known price`,
  ].filter(Boolean);
  return (
    <span className="tabular-nums">
      {formatSpend(spentUsd, lang)}
      {notes.length > 0 && (
        <span className="text-muted-foreground" title={unpriced}>
          {" · "}
          {notes.join(" · ")}
        </span>
      )}
    </span>
  );
}

const TODO_ICONS = {
  pending: CircleIcon,
  in_progress: CircleDotIcon,
  done: CircleCheckIcon,
} as const satisfies Record<TaskTodoItem["status"], unknown>;

/** Each item with a key of its own: its text, and how often that text came before. */
export function keyed<T>(items: readonly T[], text: (item: T) => string) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const said = text(item);
    const before = seen.get(said) ?? 0;
    seen.set(said, before + 1);
    return { item, key: `${before}:${said}` };
  });
}

/** The plan the worker keeps with its todo tool. */
export function TodoList({ items }: { readonly items: readonly TaskTodoItem[] }) {
  const { t } = useLingui();
  return (
    <ol className="flex flex-col gap-1.5">
      {keyed(items, (item) => item.text).map(({ item, key }) => {
        const Icon = TODO_ICONS[item.status];
        return (
          <li key={key} className="flex gap-2 text-sm">
            <Icon
              aria-hidden
              className={cn(
                "mt-0.5 size-4 shrink-0",
                item.status === "done" ? "text-success" : "text-muted-foreground",
                item.status === "in_progress" && "text-foreground",
              )}
            />
            <span className="sr-only">{t(TODO_STATUS_LABELS[item.status])}: </span>
            <span
              className={cn(
                "min-w-0 break-words",
                item.status === "done" && "text-muted-foreground line-through",
              )}
            >
              {item.text}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Worker-written text inline, its hidden characters spelled out as visibleCommand does. */
export function Escaped({ text }: { readonly text: string }) {
  return visibleCommand(text).map((part) =>
    part.escaped ? (
      <mark key={part.at} className="rounded-sm bg-warning/15 px-0.5 text-warning">
        {part.text}
      </mark>
    ) : (
      <span key={part.at}>{part.text}</span>
    ),
  );
}

/** A text's characters and lines, counted as a tool call's arguments count theirs. */
export function textSize(text: string): { readonly chars: number; readonly lines: number } {
  const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return { chars: text.length, lines };
}

/** A text's size as a card says it: its characters, and its lines when it has more than one. */
export function useSizeText(): (size: {
  readonly chars: number;
  readonly lines: number;
}) => string {
  const { t } = useLingui();
  return (size) => {
    const characters = t`${plural(ph({ count: size.chars }), { one: "# character", other: "# characters" })}`;
    if (size.lines <= 1) return characters;
    const lines = t`${plural(ph({ count: size.lines }), { one: "# line", other: "# lines" })}`;
    return `${characters} · ${lines}`;
  };
}

/** Whether `box` holds more below what it shows. */
function goesOn(box: HTMLElement): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight > 1;
}

/**
 * A command whole, its hidden characters spelled out, wrapped in a box that scrolls once it is
 * taller than its bound: nothing of it is ever cut off where the owner allows it. While more of it
 * is below, it says so, since an overlay scrollbar shows only once the box is scrolled.
 */
export function CommandText({
  command,
  className,
  sized = false,
}: {
  readonly command: string;
  /** A max-height of its own. */
  readonly className?: string;
  /** Its size above it: a command's, where no other line gives it. */
  readonly sized?: boolean;
}) {
  const { t } = useLingui();
  const sizeText = useSizeText();
  const box = useRef<HTMLPreElement>(null);
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    // The box and what it holds: a box at its bound keeps its size while its text grows.
    const observer = new ResizeObserver(() => setBelow(goesOn(element)));
    observer.observe(element);
    if (element.firstElementChild !== null) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {sized && (
        <p className="text-muted-foreground text-xs" data-command-size>
          {sizeText(textSize(command))}
        </p>
      )}
      <div className="relative">
        <pre
          data-command
          ref={box}
          onScroll={(event) => setBelow(goesOn(event.currentTarget))}
          className={cn(
            "max-h-48 overflow-y-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-card px-2.5 py-1.5 font-mono text-xs leading-relaxed",
            className,
          )}
        >
          <span className="block">
            <Escaped text={command} />
          </span>
        </pre>
        {below && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-px bottom-px h-8 rounded-b-md bg-linear-to-t from-card"
          />
        )}
      </div>
      {below && (
        <p className="text-warning text-xs" data-command-more>
          {t`It goes on below: scroll the box to read all of it.`}
        </p>
      )}
    </div>
  );
}

/** A command on one line, cut at its end where it doesn't fit, its hidden characters spelled out. */
export function CommandLine({ command }: { readonly command: string }) {
  return (
    <span className="min-w-0 truncate font-mono" title={command}>
      <Escaped text={command} />
    </span>
  );
}

/** The files it wrote, each from its folder when it lies there, and how many more it left out. */
export function FileList({
  folder,
  files,
  more = 0,
}: {
  readonly folder: string;
  readonly files: readonly string[];
  readonly more?: number;
}) {
  const { t } = useLingui();
  return (
    <ul className="flex flex-col gap-1">
      {files.map((path) => (
        <li key={path} className="wrap-anywhere font-mono text-xs" title={path}>
          {pathIn(folder, path)}
        </li>
      ))}
      {more > 0 && (
        <li className="text-muted-foreground text-xs">{t`and ${ph({ count: more })} more`}</li>
      )}
    </ul>
  );
}
