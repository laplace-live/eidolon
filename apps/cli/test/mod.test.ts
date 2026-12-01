import "../../../packages/config/test/isolated-guard.ts";
import { createHash } from "node:crypto";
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
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NEWER = "fedcba9876543210fedcba9876543210fedcba98";
const FROM = (commit = COMMIT, folder = "notes") =>
  `https://github.com/someone/eidolon-mods/tree/${commit}/${folder}`;
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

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
        "gone   on   there is no mods/gone/main.js or server.js",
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

  test("new --on lists a mod once, though mods.json still had it after its folder went", async () => {
    mkdirSync(uiDir(), { recursive: true });
    writeFileSync(ON(), JSON.stringify({ on: ["clock"] }));
    expect(await mod("new", "clock", "--on")).toEqual({
      code: 0,
      out: `Wrote ${MAIN("clock")}: the app's open windows run it now.\n`,
      err: "",
    });
    expect(onList()).toEqual({ on: ["clock"] });
  });

  test("--json says whether the mod is on, not whether --on was passed", async () => {
    await mod("add", "notes", file(SOURCE), "--on");
    const again = JSON.parse((await mod("add", "notes", file(SOURCE), "--json")).out) as {
      on: boolean;
    };
    expect(again.on).toBe(true);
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
      [["list", "--from", FROM()], "--from goes with add"],
    ] as const) {
      const { code, err } = await mod(...argv);
      expect(code, argv.join(" ")).toBe(2);
      expect(err, argv.join(" ")).toContain(`laplace-mod: error: ${message}`);
    }
    expect((await mod("off")).err).toContain("off takes NAMEs, or --all for every mod");
  });
});

describe("shared mods", () => {
  test("add --from keeps the folder and commit it came from, which list shows", async () => {
    expect(await mod("add", "notes", file(SOURCE), "--on", "--from", FROM())).toEqual({
      code: 0,
      out: [
        "notes: on",
        `Wrote ${MAIN("notes")}: the app's open windows run it now.`,
        "From someone/eidolon-mods/notes at 0123456.",
        "",
      ].join("\n"),
      err: "",
    });
    expect(JSON.parse(readFileSync(join(MODS(), "notes", "origin.json"), "utf8"))).toEqual({
      from: FROM(),
      sha256: hashOf(SOURCE),
    });
    expect((await mod()).out).toBe(
      [
        `mods: ${MODS()}`,
        "",
        "notes  on   56 B",
        "       From someone/eidolon-mods/notes at 0123456.",
        "",
      ].join("\n"),
    );
  });

  test("a change made here shows, and an update from the same folder replaces it", async () => {
    await mod("add", "notes", file(SOURCE), "--from", FROM());
    expect((await mod("add", "notes", file("export default () => {};\n"))).out).toBe(
      [
        `Replaced ${MAIN("notes")}.`,
        "From someone/eidolon-mods/notes at 0123456, changed here since.",
        "`eidolon mod on notes` runs it in the app's open windows.",
        "",
      ].join("\n"),
    );
    const update = await mod("add", "notes", file(SOURCE), "--from", FROM(NEWER));
    expect(update.code).toBe(0);
    expect(update.out).toContain("\nFrom someone/eidolon-mods/notes at fedcba9.\n");
    const listed = JSON.parse((await mod("--json")).out) as { mods: { origin: unknown }[] };
    expect(listed.mods[0]?.origin).toEqual({
      url: FROM(NEWER),
      repo: "someone/eidolon-mods",
      commit: NEWER,
      path: "notes",
      changed: false,
    });
  });

  test("never takes the place of a mod made here, or of one from another folder", async () => {
    await mod("new", "clock");
    expect(await mod("add", "clock", file(SOURCE), "--from", FROM(COMMIT, "clock"))).toEqual({
      code: 2,
      out: "",
      err: [
        "laplace-mod: clock is a mod made here: add this one under another name, or remove that one first",
        "Nothing was written.",
        "",
      ].join("\n"),
    });
    expect(readFileSync(MAIN("clock"), "utf8")).toBe(modScaffold("clock"));
    await mod("add", "notes", file(SOURCE), "--from", FROM());
    const other = await mod(
      "add",
      "notes",
      file("export default () => {};\n"),
      "--from",
      `https://github.com/else/notes/tree/${NEWER}`,
    );
    expect(other.code).toBe(2);
    expect(other.err).toContain(
      "laplace-mod: notes came from someone/eidolon-mods/notes at 0123456: add this one under another name",
    );
    expect(readFileSync(MAIN("notes"), "utf8")).toBe(SOURCE);
  });

  test("--from takes a folder on GitHub at a commit, never a branch", async () => {
    const branch = await mod(
      "add",
      "notes",
      file(SOURCE),
      "--from",
      "https://github.com/someone/eidolon-mods/tree/main/notes",
    );
    expect(branch.code).toBe(2);
    expect(branch.err).toContain(
      'laplace-mod: --from names "main", which can move: name the commit',
    );
    expect(existsSync(MODS())).toBe(false);
  });
});

