// What a task's file tools may touch. They read anything on the computer but keys: the owner's and
// this app's own, and any other project's by their names. They write in the task's folder and the
// places granted it; a write anywhere else, this app's own files among it, is `outside`, which the
// task's permission level decides, and one to a key or inside a repository's git directory is
// refused at every level. Every decision is made on where a path lies on disk, so `..` and symlinks,
// dangling ones included, can't lead a write elsewhere.
import { realpathSync } from "node:fs";
import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { startsAtHome } from "@eidolon/config";
import { isNetworkPath, pathExists, resolveReadPath, resolveToCwd } from "./tools/path.ts";
import { type PathGuard, PathRefused } from "./types.ts";

export interface FolderPolicyOptions {
  /**
   * The task's own folder, which it may write, unless that is or holds home: commands' PATH leaves
   * out every folder a task may write (shellEnv), and home holds ~/.local/bin and its like.
   */
  readonly folder: string;
  /** The other places it may write, folders or files: absolute, or under ~. */
  readonly grants: readonly string[];
  readonly home: string;
  readonly dataHome: string;
  /** The .env the app reads (findDotenv's), with the owner's keys. */
  readonly dotenv?: string | null;
}

/** Under home, the owner's keys and credentials. */
const SECRETS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".password-store",
  ".appstoreconnect",
  ".fly",
  ".s3cfg",
  ".wrangler",
  join(".cache", "huggingface", "token"),
  join(".config", "configstore"),
  join(".config", "doctl"),
  join(".config", "gcloud"),
  join(".config", "gh"),
  join(".config", "github-copilot"),
  join(".config", "hub"),
  join(".config", "stripe"),
  join(".docker", "config.json"),
  join("Library", "Keychains"),
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
];

/** The local app's own token, in the data home: who has it can do in the app what its owner can. */
export const APP_TOKEN = "local-token";

/** In the data home, the app's keys, sign-ins and pairings, and the MCP servers' own keys. */
const APP_SECRETS = ["credentials.json", "chatgpt.json", "mcp.json", APP_TOKEN, "subspace"];

/**
 * Names that files with keys in them go by, wherever they are. One in a place the task may write is
 * its project's own, and read as the rest of the project is.
 */
const KEY_NAMES: readonly RegExp[] = [
  /^\.env(?:rc)?(?!\.(?:example|sample|template)$)(?:\..+)?$/i,
  /^\.?(?:credentials|secrets?)(?:\.(?:csv|db|ini|json|tfrc\.json|toml|ya?ml))?$/i,
  /\.(?:jks|kdbx|key|p12|p8|pem|pfx)$/i,
  /^id_(?:dsa|ecdsa|ed25519|rsa)/i,
  // Sign-ins of command line tools and other agents, and their MCP servers' keys.
  /^(?:\.claude|\.?mcp|auth|claude_desktop_config|client_secret.*|oauth_creds|token)\.json$/i,
  /^(?:\.my\.cnf|\.pgpass|\.vault-token|rclone\.conf)$/i,
  // What browsers keep.
  /^(?:cookies(?:\.(?:binarycookies|sqlite|txt))?|key\d\.db|login data.*|logins\.json)$/i,
];

/** The most entries a searched folder may hold for their names to be checked: a source tree's. */
const LOOKED_THROUGH = 5_000;

/**
 * macOS's other name for the startup disk's own folders, home among them, which realpath leaves as
 * it is: those that lie at / too.
 */
const FIRMLINKED =
  /^\/System\/Volumes\/Data(?=\/(?:Applications|Library|Users|Volumes|opt|private|usr\/local)(?:\/|$))/;

/** A process's environment on Linux, the keys it was started with among it. */
const ENVIRONMENT = /^\/proc\/.*\/environ$/;

/** macOS's ways to any file that realpath doesn't follow: by its number, or its path after a prefix. */
const PAST_REALPATH = /^\/\.(?:vol|nofollow|resolve)(?:\/|$)/;

/** Where `/proc/self/cwd` leads this process on Linux. A command's own leads to another folder. */
const OWN_CWD = new RegExp(`^/proc/${process.pid}/(?:task/\\d+/)?cwd$`);

// APFS and NTFS match names in any case, so a denied folder not made yet has every spelling.
export const fold =
  process.platform === "darwin" || process.platform === "win32"
    ? (path: string) => path.toLowerCase()
    : (path: string) => path;

function isInside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** `path` with a leading ~ meaning `home`; path.ts's ~ is the OS user's. */
function withHome(path: string, home: string): string {
  const bare = path.startsWith("@") ? path.slice(1) : path;
  return bare === "~" || startsAtHome(bare) ? join(home, bare.slice(1)) : path;
}

/**
 * `path`'s realpath, in the letter case on disk (the JavaScript realpathSync keeps the case it was
 * given); a folder not made yet holds nothing, home least of all.
 */
