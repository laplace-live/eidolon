import "../../../packages/config/test/isolated-guard.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uiDir } from "@eidolon/config/ui";
import { MAX_MOD_BYTES, modScaffold } from "@eidolon/config/ui-mods";
import { afterEach, describe, expect, test } from "vitest";
import { modMain } from "../src/mod.ts";
import { captureIo } from "./helpers.ts";

const MODS = () => join(uiDir(), "mods");
const MAIN = (name: string) => join(MODS(), name, "main.js");
const ON = () => join(uiDir(), "mods.json");
const SOURCE = 'export default function setup(app) { app.toast("hi"); }\n';

afterEach(() => {
  rmSync(uiDir(), { recursive: true, force: true });
});

async function mod(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const captured = captureIo();
  const code = await modMain(argv, captured.io);
  return { code, out: captured.stdout(), err: captured.stderr() };
}

/** A file outside the data home holding `text`, as a task's folder would. */
function file(text: string): string {
  const path = join(
    tmpdir(),
    `eidolon-mod-${process.pid}-${Math.random().toString(36).slice(2)}.js`,
  );
  writeFileSync(path, text);
  return path;
}

function onList(): unknown {
  return existsSync(ON()) ? JSON.parse(readFileSync(ON(), "utf8")) : null;
}

describe("list", () => {
  test("says there are none yet", async () => {
    expect(await mod()).toEqual({
      code: 0,
      out: `mods: ${MODS()}\nNo mods yet: \`eidolon mod new <name>\` starts one.\n`,
      err: "",
    });
  });

  test("lists the mods turned on first, with what a page found wrong", async () => {
    await mod("add", "notes", file(SOURCE));
    await mod("new", "clock", "--on");
    writeFileSync(join(MODS(), "notes", "main.error"), "SyntaxError: Unexpected token\n");
    writeFileSync(ON(), JSON.stringify({ on: ["clock", "gone"] }));
    const { code, out } = await mod("list");
    expect(code).toBe(0);
    expect(out).toBe(
      [
        `mods: ${MODS()}`,
        "",
        `clock  on   ${Buffer.byteLength(modScaffold("clock"))} B`,
        "gone   on   there is no mods/gone/main.js",
        "notes  off  56 B",
        "       The last page to run it found, in main.error:",
        "         SyntaxError: Unexpected token",
        "",
      ].join("\n"),
    );
  });

  test("--json gives each mod, and a mods.json that doesn't check out exits 1", async () => {
    await mod("new", "clock");
    writeFileSync(ON(), "{");
    const { code, out } = await mod("--json");
    expect(code).toBe(1);
    const shown = JSON.parse(out) as {
      folder: string;
      problem: string;
      mods: { name: string; on: boolean; hash: string; error: string | null }[];
    };
    expect(shown.folder).toBe(MODS());
    expect(shown.problem).toMatch(/^mods\.json is not JSON: /);
    expect(shown.mods).toEqual([
      expect.objectContaining({ name: "clock", on: false, error: null, hash: expect.any(String) }),
    ]);
  });
});

