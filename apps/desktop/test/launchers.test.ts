// The node shim's POSIX launchers (apps/desktop/node-shim), each run with this Node as
// EIDOLON_NODE, as the backend runs them with the app's own binary, on the checkout's pnpm and a
// PATH where only they offer node: npx running a local bin as npm's does, and installing from a
// registry served here as npm would. npx's decisions themselves are npx.test.ts's.
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { LAUNCHER_SOURCES, POSIX_LAUNCHERS } from "../scripts/node-shim.ts";
import { BACKEND_RUNTIME_ARGS } from "../src/main/controller.ts";
import { ended } from "./ended.ts";

const POSIX = process.platform !== "win32";

test("each launcher, sh and .cmd, runs EIDOLON_NODE with the backend's runtime flags first", () => {
  for (const file of [...POSIX_LAUNCHERS, ...POSIX_LAUNCHERS.map((name) => `${name}.cmd`)]) {
    const text = readFileSync(join(LAUNCHER_SOURCES, file), "utf8");
    const matches = [
      ...text.matchAll(/^(?: {2})?(?:exec )?"(?:\$EIDOLON_NODE|%EIDOLON_NODE%)" (.*)$/gm),
    ];
    expect([file, matches.length > 0]).toEqual([file, true]);
    for (const [, tail = ""] of matches) {
      const words = tail.trimEnd().split(" ");
      const end = words.findIndex((word) => !word.startsWith("-"));
      expect([file, end === -1 ? words : words.slice(0, end)]).toEqual([
        file,
        [...BACKEND_RUNTIME_ARGS],
      ]);
    }
  }
});

test("each .cmd launcher has CRLF line ends, which cmd.exe reads safely", () => {
  for (const file of POSIX_LAUNCHERS.map((name) => `${name}.cmd`)) {
    const text = readFileSync(join(LAUNCHER_SOURCES, file), "utf8");
    expect([file, text.endsWith("\r\n"), /[\r\n]/.test(text.replaceAll("\r\n", ""))]).toEqual([
      file,
      true,
      false,
    ]);
  }
});

type Files = Record<string, string>;

/** Writes `files` under `base`, executable. */
function write(base: string, files: Files): string {
  for (const [name, text] of Object.entries(files)) {
    const file = join(base, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, 0o755);
  }
  return base;
}

/** A package whose command, its unscoped name, prints `says` and the words it was given. */
function printer(name: string, version: string, says: string): Files {
  const bin = { [name.replace(/^@[^/]+\//, "")]: "cli.js" };
  return {
    "package.json": JSON.stringify({ name, version, bin }),
    "cli.js": [
      "#!/usr/bin/env node",
      `console.log(${JSON.stringify(says)}, JSON.stringify(process.argv.slice(2)));`,
      "",
    ].join("\n"),
  };
}

const HELLO = printer("eidolon-test-hello", "1.0.0", "hello");

let scratch = "";
beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "eidolon-launchers-")));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const newDir = (prefix: string): string => mkdtempSync(join(scratch, prefix));

const launchEnv = (home: string) => ({
  HOME: home,
  PATH: `/usr/bin:/bin:${LAUNCHER_SOURCES}`,
  EIDOLON_NODE: process.execPath,
  // What one launch compiles of npx and pnpm, the others load.
  NODE_COMPILE_CACHE: join(scratch, "compiled"),
});

