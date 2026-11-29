// What the app's mods add, where it shows: a page of a mod's own at /mods/<mod>/<page>, its
// sections at the foot of Home and its sidebar icon, each kept apart by a boundary that tells the
// server when the mod fails to render; and the bar a tab in safe mode shows.
import { useLingui } from "@lingui/react/macro";
import { PuzzleIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
import { Component, type ReactNode, useSyncExternalStore } from "react";
import { useParams } from "wouter";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { HomeSection } from "@/features/home/section";
import { failed, type ModPart, type ModsView, modsView, subscribeMods } from "@/lib/mods";
import { leaveSafeMode, safeMode } from "@/lib/safe-mode";

/** What the mods running in this page add, and every mod as the server lists them. */
export function useMods(): ModsView {
  return useSyncExternalStore(subscribeMods, modsView, modsView);
}

/** A mod's render function, run as a component of its own, so it may use hooks. */
function PartRender({ render }: { readonly render: () => ReactNode }) {
  return render();
}

interface BoundaryProps {
  readonly part: ModPart;
  readonly fallback: (error: unknown) => ReactNode;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly error: unknown;
  readonly failed: boolean;
}

/** One mod part's renders: a throw shows `fallback` there alone, and is told once. */
class PartBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown): void {
    failed(this.props.part.mod, this.props.part.hash, error);
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(this.state.error) : this.props.children;
  }
}

function PartFailed({ part, error }: { readonly part: ModPart; readonly error: unknown }) {
  const { t } = useLingui();
  const mod = part.mod;
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm"
    >
      <p className="flex items-center gap-2 font-medium">
        <TriangleAlertIcon aria-hidden className="size-4 text-destructive" />
        {t`The mod ${mod} failed here.`}
      </p>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-muted-foreground text-xs">
        {error instanceof Error ? `${error.name}: ${error.message}` : String(error)}
      </pre>
    </div>
  );
}

/** `part`, rendered apart from the rest of the page; a new version of its mod renders anew. */
export function ModPartView({ part }: { readonly part: ModPart }) {
  return (
    <PartBoundary
      key={`${part.mod}@${part.hash}/${part.id}`}
      part={part}
      fallback={(error) => <PartFailed part={part} error={error} />}
    >
      <PartRender render={part.render} />
    </PartBoundary>
  );
}

/** A mod page's sidebar icon: its character, else the puzzle piece. */
export function ModIcon({ icon }: { readonly icon: string | null }) {
  if (icon === null) return <PuzzleIcon />;
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center text-sm leading-none"
    >
      {icon}
    </span>
  );
}

/** /mods/:mod/:page: the page a mod added, while it runs. */
export function ModPageRoute() {
  const { t } = useLingui();
  const { mod = "", page = "" } = useParams();
  const view = useMods();
  const found = view.pages.find((each) => each.mod === mod && each.id === page);
  if (found !== undefined) {
    return (
      <div className="flex flex-col gap-8">
        <PageHeader title={found.title} />
        <ModPartView part={found} />
      </div>
    );
  }
  if (view.loading.includes(mod)) {
    return (
      <div className="flex min-h-64 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    );
  }
  return (
    <EmptyState
      icon={<PuzzleIcon />}
      title={t`This mod's page isn't here`}
      description={
        safeMode()
          ? t`This window runs no mods: it's in safe mode.`
          : t`The mod ${mod} isn't on, failed to start, or has no page called ${page}. Settings → Mods lists your mods.`
      }
    />
  );
}

/** The sections mods add, at the foot of Home. */
export function ModSections() {
  const { sections } = useMods();
  return sections.map((section) => (
    <HomeSection
      key={`${section.mod}/${section.id}`}
      title={section.title}
      description={section.description ?? undefined}
    >
      <ModPartView part={section} />
    </HomeSection>
  ));
}

/** Above every page of a tab in safe mode: it runs no mods, and the way back. */
export function SafeModeBar() {
  const { t } = useLingui();
  if (!safeMode()) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-muted/60 px-4 py-2 text-sm"
    >
      <p className="flex items-center gap-2">
        <ShieldCheckIcon aria-hidden className="size-4 text-muted-foreground" />
        {t`Safe mode: this window runs no mods.`}
      </p>
      <Button size="sm" variant="outline" onClick={leaveSafeMode}>
        {t`Turn Mods Back On`}
      </Button>
    </div>
  );
}
