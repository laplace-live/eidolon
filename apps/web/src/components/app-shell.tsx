// The app's frame: the sidebar, the page beside it, and the call, which outlives the page. On
// macOS the translucent sidebar and main surface run top to bottom; on Windows both sit below the
// translucent top drag strip.

import { useLingui } from "@lingui/react/macro";
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { MobileBar } from "@/components/mobile-bar";
import { SafeModeBar } from "@/components/mods";
import { RouteBoundary, RouteError } from "@/components/route-error";
import { TitleStrip } from "@/components/title-strip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useGroupRef,
  useIsResizing,
  usePanelRef,
} from "@/components/ui/resizable";
import {
  SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_ICON,
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { BelowTitleStrip } from "@/components/window-drag-strip";
import { CallBar } from "@/features/call/call-bar";
import { CallProvider } from "@/features/call/call-provider";
import { VoiceAutoPlay } from "@/features/chats/voice-auto-play";
import { useSubspaceHostEpoch } from "@/features/subspace/queries";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOnNavigate } from "@/lib/navigation";

/** Whether the sidebar was left collapsed, in this browser. */
const COLLAPSED_KEY = "eidolon.sidebar.collapsed";
/** Custom expanded sidebar width in CSS pixels, in this browser; unset at the 16rem default. */
const WIDTH_KEY = "eidolon.sidebar.width";
const SIDEBAR_MIN_WIDTH = "12rem";
const SIDEBAR_MAX_WIDTH = "26rem";

function remToPx(rem: string): number {
  const rootRem =
    typeof document === "undefined"
      ? 16
      : Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Math.round(rootRem * Number.parseFloat(rem));
}

function storedOpen(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === null;
  } catch {
    return true;
  }
}

function storeOpen(open: boolean): void {
  try {
    if (open) localStorage.removeItem(COLLAPSED_KEY);
    else localStorage.setItem(COLLAPSED_KEY, "1");
  } catch {
    // Not kept; it still applies to this tab.
  }
}

function storedWidth(): number | null {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (raw === null) return null;
    const px = Number(raw);
    if (
      !Number.isFinite(px) ||
      px < remToPx(SIDEBAR_MIN_WIDTH) ||
      px > remToPx(SIDEBAR_MAX_WIDTH)
    ) {
      return null;
    }
    return Math.round(px);
  } catch {
    return null;
  }
}

function storeWidth(px: number | null): void {
  try {
    if (px === null) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(Math.round(px)));
  } catch {
    // Not kept; it still applies to this tab.
  }
}

function sidebarCurrentWidth(open: boolean, px: number | null): string {
  if (!open) return SIDEBAR_WIDTH_ICON;
  return px !== null && px > 0 ? `${px}px` : SIDEBAR_WIDTH;
}

/** A phone's sheet closes once a link in it is followed. */
function CloseOnNavigate() {
  const { setOpenMobile } = useSidebar();
  useOnNavigate(() => setOpenMobile(false));
  return null;
}

/** A page in a column, which scrolls in the frame. */
export function PageLayout({ children }: { readonly children?: ReactNode }) {
  return (
    <>
      <MobileBar />
      <div
        aria-hidden
        className="sticky top-0 z-15 -mb-(--strip) hidden h-(--strip) shrink-0 bg-background/85 backdrop-blur-md mac:md:block"
      />
      <div id="content" tabIndex={-1} className="outline-none">
        <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 mac:md:pt-12">{children}</div>
      </div>
    </>
  );
}

/** A page that fills the frame under its own header, as a chat and the call do. */
export function FrameLayout({ children }: { readonly children?: ReactNode }) {
  return <div className="flex min-h-80 flex-1 flex-col">{children}</div>;
}

