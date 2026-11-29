// The local app's layout on this computer: <data home>/ui/layout.json, the page the app opens on
// and the sidebar's pages, their order and which show, which `eidolon layout` writes and the local
// server streams to the app's pages. A subpath of its own (@eidolon/config/ui-layout), so
// production never loads it.
import { isPlainObject } from "./py.ts";
import { parseUiJson, readUiFile, removeUiFile, uiDir, writeUiFile } from "./ui.ts";

/** A page on the sidebar, which layout.json can move or leave out. */
export type UiPage = "home" | "call" | "studio" | "tasks" | "jobs" | "usage";
/** What layout.json can leave out of the sidebar: a page, the New Chat button or the chats. */
export type UiSidebarItem = UiPage | "new-chat" | "chats";
/** A page the app can open on. */
export type UiStart = UiPage | "chats" | "settings";

export interface UiPlace<Name extends string = string> {
  readonly name: Name;
  /** What it is, as `eidolon layout` and the folder's AGENTS.md list it. */
  readonly what: string;
}

/** The sidebar's pages in the app's order, which apps/web's sidebar keeps too. */
export const UI_PAGES: readonly UiPlace<UiPage>[] = [
  { name: "home", what: "Home: what calls and builds still need, and your personas" },
  { name: "call", what: "Call: a voice or video call with the active persona" },
  { name: "studio", what: "Studio: the active persona's profile, voice, appearance and knowledge" },
  {
    name: "tasks",
    what: "Tasks: work she does on this computer, listed while her assistant is on",
  },
  { name: "jobs", what: "Jobs: the offline work that builds each persona's knowledge" },
  { name: "usage", what: "Usage: what each provider has cost" },
];

/** Everything on the sidebar, top to bottom. */
export const UI_SIDEBAR: readonly UiPlace<UiSidebarItem | "settings">[] = [
  { name: "new-chat", what: "New Chat, which starts a chat" },
  ...UI_PAGES,
  { name: "chats", what: "the chats, newest first" },
  { name: "settings", what: "Settings, at the foot, which always shows" },
];

/** Where the app can open: Home, as it does by default, a page, the chats or Settings. */
export const UI_STARTS: readonly UiStart[] = [
  "home",
  "call",
  "chats",
  "studio",
  "tasks",
  "jobs",
  "usage",
  "settings",
];

/** What layout.json sets. */
export interface LayoutFile {
  /** The page the app opens on, which its logo leads to; null for Home. */
  readonly start: UiStart | null;
  readonly sidebar: {
    /** Pages to list first, top to bottom; the rest follow in the app's order. */
    readonly order: readonly UiPage[];
    /** What the sidebar leaves out, in its order. */
    readonly hidden: readonly UiSidebarItem[];
  };
}

export const EMPTY_LAYOUT: LayoutFile = { start: null, sidebar: { order: [], hidden: [] } };
export const LAYOUT_FILE = "layout.json";
/** Why the local server last found layout.json wanting, beside it until it checks out again. */
export const LAYOUT_ERROR_FILE = "layout.error";

const PAGES: ReadonlySet<string> = new Set(UI_PAGES.map((page) => page.name));
const HIDEABLE: readonly UiSidebarItem[] = UI_SIDEBAR.flatMap((place) =>
  place.name === "settings" ? [] : [place.name],
);
const STARTS: ReadonlySet<string> = new Set(UI_STARTS);

