// Settings' Mods: every mod in the data home's ui/mods folder, each with its switch, which writes
// mods.json, what the last page to run it found wrong, how this computer runs its server.js, the
// tools that gives her and what it last told her, and where one someone shared came from; safe
// mode, and the way back from it. The folder is this computer's, whichever server the app talks to.
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { PuzzleIcon, ShieldCheckIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { useMods } from "@/components/mods";
import { SectionCard } from "@/components/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { call, type UiMod, type UiModOrigin, type UiModServer } from "@/lib/api";
import { toastError } from "@/lib/feedback";
import { leaveSafeMode, reloadInSafeMode, safeMode } from "@/lib/safe-mode";

/** The GitHub topic people share mods under, as @eidolon/config/ui-mods names it (MOD_TOPIC_URL). */
const SHARED_MODS = "https://github.com/topics/eidolon-mod";

/** Where a mod someone shared came from: its folder at the commit it was added from. */
function OriginLine({ origin }: { readonly origin: UiModOrigin }) {
  const where = `${origin.repo}${origin.path === "" ? "" : `/${origin.path}`}@${origin.commit.slice(0, 7)}`;
  return (
    <span className="inline-links break-all text-muted-foreground text-xs">
      {origin.changed ? (
        <Trans>
          From{" "}
          <a href={origin.url} target="_blank" rel="noreferrer noopener" className="font-mono">
            {where}
          </a>
          , changed here since.
        </Trans>
      ) : (
        <Trans>
          From{" "}
          <a href={origin.url} target="_blank" rel="noreferrer noopener" className="font-mono">
            {where}
          </a>
          .
        </Trans>
      )}
    </span>
  );
}

/** What went wrong with one of a mod's files, as its error file keeps it. */
function ErrorText({ text }: { readonly text: string }) {
  return (
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/50 p-3 font-mono text-muted-foreground text-xs">
      {text}
    </pre>
  );
}

/** How this computer runs a mod's server.js: its state, the tools it gives her, what it last said. */
function ServerLines({ server }: { readonly server: UiModServer }) {
  const { t } = useLingui();
  const state =
    server.problem ??
    {
      off: t`Its server.js runs while the mod is on.`,
      starting: t`Its server.js is starting…`,
      running: t`Its server.js runs on this computer.`,
      failed: t`Its server.js failed:`,
    }[server.state];
  return (
    <>
      <span className="text-muted-foreground text-sm">{state}</span>
      {server.state === "running" && server.tools.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
          {t`Her tools:`}
          {server.tools.map((tool) => (
            <code key={tool} className="rounded bg-muted px-1.5 py-0.5 font-mono">
              {tool}
            </code>
          ))}
        </span>
      )}
      {server.error !== null && <ErrorText text={server.error} />}
      {server.context !== null && (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">{t`What It Last Told Her`}</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/50 p-3 font-mono">
            {server.context}
          </pre>
        </details>
      )}
    </>
  );
}

function ModRow({
  mod,
  loading,
  busy,
  onSwitch,
}: {
  readonly mod: UiMod;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly onSwitch: (on: boolean) => void;
}) {
  const { t } = useLingui();
  const name = mod.name;
  // A mod of server.js alone has no page half to say anything of.
  const paged = mod.hash !== null || mod.problem !== null;
  const state =
    mod.problem ??
    (!mod.on
      ? t`Off.`
      : safeMode()
        ? t`On, but not in this window, which is in safe mode.`
        : loading
          ? t`Starting…`
          : mod.error === null
            ? t`Running in every open window.`
            : t`On, and failed in a window:`);
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0" data-mod={name}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="break-all font-medium font-mono text-sm">{name}</span>
          {paged && <span className="text-muted-foreground text-sm">{state}</span>}
          {mod.server !== null && <ServerLines server={mod.server} />}
          {mod.origin !== null && <OriginLine origin={mod.origin} />}
        </div>
        <Switch
          checked={mod.on}
          disabled={busy || (mod.hash === null && mod.server?.hash == null && !mod.on)}
          onCheckedChange={onSwitch}
          aria-label={t`Run ${name}`}
        />
      </div>
      {mod.error !== null && <ErrorText text={mod.error} />}
    </li>
  );
}

export function ModsCard() {
  const { t } = useLingui();
  const view = useMods();
  // The switch shows what the stream says next, and never this answer: an answer that arrives
  // after a newer line, for another switch or another window, would bring back an older list.
  const turn = useMutation({
    mutationFn: ({ name, on }: { readonly name: string; readonly on: boolean }) =>
      call("PUT /api/local/ui/mods/:name", { params: { name }, body: { on } }),
    onError: toastError,
  });

  return (
    <SectionCard
      title={t`Mods`}
      description={
        <Trans>
          Code in the ui/mods folder of Eidolon's data home, which every window of the app runs
          while it's on, and runs again whenever it's saved; a mod's server.js runs on this computer
          instead, and can give her text and tools. A mod can do anything you can in the app,
          approve a task's command included: turn on only mods you trust. Ask her for one, or point
          an agent at the AGENTS.md in the ui folder. People share mods on GitHub under the topic{" "}
          <a href={SHARED_MODS} target="_blank" rel="noreferrer noopener">
            eidolon-mod
          </a>
          : give her one's link, and she reads it before she adds it.
        </Trans>
      }
      note={t`If a mod breaks a window, Reload without Mods opens it in safe mode, which runs none.`}
      actions={
        <Button variant="outline" onClick={reloadInSafeMode} disabled={safeMode()}>
          {t`Reload without Mods`}
        </Button>
      }
    >
      {safeMode() && (
        <Alert>
          <ShieldCheckIcon />
          <AlertTitle>{t`This window is in safe mode`}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            <span>{t`It runs no mods, whatever is turned on below.`}</span>
            <Button size="sm" onClick={leaveSafeMode}>
              {t`Turn Mods Back On`}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {view.problem !== null && (
        <Alert variant="destructive">
          <AlertTitle>{t`mods.json doesn't check out`}</AlertTitle>
          <AlertDescription>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs">{view.problem}</pre>
          </AlertDescription>
        </Alert>
      )}
      {view.mods.length === 0 ? (
        <EmptyState
          icon={<PuzzleIcon />}
          title={t`No mods yet`}
          description={t`A mod adds a page, a section on Home or styles to the app.`}
        />
      ) : (
        <ul className="flex flex-col divide-y">
          {view.mods.map((mod) => (
            <ModRow
              key={mod.name}
              mod={mod}
              loading={view.loading.includes(mod.name)}
              busy={(turn.isPending && turn.variables?.name === mod.name) || view.problem !== null}
              onSwitch={(on) => turn.mutate({ name: mod.name, on })}
            />
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