export function AppShell({ children }: { readonly children?: ReactNode }) {
  const { t } = useLingui();
  const isMobile = useIsMobile();
  const isResizing = useIsResizing("app-shell");
  const [open, setOpen] = useState(storedOpen);
  const [widthPx, setWidthPx] = useState<number | null>(storedWidth);
  const wrapper = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const groupHandle = useGroupRef();
  const main = useRef<HTMLElement>(null);
  const sidebarPanel = usePanelRef();
  const openRef = useRef(open);
  openRef.current = open;
  const widthRef = useRef(widthPx);
  widthRef.current = widthPx;
  const isResizingRef = useRef(isResizing);
  isResizingRef.current = isResizing;
  const needsSyncRef = useRef(true);
  const hostEpoch = useSubspaceHostEpoch();

  const applyCurrentWidth = (nextOpen: boolean, px: number | null) => {
    wrapper.current?.style.setProperty(
      "--sidebar-current-width",
      sidebarCurrentWidth(nextOpen, px),
    );
  };
  const commitOpen = (next: boolean) => {
    openRef.current = next;
    setOpen(next);
    storeOpen(next);
  };
  const commitWidth = (next: number | null) => {
    widthRef.current = next;
    setWidthPx(next);
    storeWidth(next);
  };
  const setSidebarOpen = (next: boolean) => {
    commitOpen(next);
    applyCurrentWidth(next, widthRef.current);
    const panel = sidebarPanel.current;
    if (panel !== null) {
      if (next && panel.isCollapsed()) panel.resize(widthRef.current ?? SIDEBAR_WIDTH);
      else if (!next && !panel.isCollapsed()) panel.collapse();
    }
  };
  const syncSidebarPanel = (
    currentLayout: Record<string, number> | undefined = groupHandle.current?.getLayout(),
  ) => {
    if (!needsSyncRef.current) return;
    if (currentLayout?.["sidebar-panel"] === undefined) return;
    const targetOpen = openRef.current;
    const targetWidth = widthRef.current;
    try {
      const panel = sidebarPanel.current;
      if (panel !== null) {
        if (!targetOpen) panel.collapse();
        else if (targetWidth !== null) panel.resize(targetWidth);
      }
    } finally {
      needsSyncRef.current = false;
    }
    applyCurrentWidth(targetOpen, targetWidth);
  };

  // Keep defaultSize={SIDEBAR_WIDTH} on the panel so Separator double-click always targets 16rem,
  // and apply any persisted custom width or collapsed state once the desktop panel registers.
  useLayoutEffect(() => {
    if (isMobile) {
      needsSyncRef.current = true;
      return;
    }
    syncSidebarPanel();
    const panel = sidebarPanel.current;
    if (!needsSyncRef.current && panel !== null && panel.isCollapsed() === openRef.current) {
      commitOpen(!panel.isCollapsed());
    }
    if (!isResizing) applyCurrentWidth(openRef.current, widthRef.current);
  });

  const inset = (
    <SidebarInset
      id="main"
      ref={main}
      tabIndex={-1}
      className="min-h-0 min-w-0 overflow-y-auto outline-none md:mt-2 md:rounded-tl-xl md:border-t md:border-l shell:mt-(--strip) shell:border-t shell:md:mt-0 mac:md:rounded-none mac:md:border-0"
    >
      <BelowTitleStrip>
        <SafeModeBar />
        <RouteBoundary fallback={(error) => <RouteError error={error} />}>
          <Suspense
            fallback={
              <div className="flex min-h-64 items-center justify-center">
                <Spinner className="size-6 text-muted-foreground" />
              </div>
            }
          >
            {children !== undefined && <Fragment key={hostEpoch}>{children}</Fragment>}
          </Suspense>
        </RouteBoundary>
      </BelowTitleStrip>
      <CallBar />
    </SidebarInset>
  );

  return (
    <CallProvider>
      <SidebarProvider
        ref={wrapper}
        open={open}
        onOpenChange={setSidebarOpen}
        style={{ "--sidebar-current-width": sidebarCurrentWidth(open, widthPx) } as CSSProperties}
        className="h-svh md:bg-sidebar shell:bg-sidebar"
      >
        <button
          type="button"
          // Focused with preventScroll, or below md a browser would slide the page's top under
          // MobileBar.
          onClick={() =>
            (document.getElementById("content") ?? main.current)?.focus({ preventScroll: true })
          }
          className="sr-only font-medium text-sm focus:not-sr-only focus:fixed focus:top-3 focus:left-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2 focus:shadow-md focus:outline-none focus:ring-[3px] focus:ring-ring/50 shell:focus:top-[calc(var(--strip)+0.75rem)]"
        >
          {t`Skip to content`}
        </button>
        <CloseOnNavigate />
        <VoiceAutoPlay key={hostEpoch} />
        <TitleStrip />
        {isMobile && <AppSidebar />}
        <ResizablePanelGroup
          id="app-shell"
          elementRef={group}
          groupRef={groupHandle}
          orientation="horizontal"
          className="min-h-0 flex-1 win:md:pt-(--strip)"
          onLayoutChanged={(layout, meta) => {
            if (needsSyncRef.current && layout["sidebar-panel"] !== undefined) {
              // Group invokes initial onLayoutChanged inside its mount layout effect before subscribing
              // its mutableState layout listener; deferring one microtask lets Pr record the synced size.
              queueMicrotask(() => syncSidebarPanel());
              return;
            }
            if (!meta.isUserInteraction) return;
            const panel = sidebarPanel.current;
            if (panel === null) return;
            const collapsed = panel.isCollapsed();
            if (collapsed === openRef.current) commitOpen(!collapsed);
            if (collapsed) {
              applyCurrentWidth(false, widthRef.current);
              return;
            }
            const pct = (meta.requestedLayout ?? layout)["sidebar-panel"];
            const groupWidth = group.current?.getBoundingClientRect().width ?? 0;
            if (pct === undefined || groupWidth <= 0) return;
            const px = Math.round((pct / 100) * groupWidth);
            if (px <= 0) return;
            const next = Math.abs(px - remToPx(SIDEBAR_WIDTH)) <= 1 ? null : px;
            if (next !== widthRef.current) commitWidth(next);
            applyCurrentWidth(true, next);
          }}
        >
          {!isMobile && (
            <>
              <ResizablePanel
                id="sidebar-panel"
                panelRef={sidebarPanel}
                defaultSize={SIDEBAR_WIDTH}
                minSize={SIDEBAR_MIN_WIDTH}
                maxSize={SIDEBAR_MAX_WIDTH}
                collapsible
                collapsedSize={SIDEBAR_WIDTH_ICON}
                groupResizeBehavior="preserve-pixel-size"
                className="flex flex-col"
                style={{ overflow: "hidden" }}
                onResize={(size, _id, prevSize) => {
                  if (needsSyncRef.current) return;
                  const panel = sidebarPanel.current;
                  const collapsed = panel?.isCollapsed() ?? false;
                  const stateChanged = collapsed === openRef.current;
                  if (stateChanged) commitOpen(!collapsed);
                  if (
                    isResizingRef.current &&
                    (stateChanged || prevSize === undefined || size.inPixels !== prevSize.inPixels)
                  ) {
                    applyCurrentWidth(!collapsed, Math.round(size.inPixels));
                  }
                }}
              >
                <AppSidebar />
              </ResizablePanel>
              <ResizableHandle
                id="sidebar-resize"
                aria-label={t`Resize Sidebar`}
                onKeyDownCapture={(event) => {
                  if (event.key === "Enter" && !event.defaultPrevented) {
                    event.preventDefault();
                    setSidebarOpen(!openRef.current);
                  }
                }}
                className="z-20 w-0 bg-transparent after:top-2 after:w-0.5 after:transition-colors focus-visible:ring-0 focus-visible:after:bg-ring data-[separator=active]:after:bg-ring data-[separator=hover]:after:bg-sidebar-border mac:after:top-(--strip) win:after:top-0"
              />
            </>
          )}
          <ResizablePanel
            id="content-panel"
            minSize={isMobile ? undefined : "20rem"}
            className="flex min-h-0 min-w-0 flex-col"
            style={{ overflow: "hidden" }}
          >
            {inset}
          </ResizablePanel>
        </ResizablePanelGroup>
      </SidebarProvider>
    </CallProvider>
  );
}