function either(names: readonly string[]): string {
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** `names` in the sidebar's order, which is how hidden is written and shown. */
export function sidebarOrdered<Name extends UiSidebarItem>(names: readonly Name[]): Name[] {
  return HIDEABLE.filter((name): name is Name => (names as readonly string[]).includes(name));
}

/** Why `name` can't go in sidebar.order, or null when it can. */
function orderProblem(name: string): string | null {
  if (PAGES.has(name)) return null;
  const pages = either(UI_PAGES.map((page) => page.name));
  return name === "settings" || (HIDEABLE as readonly string[]).includes(name)
    ? `stays where it is: only the pages move, ${pages}`
    : `is not a page: write ${pages}`;
}

/** Why `name` can't go in sidebar.hidden, or null when it can. */
function hiddenProblem(name: string): string | null {
  if ((HIDEABLE as readonly string[]).includes(name)) return null;
  if (name === "settings") return "always shows, so there is always a way back";
  return `names nothing on the sidebar: write ${either(HIDEABLE)}`;
}

/** `value` read as a list of names `problemOf` takes, and every reason one isn't. */
function readNames<Name extends string>(
  key: string,
  value: unknown,
  problemOf: (name: string) => string | null,
): { names: Name[]; problems: string[] } {
  if (!Array.isArray(value)) {
    return { names: [], problems: [`${key}: a list of names, such as ["call", "tasks"]`] };
  }
  const names: Name[] = [];
  const problems: string[] = [];
  for (const name of value as unknown[]) {
    const problem = typeof name === "string" ? problemOf(name) : "is not a name";
    if (problem !== null) problems.push(`${key}: ${JSON.stringify(name)} ${problem}`);
    else if ((names as string[]).includes(name as string)) {
      problems.push(`${key}: ${JSON.stringify(name)} is listed twice`);
    } else names.push(name as Name);
  }
  return { names, problems };
}

/** `value` read as start, or why it isn't a page the app opens on. */
export function readStart(value: unknown): { start: UiStart } | { problem: string } {
  return typeof value === "string" && STARTS.has(value)
    ? { start: value as UiStart }
    : {
        problem: `start: ${JSON.stringify(value)} is not a page the app opens on: write ${either(UI_STARTS)}`,
      };
}

/** `value` read as sidebar.order: the pages it lists, and every reason one can't be there. */
export function readOrder(value: unknown): { names: UiPage[]; problems: string[] } {
  return readNames("sidebar.order", value, orderProblem);
}

/** `value` read as sidebar.hidden, in the sidebar's order, and every reason one can't be there. */
export function readHidden(value: unknown): { names: UiSidebarItem[]; problems: string[] } {
  const read = readNames<UiSidebarItem>("sidebar.hidden", value, hiddenProblem);
  return { names: sidebarOrdered(read.names), problems: read.problems };
}

/** layout.json's text read as a layout, or every reason it doesn't check out, one to a line. */
export function parseLayout(text: string): { layout: LayoutFile } | { problem: string } {
  const json = parseUiJson(LAYOUT_FILE, text);
  if ("problem" in json) return json;
  const value = json.value;
  if (!isPlainObject(value)) {
    return {
      problem:
        'layout.json holds an object: {"start": …, "sidebar": {"order": […], "hidden": […]}}',
    };
  }
  const problems: string[] = [];
  for (const key of Object.keys(value)) {
    if (key !== "start" && key !== "sidebar") {
      problems.push(`${JSON.stringify(key)}: layout.json takes start and sidebar`);
    }
  }
  let start: UiStart | null = null;
  if (value.start !== undefined) {
    const read = readStart(value.start);
    if ("start" in read) start = read.start;
    else problems.push(read.problem);
  }
  let order: UiPage[] = [];
  let hidden: UiSidebarItem[] = [];
  const sidebar = value.sidebar;
  if (sidebar !== undefined && !isPlainObject(sidebar)) {
    problems.push('sidebar: an object, {"order": […], "hidden": […]}');
  }
  if (isPlainObject(sidebar)) {
    for (const key of Object.keys(sidebar)) {
      if (key !== "order" && key !== "hidden") {
        problems.push(`sidebar.${key}: sidebar takes order and hidden`);
      }
    }
    if (sidebar.order !== undefined) {
      const read = readOrder(sidebar.order);
      order = read.names;
      problems.push(...read.problems);
    }
    if (sidebar.hidden !== undefined) {
      const read = readHidden(sidebar.hidden);
      hidden = read.names;
      problems.push(...read.problems);
    }
  }
  return problems.length === 0
    ? { layout: { start, sidebar: { order, hidden } } }
    : { problem: problems.join("\n") };
}

export interface LayoutRead {
  /** Null without a layout.json, and while it doesn't check out. */
  readonly layout: LayoutFile | null;
  /** Why layout.json doesn't check out, one reason to a line; null when it does or is missing. */
  readonly problem: string | null;
}

/** The folder's layout.json, read whole. */
export function readLayout(dir: string = uiDir()): LayoutRead {
  const read = readUiFile(dir, LAYOUT_FILE);
  if ("problem" in read) return { layout: null, problem: read.problem };
  if (read.text === null) return { layout: null, problem: null };
  const parsed = parseLayout(read.text);
  return "layout" in parsed
    ? { layout: parsed.layout, problem: null }
    : { layout: null, ...parsed };
}

/** Whether `layout` sets nothing, so the app keeps its own. */
export function isEmptyLayout(layout: LayoutFile): boolean {
  return (
    layout.start === null && layout.sidebar.order.length === 0 && layout.sidebar.hidden.length === 0
  );
}

/** layout.json's text for `layout`: only what it sets, each list on a line of its own. */
export function layoutText(layout: LayoutFile): string {
  const sidebar: Record<string, readonly string[]> = {};
  if (layout.sidebar.order.length > 0) sidebar.order = layout.sidebar.order;
  if (layout.sidebar.hidden.length > 0) sidebar.hidden = layout.sidebar.hidden;
  const file: Record<string, unknown> = {};
  if (layout.start !== null) file.start = layout.start;
  if (Object.keys(sidebar).length > 0) file.sidebar = sidebar;
  // A list's names hold no bracket or comma, so each list can go on one line, as a person writes it.
  const text = JSON.stringify(file, null, 2).replace(
    /\[\n\s*([^\]]*?)\n\s*\]/g,
    (_, names: string) => `[${names.split(/,\n\s*/).join(", ")}]`,
  );
  return `${text}\n`;
}