interface LaunchOptions {
  readonly home?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * A launcher run from `cwd` with pnpm's caches in `home`: the exit code or signal it ended with,
 * what it printed, and the marks its postinstalls left.
 */
async function launch(
  name: string,
  args: readonly string[],
  { home = newDir("home-"), cwd = scratch, env = {} }: LaunchOptions = {},
) {
  const marks = newDir("marks-");
  const child = spawn(join(LAUNCHER_SOURCES, name), args, {
    cwd,
    timeout: 50_000,
    env: {
      ...launchEnv(home),
      EIDOLON_TEST_MARKS: marks,
      pnpm_config_fetch_retries: "0",
      // One store: a new one starts as 256 empty folders, which took 15 s to delete in a full run.
      pnpm_config_store_dir: join(scratch, "store"),
      ...env,
    },
  });
  return { ...(await ended(child)), marks: readdirSync(marks) };
}

const LAUNCHES = { concurrent: true, timeout: 60_000 };

// A skipped suite's body still runs to collect its tests: what touches the disk waits for beforeAll.
describe.skipIf(!POSIX)("the launchers, on this Node", LAUNCHES, () => {
  let project = "";
  let below = "";
  beforeAll(() => {
    // A project with a bin of its own in node_modules/.bin, run from a folder below it.
    project = write(join(scratch, "project"), {
      "package.json": JSON.stringify({ name: "eidolon-shim-project", version: "1.0.0" }),
      "node_modules/.bin/eidolon-shim-local": [
        "#!/bin/sh",
        `printf '%s\\n' "$(pwd)" "\${PATH%%:*}" "\${ELECTRON_RUN_AS_NODE-unset}" "\${script-unset}"`,
        'for a in "$@"; do printf "[%s]\\n" "$a"; done',
        'if [ -n "$KILL" ]; then kill -"$KILL" $$; fi',
        "",
      ].join("\n"),
      // A script with no #! line, which only sh runs.
      "node_modules/.bin/eidolon-shim-plain": `printf 'plain %s\\n' "$@"\nexit 4\n`,
      "node_modules/.bin/eidolon-shim-locked": "#!/bin/sh\necho locked\n",
      "node_modules/.bin/eidolon-shim-lost": "#!/nonexistent/interpreter -x\necho lost\n",
      "node_modules/.bin/eidolon-shim-trap": [
        "#!/bin/sh",
        "trap 'echo got-TERM; exit 7' TERM",
        "trap 'echo got-INT; exit 8' INT",
        "echo ready",
        "while :; do sleep 0.1; done",
        "",
      ].join("\n"),
    });
    chmodSync(join(project, "node_modules", ".bin", "eidolon-shim-locked"), 0o644);
    below = join(project, "sub", "dir");
    mkdirSync(below, { recursive: true });
  });

  test("npx runs a bin in a node_modules/.bin above the folder, never a registry's", async () => {
    const args = ["a b", "", 'q"x', "$HOME", "*", "-y"];
    const env = { script: "caller" };
    const ran = await launch("npx", ["eidolon-shim-local", ...args], { cwd: below, env });
    expect([ran.status, ran.stderr]).toEqual([0, ""]);
    expect(ran.stdout.split("\n")).toEqual([
      below,
      join(project, "node_modules", ".bin"),
      "unset",
      "caller",
      ...args.map((arg) => `[${arg}]`),
      "",
    ]);
  });

  test("npx ends on the command's signal, or 1, as npm's, on one Node ignores", async () => {
    const ends = ["TERM", "PIPE"].map(async (KILL) => {
      const ran = await launch("npx", ["eidolon-shim-local"], { cwd: below, env: { KILL } });
      return ran.status;
    });
    expect(await Promise.all(ends)).toEqual(["SIGTERM", 1]);
  });

  test("npx runs a bin with no #! line through sh, and ends 126 on one it can't execute", async () => {
    const [plain, locked, lost] = await Promise.all([
      launch("npx", ["eidolon-shim-plain", "a b", "$HOME"], { cwd: below }),
      launch("npx", ["eidolon-shim-locked"], { cwd: below }),
      launch("npx", ["eidolon-shim-lost"], { cwd: below }),
    ]);
    expect([plain.status, plain.stdout, plain.stderr]).toEqual([4, "plain a b\nplain $HOME\n", ""]);
    expect([locked.status, locked.stdout]).toEqual([126, ""]);
    expect(locked.stderr).toContain("EACCES");
    // As sh says of it, where spawn reports the bin itself missing.
    expect([lost.status, lost.stdout, lost.stderr]).toEqual([
      126,
      "",
      "npx: eidolon-shim-lost: /nonexistent/interpreter: bad interpreter: No such file or directory\n",
    ]);
  });

  test("npx ends 127 on a command nothing it installed or found has, as sh does", async () => {
    const pkg = write(newDir("hello-"), HELLO);
    const ran = await launch("npx", ["-y", "-p", pkg, "eidolon-shim-missing"]);
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([
      127,
      "",
      "npx: eidolon-shim-missing: command not found\n",
    ]);
  });

  test("npx passes SIGTERM and SIGINT on to the command, and ends as it then does", async () => {
    const ends = (["SIGTERM", "SIGINT"] as const).map((signal) => {
      // In a process group of its own, killed should the signal never reach the command.
      const child = spawn(join(LAUNCHER_SOURCES, "npx"), ["eidolon-shim-trap"], {
        cwd: below,
        detached: true,
        env: launchEnv(newDir("home-")),
      });
      let stdout = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (stdout === "ready\n") child.kill(signal);
      });
      const group = -(child.pid as number);
      const killer = setTimeout(() => process.kill(group, "SIGKILL"), 15_000);
      // With the signal npx ended on, if any: its own (it ended before passing it on) or the kill's.
      return new Promise((resolve) =>
        child.on("close", (code, killed) => {
          clearTimeout(killer);
          resolve([code ?? killed, stdout]);
        }),
      );
    });
    expect(await Promise.all(ends)).toEqual([
      [7, "ready\ngot-TERM\n"],
      [8, "ready\ngot-INT\n"],
    ]);
  });

