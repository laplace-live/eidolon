import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  EMPTY_MODS,
  findMods,
  isModName,
  MAX_MOD_BYTES,
  modFound,
  modScaffold,
  modsGuide,
  modsText,
  modTypes,
  parseMods,
  readModSource,
  readMods,
  removeMod,
  writeModError,
  writeModSource,
  writeMods,
} from "../src/ui-mods.ts";

let dir: string;

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "eidolon-mods-")), "ui");
});

afterEach(() => {
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

describe("names", () => {
  test.each(["clock", "a", "my-mod-2", "0", `a${"b".repeat(38)}c`])("takes %s", (name) => {
    expect(isModName(name)).toBe(true);
  });

  test.each(["", "-a", "a-", "A", "a_b", "a.b", "..", "a/b", `a${"b".repeat(39)}c`, "é"])(
    "refuses %j",
    (name) => {
      expect(isModName(name)).toBe(false);
    },
  );
});

describe("parseMods", () => {
  test("reads the mods it turns on, in their order", () => {
    expect(parseMods('{"on": ["notes", "clock"]}')).toEqual({ mods: { on: ["notes", "clock"] } });
    expect(parseMods("{}")).toEqual({ mods: EMPTY_MODS });
    expect(parseMods('\uFEFF{"on": []}')).toEqual({ mods: EMPTY_MODS });
  });

  test("names every reason it doesn't check out, one to a line", () => {
    expect(parseMods('{"on": ["clock", "Clock", 3, "clock"], "off": []}')).toEqual({
      problem: [
        '"off": mods.json takes on alone',
        'on: "Clock" can\'t name a mod: write lowercase letters, digits and hyphens, at most 40, a ' +
          "letter or digit at each end",
        "on: 3 is not a name",
        'on: "clock" is listed twice',
      ].join("\n"),
    });
    expect(parseMods('{"on": "clock"}')).toEqual({
      problem: 'on: a list of mods\' names, such as ["clock"]',
    });
    expect(parseMods("[]")).toEqual({ problem: 'mods.json holds an object: {"on": ["clock"]}' });
    const broken = parseMods("{");
    expect("problem" in broken && broken.problem).toMatch(/^mods\.json is not JSON: /);
  });

  test("is written as one line, and none at all once it turns nothing on", () => {
    expect(modsText({ on: ["clock"] })).toBe('{"on":["clock"]}\n');
    writeMods({ on: ["clock"] }, dir);
    expect(readMods(dir)).toEqual({ mods: { on: ["clock"] }, problem: null });
    writeMods(EMPTY_MODS, dir);
    expect(readMods(dir)).toEqual({ mods: null, problem: null });
  });
});

describe("the mods folder", () => {
  test("finds each folder a mod can be named after, with its main.js's hash and error", () => {
    writeModSource("clock", "export default () => {};\n", dir);
    writeModSource("notes", "export default 1;\n", dir);
    writeModError(
      "notes",
      hashOf("export default 1;\n"),
      "TypeError: setup is not a function",
      dir,
    );
    mkdirSync(join(dir, "mods", "empty"), { recursive: true });
    mkdirSync(join(dir, "mods", "Upper"), { recursive: true });
    writeFileSync(join(dir, "mods", "eidolon.d.ts"), "// types\n");
    symlinkSync(join(dir, "mods", "clock"), join(dir, "mods", "linked"));
    expect(findMods(dir)).toEqual([
      {
        name: "clock",
        hash: hashOf("export default () => {};\n"),
        size: 25,
        problem: null,
        error: null,
      },
      {
        name: "empty",
        hash: null,
        size: null,
        problem: "there is no mods/empty/main.js",
        error: null,
      },
      {
        name: "notes",
        hash: hashOf("export default 1;\n"),
        size: 18,
        problem: null,
        error: "TypeError: setup is not a function",
      },
    ]);
    expect(findMods(join(dir, "nowhere"))).toEqual([]);
  });

  test("serves a main.js under its size limit, and names why it can't serve another", () => {
    writeModSource("clock", "export default () => {};\n", dir);
    expect(readModSource("clock", dir)).toEqual({
      source: "export default () => {};\n",
      hash: hashOf("export default () => {};\n"),
    });
    expect(readModSource("../ui", dir)).toEqual({
      problem:
        '"../ui" can\'t name a mod: write lowercase letters, digits and hyphens, at most 40, a ' +
        "letter or digit at each end",
    });
    expect(readModSource("missing", dir)).toEqual({ problem: "there is no mods/missing/main.js" });
    writeFileSync(join(dir, "mods", "clock", "main.js"), " ".repeat(MAX_MOD_BYTES + 1));
    expect(readModSource("clock", dir)).toEqual({ problem: "clock/main.js is over 1 MiB" });
  });

  test("an error is about the main.js it names: one saved since starts with none", () => {
    writeModSource("clock", "export default 1;\n", dir);
    writeModError("clock", hashOf("export default 1;\n"), "x".repeat(5000), dir);
    expect(modFound("clock", dir).error).toHaveLength(4000);
    expect(readFileSync(join(dir, "mods", "clock", "main.error"), "utf8")).toBe(
      `${"x".repeat(4000)}\nmain.js sha256:${hashOf("export default 1;\n")}\n`,
    );
    // Saved again another way than add, which deletes it: the error stays, about the old one.
    writeFileSync(join(dir, "mods", "clock", "main.js"), "export default () => {};\n");
    expect(modFound("clock", dir).error).toBeNull();
    // An error written by hand names no main.js: it holds for whichever is there.
    writeFileSync(join(dir, "mods", "clock", "main.error"), "by hand\n");
    expect(modFound("clock", dir).error).toBe("by hand");
    writeModSource("clock", "export default () => {};\n", dir);
    expect(modFound("clock", dir).error).toBeNull();
  });

  test("removes a mod's folder, and nothing it can't name", () => {
    writeModSource("clock", "export default 1;\n", dir);
    writeModError("clock", hashOf("export default 1;\n"), "oops", dir);
    expect(removeMod("clock", dir)).toBe(true);
    expect(findMods(dir)).toEqual([]);
    expect(removeMod("clock", dir)).toBe(false);
    expect(removeMod("..", dir)).toBe(false);
  });
});

describe("what agents read", () => {
  test("the scaffold is a mod written against the types", () => {
    const main = modScaffold("hello");
    expect(main).toContain('/** @type {import("../eidolon").Setup} */');
    expect(main).toContain("export default function setup(app) {");
    // The scaffold writes a template literal of its own.
    expect(main).toContain(["`Clicked ", "{count} times`"].join("$"));
  });

  test("the types name every part of the API the guide shows", () => {
    const types = modTypes("1.2.3");
    expect(types).toMatch(/^\/\/ The API a mod gets from LAPLACE Eidolon 1\.2\.3\./);
    for (const part of ["page(", "section(", "style(", "toast(", "navigate(", "api<", "onStop("]) {
      expect(types, part).toContain(part);
    }
    const guide = modsGuide();
    expect(guide).toContain("`mods.json`");
    expect(guide).toContain("`eidolon mod off <name>`");
    expect(guide).toContain("`mods/<name>/main.error`");
  });

  test("a main.js written by the folder's own guide sits beside the types it names", () => {
    writeModSource("clock", modScaffold("clock"), dir);
    expect(readFileSync(join(dir, "mods", "clock", "main.js"), "utf8")).toContain(
      'import("../eidolon")',
    );
  });
});
