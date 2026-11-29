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
  type ModOrigin,
  modErrorText,
  modFound,
  modHash,
  modOriginText,
  modScaffold,
  modsGuide,
  modsText,
  modTypes,
  parseModOrigin,
  parseMods,
  readModSource,
  readMods,
  removeMod,
  sameModFolder,
  writeModOrigin,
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

/** `name`'s main.error, as the local server writes it when a page reports one. */
const writeModError = (name: string, hash: string, message: string) =>
  writeFileSync(join(dir, "mods", name, "main.error"), modErrorText(message, hash));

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
    expect(parseMods('{"on": ["notes", "clock"]}')).toEqual({ value: { on: ["notes", "clock"] } });
    expect(parseMods("{}")).toEqual({ value: EMPTY_MODS });
    expect(parseMods('\uFEFF{"on": []}')).toEqual({ value: EMPTY_MODS });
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
    expect(readMods(dir)).toEqual({ value: { on: ["clock"] }, problem: null });
    writeMods(EMPTY_MODS, dir);
    expect(readMods(dir)).toEqual({ value: null, problem: null });
  });
});

describe("the mods folder", () => {
  test("finds each folder a mod can be named after, with its main.js's hash and error", () => {
    writeModSource("clock", "export default () => {};\n", dir);
    writeModSource("notes", "export default 1;\n", dir);
    writeModError("notes", hashOf("export default 1;\n"), "TypeError: setup is not a function");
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
        origin: null,
      },
      {
        name: "empty",
        hash: null,
        size: null,
        problem: "there is no mods/empty/main.js",
        error: null,
        origin: null,
      },
      {
        name: "notes",
        hash: hashOf("export default 1;\n"),
        size: 18,
        problem: null,
        error: "TypeError: setup is not a function",
        origin: null,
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
    writeModError("clock", hashOf("export default 1;\n"), "x".repeat(5000));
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
    writeModError("clock", hashOf("export default 1;\n"), "oops");
    expect(removeMod("clock", dir)).toBe(true);
    expect(findMods(dir)).toEqual([]);
    expect(removeMod("clock", dir)).toBe(false);
    expect(removeMod("..", dir)).toBe(false);
  });
});

describe("where a shared mod came from", () => {
  const COMMIT = "0123456789abcdef0123456789abcdef01234567";
  const FOLDER = `https://github.com/someone/eidolon-mods/tree/${COMMIT}/notes`;

  test.each([
    [FOLDER, { url: FOLDER, repo: "someone/eidolon-mods", commit: COMMIT, path: "notes" }],
    [
      `https://github.com/Some-One/notes.mod_2/tree/${COMMIT.toUpperCase()}/`,
      {
        url: `https://github.com/Some-One/notes.mod_2/tree/${COMMIT}`,
        repo: "Some-One/notes.mod_2",
        commit: COMMIT,
        path: "",
      },
    ],
    [
      `https://github.com/someone/mods/tree/${COMMIT}/ui/notes`,
      {
        url: `https://github.com/someone/mods/tree/${COMMIT}/ui/notes`,
        repo: "someone/mods",
        commit: COMMIT,
        path: "ui/notes",
      },
    ],
  ])("takes the folder at a commit %s", (url, origin) => {
    expect(parseModOrigin(url)).toEqual(origin);
  });

  test.each([
    ["https://github.com/someone/eidolon-mods/tree/main/notes", 'names "main", which can move'],
    [`https://github.com/someone/eidolon-mods/tree/${COMMIT.slice(0, 7)}/notes`, "which can move"],
    [`http://github.com/someone/mods/tree/${COMMIT}`, "takes a folder on GitHub"],
    [`https://gitlab.com/someone/mods/tree/${COMMIT}`, "takes a folder on GitHub"],
    [`https://github.com/someone/mods/blob/${COMMIT}/notes/mods/notes/main.js`, "takes a folder"],
    [`https://github.com/someone/mods/tree/${COMMIT}/../x`, "takes a folder on GitHub"],
    [`https://github.com/someone/mods/tree/${COMMIT}/notes?x=1`, "takes a folder on GitHub"],
    [`https://github.com/someone/mods/tree/${COMMIT}/${"x/".repeat(600)}`, "takes a folder"],
    ["", "takes a folder on GitHub"],
  ])("refuses %s", (url, problem) => {
    const parsed = parseModOrigin(url);
    expect("problem" in parsed && parsed.problem).toContain(problem);
  });

  test("an origin.json beside main.js says where it came from, and whether it changed since", () => {
    writeModSource("notes", "export default 1;\n", dir);
    const origin = parseModOrigin(FOLDER) as ModOrigin;
    writeModOrigin("notes", origin, modHash("export default 1;\n"), dir);
    expect(JSON.parse(readFileSync(join(dir, "mods", "notes", "origin.json"), "utf8"))).toEqual({
      from: FOLDER,
      sha256: hashOf("export default 1;\n"),
    });
    expect(modFound("notes", dir).origin).toEqual({ ...origin, changed: false });
    writeModSource("notes", "export default 2;\n", dir);
    expect(modFound("notes", dir).origin).toEqual({ ...origin, changed: true });
    expect(modOriginText(origin)).toBe("someone/eidolon-mods/notes at 0123456");
    expect(modOriginText({ ...origin, path: "" })).toBe("someone/eidolon-mods at 0123456");
  });

  test("an origin.json that doesn't check out names no origin", () => {
    writeModSource("notes", "export default 1;\n", dir);
    const sha = "a".repeat(64);
    for (const text of [
      "{",
      "[]",
      JSON.stringify({ from: FOLDER }),
      JSON.stringify({ from: FOLDER, sha256: "nope" }),
      JSON.stringify({ from: "https://github.com/someone/mods/tree/main", sha256: sha }),
      JSON.stringify({ from: 1, sha256: sha }),
    ]) {
      writeFileSync(join(dir, "mods", "notes", "origin.json"), text);
      expect(modFound("notes", dir).origin, text).toBeNull();
    }
  });

  test("names one folder whatever the commit, and the owner's case", () => {
    const origin = parseModOrigin(FOLDER) as ModOrigin;
    const newer = FOLDER.replace(COMMIT, "f".repeat(40)).replace("someone", "SomeOne");
    expect(sameModFolder(origin, parseModOrigin(newer) as ModOrigin)).toBe(true);
    const other = FOLDER.replace("/notes", "/clock");
    expect(sameModFolder(origin, parseModOrigin(other) as ModOrigin)).toBe(false);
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
    // Shared mods: where they're listed, how one is added pinned, and how one goes out.
    expect(guide).toContain("https://github.com/topics/eidolon-mod");
    expect(guide).toContain("--from https://github.com/<owner>/<repo>/tree/<commit>/<folder>");
    expect(guide).toContain("`eidolon mod show <name>`");
    expect(guide).toContain("A RECIPE.md is");
  });

  test("a main.js written by the folder's own guide sits beside the types it names", () => {
    writeModSource("clock", modScaffold("clock"), dir);
    expect(readFileSync(join(dir, "mods", "clock", "main.js"), "utf8")).toContain(
      'import("../eidolon")',
    );
  });
});
