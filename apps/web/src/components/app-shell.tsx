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
import { RouteBoundary, RouteError } from "@/components/route-error";
import { TitleStrip } from "@/components/title-strip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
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
import { useSubspaceHostEpoch } from "@/features/subspace/queries";
import { useIsMobile } from "@/hooks/use-mobile";
import { useOnNavigate } from "@/lib/navigation";

/** Whether the sidebar was left collapsed, in this browser. */
const COLLAPSED_KEY = "eidolon.sidebar.collapsed";
/** Custom expanded sidebar width in CSS pixels, in this browser; unset at the 16rem default. */
const WIDTH_KEY = "eidolon.sidebar.width";
const SIDEBAR_MIN_WIDTH = "12rem";
const SIDEBAR_MAX_WIDTH = "26rem";
const MIN_WIDTH_PX = Number.parseFloat(SIDEBAR_MIN_WIDTH) * 16;
const MAX_WIDTH_PX = Number.parseFloat(SIDEBAR_MAX_WIDTH) * 16;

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
    if (!Number.isFinite(px) || px < MIN_WIDTH_PX || px > MAX_WIDTH_PX) return null;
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

function defaultWidthPx(): number {
  const rootRem =
    typeof document === "undefined"
      ? 16
      : Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return Math.round(rootRem * Number.parseFloat(SIDEBAR_WIDTH));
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
        className="pointer-events-none sticky top-0 z-10 -mb-(--strip) hidden h-(--strip) shrink-0 bg-background/85 backdrop-blur-md mac:md:block"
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
  const [open, setOpen] = useState(storedOpen);
  const [widthPx, setWidthPx] = useState<number | null>(storedWidth);
  const wrapper = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const sidebarPanel = usePanelRef();
  const openRef = useRef(open);
  openRef.current = open;
  const widthRef = useRef(widthPx);
  widthRef.current = widthPx;
  const mountedRef = useRef(false);
  const hostEpoch = useSubspaceHostEpoch();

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

  // Keep defaultSize={SIDEBAR_WIDTH} on the panel so Separator double-click always targets 16rem,
  // and apply any persisted custom width or collapsed state before the browser paints.
  useLayoutEffect(() => {
    if (isMobile) {
      mountedRef.current = false;
      return;
    }
    const panel = sidebarPanel.current;
    if (panel !== null) {
      if (widthRef.current !== null) panel.resize(widthRef.current);
      if (!openRef.current) panel.collapse();
      const collapsed = panel.isCollapsed();
      const size = panel.getSize().inPixels;
      wrapper.current?.style.setProperty(
        "--sidebar-current-width",
        sidebarCurrentWidth(!collapsed, size > 0 ? size : widthRef.current),
      );
    }
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, [isMobile, sidebarPanel]);

  const inset = (
    <SidebarInset
      id="main"
      ref={main}
      tabIndex={-1}
      className="min-h-0 min-w-0 overflow-y-auto outline-none md:mt-2 md:rounded-tl-xl md:border-t md:border-l shell:mt-(--strip) shell:border-t shell:md:mt-0 mac:md:rounded-none mac:md:border-0"
    >
      <BelowTitleStrip>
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
        onOpenChange={(next) => {
          commitOpen(next);
          const panel = sidebarPanel.current;
          if (panel !== null) {
            if (next && panel.isCollapsed()) panel.expand();
            else if (!next && !panel.isCollapsed()) panel.collapse();
          }
        }}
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
        <TitleStrip />
        {isMobile ? (
          <>
            <AppSidebar />
            {inset}
          </>
        ) : (
          <ResizablePanelGroup
            id="app-shell"
            orientation="horizontal"
            className="min-h-0 flex-1 win:pt-(--strip)"
            onLayoutChanged={(_layout, meta) => {
              if (!mountedRef.current || !meta.isUserInteraction) return;
              const panel = sidebarPanel.current;
              if (panel === null || panel.isCollapsed()) return;
              const px = Math.round(panel.getSize().inPixels);
              if (px <= 0) return;
              const next = Math.abs(px - defaultWidthPx()) <= 1 ? null : px;
              if (next !== widthRef.current) commitWidth(next);
            }}
          >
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
                if (!mountedRef.current) return;
                const panel = sidebarPanel.current;
                const collapsed = panel?.isCollapsed() ?? false;
                const stateChanged = collapsed === openRef.current;
                if (stateChanged) commitOpen(!collapsed);
                if (stateChanged || prevSize === undefined || size.inPixels !== prevSize.inPixels) {
                  wrapper.current?.style.setProperty(
                    "--sidebar-current-width",
                    sidebarCurrentWidth(!collapsed, size.inPixels),
                  );
                }
              }}
            >
              <AppSidebar />
            </ResizablePanel>
            <ResizableHandle
              id="sidebar-resize"
              aria-label={t`Resize Sidebar`}
              onDoubleClick={(event) => {
                commitWidth(null);
                if (!event.defaultPrevented) {
                  event.preventDefault();
                  sidebarPanel.current?.resize(SIDEBAR_WIDTH);
                }
              }}
              className="z-20 w-0 bg-transparent after:top-2 after:w-0.5 after:transition-colors focus-visible:ring-0 focus-visible:after:bg-ring data-[separator=active]:after:bg-ring data-[separator=hover]:after:bg-sidebar-border shell:after:top-(--strip)"
            />
            <ResizablePanel
              id="content-panel"
              minSize="20rem"
              className="flex flex-col"
              style={{ overflow: "hidden" }}
            >
              {inset}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </SidebarProvider>
    </CallProvider>
  );
}
