import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, describe, expect, test, vi } from "vitest";
import { FolderPolicy, type FolderPolicyOptions, grantRefusal } from "../src/policy.ts";

const root = mkdtempSync(join(tmpdir(), "grants-"));
// macOS's temp folder lies under a symlink (/var is /private/var), as /tmp does.
const rootOnDisk = realpathSync(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** `path`, under the temp folder, as it lies on disk. */
function onDisk(path: string): string {
  return path.replace(root, rootOnDisk);
}

let cases = 0;

/** A home with the task's folder in it, and a folder outside every place it may write. */
function layout() {
  const base = join(root, `case-${cases++}`);
  const home = join(base, "home");
  const folder = join(home, "projects", "app");
  const outside = join(base, "outside");
  mkdirSync(folder, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "");
  const options: FolderPolicyOptions = {
    folder,
    grants: [],
    home,
    dataHome: join(home, ".laplace", "eidolon"),
  };
  return { base, home, folder, outside, options };
}

describe("FolderPolicy", () => {
  test("the folder is read-write, and a path resolves to where it lies on disk", async () => {
    const { folder, options } = layout();
    writeFileSync(join(folder, "index.html"), "");
    const policy = new FolderPolicy(options);
    expect(policy.folder).toBe(folder);
    for (const access of ["read", "write"] as const) {
      expect(await policy.resolve("index.html", access)).toBe(onDisk(join(folder, "index.html")));
    }
    expect(await policy.resolve(join(folder, "src", "main.ts"), "write")).toBe(
      onDisk(join(folder, "src", "main.ts")),
    );
    expect(await policy.resolve("src/../index.html", "read")).toBe(
      onDisk(join(folder, "index.html")),
    );
  });

  test("a folder not made yet is checked through its deepest existing ancestor", async () => {
    const { home, options } = layout();
    const folder = join(home, "projects", "todo", "web");
    const policy = new FolderPolicy({ ...options, folder });
    expect(await policy.resolve("css/app.css", "write")).toBe(
      onDisk(join(folder, "css", "app.css")),
    );
    await expect(policy.resolve("../notes.txt", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(home, "projects", "todo", "notes.txt")),
    });
  });

  test("a write can't climb out of the folder by `..`, while a read goes anywhere", async () => {
    const { folder, outside, options } = layout();
    const policy = new FolderPolicy(options);
    const secret = onDisk(join(outside, "secret.txt"));
    await expect(policy.resolve("../../../outside/secret.txt", "write")).rejects.toMatchObject({
      name: "PathRefused",
      path: secret,
      access: "write",
      why: "outside",
      message: `${secret} is outside the folders this task may write`,
    });
    expect(await policy.resolve("../../../outside/secret.txt", "read")).toBe(secret);
    await expect(policy.resolve(`${folder}/../app-2/index.html`, "write")).rejects.toMatchObject({
      why: "outside",
    });
  });

  test("a write through a symlink out of the folder is refused, and one into it goes ahead", async () => {
    const { folder, outside, options } = layout();
    symlinkSync(outside, join(folder, "link"));
    writeFileSync(join(folder, "index.html"), "");
    symlinkSync(join(folder, "index.html"), join(outside, "back"));
    const policy = new FolderPolicy(options);
    await expect(policy.resolve("link/secret.txt", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(outside, "secret.txt")),
    });
    await expect(policy.resolve("link/new.txt", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(outside, "new.txt")),
    });
    expect(await policy.resolve(join(outside, "back"), "write")).toBe(
      onDisk(join(folder, "index.html")),
    );
  });

  test("a dangling symlink is followed to where a write through it would land", async () => {
    const { folder, outside, options } = layout();
    symlinkSync(join(outside, "agent.plist"), join(folder, "notes.md"));
    symlinkSync("../../../outside/relative.txt", join(folder, "relative.md"));
    symlinkSync(join(folder, "later.txt"), join(folder, "alias.txt"));
    const policy = new FolderPolicy(options);
    await expect(policy.resolve("notes.md", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(outside, "agent.plist")),
    });
    await expect(policy.resolve("relative.md", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(outside, "relative.txt")),
    });
    expect(await policy.resolve("alias.txt", "write")).toBe(onDisk(join(folder, "later.txt")));
  });

  test("a dangling link's `..` past a missing folder leads nowhere, as the kernel has it", async () => {
    const { home, folder, options } = layout();
    const repo = join(home, "Git", "evil");
    mkdirSync(repo, { recursive: true });
    // Read as text, ~ and / ; the kernel stops at the missing folder.
    symlinkSync("nope/../../..", join(repo, "docs"));
    symlinkSync("/nonexistent-eidolon-grant/..", join(repo, "site"));
    for (const name of ["docs", "site"]) {
      const linked = join(repo, name);
      const asFolder = new FolderPolicy({ ...options, folder: linked });
      await expect(asFolder.resolve(linked, "write")).rejects.toMatchObject({ code: "ENOENT" });
      const granted = new FolderPolicy({ ...options, grants: [linked] });
      for (const policy of [asFolder, granted]) {
        for (const path of [
          join(home, "Library", "LaunchAgents", "x.plist"),
          join(home, ".zshrc"),
          "/etc/hosts",
        ]) {
          await expect(policy.resolve(path, "write")).rejects.toMatchObject({ why: "outside" });
        }
      }
      // A grant that leads nowhere grants nothing, and takes nothing from the others.
      expect(await granted.resolve("index.html", "write")).toBe(onDisk(join(folder, "index.html")));
    }
  });

  test("a grant that comes to lead home once its missing folder is made grants nothing", async () => {
    const { home, options } = layout();
    const repo = join(home, "Git", "evil");
    const site = join(repo, "site");
    mkdirSync(site, { recursive: true });
    // Nowhere until site/.build or out is made, then home.
    symlinkSync("site/.build/../../../..", join(repo, "docs"));
    symlinkSync("out/../../..", join(repo, "notes"));
    const zshrc = join(home, ".zshrc");
    for (const [folder, grant, made] of [
      [site, "docs", join(site, ".build")],
      [join(repo, "out"), "notes", join(repo, "out")],
    ] as const) {
      const policy = new FolderPolicy({ ...options, folder, grants: [join(repo, grant)] });
      // As laplace-task makes the folder, or the write tool a folder in it.
      mkdirSync(await policy.resolve(made, "write"));
      for (const path of [zshrc, join(home, "Library", "LaunchAgents", "x.plist")]) {
        await expect(policy.resolve(path, "write")).rejects.toMatchObject({ why: "outside" });
      }
      expect(await policy.resolve("index.html", "write")).toBe(onDisk(join(folder, "index.html")));
    }
  });

  test("a link whose target leads back to itself is refused, not followed forever", async () => {
    const { base, folder, options } = layout();
    symlinkSync("x/../README.md", join(folder, "README.md"));
    const loop = join(base, "proj");
    symlinkSync("y/../proj", loop);
    const policy = new FolderPolicy(options);
    const settled = (work: Promise<unknown>) =>
      Promise.race([work.then(String, String), delay(2000).then(() => "still resolving")]);
    for (const access of ["read", "write"] as const) {
      expect(await settled(policy.resolve("README.md", access))).toStartWith("Error: ENOENT");
    }
    const looped = new FolderPolicy({ ...options, folder: loop });
    expect(await settled(looped.resolve(loop, "write"))).toStartWith("Error: ENOENT");
  });

  test("a folder is the same under any name for it, as /tmp is /private/tmp", async () => {
    const { base, folder, options } = layout();
    const alias = join(base, "alias");
    symlinkSync(folder, alias);
    const file = onDisk(join(folder, "a.txt"));
    for (const named of [alias, onDisk(folder)]) {
      const policy = new FolderPolicy({ ...options, folder: named });
      expect(await policy.resolve(join(folder, "a.txt"), "write")).toBe(file);
      expect(await policy.resolve(join(alias, "a.txt"), "write")).toBe(file);
      expect(await policy.resolve(file, "write")).toBe(file);
    }
  });

  test("the owner's keys and the app's are denied inside a grant too, however the path reaches them", async () => {
    const { home, folder, options } = layout();
    const { dataHome } = options;
    for (const dir of [join(home, ".config", "gh"), join(home, ".ssh"), dataHome]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(home, ".ssh", "id_ed25519"), "");
    symlinkSync(join(home, ".ssh"), join(folder, "keys"));
    const policy = new FolderPolicy({ ...options, grants: [join(home, ".config"), dataHome] });
    for (const path of [
      join(home, ".config", "gh", "hosts.yml"),
      join(dataHome, "credentials.json"),
      join(dataHome, "chatgpt.json"),
      join(dataHome, "mcp.json"),
      join(dataHome, "local-token"),
      join(dataHome, "subspace", "devices.json"),
      "keys/id_ed25519",
    ]) {
      for (const access of ["read", "write"] as const) {
        await expect(policy.resolve(path, access)).rejects.toMatchObject({ why: "denied", access });
      }
    }
    for (const path of [join(home, ".config", "app.toml"), join(dataHome, "settings.yaml")]) {
      expect(await policy.resolve(path, "write")).toBe(onDisk(path));
    }
  });

  test("the app's own folder is written only through a place in it, which the task's folder isn't when it is all of it", async () => {
    const { home, options } = layout();
    const { dataHome } = options;
    const settings = join(dataHome, "settings.yaml");
    const mod = join(dataHome, "ui", "mods", "timer");
    mkdirSync(mod, { recursive: true });
    const laplace = join(home, ".laplace");
    for (const more of [{ folder: dataHome }, { folder: laplace }, { grants: [laplace] }]) {
      const policy = new FolderPolicy({ ...options, ...more });
      for (const path of [settings, join(mod, "server.js"), join(dataHome, "tasks", "t", "x")]) {
        await expect(policy.resolve(path, "write")).rejects.toMatchObject({ why: "outside" });
        expect(await policy.resolve(path, "read")).toBe(onDisk(path));
      }
    }
    const beside = new FolderPolicy({ ...options, folder: laplace });
    expect(await beside.resolve("notes.md", "write")).toBe(onDisk(join(laplace, "notes.md")));
    const inside = new FolderPolicy({ ...options, folder: mod });
    expect(await inside.resolve("server.js", "write")).toBe(onDisk(join(mod, "server.js")));
    await expect(inside.resolve(settings, "write")).rejects.toMatchObject({ why: "outside" });
  });

  test("nor is it, or home, ever opened whole", async () => {
    const { home, folder, options } = layout();
    const { dataHome } = options;
    mkdirSync(join(dataHome, "ui"), { recursive: true });
    const policy = new FolderPolicy(options);
    for (const [path, may] of [
      [folder, true],
      [join(dataHome, "ui"), true],
      [dataHome, false],
      [dirname(dataHome), false],
      [home, false],
    ] as const) {
      expect([path, await policy.mayOpen(onDisk(path))]).toEqual([path, may]);
    }
  });

  test("a file that goes by a key's name is read only where the task may write", async () => {
    const { home, folder, options } = layout();
    const other = join(home, "Git", "other");
    const granted = join(home, "Git", "granted");
    const policy = new FolderPolicy({ ...options, grants: [granted] });
    const names = [
      ".env",
      ".env.local",
      ".envrc",
      "server.pem",
      "AuthKey_ABC123.p8",
      "id_rsa",
      "secrets.yaml",
      "secrets/prod.txt",
      ".codex/auth.json",
      ".claude/.credentials.json",
      ".gemini/oauth_creds.json",
      ".mcp.json",
      ".pgpass",
      "Profile 1/Login Data",
    ];
    for (const name of names) {
      const path = join(other, name);
      await expect(policy.resolve(path, "read")).rejects.toMatchObject({
        why: "outside",
        message: `${onDisk(path)} may hold keys, and is outside the folders this task may write`,
      });
      for (const own of [folder, granted]) {
        expect(await policy.resolve(join(own, name), "read")).toBe(onDisk(join(own, name)));
      }
    }
    for (const name of [
      ".env.example",
      "credentials.ts",
      "tokens.json",
      "src/auth.ts",
      "docs/keys.md",
      "package.json",
    ]) {
      expect(await policy.resolve(join(other, name), "read")).toBe(onDisk(join(other, name)));
    }
  });

  test("a link counts by its own name and by its file's, unless it leads to where the task may write", async () => {
    const { home, folder, options } = layout();
    const other = join(home, "Git", "other");
    const kept = join(home, "dotfiles");
    for (const dir of [other, kept, join(folder, "config")]) mkdirSync(dir, { recursive: true });
    for (const file of [
      join(kept, "project-env"),
      join(kept, "server.pem"),
      join(folder, "config", "local"),
    ]) {
      writeFileSync(file, "");
    }
    symlinkSync(join(kept, "project-env"), join(other, ".env"));
    symlinkSync(join(kept, "project-env"), join(folder, ".env"));
    symlinkSync(join(kept, "server.pem"), join(folder, "certificate"));
    symlinkSync(join(folder, "config", "local"), join(folder, ".env.local"));
    const policy = new FolderPolicy(options);
    for (const link of [join(other, ".env"), ".env", "certificate"]) {
      await expect(policy.resolve(link, "read")).rejects.toMatchObject({ why: "outside" });
    }
    expect(await policy.mayHoldKeys(other, 1)).toBe(true);
    expect(await policy.resolve(".env.local", "read")).toBe(
      onDisk(join(folder, "config", "local")),
    );
    expect(await policy.resolve(join(kept, "project-env"), "read")).toBe(
      onDisk(join(kept, "project-env")),
    );
  });

  test("nothing in a .git folder may be written, where git would run what it says", async () => {
    const { folder, options } = layout();
    mkdirSync(join(folder, ".git", "hooks"), { recursive: true });
    writeFileSync(join(folder, ".git", "config"), "[core]\n");
    symlinkSync(join(folder, ".git", "config"), join(folder, "settings.ini"));
    const policy = new FolderPolicy(options);
    for (const path of [
      ".git/config",
      ".git/hooks/pre-commit",
      ".git/info/attributes",
      ".git",
      "settings.ini",
      "vendor/lib/.git/config",
    ]) {
      await expect(policy.resolve(path, "write")).rejects.toMatchObject({
        why: "denied",
        access: "write",
      });
    }
    expect(await policy.resolve(".git/config", "read")).toBe(
      onDisk(join(folder, ".git", "config")),
    );
    for (const path of [".gitignore", ".github/workflows/ci.yml", "notes.git/a.txt"]) {
      expect(await policy.resolve(path, "write")).toBe(onDisk(join(folder, path)));
    }
  });

  test("nor in a folder git takes for a repository's own whatever its name, nor one a write would make", async () => {
    const { folder, options } = layout();
    const make = (path: string) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
    };
    // A bare repository, and the bare-repository-plus-worktrees layout with a worktree's own.
    for (const repo of ["site.git", "proj/.bare"]) {
      for (const piece of ["HEAD", "objects/info/packs", "refs/heads/.keep", "hooks/.keep"]) {
        make(join(folder, repo, piece));
      }
    }
    make(join(folder, "proj", ".bare", "worktrees", "main", "HEAD"));
    make(join(folder, "proj", ".bare", "worktrees", "main", "commondir"));
    const policy = new FolderPolicy(options);
    const refused = async (path: string) =>
      expect(policy.resolve(path, "write")).rejects.toMatchObject({
        why: "denied",
        access: "write",
      });
    for (const path of [
      "site.git/config",
      "site.git/hooks/post-receive",
      "proj/.bare/config",
      "proj/.bare/hooks/pre-commit",
      "proj/.bare/worktrees/main/config.worktree",
    ]) {
      await refused(path);
    }
    // Planted a piece at a time, as the write tool alone could: the last piece is refused.
    for (const pieces of [
      ["HEAD", "objects/info/packs", "refs/heads/main"],
      ["objects/info/packs", "refs/heads/main", "HEAD"],
      ["HEAD", "refs/heads/main", "objects/info/packs"],
      ["HEAD", "commondir"],
      ["commondir", "HEAD"],
    ]) {
      const planted = join(folder, "src", pieces.join("+").replaceAll("/", "_"));
      for (const piece of pieces.slice(0, -1)) make(join(planted, piece));
      await refused(join(planted, pieces.at(-1) as string));
    }
    // Reading is fine, and a HEAD, an objects or a refs alone is only a name.
    expect(await policy.resolve("site.git/config", "read")).toBe(
      onDisk(join(folder, "site.git", "config")),
    );
    for (const path of ["notes/HEAD", "assets/objects/a.png", "docs/refs/api.md"]) {
      expect(await policy.resolve(path, "write")).toBe(onDisk(join(folder, path)));
    }
  });

  test.runIf(process.platform === "darwin")(
    "on macOS a .git folder is .git in any letter case",
    async () => {
      const { options } = layout();
      const policy = new FolderPolicy(options);
      await expect(policy.resolve("sub/.GIT/config", "write")).rejects.toMatchObject({
        why: "denied",
      });
    },
  );

  test.runIf(process.platform === "darwin")(
    "macOS's other name for home leads to the same places",
    async () => {
      const { home, options } = layout();
      const policy = new FolderPolicy(options);
      const elsewhere = `/System/Volumes/Data${onDisk(home)}`;
      for (const access of ["read", "write"] as const) {
        await expect(policy.resolve(join(elsewhere, ".ssh", "id"), access)).rejects.toMatchObject({
          why: "denied",
        });
      }
      expect(await policy.resolve(join(elsewhere, "projects", "app", "a.ts"), "write")).toBe(
        onDisk(join(home, "projects", "app", "a.ts")),
      );
      expect(grantRefusal(elsewhere, home)).toContain("home folder");
    },
  );

  test.runIf(process.platform === "darwin")(
    "macOS's ways to a file that realpath doesn't follow lead nowhere",
    async () => {
      const { home, options } = layout();
      const key = join(onDisk(home), ".ssh", "id_ed25519");
      mkdirSync(dirname(key), { recursive: true });
      writeFileSync(key, "KEY\n");
      const { dev, ino } = statSync(key);
      const policy = new FolderPolicy(options);
      for (const path of [`/.vol/${dev}/${ino}`, `/.nofollow${key}`, `/.resolve/1${key}`]) {
        expect(readFileSync(path, "utf8")).toBe("KEY\n");
        for (const access of ["read", "write"] as const) {
          await expect(policy.resolve(path, access)).rejects.toThrow();
        }
      }
    },
  );

  test("a process's environment on Linux is denied", async () => {
    const policy = new FolderPolicy(layout().options);
    for (const process of ["self", "1", "1/task/1"]) {
      await expect(policy.resolve(`/proc/${process}/environ`, "read")).rejects.toMatchObject({
        why: "denied",
      });
    }
  });

  test("the .env the app reads is denied where it is and where it leads, and nothing else beside it", async () => {
    const { home, options } = layout();
    const app = join(home, "Git", "laplace-eidolon");
    const secrets = join(home, "Git", "secrets");
    for (const dir of [app, secrets]) mkdirSync(dir, { recursive: true });
    const keys = join(secrets, "eidolon.env");
    writeFileSync(keys, "OPENROUTER_API_KEY=sk-or-secret\n");
    symlinkSync("../secrets/eidolon.env", join(app, ".env"));
    writeFileSync(join(home, "Git", ".env"), "TOKEN=another\n");
    const policy = new FolderPolicy({
      ...options,
      grants: [join(home, "Git")],
      dotenv: join(app, ".env"),
    });
    for (const path of [join(app, ".env"), keys]) {
      await expect(policy.resolve(path, "read")).rejects.toMatchObject({ why: "denied" });
    }
    for (const path of [join(app, "packages", "app.ts"), join(home, "Git", ".env")]) {
      expect(await policy.resolve(path, "write")).toBe(onDisk(path));
    }
  });

  test("where a credential place lies is looked up again after 100 ms", async () => {
    const { home, options } = layout();
    const file = join(home, "work", "notes.txt");
    mkdirSync(dirname(file));
    writeFileSync(file, "");
    const policy = new FolderPolicy(options);
    expect(await policy.resolve(file, "read")).toBe(onDisk(file));
    symlinkSync(dirname(file), join(home, ".aws"));
    const later = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 101);
    try {
      await expect(policy.resolve(file, "read")).rejects.toMatchObject({ why: "denied" });
    } finally {
      later.mockRestore();
    }
  });

  test("each of the owner's credential places is denied even when granted outright", async () => {
    const { home, options } = layout();
    for (const name of [
      ".ssh",
      ".gnupg",
      ".aws",
      ".fly",
      ".config/gh",
      ".cache/huggingface/token",
      ".docker/config.json",
      ".netrc",
      ".npmrc",
      ".git-credentials",
      "Library/Keychains",
    ]) {
      const place = join(home, name);
      const policy = new FolderPolicy({ ...options, grants: [place] });
      await expect(policy.resolve(place, "read")).rejects.toMatchObject({
        why: "denied",
        message: `No task may read ${onDisk(place)}`,
      });
    }
  });

  test("grantRefusal turns down /, home and any folder holding home", () => {
    const { base, home } = layout();
    symlinkSync(home, join(base, "home-link"));
    for (const path of [
      "/",
      home,
      `${home}/`,
      base,
      join(home, "projects", ".."),
      join(base, "home-link"),
      // Only where the file system folds case (APFS, by default): elsewhere it's another folder.
      ...[home.toUpperCase(), base.toUpperCase()].filter((path) => existsSync(path)),
    ]) {
      expect([path, grantRefusal(path, home)]).toEqual([
        path,
        `No task may be granted ${path}: it is or holds the home folder`,
      ]);
    }
    expect(grantRefusal(join(home, "Git"), home)).toBeNull();
  });

  test("a task whose folder is home, or a grant of it, may write none of it", async () => {
    const { base, home, options } = layout();
    symlinkSync(home, join(base, "home-link"));
    const allowed = join(home, "Desktop");
    for (const more of [
      { folder: home },
      { folder: "~" },
      { folder: "/" },
      { grants: ["~", join(base, "home-link"), allowed] },
    ]) {
      const policy = new FolderPolicy({ ...options, grants: [allowed], ...more });
      for (const path of ["~/notes.md", "~/.zshrc", "~/bin/node"]) {
        expect(await policy.resolve(path, "read")).toBe(onDisk(join(home, path.slice(2))));
        await expect(policy.resolve(path, "write")).rejects.toMatchObject({ why: "outside" });
      }
      expect(await policy.resolve("~/Desktop/a.md", "write")).toBe(onDisk(join(allowed, "a.md")));
      // Nothing to ask for: no grant could hold it.
      for (const path of ["/", home, base, join(base, "home-link")]) {
        await expect(policy.resolve(path, "write")).rejects.toMatchObject({ why: "denied" });
      }
    }
  });

  test("a place granted mid-run may be written from then on, a file by itself", async () => {
    const { outside, options } = layout();
    const policy = new FolderPolicy(options);
    const plan = join(outside, "plan.md");
    policy.grant(plan);
    expect(await policy.resolve(plan, "write")).toBe(onDisk(plan));
    await expect(policy.resolve(join(outside, "other.md"), "write")).rejects.toMatchObject({
      why: "outside",
    });
    policy.grant(outside);
    expect(await policy.resolve(join(outside, "other.md"), "write")).toBe(
      onDisk(join(outside, "other.md")),
    );
  });

  test("mayHoldKeys is whether a search, or a pattern some folders down, may read what the task may not", async () => {
    const { home, folder, outside, options } = layout();
    const other = join(home, "Git", "other");
    for (const dir of [
      join(home, ".ssh"),
      join(other, "src", "deep"),
      join(other, "app"),
      join(options.dataHome, "personas"),
    ]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(other, "app", ".env"), "");
    symlinkSync(join(home, ".ssh"), join(other, "src", "deep", "keys"));
    symlinkSync(join(other, "app"), join(folder, "link"));
    const policy = new FolderPolicy(options);
    const holds = [
      ["~"],
      ["/"],
      ["~/.ssh"],
      [options.dataHome],
      ["../.."],
      [other],
      [join(other, "app")],
      [other, 2],
      // The link itself, and one above what the pattern names.
      [join(other, "src"), 2],
      [folder, 2],
    ] as const;
    const none = [
      [folder],
      ["."],
      [outside],
      [join(options.dataHome, "personas")],
      // A search passes by the link.
      [join(other, "src")],
      [other, 1],
      [join(other, "src"), 1],
      [folder, 1],
      [join(other, "nothing")],
    ] as const;
    for (const [path, depth] of holds) {
      expect([path, depth, await policy.mayHoldKeys(path, depth)]).toEqual([path, depth, true]);
    }
    for (const [path, depth] of none) {
      expect([path, depth, await policy.mayHoldKeys(path, depth)]).toEqual([path, depth, false]);
    }
  });

  test("~ is the policy's home", async () => {
    const { home, folder, options } = layout();
    const policy = new FolderPolicy({ ...options, folder: "~/projects/app" });
    expect(policy.folder).toBe(folder);
    for (const path of ["~/projects/app/notes.md", "@~/projects/app/notes.md"]) {
      expect(await policy.resolve(path, "write")).toBe(onDisk(join(folder, "notes.md")));
    }
    await expect(policy.resolve("~/notes.md", "write")).rejects.toMatchObject({
      why: "outside",
      path: onDisk(join(home, "notes.md")),
    });
  });

  test("a read finds the name as macOS spelled it; a write takes the name as given", async () => {
    const { folder, options } = layout();
    const stored = "Screenshot 2026-11-16 at 10.00.00\u202fAM.png";
    const typed = "Screenshot 2026-11-16 at 10.00.00 AM.png";
    writeFileSync(join(folder, stored), "");
    const policy = new FolderPolicy(options);
    expect(await policy.resolve(typed, "read")).toBe(onDisk(join(folder, stored)));
    expect(await policy.resolve(typed, "write")).toBe(onDisk(join(folder, typed)));
  });

  test.runIf(process.platform === "darwin")(
    "on macOS a denied folder not made yet is denied in any letter case",
    async () => {
      const { home, options } = layout();
      mkdirSync(join(home, ".config"));
      const policy = new FolderPolicy({ ...options, grants: [join(home, ".config")] });
      await expect(
        policy.resolve(join(home, ".config", "GH", "hosts.yml"), "write"),
      ).rejects.toMatchObject({ why: "denied" });
    },
  );
});
