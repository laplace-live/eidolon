// Downloads the redistributable motion sources into <viewer home>/sources, each in its own folder,
// resuming partial downloads and checking checksums where the host publishes them.
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { spawnProcess } from "@eidolon/config";
import type { ViewerPaths } from "./home.ts";

export const SOURCES = ["open-vrma", "staystill", "chatvrm"] as const;
export type SourceName = (typeof SOURCES)[number];

const OPEN_VRMA_REPO = "https://huggingface.co/datasets/Sanami/open-vrma";
const STAYSTILL_RECORD = "https://zenodo.org/api/records/18741736";
const STAYSTILL_REPO_RAW = "https://raw.githubusercontent.com/Enekoassets/StayStill/master";
const CHATVRM_RAW = "https://raw.githubusercontent.com/pixiv/ChatVRM/main";
// Zenodo answers Node's default User-Agent with 403.
const HEADERS = { "user-agent": "eidolon-motion-viewer" };

async function run(argv: readonly [string, ...string[]]): Promise<void> {
  const child = spawnProcess(argv, { stdout: "inherit", stderr: "inherit" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${argv.join(" ")} exited with ${code}`);
}

async function md5(file: string): Promise<string> {
  const hash = createHash("md5");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function save(res: Response, file: string, append: boolean): Promise<void> {
  if (!res.body) throw new Error(`${res.url}: no body`);
  await pipeline(
    Readable.fromWeb(res.body as NodeReadableStream),
    createWriteStream(file, { flags: append ? "a" : "w" }),
  );
}

/** A small file whose size the host doesn't publish: fetched whole, then moved into place. */
async function downloadSmall(
  url: string,
  file: string,
  log: (line: string) => void,
): Promise<void> {
  if (existsSync(file)) return;
  log(`  downloading ${url}`);
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await save(res, `${file}.part`, false);
  renameSync(`${file}.part`, file);
}

/** Downloads `url` to `file` of `size` bytes and MD5 `md5sum`, resuming a partial file. */
async function download(
  url: string,
  file: string,
  log: (line: string) => void,
  expect: { readonly size: number; readonly md5: string },
): Promise<void> {
  const done = async () => {
    if (!existsSync(file) || statSync(file).size !== expect.size) return false;
    if ((await md5(file)) !== expect.md5) {
      throw new Error(`${file} has the full size but the wrong MD5; delete it and fetch again`);
    }
    return true;
  };
  for (let attempt = 1; attempt <= 6; attempt++) {
    if (await done()) return;
    const have = existsSync(file) ? statSync(file).size : 0;
    const headers: Record<string, string> =
      have > 0 ? { ...HEADERS, range: `bytes=${have}-` } : HEADERS;
    log(
      `  ${have > 0 ? "resuming" : "downloading"} ${url}${have > 0 ? ` at ${(have / 1e6).toFixed(0)} MB` : ""}`,
    );
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      // A server that ignores the range sends the whole file again.
      await save(res, file, res.status === 206);
    } catch (error) {
      log(`  attempt ${attempt} stopped: ${(error as Error).message}`);
    }
  }
  if (!(await done())) throw new Error(`could not download ${url}`);
}

async function fetchOpenVrma(dir: string, log: (line: string) => void): Promise<void> {
  const repo = join(dir, "repo");
  if (existsSync(join(repo, ".git"))) {
    log("open-vrma: updating the clone");
    await run(["git", "-C", repo, "pull", "--ff-only"]);
  } else {
    log("open-vrma: cloning (≈440 MB with Git LFS; needs git-lfs installed)");
    await run(["git", "lfs", "version"]);
    await run([
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "clone",
      "--depth",
      "1",
      OPEN_VRMA_REPO,
      repo,
    ]);
  }
  // A git-lfs installed but never set up (`git lfs install`) leaves pointer files in the checkout.
  await run(["git", "-C", repo, "lfs", "install", "--local", "--skip-repo"]);
  await run(["git", "-C", repo, "lfs", "pull"]);
}

async function fetchStayStill(dir: string, log: (line: string) => void): Promise<void> {
  const res = await fetch(STAYSTILL_RECORD, { headers: HEADERS });
  if (!res.ok) throw new Error(`${STAYSTILL_RECORD}: HTTP ${res.status}`);
  const record = (await res.json()) as {
    files: { key: string; size: number; checksum: string; links: { self: string } }[];
  };
  for (const f of record.files) {
    log(`StayStill: ${f.key} (${(f.size / 1e6).toFixed(0)} MB)`);
    await download(f.links.self, join(dir, f.key), log, {
      size: f.size,
      md5: f.checksum.replace(/^md5:/, ""),
    });
  }
  // The dataset authors' list of bad spans in the 2-minute idles, and their code's license.
  mkdirSync(join(dir, "repo"), { recursive: true });
  for (const name of ["scripts/removeParts.csv", "LICENSE.txt"]) {
    await downloadSmall(
      `${STAYSTILL_REPO_RAW}/${name}`,
      join(dir, "repo", name.split("/").pop()!),
      log,
    );
  }
  const data = join(dir, "data");
  if (!existsSync(join(data, "freemocap"))) {
    log("StayStill: unpacking (≈900 MB)");
    mkdirSync(data, { recursive: true });
    const zip = join(dir, "staystill.zip");
    try {
      await run(["unzip", "-q", "-o", zip, "-d", data]);
    } catch {
      // bsdtar (macOS, Windows) reads zip files too.
      await run(["tar", "-xf", zip, "-C", data]);
    }
  }
}

async function fetchChatVrm(dir: string, log: (line: string) => void): Promise<void> {
  log("ChatVRM: idle_loop.vrma and its MIT license");
  await downloadSmall(`${CHATVRM_RAW}/public/idle_loop.vrma`, join(dir, "idle_loop.vrma"), log);
  await downloadSmall(`${CHATVRM_RAW}/LICENSE`, join(dir, "LICENSE"), log);
}

export async function fetchSources(
  paths: ViewerPaths,
  which: readonly SourceName[] = SOURCES,
  log: (line: string) => void = () => {},
): Promise<void> {
  for (const name of which) {
    const dir = join(paths.sources, name);
    mkdirSync(dir, { recursive: true });
    if (name === "open-vrma") await fetchOpenVrma(dir, log);
    else if (name === "staystill") await fetchStayStill(dir, log);
    else await fetchChatVrm(dir, log);
  }
}
