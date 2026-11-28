// A page's sections: a nav beside the content where the layout is wide enough, a scroller above it
// where it isn't. It goes by its own width, not the window's, which the sidebar shares.
import { type ReactNode, useEffect, useRef } from "react";
import { Link } from "wouter";
import { cn } from "@/lib/utils";

export interface SectionNavItem {
  readonly id: string;
  readonly label: string;
  /** A real URL, so the section is in the address bar: `?tab=keys`, `/personas/x/voice`. */
  readonly href: string;
  readonly icon?: ReactNode;
}

export interface SectionLayoutProps {
  readonly nav: readonly SectionNavItem[];
  /** The id of the section shown. */
  readonly active: string;
  /** The nav's accessible name. */
  readonly label: string;
  readonly children: ReactNode;
}

/**
 * Whether `box`'s top is above where `scrollIntoView` puts it, its scroll margin below the top of
 * the box it scrolls in: the frame, which starts below the title strip on Windows and at 0 on macOS.
 */
export function scrolledPast(box: Element): boolean {
  let port = box.parentElement;
  while (port !== null && ["visible", "clip"].includes(getComputedStyle(port).overflowY)) {
    port = port.parentElement;
  }
  const top = box.getBoundingClientRect().top - (port?.getBoundingClientRect().top ?? 0);
  return top < Number.parseFloat(getComputedStyle(box).scrollMarginTop);
}

export function SectionLayout({ nav, active, label, children }: SectionLayoutProps) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const shown = useRef(active);

  useEffect(() => {
    const item = scroller.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const bar = scroller.current;
    // Narrow, the nav scrolls sideways: bring the active item into view without moving the page.
    if (item && bar && bar.scrollWidth > bar.clientWidth) {
      const left = item.offsetLeft - (bar.clientWidth - item.offsetWidth) / 2;
      bar.scrollTo({ left: Math.max(0, left) });
    }
    if (shown.current === active) return;
    shown.current = active;
    // A section picked from the sticky nav far down a long one starts at its own top.
    const box = root.current;
    if (box && scrolledPast(box)) box.scrollIntoView({ block: "start" });
  }, [active]);

  return (
    // Below md a browser scrolls the page under MobileBar's h-14, which the desktop app never shows.
    <div
      ref={root}
      className="@container scroll-mt-20 md:scroll-mt-6 shell:scroll-mt-6 mac:md:scroll-mt-[calc(var(--strip)+1.5rem)]"
    >
      <div className="flex flex-col gap-8 @3xl:grid @3xl:grid-cols-[13rem_minmax(0,1fr)] @3xl:items-start @3xl:gap-10">
        <nav
          ref={scroller}
          aria-label={label}
          className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 sm:-mx-6 sm:px-6 @3xl:sticky @3xl:top-10 @3xl:mx-0 @3xl:flex-col @3xl:overflow-visible @3xl:px-0 mac:@3xl:top-[calc(var(--strip)+2.5rem)]"
        >
          {nav.map((item) => {
            const current = item.id === active;
            return (
              <Link
                key={item.id}
                to={item.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-muted-foreground text-sm outline-none transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
                  current && "bg-muted font-medium text-foreground hover:bg-muted",
                )}
              >
                {item.icon}
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-8">{children}</div>
      </div>
    </div>
  );
}
