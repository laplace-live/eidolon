import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { MAX_UI_FILE_BYTES } from "../src/ui.ts";
import {
  arrangedSidebar,
  EMPTY_LAYOUT,
  isEmptyLayout,
  type LayoutFile,
  layoutGuide,
  layoutText,
  parseLayout,
  readHidden,
  readLayout,
  readOrder,
  readStart,
  removeLayout,
  UI_PAGES,
  UI_SIDEBAR,
  UI_STARTS,
  writeLayout,
} from "../src/ui-layout.ts";

const LAYOUT: LayoutFile = {
  start: "chats",
  sidebar: { order: ["call", "tasks"], hidden: ["new-chat", "jobs", "usage"] },
};

describe("the places", () => {
  test("the sidebar holds New Chat, the pages in their order, the chats and Settings", () => {
    expect(UI_SIDEBAR.map((place) => place.name)).toEqual([
      "new-chat",
      ...UI_PAGES.map((page) => page.name),
      "chats",
      "settings",
    ]);
    expect(UI_PAGES.map((page) => page.name)).toEqual([
      "home",
      "call",
      "studio",
      "tasks",
      "jobs",
      "usage",
    ]);
  });

  test("the app opens on Home, any page, the chats or Settings", () => {
    expect(UI_STARTS[0]).toBe("home");
    expect([...UI_STARTS].sort()).toEqual(
      [...UI_PAGES.map((page) => page.name), "chats", "settings"].sort(),
    );
  });

  test("the folder's guide lists each with the keys that take it", () => {
    const guide = layoutGuide();
    expect(guide).toContain(
      "| `home` | Home: what calls and builds still need, and your personas | `start`, " +
        "`sidebar.order`, `sidebar.hidden` |",
    );
    expect(guide).toContain("| `new-chat` | New Chat, which starts a chat | `sidebar.hidden` |");
    expect(guide).toContain("| `chats` | the chats, newest first | `start`, `sidebar.hidden` |");
    expect(guide).toContain("| `settings` | Settings, at the foot, which always shows | `start` |");
    for (const place of UI_SIDEBAR)
      expect(guide).toContain(`| \`${place.name}\` | ${place.what} |`);
  });
});

describe("the readers", () => {
  test.each(UI_STARTS)("start takes %s", (name) => {
    expect(readStart(name)).toEqual({ start: name });
  });

  test("start names a page", () => {
    expect(readStart("new-chat")).toEqual({
      problem:
        'start: "new-chat" is not a page the app opens on: write home, call, chats, studio, ' +
        "tasks, jobs, usage or settings",
    });
  });

  test("only the pages move", () => {
    const pages = UI_PAGES.map((page) => page.name);
    expect(readOrder([...pages].reverse())).toEqual({ names: [...pages].reverse(), problems: [] });
    expect(readOrder(["new-chat", "chats", "settings", "Home"])).toEqual({
      names: [],
      problems: [
        ...["new-chat", "chats", "settings"].map(
          (name) =>
            `sidebar.order: "${name}" stays where it is: only the pages move, home, call, ` +
            "studio, tasks, jobs or usage",
        ),
        'sidebar.order: "Home" is not a page: write home, call, studio, tasks, jobs or usage',
      ],
    });
  });

  test("anything but Settings can be left out, kept in the sidebar's order", () => {
    const hideable = UI_SIDEBAR.slice(0, -1).map((place) => place.name);
    expect(readHidden([...hideable].reverse())).toEqual({ names: hideable, problems: [] });
    expect(readHidden(["settings", "sidebar"])).toEqual({
      names: [],
      problems: [
        'sidebar.hidden: "settings" always shows, so there is always a way back',
        'sidebar.hidden: "sidebar" names nothing on the sidebar: write new-chat, home, call, ' +
          "studio, tasks, jobs, usage or chats",
      ],
    });
  });
});

