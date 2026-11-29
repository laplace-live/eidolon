import "../../../packages/config/test/isolated-guard.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import { UI_SIDEBAR } from "@eidolon/config/ui-layout";
import { afterEach, describe, expect, test } from "vitest";
import { layoutMain } from "../src/layout.ts";
import { captureIo } from "./helpers.ts";

const FILE = () => join(uiDir(), "layout.json");

afterEach(() => {
  rmSync(uiDir(), { recursive: true, force: true });
});

async function layout(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const captured = captureIo();
  const code = await layoutMain(argv, captured.io);
  return { code, out: captured.stdout(), err: captured.stderr() };
}

function written(): unknown {
  return JSON.parse(readFileSync(FILE(), "utf8"));
}

describe("show", () => {
  test("lists the sidebar as the app has it, and says there is no file", async () => {
    const { code, out } = await layout();
    expect(code).toBe(0);
    expect(out).toBe(
      [
        `layout.json: ${FILE()}`,
        "No such file: the app opens on Home, and the sidebar is the app's own.",
        "",
        "The app opens on: home",
        "",
        "The sidebar, top to bottom:",
        ...UI_SIDEBAR.map((place) => `  ${place.name.padEnd(8)}  ${place.what}`),
        "",
      ].join("\n"),
    );
  });

  test("marks what layout.json sets, the sidebar in its order", async () => {
    await layout("set", "start=call", "sidebar.order=jobs", "sidebar.hidden=usage,chats");
    const { code, out } = await layout("show");
    expect(code).toBe(0);
    const lines = out.split("\n");
    expect(lines[1]).toBe("* marks what it sets; everything else is the app's own.");
    expect(lines[3]).toBe("The app opens on: * call");
    expect(lines.slice(6, -1).map((line) => line.slice(0, 20).trimEnd())).toEqual([
      "  new-chat",
      "  jobs      * order",
      "  home",
      "  call",
      "  studio",
      "  tasks",
      "  usage     * hidden",
      "  chats     * hidden",
      "  settings",
    ]);
  });

  test("names what a file that doesn't check out gets wrong, and exits 1", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), JSON.stringify({ sidebar: { hidden: ["settings"] } }));
    const { code, out } = await layout();
    expect(code).toBe(1);
    expect(out).toContain(
      "It doesn't check out, so the app keeps the layout it had:\n" +
        '  sidebar.hidden: "settings" always shows, so there is always a way back\n' +
        "Fix it, or start over with `eidolon layout reset`. Below is the app's own.\n",
    );
  });

  test("--json gives the file, the page the app opens on, and the sidebar arranged", async () => {
    await layout("set", "sidebar.hidden=new-chat");
    const { code, out } = await layout("--json");
    expect(code).toBe(0);
    const shown = JSON.parse(out) as {
      path: string;
      problem: string | null;
      layout: unknown;
      start: string;
      sidebar: { name: string; what: string; hidden: boolean }[];
    };
    expect(shown.path).toBe(FILE());
    expect(shown.problem).toBeNull();
    expect(shown.layout).toEqual({ start: null, sidebar: { order: [], hidden: ["new-chat"] } });
    expect(shown.start).toBe("home");
    expect(shown.sidebar).toEqual(
      UI_SIDEBAR.map((place) => ({ ...place, hidden: place.name === "new-chat" })),
    );
  });
});