  test("an npx that fails says why on stderr, and prints nothing on stdout", async () => {
    const ran = await launch("npx", ["-y", `file:${join(scratch, "missing")}`]);
    expect([ran.status, ran.stdout]).toEqual([254, ""]);
    expect(ran.stderr).toMatch(/^npx: could not read package\.json: ENOENT/);
  });

  test("node and pnpm run on EIDOLON_NODE, pnpm at apps/desktop's pin", async () => {
    const { devDependencies } = JSON.parse(
      readFileSync(join(LAUNCHER_SOURCES, "..", "package.json"), "utf8"),
    );
    const [node, pnpm] = await Promise.all([
      launch("node", ["-p", "process.execPath"]),
      launch("pnpm", ["--version"]),
    ]);
    expect([node.stdout, pnpm.stdout]).toEqual([
      `${process.execPath}\n`,
      `${devDependencies.pnpm}\n`,
    ]);
  });

  test("each refuses to run without EIDOLON_NODE", async () => {
    const env = { EIDOLON_NODE: undefined };
    const ran = POSIX_LAUNCHERS.map((name) => launch(name, ["--version"], { env }));
    expect(await Promise.all(ran)).toEqual(
      POSIX_LAUNCHERS.map((name) => ({
        status: 1,
        stdout: "",
        stderr: `${name}: EIDOLON_NODE isn't set: Eidolon sets it for the MCP servers it starts\n`,
        marks: [],
      })),
    );
  });
});