describe("parseLayout", () => {
  test("reads what the file sets, the hidden in the sidebar's order", () => {
    expect(
      parseLayout(
        JSON.stringify({
          start: "chats",
          sidebar: { order: ["call", "tasks"], hidden: ["usage", "new-chat", "jobs"] },
        }),
      ),
    ).toEqual({ value: LAYOUT });
  });

  test("takes every key as optional, and a byte-order mark first", () => {
    expect(parseLayout("{}")).toEqual({ value: EMPTY_LAYOUT });
    expect(parseLayout('\uFEFF{"sidebar": {}}')).toEqual({ value: EMPTY_LAYOUT });
    expect(parseLayout('{"start": "call"}')).toEqual({
      value: { ...EMPTY_LAYOUT, start: "call" },
    });
  });

  test.each([
    ["{", /^layout\.json is not JSON: /],
    ["[]", /^layout\.json holds an object: /],
    ['"chats"', /^layout\.json holds an object: /],
  ])("refuses %s whole", (text, problem) => {
    const parsed = parseLayout(text);
    expect("problem" in parsed && parsed.problem).toMatch(problem);
  });

  test("names every reason a file doesn't check out, one to a line", () => {
    const parsed = parseLayout(
      JSON.stringify({
        start: 3,
        theme: {},
        sidebar: {
          order: ["call", "chats", "nope", "call"],
          hidden: ["settings", 1, "jobs", "jobs"],
          width: 20,
        },
      }),
    );
    expect(parsed).toEqual({
      problem: [
        '"theme": layout.json takes start and sidebar',
        "start: 3 is not a page the app opens on: write home, call, chats, studio, tasks, jobs, " +
          "usage or settings",
        "sidebar.width: sidebar takes order and hidden",
        'sidebar.order: "chats" stays where it is: only the pages move, home, call, studio, ' +
          "tasks, jobs or usage",
        'sidebar.order: "nope" is not a page: write home, call, studio, tasks, jobs or usage',
        'sidebar.order: "call" is listed twice',
        'sidebar.hidden: "settings" always shows, so there is always a way back',
        "sidebar.hidden: 1 is not a name",
        'sidebar.hidden: "jobs" is listed twice',
      ].join("\n"),
    });
  });

  test("wants lists and an object where they go", () => {
    expect(parseLayout('{"sidebar": []}')).toEqual({
      problem: 'sidebar: an object, {"order": […], "hidden": […]}',
    });
    expect(parseLayout('{"sidebar": {"order": "call", "hidden": null}}')).toEqual({
      problem: [
        'sidebar.order: a list of names, such as ["call", "tasks"]',
        'sidebar.hidden: a list of names, such as ["call", "tasks"]',
      ].join("\n"),
    });
  });
});

describe("arrangedSidebar", () => {
  test("is the app's own without a layout", () => {
    expect(arrangedSidebar(EMPTY_LAYOUT)).toEqual(
      UI_SIDEBAR.map((place) => ({ ...place, hidden: false })),
    );
  });

  test("puts the pages listed first, keeps the rest in order, and marks what it leaves out", () => {
    expect(arrangedSidebar(LAYOUT).map((place) => [place.name, place.hidden])).toEqual([
      ["new-chat", true],
      ["call", false],
      ["tasks", false],
      ["home", false],
      ["studio", false],
      ["jobs", true],
      ["usage", true],
      ["chats", false],
      ["settings", false],
    ]);
  });
});

describe("the file", () => {
  let dir: string | undefined;
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    dir = undefined;
    root = undefined;
  });

  test("holds only what it sets, each list on one line, and reads back the same", () => {
    expect(layoutText(LAYOUT)).toBe(
      '{\n  "start": "chats",\n  "sidebar": {\n    "order": ["call", "tasks"],\n' +
        '    "hidden": ["new-chat", "jobs", "usage"]\n  }\n}\n',
    );
    expect(parseLayout(layoutText(LAYOUT))).toEqual({ value: LAYOUT });
    const hiddenOnly: LayoutFile = { start: null, sidebar: { order: [], hidden: ["chats"] } };
    expect(layoutText(hiddenOnly)).toBe('{\n  "sidebar": {\n    "hidden": ["chats"]\n  }\n}\n');
    expect(layoutText(EMPTY_LAYOUT)).toBe("{}\n");
    expect(isEmptyLayout(EMPTY_LAYOUT)).toBe(true);
    expect(isEmptyLayout(hiddenOnly)).toBe(false);
  });

  test("is written whole, read back, and removed", () => {
    dir = join(mkdtempSync(join(tmpdir(), "eidolon-ui-")), "ui");
    // The temporary folder whole, not only its ui folder.
    root = join(dir, "..");
    expect(readLayout(dir)).toEqual({ value: null, problem: null });
    writeLayout(LAYOUT, dir);
    expect(readFileSync(join(dir, "layout.json"), "utf8")).toBe(layoutText(LAYOUT));
    expect(readLayout(dir)).toEqual({ value: LAYOUT, problem: null });
    writeFileSync(join(dir, "layout.json"), '{"start": "nope"}');
    expect(readLayout(dir)).toEqual({
      value: null,
      problem:
        'start: "nope" is not a page the app opens on: write home, call, chats, studio, tasks, ' +
        "jobs, usage or settings",
    });
    expect(removeLayout(dir)).toBe(true);
    expect(removeLayout(dir)).toBe(false);
  });

  test("over its size limit is refused unread", () => {
    dir = mkdtempSync(join(tmpdir(), "eidolon-ui-"));
    root = dir;
    writeFileSync(join(dir, "layout.json"), " ".repeat(MAX_UI_FILE_BYTES + 1));
    expect(readLayout(dir)).toEqual({ value: null, problem: "layout.json is over 64 KiB" });
  });
});