describe("new and add", () => {
  test("new writes a first main.js, off unless --on", async () => {
    expect(await mod("new", "clock")).toEqual({
      code: 0,
      out: `Wrote ${MAIN("clock")}.\n\`eidolon mod on clock\` runs it in the app's open windows.\n`,
      err: "",
    });
    expect(readFileSync(MAIN("clock"), "utf8")).toBe(modScaffold("clock"));
    expect(onList()).toBeNull();
    const again = await mod("new", "clock");
    expect(again.code).toBe(2);
    expect(again.err).toContain("clock is a mod already");
    await mod("new", "notes", "--on");
    expect(onList()).toEqual({ on: ["notes"] });
  });

  test("add copies a file in as main.js, replacing the one before and its error", async () => {
    const first = await mod("add", "notes", file(SOURCE), "--on");
    expect(first.out).toBe(
      `notes: on\nWrote ${MAIN("notes")}: the app's open windows run it now.\n`,
    );
    writeFileSync(join(MODS(), "notes", "main.error"), "oops\n");
    const second = await mod("add", "notes", file("export default () => {};\n"));
    expect(second.out).toBe(`Replaced ${MAIN("notes")}: the app's open windows run it now.\n`);
    expect(readFileSync(MAIN("notes"), "utf8")).toBe("export default () => {};\n");
    expect(existsSync(join(MODS(), "notes", "main.error"))).toBe(false);
  });

  test("add refuses a file it can't read or one too big, and a name it can't take", async () => {
    const { code, err } = await mod("add", "Notes", file(" ".repeat(MAX_MOD_BYTES + 1)));
    expect(code).toBe(2);
    expect(err).toMatch(/"Notes" can't name a mod/);
    expect(err).toMatch(/ is over 1 MiB\n/);
    expect(err.endsWith("Nothing was written.\n")).toBe(true);
    const missing = await mod("add", "notes", join(tmpdir(), "no-such-file.js"));
    expect(missing.err).toMatch(/no-such-file\.js can't be read: /);
    expect(existsSync(MODS())).toBe(false);
  });
});

describe("add's check", () => {
  test("refuses a file that doesn't parse as a module, saying where, as Node does", async () => {
    const bad = file("export default function setup(app) {\n  const x = ;\n}\n");
    const { code, out, err } = await mod("add", "clock", bad);
    expect(code).toBe(2);
    expect(out).toBe("");
    expect(err).toBe(
      [
        `laplace-mod: ${bad} doesn't parse as a module:`,
        `${bad}:2`,
        "  const x = ;",
        "            ^",
        "SyntaxError: Unexpected token ';'",
        "Nothing was written.",
        "",
      ].join("\n"),
    );
    expect(existsSync(MODS())).toBe(false);
  });

  test("takes a module's syntax, which a script's parse refuses", async () => {
    const good = file(
      'import "data:text/javascript,";\nexport default async (app) => { await 0; };\n',
    );
    expect((await mod("add", "clock", good)).code).toBe(0);
  });
});

describe("on, off and remove", () => {
  test("turn mods on in order, and off, and say what changed", async () => {
    await mod("new", "clock");
    await mod("new", "notes");
    expect((await mod("on", "notes", "clock", "notes")).out).toBe("notes: on\nclock: on\n");
    expect(onList()).toEqual({ on: ["notes", "clock"] });
    const off = await mod("off", "notes", "weather");
    expect(off.out).toBe("notes: off\n");
    expect(off.err).toBe("weather wasn't on.\n");
    expect(onList()).toEqual({ on: ["clock"] });
    await mod("off", "clock");
    expect(onList()).toBeNull();
  });

  test("on refuses a mod there's no folder for", async () => {
    const { code, err } = await mod("on", "clock");
    expect(code).toBe(2);
    expect(err).toBe(
      "laplace-mod: clock is no mod: `eidolon mod` lists them\nNothing was written.\n",
    );
  });

  test("leave a mods.json that doesn't check out, which off --all replaces", async () => {
    await mod("new", "clock");
    writeFileSync(ON(), '{"on": "clock"}');
    const refused = await mod("on", "clock");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Fix it, or start over with `eidolon mod off --all`.");
    expect(readFileSync(ON(), "utf8")).toBe('{"on": "clock"}');
    expect(await mod("off", "--all")).toEqual({
      code: 0,
      out: "Every mod is off: the app's open windows stop running them now.\n",
      err: "",
    });
    expect(existsSync(ON())).toBe(false);
  });

  test("remove turns a mod off and deletes its folder", async () => {
    await mod("new", "clock", "--on");
    mkdirSync(join(MODS(), "clock", "assets"));
    const { code, out, err } = await mod("remove", "clock", "gone");
    expect(code).toBe(0);
    expect(out).toBe(`clock: off\nRemoved ${join(MODS(), "clock")}.\n`);
    expect(err).toBe("gone is no mod.\n");
    expect(existsSync(join(MODS(), "clock"))).toBe(false);
    expect(onList()).toBeNull();
  });

  test("take what each needs", async () => {
    for (const [argv, message] of [
      [["on"], "on needs a NAME"],
      [["remove"], "remove needs a NAME"],
      [["list", "clock"], "list takes no values"],
      [["on", "clock", "--all"], "--all goes with off"],
      [["off", "clock", "--on"], "--on goes with new or add"],
    ] as const) {
      const { code, err } = await mod(...argv);
      expect(code, argv.join(" ")).toBe(2);
      expect(err, argv.join(" ")).toContain(`laplace-mod: error: ${message}`);
    }
    expect((await mod("off")).err).toContain("off takes NAMEs, or --all for every mod");
  });
});