/** `files` packed as npm packs a package: under package/, in a gzipped tarball. */
function pack(files: Files): Buffer {
  const entries = Object.entries(files).flatMap(([name, text]) => {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    const octal = (at: number, digits: number, value: number) =>
      header.write(`${value.toString(8).padStart(digits, "0")}\0`, at);
    header.write(`package/${name}`);
    octal(100, 7, 0o755); // mode
    octal(108, 7, 0); // uid
    octal(116, 7, 0); // gid
    octal(124, 11, body.length);
    octal(136, 11, 0); // mtime
    header.write("        0", 148); // the checksum, summed as spaces, then a file's type
    header.write("ustar\u000000", 257);
    const sum = header.reduce((total, byte) => total + byte, 0);
    octal(148, 6, sum);
    return [header, body, Buffer.alloc(-body.length & 511)];
  });
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

/** A postinstall that leaves a mark by `name`. */
const marking = (name: string): string =>
  [
    'const { join } = require("path");',
    `require("fs").writeFileSync(join(process.env.EIDOLON_TEST_MARKS, "${name}"), "");`,
    "",
  ].join("\n");

describe.skipIf(!POSIX)("npx from a registry, against one served here", LAUNCHES, () => {
  interface Packument {
    readonly name: string;
    readonly versions: Record<string, object>;
    readonly time: Record<string, string>;
    "dist-tags": { latest: string };
  }
  const tarballs = new Map<string, Buffer>();
  const packuments = new Map<string, Packument>();
  // A private registry's path, served only with its token.
  const PRIVATE = "/corp";
  const TOKEN = "eidolon-test-token";
  const requests: string[] = [];
  /** Awaited with each request's path before its answer, while a test sets it. */
  let hold: ((url: string) => Promise<void>) | undefined;
  const server = createServer(async (request, response) => {
    const url = decodeURIComponent(request.url ?? "/");
    requests.push(url);
    await hold?.(url);
    if (url.startsWith(`${PRIVATE}/`) && request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401).end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const tarball = tarballs.get(url);
    const packument = packuments.get(url.replace(/\/latest$/, ""));
    const found = url.endsWith("/latest")
      ? packument?.versions[packument["dist-tags"].latest]
      : packument;
    response.writeHead(tarball || found ? 200 : 404);
    response.end(tarball ?? JSON.stringify(found ?? { error: "Not found" }));
  });
  let registry = "";
  const OLD = "2020-01-01T00:00:00.000Z";
  const NEW = new Date().toISOString();

  /** Publishes the package of `files`, as of `time`, on the registry at the path `at`. */
  function publish(files: Files, { at = "", time = OLD } = {}): void {
    const manifest = JSON.parse(files["package.json"] ?? "");
    const { name, version } = manifest;
    const data = pack(files);
    const tarball = `${at}/${name}/-/${name}-${version}.tgz`;
    tarballs.set(tarball, data);
    const packument: Packument = packuments.get(`${at}/${name}`) ?? {
      name,
      versions: {},
      time: {},
      "dist-tags": { latest: version },
    };
    const integrity = `sha512-${createHash("sha512").update(data).digest("base64")}`;
    packument.versions[version] = {
      ...manifest,
      dist: { tarball: `${registry}${tarball}`, integrity },
    };
    packument.time[version] = time;
    packument["dist-tags"] = { latest: version };
    packuments.set(`${at}/${name}`, packument);
  }

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    publish({
      "package.json": JSON.stringify({ name: "eidolon-test-leaf", version: "1.0.0" }),
      "index.js": 'module.exports = "leaf";\n',
    });
    // Served at a URL pnpm doesn't take for its registry's, which it would ask for the package's
    // metadata. Its postinstall prints, and npx's stdout must not show it.
    const dep = "/plain/eidolon-test-dep-1.0.0.tgz";
    tarballs.set(
      dep,
      pack({
        "package.json": JSON.stringify({
          name: "eidolon-test-dep",
          version: "1.0.0",
          dependencies: { "eidolon-test-leaf": "1.0.0" },
          scripts: { postinstall: "node post.js" },
        }),
        "post.js": `console.log("postinstall");\n${marking("dep")}`,
        "index.js": 'module.exports = "dep";\n',
      }),
    );
    for (const [version, time] of [
      ["1.0.0", OLD],
      ["1.1.0", NEW],
    ] as const) {
      const app = {
        "package.json": JSON.stringify({
          name: "eidolon-test-app",
          version,
          type: "module",
          bin: { "eidolon-test-app": "cli.mjs" },
          dependencies: { "eidolon-test-dep": `${registry}${dep}` },
        }),
        // eidolon-test-leaf is its dependency's, which npm's flat node_modules puts beside it.
        "cli.mjs": [
          "#!/usr/bin/env node",
          'import dep from "eidolon-test-dep";',
          'import { readFileSync } from "node:fs";',
          'import leaf from "eidolon-test-leaf";',
          'const url = new URL("../eidolon-test-leaf/package.json", import.meta.url);',
          'const beside = JSON.parse(readFileSync(url, "utf8")).name;',
          `const version = "${version}";`,
          "const args = process.argv.slice(2);",
          "console.log(JSON.stringify({ version, dep, leaf, beside, args }));",
          "",
        ].join("\n"),
      };
      publish(app, { time });
      const fresh = { name: "eidolon-test-fresh", version };
      publish({ "package.json": JSON.stringify(fresh) }, { time });
    }
    publish({
      "package.json": JSON.stringify({
        name: "eidolon-test-built",
        version: "1.0.0",
        dependencies: { "eidolon-test-leaf": "1.0.0" },
        scripts: { postinstall: "node post.js" },
      }),
      "post.js": marking("built"),
    });
    // Its only version is old, so pnpm resolves it alike with its day of release age and without,
    // all but its dependency eidolon-test-fresh, whose newest is new.
    publish({
      "package.json": JSON.stringify({
        name: "eidolon-test-pair",
        version: "1.0.0",
        type: "module",
        bin: { "eidolon-test-pair": "cli.mjs" },
        dependencies: { "eidolon-test-built": "1.0.0", "eidolon-test-fresh": "^1.0.0" },
      }),
      // eidolon-test-leaf is eidolon-test-built's, beside this one only in npm's flat node_modules.
      "cli.mjs": [
        "#!/usr/bin/env node",
        'import { existsSync } from "node:fs";',
        'import { createRequire } from "node:module";',
        'const fresh = createRequire(import.meta.url)("eidolon-test-fresh/package.json").version;',
        'const flat = existsSync(new URL("../eidolon-test-leaf", import.meta.url));',
        "console.log(JSON.stringify({ fresh, flat }));",
        "",
      ].join("\n"),
    });
    publish(HELLO);
    // A private package, and one of its name on the registry the user's .npmrc names, which a
    // project whose own .npmrc pnpm misses would get in its place.
    publish(printer("@eidolon-corp/tool", "1.0.0", "corp"), { at: PRIVATE });
    publish(printer("@eidolon-corp/tool", "9.0.0", "impostor"));
  });
  afterAll(() => {
    server.close();
  });

  /** A home whose .npmrc names the registry served here at the path `at`, then `lines`. */
  function newHome(at = "", ...lines: string[]): string {
    const home = newDir("home-");
    writeFileSync(join(home, ".npmrc"), [`registry=${registry}${at}/`, ...lines, ""].join("\n"));
    return home;
  }

  /** npx, by default in a home of its own whose .npmrc names the registry served here. */
  const npx = (args: readonly string[], options: LaunchOptions = {}) =>
    launch("npx", ["-y", ...args], { home: newHome(), ...options });

  /** A project of its own with this .npmrc, and `files`. */
  const newProject = (npmrc: string, files: Files = {}): string =>
    write(newDir("project-"), { "package.json": "{}", ".npmrc": npmrc, ...files });

  /** The private registry's settings for an .npmrc, its token as `token` gives it. */
  const privateNpmrc = (token: string) =>
    [
      `@eidolon-corp:registry=${registry}${PRIVATE}/`,
      `${registry.slice("http:".length)}${PRIVATE}/:_authToken=${token}`,
      "",
    ].join("\n");

  test("installs the newest, a dependency by URL with its postinstall, and runs it", async () => {
    const [ran, missing] = await Promise.all([
      npx(["eidolon-test-app", "x"]),
      npx(["eidolon-test-missing"]),
    ]);
    const printed = { version: "1.1.0", dep: "dep", leaf: "leaf", beside: "eidolon-test-leaf" };
    expect(ran).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ ...printed, args: ["x"] })}\n`,
      stderr: "",
      marks: ["dep"],
    });
    expect([missing.status, missing.stdout]).toEqual([1, ""]);
    expect(missing.stderr).toContain("404 Not Found");
  });

  test("never shares an install with pnpx or pnpm dlx, which install as pnpm does", async () => {
    // Under settings of the owner's that pnpm's own key for an install has alike for both.
    const home = newHome("", "ignore-scripts=true");
    const env = {
      pnpm_config_block_exotic_subdeps: "false",
      pnpm_config_ignore_scripts: "true",
      pnpm_config_minimum_release_age: "0",
    };
    expect((await launch("pnpx", ["eidolon-test-pair"], { home, env })).status).toBe(0);
    expect(await npx(["eidolon-test-pair"], { home })).toEqual({
      status: 0,
      stdout: `${JSON.stringify({ fresh: "1.1.0", flat: true })}\n`,
      stderr: "",
      marks: [],
    });
  });

  test("runs nothing else for a bin pnpm doesn't link, where npm runs the package's", async () => {
    // A bin npm links and runs, whose name pnpm doesn't take.
    publish({
      "package.json": JSON.stringify({
        name: "eidolon-test-plus",
        version: "1.0.0",
        bin: { "eidolon-test+plus": "cli.js" },
      }),
      "cli.js": "#!/usr/bin/env node\nconsole.log('own');\n",
    });
    // A program of the bin's name further down PATH, which npm never reaches.
    const other = write(newDir("other-"), { "eidolon-test+plus": "#!/bin/sh\necho other\n" });
    const env = { PATH: `/usr/bin:/bin:${LAUNCHER_SOURCES}:${other}` };
    expect(await npx(["-p", "eidolon-test-plus", "eidolon-test+plus"], { env })).toEqual({
      status: 127,
      stdout: "",
      stderr: "npx: eidolon-test+plus: pnpm doesn't link a bin by this name\n",
      marks: [],
    });
  });

  test("installs as the owner's npm config has npm install", async () => {
    const [unscripted, aged, remote, strict] = await Promise.all([
      npx(["eidolon-test-app"], { home: newHome("", "ignore-scripts=true") }),
      npx(["eidolon-test-pair"], { env: { npm_config_min_release_age: "1" } }),
      // In the .npmrc at npm's local prefix.
      npx(["eidolon-test-app"], {
        cwd: join(newProject("allow-remote=root\n", { "sub/.keep": "" }), "sub"),
      }),
      npx(["eidolon-test-app"], { home: newHome("", "strict-allow-scripts=true") }),
    ]);
    // The app runs, its dependency's postinstall never.
    expect([unscripted.status, unscripted.marks, unscripted.stderr]).toEqual([0, [], ""]);
    // An older dependency.
    expect([aged.status, aged.stdout, aged.marks]).toEqual([
      0,
      `${JSON.stringify({ fresh: "1.0.0", flat: true })}\n`,
      ["built"],
    ]);
    // No dependency by URL.
    expect([remote.status, remote.stdout, remote.marks]).toEqual([1, "", []]);
    expect(remote.stderr).toContain("ERR_PNPM_EXOTIC_SUBDEP");
    // Nothing installed, and why.
    expect(strict).toEqual({
      status: 1,
      stdout: "",
      stderr: "npx: strict-allow-scripts is set, and Eidolon's npx can't hold an install to it\n",
      marks: [],
    });
  });

  test("installs from the registries, with the credentials, of the .npmrc npm reads alone, and reads no pnpmfile", async () => {
    /** An .npmrc npm leaves unread, whose registries hold nothing. */
    const unread = (which: string) =>
      ["registry", "@eidolon-corp:registry"]
        .map((key) => `${key}=${registry}/nothing/${which}/\n`)
        .join("");
    // npm's local prefix, an npm workspace's root, with ${VAR} expanded as npm does, which pnpm
    // refuses in a project's .npmrc. Around it is a pnpm workspace, below it the npm workspace npx
    // runs in, and pnpm runs in a folder in TMPDIR, inside another pnpm workspace.
    const around = write(newDir("around-"), {
      "pnpm-workspace.yaml": 'packages:\n  - "root"\n',
      ".npmrc": unread("around"),
      "root/package.json": JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      "root/.npmrc": privateNpmrc(`\${EIDOLON_TEST_TOKEN}`),
      "root/packages/a/package.json": JSON.stringify({ name: "a", version: "1.0.0" }),
      "root/packages/a/.npmrc": unread("own"),
    });
    const temp = write(newDir("temp-"), {
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      ".npmrc": unread("temp"),
      "tmp/.keep": "",
      "global.cjs": marking("pnpmfile"),
    });
    // One package from the project's registry, one from the user's.
    const args = ["-p", "@eidolon-corp/tool", "-p", "eidolon-test-hello", "tool", "x"];
    const ran = await npx(args, {
      cwd: join(around, "root", "packages", "a"),
      env: {
        EIDOLON_TEST_TOKEN: TOKEN,
        TMPDIR: join(temp, "tmp"),
        pnpm_config_global_pnpmfile: join(temp, "global.cjs"),
      },
    });
    expect(ran).toEqual({ status: 0, stdout: 'corp ["x"]\n', stderr: "", marks: [] });
  });

  test("fails as npm does on a registry an unset variable names, never taking the user's", async () => {
    // npm takes the ${VAR} as written, for an invalid URL.
    const cwd = newProject(
      privateNpmrc(TOKEN).replace(`${registry}${PRIVATE}/`, `\${EIDOLON_TEST_UNSET}`),
    );
    const ran = await npx(["@eidolon-corp/tool", "x"], { cwd, home: newHome("/unset") });
    expect([ran.status, ran.stdout]).toEqual([1, ""]);
    expect(ran.stderr).toContain("relative URL without a base");
    expect(requests.filter((url) => url.startsWith("/unset/"))).toEqual([]);
  });

  test("gives pnpm no registry a variable names in its arguments, which any process reads", async () => {
    // A registry whose path holds its token, as some do.
    const token = `/${randomUUID()}`;
    publish(printer("eidolon-test-pathed", "1.0.0", "pathed"), { at: token });
    // What ps shows, at each request for it, of the processes running.
    const shown: string[][] = [];
    hold = async (url) => {
      if (!url.startsWith(`${token}/`)) return;
      const ps = promisify(execFile)("ps", ["-A", "-ww", "-o", "args="], { maxBuffer: 2 ** 26 });
      const { stdout } = await ps.catch(() => ({ stdout: `no ps: ${token}` }));
      shown.push(stdout.split("\n").filter((line) => line.includes(token)));
    };
    try {
      const env = { npm_config_registry: `${registry}${token}/` };
      const ran = await npx(["eidolon-test-pathed", "x"], { env });
      expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, 'pathed ["x"]\n', ""]);
    } finally {
      hold = undefined;
    }
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.flat()).toEqual([]);
  });

  test("installs through the proxy the project's .npmrc names, which pnpm reads from none", async () => {
    const { host } = new URL(registry);
    const proxied: string[] = [];
    const proxy = createServer((clientReq, clientRes) => {
      const target = new URL(clientReq.url ?? "");
      if (target.host !== host) {
        clientRes.writeHead(403).end();
        return;
      }
      proxied.push(host);
      clientReq.url = `${target.pathname}${target.search}`;
      server.emit("request", clientReq, clientRes);
    });
    proxy.on("connect", (request, socket, head) => {
      proxied.push(request.url ?? "");
      const target = new URL(`http://${request.url}`);
      const upstream = connect(Number(target.port), target.hostname, () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = proxy.address() as AddressInfo;
      const cwd = newProject(`proxy=http://127.0.0.1:${port}/\n`);
      const ran = await npx(["eidolon-test-hello", "x"], { cwd });
      expect(ran).toEqual({ status: 0, stdout: 'hello ["x"]\n', stderr: "", marks: [] });
      expect(proxied).toContain(host);
    } finally {
      proxy.close();
    }
  });

  test("reads the user .npmrc npm_config_userconfig names from the folder npx runs in", async () => {
    // The project's .npmrc names the private registry, the user's its token.
    const cwd = newProject(`@eidolon-corp:registry=${registry}${PRIVATE}/\n`, {
      "config/user.npmrc": `${registry.slice("http:".length)}${PRIVATE}/:_authToken=${TOKEN}\n`,
    });
    const env = { npm_config_userconfig: join("config", "user.npmrc") };
    const ran = await npx(["@eidolon-corp/tool", "x"], { cwd, env });
    expect(ran).toEqual({ status: 0, stdout: 'corp ["x"]\n', stderr: "", marks: [] });
  });

  test("runs nothing, as npm, where the project's devEngines names another package manager", async () => {
    const cwd = newProject("", {
      "package.json": JSON.stringify({ devEngines: { packageManager: { name: "pnpm" } } }),
    });
    expect(await npx(["eidolon-test-hello", "x"], { cwd, home: newHome("/dev-engines") })).toEqual({
      status: 1,
      stdout: "",
      stderr: [
        "code EBADDEVENGINES",
        "EBADDEVENGINES The developer of this package has specified the following through devEngines",
        "EBADDEVENGINES Invalid devEngines.packageManager",
        'EBADDEVENGINES Invalid name "pnpm" does not match "npm" for "packageManager"',
        "EBADDEVENGINES {",
        "EBADDEVENGINES   current: { name: 'npm', version: '11.19.1' },",
        "EBADDEVENGINES   required: { name: 'pnpm' }",
        "EBADDEVENGINES }",
      ]
        .map((line) => `npx: ${line}\n`)
        .join(""),
      marks: [],
    });
    expect(requests.filter((url) => url.startsWith("/dev-engines/"))).toEqual([]);
  });

  test("keeps the installs from one registry apart from another's", async () => {
    // One name on two registries, at two versions.
    publish(printer("eidolon-test-mirror", "1.0.0", "a"), { at: "/a" });
    publish(printer("eidolon-test-mirror", "2.0.0", "b"), { at: "/b" });
    const home = newHome();
    // Named by a project's .npmrc through a variable, which pnpm doesn't expand there, then by an
    // npm_config_* variable, which pnpm doesn't read.
    const a = await npx(["eidolon-test-mirror"], {
      home,
      cwd: newProject(`registry=\${EIDOLON_TEST_MIRROR}\n`),
      env: { EIDOLON_TEST_MIRROR: `${registry}/a/` },
    });
    const env = { npm_config_registry: `${registry}/b/` };
    const b = await npx(["eidolon-test-mirror"], { home, env });
    expect([a.stdout, b.stdout]).toEqual(["a []\n", "b []\n"]);
  });

  test("installs the git, URL, tarball or folder package a spec names, by any name, under allow-* root, as npm", async () => {
    const cwd = write(newDir("kinds-"), HELLO);
    writeFileSync(join(cwd, "hello.tgz"), pack(HELLO));
    // Committed without the developer's git config.
    const repo = write(newDir("repo-"), HELLO);
    const identity = ["-c", "user.name=Eidolon", "-c", "user.email=eidolon@example.test"];
    for (const args of [
      ["init", "-q"],
      ["add", "-A"],
      [...identity, "commit", "-qm", "x"],
    ]) {
      const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
      const git = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
      expect([args, git.status, git.stderr]).toEqual([args, 0, ""]);
    }
    const kinds = [
      ["git", `git+file://${repo}`],
      ["remote", `${registry}/eidolon-test-hello/-/eidolon-test-hello-1.0.0.tgz`],
      ["file", "@eidolon/other@./hello.tgz"],
      ["directory", "other@file:."],
    ];
    const ran = kinds.map(([kind = "", spec = ""]) =>
      npx([spec, "x"], { cwd, env: { [`npm_config_allow_${kind}`]: "root" } }),
    );
    expect(await Promise.all(ran)).toEqual(
      kinds.map(() => ({ status: 0, stdout: 'hello ["x"]\n', stderr: "", marks: [] })),
    );
  });

  test("removes the temporary .npmrc from the dlx cache when rebuild fails", async () => {
    publish(
      {
        "package.json": JSON.stringify({
          name: "@eidolon-corp/bad-build",
          version: "1.0.0",
          scripts: { postinstall: "node post.js" },
        }),
        "post.js": `${marking("bad-build")}process.exit(1);\n`,
      },
      { at: PRIVATE },
    );
    publish(
      {
        "package.json": JSON.stringify({
          name: "@eidolon-corp/needs-rebuild",
          version: "1.0.0",
          bin: { "eidolon-test-needs-rebuild": "cli.js" },
          dependencies: { "@eidolon-corp/bad-build": "1.0.0" },
        }),
        "cli.js": "#!/usr/bin/env node\n",
      },
      { at: PRIVATE },
    );
    const home = newHome();
    const cwd = newProject(privateNpmrc(TOKEN));
    const ran = await npx(["@eidolon-corp/needs-rebuild"], { home, cwd });
    const files = readdirSync(home, { recursive: true }).map(String);
    expect([ran.status, ran.marks]).toEqual([1, ["bad-build"]]);
    expect(files.some((file) => file.endsWith(".modules.yaml"))).toBe(true);
    expect(files.filter((file) => /(?:^|\/)\.npmrc$/.test(file))).toEqual([".npmrc"]);
  });

  test("builds dependencies before root lifecycle scripts once per dlx cache install", async () => {
    publish(
      {
        "package.json": JSON.stringify({
          name: "@eidolon-corp/once-dep",
          version: "1.0.0",
          scripts: { postinstall: "node post.js" },
        }),
        "post.js": [
          'const { appendFileSync, writeFileSync } = require("fs");',
          'const { join } = require("path");',
          'writeFileSync("built.txt", "dep-built");',
          'appendFileSync(join(process.env.EIDOLON_TEST_MARKS, "calls"), "dep\\n");',
          "",
        ].join("\n"),
      },
      { at: PRIVATE },
    );
    publish(
      {
        "package.json": JSON.stringify({
          name: "@eidolon-corp/once-app",
          version: "1.0.0",
          bin: { "eidolon-test-once": "cli.js" },
          dependencies: { "@eidolon-corp/once-dep": "1.0.0" },
          scripts: { postinstall: "node post.js" },
        }),
        "post.js": [
          'const { appendFileSync, readFileSync } = require("fs");',
          'const { dirname, join } = require("path");',
          'const depDir = dirname(require.resolve("@eidolon-corp/once-dep/package.json"));',
          'const built = readFileSync(join(depDir, "built.txt"), "utf8");',
          'appendFileSync(join(process.env.EIDOLON_TEST_MARKS, "calls"), "app:" + built + "\\n");',
          "",
        ].join("\n"),
        "cli.js": "#!/usr/bin/env node\nconsole.log('once');\n",
      },
      { at: PRIVATE },
    );
    const marks = newDir("once-");
    const options = {
      home: newHome(),
      cwd: newProject(privateNpmrc(TOKEN)),
      env: { EIDOLON_TEST_MARKS: marks },
    };
    // The second runs what the first installed.
    for (let launches = 0; launches < 2; launches++) {
      const ran = await npx(["@eidolon-corp/once-app"], options);
      expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, "once\n", ""]);
      expect(readFileSync(join(marks, "calls"), "utf8")).toBe("dep\napp:dep-built\n");
    }
  });
});
