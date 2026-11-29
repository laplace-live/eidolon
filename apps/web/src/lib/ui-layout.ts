// layout.json's page to open on and sidebar, as GET /api/local/ui/live streams them: a store the
// sidebar and the `/` route read, kept in localStorage so a reload lays the app out before the
// stream answers. The pages' names are @eidolon/config/ui-layout's, which ui-layout.test.ts holds
// these to.
import type { Status, UiLayout, UiPage } from "@/lib/api";
import { studioPath } from "@/lib/paths";

const STORAGE_KEY = "eidolon.uiLayout";

type Start = NonNullable<UiLayout["start"]>;

/** Where each page the app can open on is, or null while it can't show. */
const START_PATHS: Readonly<
  Record<Start, (status: Pick<Status, "persona" | "assistant"> | undefined) => string | null>
> = {
  home: () => "/",
  call: () => "/call",
  chats: () => "/chats",
  studio: (status) => (status === undefined ? null : studioPath(status.persona.id)),
  tasks: (status) => (status?.assistant.enabled === true ? "/tasks" : null),
  jobs: () => "/jobs",
  usage: () => "/usage",
  settings: () => "/settings",
};

export interface UiLayoutState {
  /** layout.json as the page has it; null for the app's own. */
  readonly layout: UiLayout | null;
  /**
   * Whether the server has said so since the page loaded: until it has, the layout is the one the
   * last page kept, which a save since may have changed.
   */
  readonly confirmed: boolean;
}

let state: UiLayoutState = { layout: null, confirmed: false };
const listeners = new Set<() => void>();

export function subscribeUiLayout(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function uiLayoutState(): UiLayoutState {
  return state;
}

function update(next: UiLayoutState): void {
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  for (const listener of [...listeners]) listener();
}

/** Puts `layout` in place of the one before, as the server has it; null for the app's own. */
export function setUiLayout(layout: UiLayout | null): void {
  update({ layout, confirmed: true });
}

/** Marks the layout the page has as the server's word, which keeps it. */
export function confirmUiLayout(): void {
  update({ ...state, confirmed: true });
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}

/** The layout `storage` kept, or null for none or one that isn't a layout. */
export function storedUiLayout(storage: Pick<Storage, "getItem">): UiLayout | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { start, sidebar } = value as Record<string, unknown>;
    if (start !== null && (typeof start !== "string" || !Object.hasOwn(START_PATHS, start))) {
      return null;
    }
    if (typeof sidebar !== "object" || sidebar === null) return null;
    const { order, hidden } = sidebar as Record<string, unknown>;
    if (!isNames(order) || !isNames(hidden)) return null;
    return { start, sidebar: { order, hidden } } as UiLayout;
  } catch {
    return null;
  }
}

/** Keeps `layout` for the next page load; null forgets it. */
export function keepUiLayout(layout: UiLayout | null): void {
  try {
    if (layout === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage can be off (private windows, blocked site data); the stream still lays the app out.
  }
}

/** Takes up the layout the last page kept. Call once at boot, before the first render. */
export function initUiLayout(): void {
  try {
    state = { layout: storedUiLayout(localStorage), confirmed: false };
  } catch {
    // Storage can be off; the app's own layout shows until the stream answers.
  }
}

/**
 * `pages` as `layout` arranges the sidebar's: the ones it lists first, in its order, then the rest
 * in theirs, without the ones it leaves out.
 */
export function arrangeSidebar<Page extends { readonly id: UiPage }>(
  pages: readonly Page[],
  layout: UiLayout | null,
): Page[] {
  const order: readonly string[] = layout?.sidebar.order ?? [];
  const hidden: readonly string[] = layout?.sidebar.hidden ?? [];
  const rank = (page: Page) => {
    const listed = order.indexOf(page.id);
    return listed === -1 ? order.length : listed;
  };
  // A stable sort: the pages it doesn't list keep their order after the ones it does.
  return [...pages].sort((a, b) => rank(a) - rank(b)).filter((page) => !hidden.includes(page.id));
}

/** Whether `layout` keeps `item` on the sidebar. */
export function sidebarShows(layout: UiLayout | null, item: "new-chat" | "chats"): boolean {
  return !(layout?.sidebar.hidden ?? []).includes(item);
}

/**
 * Where `/` leads under `layout`: itself, Home, as by default and while the page layout.json names
 * can't show, as Tasks can't with her assistant off; else that page.
 */
export function startPath(
  layout: UiLayout | null,
  status: Pick<Status, "persona" | "assistant"> | undefined,
): string {
  return START_PATHS[layout?.start ?? "home"](status) ?? "/";
}

/** Where the sidebar's Home leads: `/`, unless that opens another page. */
export function homePath(
  layout: UiLayout | null,
  status: Pick<Status, "persona" | "assistant"> | undefined,
): string {
  return startPath(layout, status) === "/" ? "/" : "/home";
}
