// Settings' Mods: every mod in the data home's ui/mods folder, each with its switch, which writes
// mods.json, what the last page to run it found wrong, and where one someone shared came from;
// safe mode, and the way back from it. The folder is this computer's, whichever server the app
// talks to.
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { PuzzleIcon, ShieldCheckIcon } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { useMods } from "@/components/mods";
import { SectionCard } from "@/components/section-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { call, type UiMod, type UiModOrigin } from "@/lib/api";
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
          <span className="text-muted-foreground text-sm">{state}</span>
          {mod.origin !== null && <OriginLine origin={mod.origin} />}
        </div>
        <Switch
          checked={mod.on}
          disabled={busy || (mod.hash === null && !mod.on)}
          onCheckedChange={onSwitch}
          aria-label={t`Run ${name}`}
        />
      </div>
      {mod.error !== null && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/50 p-3 font-mono text-muted-foreground text-xs">
          {mod.error}
        </pre>
      )}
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
          while it's on, and runs again whenever it's saved. A mod can do anything you can in the
          app, approve a task's command included: turn on only mods you trust. Ask her for one, or
          point an agent at the AGENTS.md in the ui folder. People share mods on GitHub under the
          topic{" "}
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