function real(path: string): string {
  try {
    return realpathSync.native(path).replace(FIRMLINKED, "");
  } catch {
    return path;
  }
}

/** Why `path`, an absolute folder, can't be granted: it is or holds `home` on disk. Else null. */
export function grantRefusal(path: string, home: string): string | null {
  return isInside(real(resolve(home)), real(path))
    ? `No task may be granted ${path}: it is or holds the home folder`
    : null;
}

/** The computer's temporary folders, which every task may write: scratch files are no one's. */
export function tempFolders(): string[] {
  return process.platform === "win32" ? [tmpdir()] : [tmpdir(), "/tmp"];
}

/**
 * Where `path` leads on disk: its realpath, else its parent's plus its name, with a dangling
 * symlink followed to where a write through it would land. Throws ENOENT where the kernel would.
 */
async function onDisk(path: string): Promise<string> {
  try {
    return (await realpath(path)).replace(FIRMLINKED, "");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const parent = dirname(path);
  if (parent === path) return path;
  const here = join(await onDisk(parent), basename(path));
  let target: string;
  try {
    target = await readlink(here);
  } catch {
    return here;
  }
  return onDisk(await linkTarget(dirname(here), target));
}

/**
 * A link's `target`, read from `folder`, the link's own: each `..` is taken on disk, as the kernel
 * takes it, so one after a missing folder or a file throws rather than collapsing as text would.
 */
async function linkTarget(folder: string, target: string): Promise<string> {
  let at = isAbsolute(target) ? parse(target).root : folder;
  for (const part of target.split(sep)) {
    if (part === "" || part === ".") continue;
    // realpath's own `..` is the kernel's, unlike path.resolve's.
    at = part === ".." ? await realpath(`${at}${sep}..`) : join(at, part);
  }
  return at;
}

/** Whether `path`, which onDisk could follow, leads through OWN_CWD, by its name or by a link. */
async function throughOwnCwd(path: string): Promise<boolean> {
  const left = path.split("/");
  for (let at = "/"; left.length > 0; ) {
    const next = join(at, left.shift() as string);
    if (OWN_CWD.test(next)) return true;
    const target = await readlink(next).catch(() => null);
    if (target === null) at = next;
    else if (isAbsolute(target)) at = "/";
    left.unshift(...(target?.split("/") ?? []));
  }
  return false;
}

/**
 * Whether `target`, once written, lies in a folder git takes for a git directory whatever its name
 * (is_git_directory in git's setup.c): a HEAD beside objects and refs, or beside a commondir saying
 * where they are. What the write would make there counts, so a task can't plant one.
 */
async function inGitDirectory(target: string): Promise<boolean> {
  for (let folder = dirname(target); ; folder = dirname(folder)) {
    const made = fold(relative(folder, target).split(sep)[0] as string);
    const has = async (name: string) =>
      made === fold(name) ||
      (await lstat(join(folder, name)).then(
        () => true,
        () => false,
      ));
    if (
      (await has("HEAD")) &&
      ((await has("commondir")) || ((await has("objects")) && (await has("refs"))))
    ) {
      return true;
    }
    if (dirname(folder) === folder) return false;
  }
}

const isKeyName = (name: string) => KEY_NAMES.some((pattern) => pattern.test(name));

export class FolderPolicy implements PathGuard {
  readonly folder: string;
  readonly home: string;
  readonly #realHome: string;
  readonly #dataHome: string;
  readonly #grants: string[];
  readonly #denied: readonly string[];
  #looked: { readonly at: number; readonly places: Promise<string[]> } | null = null;

  constructor(options: FolderPolicyOptions) {
    const home = resolve(options.home);
    this.home = home;
    this.#realHome = real(home);
    this.#dataHome = resolve(options.dataHome);
    this.folder = this.#absolute(options.folder);
    this.#grants = options.grants.map((path) => this.#absolute(path));
    this.#denied = [
      ...SECRETS.map((name) => join(home, name)),
      ...APP_SECRETS.map((name) => join(this.#dataHome, name)),
      ...(options.dotenv ? [resolve(options.dotenv)] : []),
    ];
  }

  /** Lets the task write `path`, and what is in it, from now on. */
  grant(path: string): void {
    this.#grants.push(this.#absolute(path));
  }

  /**
   * Whether the whole of `folder`, a path on disk, may be opened to the task along with a file in it:
   * home and this app's own folder never are.
   */
  async mayOpen(folder: string): Promise<boolean> {
    return !isInside(this.#realHome, folder) && !isInside(await onDisk(this.#dataHome), folder);
  }

  /**
   * Where `path`, against the folder and with ~ expanded, lies on disk, once `access` to it is
   * allowed; for a read of a name that isn't there, the spelling macOS may have given it.
   */
  async resolve(path: string, access: "read" | "write"): Promise<string> {
    const wanted = resolveToCwd(withHome(path, this.home), this.folder);
    // Even a look for the file sends its name there, and a web page can have told the task to look.
    const own = [this.folder, ...this.#grants];
    if (isNetworkPath(wanted) && !own.some((place) => isInside(wanted, place))) {
      throw new PathRefused(wanted, access, "denied");
    }
    const found = await this.#allow(wanted, access);
    if (access === "write" || (await pathExists(found))) return found;
    const spelled = await resolveReadPath(wanted, this.folder);
    return spelled === wanted ? found : this.#allow(spelled, access);
  }

  /**
   * Whether a search of all that is in `path` may read what the task may not; with `depth`, whether a
   * pattern that names things that many folders down in it may.
   */
  async mayHoldKeys(path: string, depth?: number): Promise<boolean> {
    const place = await onDisk(resolveToCwd(withHome(path, this.home), this.folder));
    if ((await this.#deniedPlaces()).some((secret) => isInside(secret, fold(place)))) return true;
    // Its own places are as big as they are, and a key's name is no matter there.
    if (depth === undefined && (await this.#mayWrite(place))) return false;
    // A file was checked by its own name, and what isn't there, as a search's words are, has none.
    const isFolder = (await stat(place).catch(() => null))?.isDirectory() === true;
    let folders = isFolder ? [place] : [];
    let left = LOOKED_THROUGH;
    for (let down = 1; folders.length > 0 && down <= (depth ?? down); down++) {
      const inside: string[] = [];
      for (const folder of folders) {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          if (left-- === 0) return true;
          const at = join(folder, entry.name);
          if (entry.isDirectory()) inside.push(at);
          if (entry.isSymbolicLink()) {
            // A search passes by the links it finds; a pattern goes on through them.
            if (depth === undefined) continue;
            if (down < depth) return true;
          } else if (!isKeyName(entry.name) && !ENVIRONMENT.test(at)) continue;
          if (!(await this.#allow(at, "read").catch(() => null))) return true;
        }
      }
      folders = inside;
    }
    return false;
  }

  #absolute(path: string): string {
    return resolve(withHome(path, this.home));
  }

  /** Shared for 100 ms: a grep asks about each file, and 3,000 of them made 257,000 fs calls. */
  #deniedPlaces(): Promise<string[]> {
    const now = performance.now();
    if (this.#looked === null || now - this.#looked.at > 100) {
      const places = Promise.all(this.#denied.map(onDisk)).then((all) => all.map(fold));
      this.#looked = { at: now, places };
    }
    return this.#looked.places;
  }

  async #allow(path: string, access: "read" | "write"): Promise<string> {
    const [target, denied] = await Promise.all([onDisk(path), this.#deniedPlaces()]);
    if (
      denied.some((place) => isInside(fold(target), place)) ||
      ENVIRONMENT.test(target) ||
      PAST_REALPATH.test(target) ||
      (process.platform === "linux" && target !== path && (await throughOwnCwd(path)))
    ) {
      throw new PathRefused(target, access, "denied");
    }
    if (access === "read") {
      // A link's own name counts too: a `.env` may lead to a file that goes by any other.
      const names = [target, path].flatMap((at) => relative(this.#realHome, at).split(sep));
      if (!names.some(isKeyName) || (await this.#mayWrite(target))) return target;
      throw new PathRefused(target, access, "outside");
    }
    // git runs what a repository's own config and hooks say (core.fsmonitor on `git status`), and
    // shows no change to them. And no grant may hold home, so there is nothing to ask for there.
    if (
      target.split(sep).some((part) => fold(part) === ".git") ||
      isInside(this.#realHome, target) ||
      (await inGitDirectory(target))
    ) {
      throw new PathRefused(target, access, "denied");
    }
    if (await this.#mayWrite(target)) return target;
    throw new PathRefused(target, access, "outside");
  }

  /**
   * Whether `target`, a path on disk, is in a place the task may write. What is in this app's own
   * folder says what the app runs and what a task may do, so there only a place in that folder
   * counts, and never the task's folder when that is all of it.
   */
  async #mayWrite(target: string): Promise<boolean> {
    const app = await onDisk(this.#dataHome);
    const [folder, ...grants] = await Promise.all(
      [this.folder, ...this.#grants].map((path) => this.#place(path)),
    );
    return [folder === app ? null : folder, ...grants].some(
      (place) =>
        place != null &&
        isInside(target, place) &&
        (!isInside(target, app) || isInside(place, app)),
    );
  }

  /**
   * Where a place it may write lies on disk; null when it leads nowhere, or home: a link past a
   * missing folder can, once the task makes that folder.
   */
  #place(path: string): Promise<string | null> {
    return onDisk(path).then(
      (place) => (isInside(this.#realHome, place) ? null : place),
      () => null,
    );
  }
}