describe("a mod with a server.js", () => {
  const SERVER = 'export default function setup(mod) { mod.context(() => "下雨了"); }\n';

  /** A folder outside the data home holding `files`, as a task's folder would. */
  function folder(files: Readonly<Record<string, string>>): string {
    const path = join(
      tmpdir(),
      `eidolon-mod-${process.pid}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(path, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
    return path;
  }

  test("add takes a folder's main.js and server.js, and the next replaces both", async () => {
    const both = await mod(
      "add",
      "weather",
      folder({ "main.js": SOURCE, "server.js": SERVER }),
      "--on",
    );
    expect(both).toEqual({
      code: 0,
      out: `weather: on\nWrote ${MAIN("weather")} and ${join(MODS(), "weather", "server.js")}: it runs now.\n`,
      err: "",
    });
    expect(readFileSync(join(MODS(), "weather", "server.js"), "utf8")).toBe(SERVER);
    writeFileSync(join(MODS(), "weather", "main.error"), "SyntaxError: x\n");
    writeFileSync(join(MODS(), "weather", "server.error"), "Error: boom\n");
    const listed = await mod("list");
    expect(listed.out).toContain(
      `weather  on   main.js ${SOURCE.length} B, server.js ${Buffer.byteLength(SERVER)} B\n`,
    );
    expect(listed.out).toContain(
      "Its server.js, as the local server last ran it, in server.error:\n           Error: boom\n",
    );
    // A folder of server.js alone: main.js goes, with what went wrong with each.
    const alone = await mod("add", "weather", folder({ "server.js": SERVER }));
    expect(alone.out).toBe(
      `Replaced ${join(MODS(), "weather", "server.js")}: it runs now.\n` +
        `Removed ${MAIN("weather")}, which the folder doesn't have.\n`,
    );
    expect(existsSync(MAIN("weather"))).toBe(false);
    expect(existsSync(join(MODS(), "weather", "main.error"))).toBe(false);
    expect(existsSync(join(MODS(), "weather", "server.error"))).toBe(false);
    expect((await mod("list")).out).toContain(
      `weather  on   server.js ${Buffer.byteLength(SERVER)} B\n`,
    );
    // A file still means main.js, which leaves server.js be, and running.
    expect((await mod("add", "weather", file(SOURCE))).out).toBe(
      `Replaced ${MAIN("weather")}: it runs now.\n`,
    );
    expect(readFileSync(join(MODS(), "weather", "server.js"), "utf8")).toBe(SERVER);
  });

  test("add refuses a folder whose half isn't a file, and changes nothing", async () => {
    await mod("add", "weather", folder({ "main.js": SOURCE, "server.js": SERVER }));
    const odd = folder({ "main.js": SOURCE });
    mkdirSync(join(odd, "server.js"));
    expect(await mod("add", "weather", odd)).toEqual({
      code: 2,
      out: "",
      err: `laplace-mod: ${join(odd, "server.js")} is not a file\nNothing was written.\n`,
    });
    expect(readFileSync(join(MODS(), "weather", "server.js"), "utf8")).toBe(SERVER);
  });

  test("add takes a shared mod's folder, which holds it as mods/<name>/ beside its recipe", async () => {
    const share = folder({ "RECIPE.md": "# Weather", "README.md": "hi" });
    mkdirSync(join(share, "mods", "weather"), { recursive: true });
    writeFileSync(join(share, "mods", "weather", "main.js"), SOURCE);
    writeFileSync(join(share, "mods", "weather", "server.js"), SERVER);
    const added = await mod("add", "weather", share, "--on", "--from", FROM(COMMIT, "weather"));
    expect(added.code).toBe(0);
    expect(readFileSync(MAIN("weather"), "utf8")).toBe(SOURCE);
    expect(readFileSync(join(MODS(), "weather", "server.js"), "utf8")).toBe(SERVER);
    expect(JSON.parse(readFileSync(join(MODS(), "weather", "origin.json"), "utf8"))).toMatchObject({
      sha256: hashOf(SOURCE),
      serverSha256: hashOf(SERVER),
    });
    // A name taken here: its only mod goes in under another.
    expect((await mod("add", "weather-2", share)).code).toBe(0);
    expect(readFileSync(join(MODS(), "weather-2", "server.js"), "utf8")).toBe(SERVER);
  });

  test("add takes the mod a shared folder holds by its name, and names them when there are several", async () => {
    const share = folder({ "RECIPE.md": "# Two" });
    for (const name of ["radio", "weather"]) {
      mkdirSync(join(share, "mods", name), { recursive: true });
      writeFileSync(join(share, "mods", name, "server.js"), `// ${name}\n${SERVER}`);
    }
    expect((await mod("add", "radio", share)).code).toBe(0);
    expect(readFileSync(join(MODS(), "radio", "server.js"), "utf8")).toBe(`// radio\n${SERVER}`);
    expect(await mod("add", "clock", share)).toEqual({
      code: 2,
      out: "",
      err: `laplace-mod: ${share} holds radio, weather in mods/: add one by its name, or pass its folder\nNothing was written.\n`,
    });
    expect(existsSync(join(MODS(), "clock"))).toBe(false);
  });

  test("add refuses a folder with neither file, or a server.js that doesn't parse", async () => {
    const empty = folder({ "README.md": "hi" });
    expect(await mod("add", "weather", empty)).toEqual({
      code: 2,
      out: "",
      err: `laplace-mod: ${empty} holds no main.js or server.js, nor a mod in mods/\nNothing was written.\n`,
    });
    const broken = await mod(
      "add",
      "weather",
      folder({ "main.js": SOURCE, "server.js": "export default {\n" }),
    );
    expect(broken.code).toBe(2);
    expect(broken.err).toMatch(/server\.js doesn't parse as a module:\n/);
    expect(existsSync(join(MODS(), "weather"))).toBe(false);
  });

  test("add --from refuses a lone main.js over a mod with a server.js", async () => {
    await mod(
      "add",
      "weather",
      folder({ "main.js": SOURCE, "server.js": SERVER }),
      "--from",
      FROM(COMMIT, "weather"),
    );
    const lone = await mod("add", "weather", file(SOURCE), "--from", FROM(NEWER, "weather"));
    expect(lone).toEqual({
      code: 2,
      out: "",
      err: "laplace-mod: weather has a server.js: add the mod's folder from there, not its main.js alone\nNothing was written.\n",
    });
    // Made here, a lone main.js still replaces just that.
    await mod("add", "local", folder({ "main.js": SOURCE, "server.js": SERVER }));
    expect((await mod("add", "local", file(SOURCE))).code).toBe(0);
  });

  test("show --server prints server.js, and add --from keeps its hash", async () => {
    const from = folder({ "main.js": SOURCE, "server.js": SERVER });
    await mod("add", "weather", from, "--from", FROM(COMMIT, "weather"));
    expect((await mod("show", "weather", "--server")).out).toBe(SERVER);
    expect(JSON.parse(readFileSync(join(MODS(), "weather", "origin.json"), "utf8"))).toEqual({
      from: FROM(COMMIT, "weather"),
      sha256: hashOf(SOURCE),
      serverSha256: hashOf(SERVER),
    });
    const json = JSON.parse((await mod("show", "weather", "--server", "--json")).out);
    expect(json).toMatchObject({
      path: join(MODS(), "weather", "server.js"),
      hash: hashOf(SERVER),
    });
    expect(await mod("list", "--server")).toMatchObject({ code: 2 });
    expect((await mod("show", "nobody", "--server")).err).toBe(
      "laplace-mod: there is no mods/nobody/server.js: `eidolon mod` lists the mods\n",
    );
  });
});

describe("show", () => {
  test("prints a mod's main.js as it is, or with --json, what list says of it", async () => {
    await mod("add", "notes", file(SOURCE), "--on", "--from", FROM());
    expect(await mod("show", "notes")).toEqual({ code: 0, out: SOURCE, err: "" });
    expect(JSON.parse((await mod("show", "notes", "--json")).out)).toEqual({
      name: "notes",
      path: MAIN("notes"),
      on: true,
      hash: hashOf(SOURCE),
      origin: {
        url: FROM(),
        repo: "someone/eidolon-mods",
        commit: COMMIT,
        path: "notes",
        changed: false,
      },
      source: SOURCE,
    });
  });

  test("says there's no such mod, and takes one name it can", async () => {
    expect(await mod("show", "gone")).toEqual({
      code: 1,
      out: "",
      err: "laplace-mod: there is no mods/gone/main.js: `eidolon mod` lists the mods\n",
    });
    expect((await mod("show")).err).toContain(
      "laplace-mod: error: show takes one NAME, such as notes",
    );
    expect((await mod("show", "Gone")).err).toContain(
      'laplace-mod: error: "Gone" can\'t name a mod',
    );
  });
});
