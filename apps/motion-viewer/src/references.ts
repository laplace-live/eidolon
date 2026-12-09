// Reference folders: someone else's motions (Unity humanoid .anim or .vrma) to compare ours
// against. They're read where they lie, converted in memory, never written anywhere or bundled.
import { type Dirent, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import {
  isHumanoid,
  parseUnityAnim,
  readVrma,
  unityAnimToVrma,
} from "@laplace.live/eidolon-sdk/avatar";
import type { ReferenceFolder } from "./home.ts";
import type { Clip } from "./library.ts";
import { type ClipMetrics, measure } from "./metrics.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "Library", "Temp", "Logs", "obj"]);

/** Every .anim and .vrma under `dir`, skipping hidden folders and Unity's generated ones. */
export function clipFiles(dir: string, out: string[] = []): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) clipFiles(path, out);
    else if (/\.(anim|vrma)$/i.test(entry.name)) out.push(path);
  }
  return out;
}

/** A slot guess from a reference clip's folders and name: her category where one fits. */
export function referenceSlot(path: string): string {
  const p = path.toLowerCase();
  if (/drag/.test(p)) return "drag";
  if (/sleep/.test(p)) return "doze";
  if (/hid(e|ing)|peek/.test(p)) return "peek";
  if (/sit|suwari|seiza|\blay|lying|lie_/.test(p)) return "sit";
  if (/danc/.test(p)) return "dance";
  if (/walk|locomotion|\brun/.test(p)) return "walk";
  if (/intro|wave|greet|hello|bow/.test(p)) return "appear";
  if (/hover/.test(p)) return "pat-head";
  if (/laugh|happy/.test(p)) return "happy";
  if (/shy/.test(p)) return "shy";
  if (/cry/.test(p)) return "sad";
  if (/angry/.test(p)) return "angry";
  if (/surpris/.test(p)) return "surprised";
  if (/react|point/.test(p)) return "react";
  if (/talk|speak/.test(p)) return "talk";
  if (/idle|screen|pose|update/.test(p)) return "idle";
  return "other";
}

export class References {
  readonly #folders: readonly ReferenceFolder[];
  readonly #files = new Map<string, string>();
  readonly #converted = new Map<string, Uint8Array>();
  #clips: Clip[] = [];

  constructor(folders: readonly ReferenceFolder[]) {
    this.#folders = folders;
  }

  /** Lists every humanoid clip under the folders, converting each once to measure it. */
  scan(log: (line: string) => void = () => {}): Clip[] {
    const clips: Clip[] = [];
    this.#files.clear();
    this.#converted.clear();
    for (const folder of this.#folders) {
      let count = 0;
      for (const file of clipFiles(folder.path).sort()) {
        const rel = relative(folder.path, file).split(sep).join("/");
        const id = `ref:${folder.id}:${rel}`;
        let bytes: Uint8Array;
        let name: string;
        let loopable = false;
        let metrics: ClipMetrics;
        try {
          if (extname(file).toLowerCase() === ".vrma") {
            bytes = readFileSync(file);
            name = rel
              .split("/")
              .pop()!
              .replace(/\.vrma$/i, "");
          } else {
            const text = readFileSync(file, "utf8");
            const anim = parseUnityAnim(text);
            if (!isHumanoid(anim)) continue;
            const converted = unityAnimToVrma(text);
            bytes = converted.vrma;
            name = converted.name || rel;
            loopable = converted.loop;
          }
          metrics = measure(readVrma(bytes));
        } catch {
          continue;
        }
        this.#files.set(id, file);
        clips.push({
          id,
          source: `ref:${folder.id}`,
          path: file,
          name,
          // The clip's own folder and name read best; the full path stays in tags.folder.
          description: rel
            .replace(/\.(anim|vrma)$/i, "")
            .split("/")
            .slice(-2)
            .join("/"),
          slot: referenceSlot(rel),
          shortlist: true,
          license: "reference only",
          credit: folder.note ?? `From ${folder.name}; not ours to ship.`,
          authors: [folder.name],
          sourceUrl: "",
          tags: {
            folder: rel.split("/").slice(0, -1).join("/"),
            modified: statSync(file).mtime.toISOString(),
          },
          loopable,
          flags: [
            "reference only: compare against it, never bundle it",
            ...(file.endsWith(".anim")
              ? ["converted from Unity muscles: close to what Unity plays, not exact"]
              : []),
          ],
          metrics,
          reference: folder.name,
        });
        count++;
      }
      log(`reference ${folder.name}: ${count} humanoid clips in ${folder.path}`);
    }
    this.#clips = clips;
    return clips;
  }

  get clips(): readonly Clip[] {
    return this.#clips;
  }

  /** The clip as VRMA bytes, converted on first use and kept in memory only. */
  vrma(id: string): Uint8Array | null {
    const cached = this.#converted.get(id);
    if (cached) {
      // To the back of the eviction order below.
      this.#converted.delete(id);
      this.#converted.set(id, cached);
      return cached;
    }
    const file = this.#files.get(id);
    if (!file) return null;
    const bytes = file.toLowerCase().endsWith(".vrma")
      ? new Uint8Array(readFileSync(file))
      : unityAnimToVrma(readFileSync(file, "utf8")).vrma;
    // A few hundred clips of ~0.5 MB each would add up; keep the recent ones.
    if (this.#converted.size >= 64) this.#converted.delete(this.#converted.keys().next().value!);
    this.#converted.set(id, bytes);
    return bytes;
  }
}
