// Where the Motion Viewer keeps its downloads, converted clips, config and picks: outside the
// repository, in <data home>/motion-viewer, so every checkout and worktree shares one copy.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { dataHome, expandUser } from "@eidolon/config";

export interface ViewerPaths {
  readonly home: string;
  /** Downloads, each source in its own folder, plus the drop-in folders ardy/ and own/. */
  readonly sources: string;
  /** What `build` writes: converted clips, library.json and the metrics cache. */
  readonly library: string;
  readonly libraryJson: string;
  readonly config: string;
  readonly picks: string;
}

export function viewerPaths(home?: string): ViewerPaths {
  const root = home ? resolve(expandUser(home)) : join(dataHome(), "motion-viewer");
  return {
    home: root,
    sources: join(root, "sources"),
    library: join(root, "library"),
    libraryJson: join(root, "library", "library.json"),
    config: join(root, "config.json"),
    picks: join(root, "picks.json"),
  };
}

/** A folder of someone else's motions to compare against: listed and played, never bundled. */
export interface ReferenceFolder {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  /** Shown with every clip, e.g. who owns them. */
  readonly note?: string;
}

export interface ViewerConfig {
  readonly references: readonly ReferenceFolder[];
}

export function readConfig(paths: ViewerPaths): ViewerConfig {
  if (!existsSync(paths.config)) return { references: [] };
  const raw = JSON.parse(readFileSync(paths.config, "utf8")) as Partial<ViewerConfig>;
  const references = (raw.references ?? []).filter(
    (r): r is ReferenceFolder =>
      typeof r?.id === "string" && typeof r.name === "string" && typeof r.path === "string",
  );
  return { references: references.map((r) => ({ ...r, path: resolve(expandUser(r.path)) })) };
}

export interface ModelEntry {
  readonly persona: string;
  readonly name: string;
  readonly path: string;
}

/** Every imported .vrm in the data home, newest first. */
export function findModels(home = dataHome()): ModelEntry[] {
  const found: (ModelEntry & { mtime: number })[] = [];
  const personas = join(home, "personas");
  if (!existsSync(personas)) return [];
  for (const persona of readdirSync(personas)) {
    const models = join(personas, persona, "models");
    if (!existsSync(models)) continue;
    for (const model of readdirSync(models)) {
      const file = join(models, model, "model.vrm");
      if (!existsSync(file)) continue;
      let name = model;
      try {
        const meta = JSON.parse(readFileSync(join(models, model, "model.json"), "utf8")) as {
          name?: unknown;
        };
        if (typeof meta.name === "string") name = meta.name;
      } catch {}
      found.push({ persona, name, path: file, mtime: statSync(file).mtimeMs });
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).map(({ mtime: _, ...entry }) => entry);
}