describe("set", () => {
  test("checks each pair, writes them over what the file had, and says what changed", async () => {
    expect(await layout("set", "sidebar.hidden=jobs")).toEqual({
      code: 0,
      out: `sidebar.hidden: none → jobs\nSaved ${FILE()}: the app's open windows apply it now.\n`,
      err: "",
    });
    const { code, out } = await layout(
      "set",
      "start=chats",
      "sidebar.order= tasks ,call",
      "sidebar.hidden=usage, jobs",
    );
    expect(code).toBe(0);
    expect(out).toBe(
      "start: home → chats\n" +
        "sidebar.order: the app's order → tasks, call\n" +
        "sidebar.hidden: jobs → jobs, usage\n" +
        `Saved ${FILE()}: the app's open windows apply it now.\n`,
    );
    expect(written()).toEqual({
      start: "chats",
      sidebar: { order: ["tasks", "call"], hidden: ["jobs", "usage"] },
    });
  });

  test("writes nothing when any pair is wrong, and names each", async () => {
    await layout("set", "start=call");
    const before = readFileSync(FILE(), "utf8");
    const { code, out, err } = await layout(
      "set",
      "start=nope",
      "sidebar.order=chats,call,call",
      "sidebar.hidden=settings",
      "sidebar.width=3",
      "home",
    );
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toBe(
      [
        'laplace-layout: start: "nope" is not a page the app opens on: write home, call, chats, ' +
          "studio, tasks, jobs, usage or settings",
        'laplace-layout: sidebar.order: "chats" stays where it is: only the pages move, home, ' +
          "call, studio, tasks, jobs or usage",
        'laplace-layout: sidebar.order: "call" is listed twice',
        'laplace-layout: sidebar.hidden: "settings" always shows, so there is always a way back',
        'laplace-layout: "sidebar.width" names nothing: write start, sidebar.order or ' +
          "sidebar.hidden",
        `laplace-layout: "home": write NAME=VALUE, such as start=chats or ` +
          "'sidebar.hidden=jobs,usage'",
        "Nothing was written.",
        "",
      ].join("\n"),
    );
    expect(readFileSync(FILE(), "utf8")).toBe(before);
  });

  test("an empty list sets nothing, and a layout that sets nothing leaves no file", async () => {
    await layout("set", "sidebar.hidden=jobs");
    const { code, out } = await layout("set", "sidebar.hidden=");
    expect(code).toBe(0);
    expect(out).toBe(
      `sidebar.hidden: jobs → none\nRemoved ${FILE()}: the app's layout is its own again.\n`,
    );
    expect(existsSync(FILE())).toBe(false);
  });

  test("leaves a file that doesn't check out as it is", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), "{");
    const { code, err } = await layout("set", "start=call");
    expect(code).toBe(1);
    expect(
      err.startsWith(`laplace-layout: ${FILE()} doesn't check out, so it was left as it is:\n`),
    ).toBe(true);
    expect(err).toContain("Fix it, or start over with `eidolon layout reset`.\n");
    expect(readFileSync(FILE(), "utf8")).toBe("{");
  });

  test("--json gives what changed and the layout written", async () => {
    const { code, out } = await layout("--json", "set", "sidebar.order=call");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({
      path: FILE(),
      changed: [{ name: "sidebar.order", from: [], to: ["call"] }],
      layout: { start: null, sidebar: { order: ["call"], hidden: [] } },
    });
  });

  test("needs a pair", async () => {
    const { code, err } = await layout("set");
    expect(code).toBe(2);
    expect(err).toContain("laplace-layout: error: set needs a NAME, such as start=chats");
  });
});

describe("unset", () => {
  test("puts values back to the app's own, and removes the file once it sets nothing", async () => {
    await layout("set", "start=usage", "sidebar.hidden=jobs");
    const first = await layout("unset", "start", "sidebar.order");
    expect(first.code).toBe(0);
    expect(first.err).toBe("sidebar.order wasn't set.\n");
    expect(first.out).toBe(
      `start: usage → home\nSaved ${FILE()}: the app's open windows apply it now.\n`,
    );
    expect(written()).toEqual({ sidebar: { hidden: ["jobs"] } });
    const second = await layout("unset", "sidebar.hidden");
    expect(second.out).toBe(
      `sidebar.hidden: jobs → none\nRemoved ${FILE()}: the app's layout is its own again.\n`,
    );
    expect(existsSync(FILE())).toBe(false);
  });

  test("refuses a name that names nothing", async () => {
    const { code, err } = await layout("unset", "sidebar");
    expect(code).toBe(2);
    expect(err).toBe(
      'laplace-layout: "sidebar" names nothing: write start, sidebar.order or sidebar.hidden\n' +
        "Nothing was written.\n",
    );
  });
});

describe("reset", () => {
  test("removes the file, whatever it holds", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(FILE(), "not json");
    expect(await layout("reset")).toEqual({
      code: 0,
      out: `Removed ${FILE()}: the app's layout is its own again.\n`,
      err: "",
    });
    expect(await layout("reset")).toEqual({
      code: 0,
      out: `No ${FILE()}: the app's layout is its own already.\n`,
      err: "",
    });
  });

  test("takes no values", async () => {
    const { code, err } = await layout("reset", "start");
    expect(code).toBe(2);
    expect(err).toContain("laplace-layout: error: reset takes no values");
  });
});