/** Replaces the folder's layout.json with `layout`, through a temporary file, so no reader sees half. */
export function writeLayout(layout: LayoutFile, dir: string = uiDir()): void {
  writeUiFile(dir, LAYOUT_FILE, layoutText(layout));
}

/** Removes the folder's layout.json, which leaves the app's own layout. */
export function removeLayout(dir: string = uiDir()): boolean {
  return removeUiFile(dir, LAYOUT_FILE);
}

export interface SidebarPlace extends UiPlace<UiSidebarItem | "settings"> {
  /** Whether layout.json leaves it out. */
  readonly hidden: boolean;
}

/** The sidebar as `layout` arranges it, top to bottom, what it leaves out marked. */
export function arrangedSidebar(layout: LayoutFile): SidebarPlace[] {
  const { order, hidden } = layout.sidebar;
  const pages = [
    ...order.flatMap((name) => UI_PAGES.filter((page) => page.name === name)),
    ...UI_PAGES.filter((page) => !order.includes(page.name)),
  ];
  const [newChat, ...rest] = UI_SIDEBAR;
  const after = rest.filter((place) => !PAGES.has(place.name));
  return [newChat as UiPlace<"new-chat">, ...pages, ...after].map((place) => ({
    ...place,
    hidden: (hidden as readonly string[]).includes(place.name),
  }));
}

/** layout.json's part of the folder's AGENTS.md: what it takes, and every place on the sidebar. */
export function layoutGuide(): string {
  const rows = UI_SIDEBAR.map((place) => {
    const keys = [
      STARTS.has(place.name) ? "`start`" : null,
      PAGES.has(place.name) ? "`sidebar.order`" : null,
      place.name === "settings" ? null : "`sidebar.hidden`",
    ].filter((key) => key !== null);
    return `| \`${place.name}\` | ${place.what} | ${keys.join(", ")} |`;
  }).join("\n");
  const starts = UI_STARTS.map((name) => `\`${name}\``);
  return `## layout.json

The page the app opens on, and the sidebar's pages: their order, and which it leaves out. Every
key is optional:

\`\`\`json
{
  "start": "chats",
  "sidebar": { "order": ["call", "tasks"], "hidden": ["jobs", "usage"] }
}
\`\`\`

- \`start\` is the page the app opens on, where its logo and every link home lead, one of
  ${either(starts)}.
  Without it the app opens on Home, which stays on the sidebar, at \`/home\` while another page is
  the start. The app opens on Home too while the page named can't show, as Tasks can't while her
  assistant is off.
- \`sidebar.order\` lists pages to put first, top to bottom; the rest follow in the app's order.
  Only the pages move: New Chat stays above them, the chats below, and Settings at the foot.
- \`sidebar.hidden\` lists what the sidebar leaves out: a page, \`new-chat\` or \`chats\`. A page
  left out still opens from its links. Settings always shows, so there is always a way back.

\`eidolon layout\` (\`pnpm laplace-layout\` in a checkout) prints the sidebar as the file arranges
it, and \`eidolon layout set start=chats 'sidebar.hidden=jobs,usage'\` checks each value before it
writes it.

### The sidebar, top to bottom

| Name | What it is | Takes |
| --- | --- | --- |
${rows}
`;
}
