// Turns the owner's Keep and Love picks into the draft of what would ship: picks-manifest.json (a
// row per clip with its file, trim, license and credit), CREDITS.md (the notices those licenses ask
// for), and in export/ a copy of each pick of one of her categories, named <category>__<id>.vrma so
// Studio's import drops it straight into that pool. Reference clips never make the list. Nothing is
// copied into the repository.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isMotionCategory } from "@laplace.live/eidolon-sdk/avatar";
import type { ViewerPaths } from "./home.ts";
import type { Library } from "./library.ts";

export interface ClipPick {
  readonly rating?: number;
  readonly slot?: string;
  readonly note?: string;
  readonly in?: number;
  readonly out?: number;
  readonly at?: string;
}

export interface Picks {
  readonly version: 1;
  readonly picks: Record<string, ClipPick>;
  readonly updatedAt?: string;
  readonly model?: string;
}

const NOTICES: Readonly<Record<string, readonly string[]>> = {
  cmu: [
    "## CMU Graphics Lab Motion Capture Database",
    "",
    "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.",
    "",
    "BVH conversion by Bruce Hahne (cgspeed); VRMA conversion by open-vrma (CC0). CMU's terms allow copying, changing and redistributing the data and including it in products, but not reselling the data itself, even converted.",
  ],
  staystill: [
    "## StayStill dataset",
    "",
    "Motion from StayStill: A Large-Scale 3D Idle Animation Dataset (Atxa Landa, Rodriguez, Lazkano, Kucherenko, 2026), https://zenodo.org/records/18741736, converted to VRMA and smoothed.",
    "",
    "MIT License. Copyright (c) 2026 Eneko Atxa Landa. Ship the full MIT text from sources/staystill/LICENSE.txt.",
  ],
  chatvrm: [
    "## pixiv ChatVRM",
    "",
    "idle_loop.vrma from https://github.com/pixiv/ChatVRM. MIT License. Copyright (c) 2023 pixiv Inc. Ship the full MIT text from sources/chatvrm/LICENSE.",
  ],
  quaternius: [
    "## Quaternius Universal Animation Library",
    "",
    "CC0 1.0. Animations by Quaternius (https://quaternius.com/).",
  ],
  kaykit: [
    "## KayKit Character Animations",
    "",
    "CC0 1.0. Animations by Kay Lousberg (https://www.kaylousberg.com/).",
  ],
  ardy: [
    "## Generated with NVIDIA ARDY",
    "",
    "Generated motion; under the NVIDIA Open Model Agreement NVIDIA claims no ownership of outputs. Keep each clip's prompt and seed.",
  ],
  own: ["## LAPLACE Live! recordings", "", "Recorded by LAPLACE Live!."],
};

export function readPicks(paths: ViewerPaths): Picks {
  if (!existsSync(paths.picks)) return { version: 1, picks: {} };
  const raw = JSON.parse(readFileSync(paths.picks, "utf8")) as Partial<Picks>;
  return { version: 1, picks: raw.picks ?? {}, ...(raw.model ? { model: raw.model } : {}) };
}

export function exportPicks(
  paths: ViewerPaths,
  library: Library,
  minRating = 3,
): {
  manifest: string;
  credits: string;
  count: number;
  bySlot: Record<string, number>;
  copies: string;
  copied: number;
  untrimmed: number;
} {
  const byId = new Map(library.clips.map((c) => [c.id, c]));
  const rows = [];
  for (const [id, pick] of Object.entries(readPicks(paths).picks)) {
    if ((pick.rating ?? 0) < minRating) continue;
    const c = byId.get(id);
    if (!c || c.reference) continue;
    rows.push({
      id,
      slot: pick.slot ?? c.slot,
      rating: pick.rating,
      description: c.description,
      file: c.path,
      trim:
        pick.in != null || pick.out != null ? [pick.in ?? 0, pick.out ?? c.metrics.duration] : null,
      note: pick.note ?? "",
      source: c.source,
      license: c.license,
      credit: c.credit,
      sourceUrl: c.sourceUrl,
      flags: c.flags,
    });
  }
  rows.sort(
    (a, b) =>
      a.slot.localeCompare(b.slot) || (b.rating ?? 0) - (a.rating ?? 0) || a.id.localeCompare(b.id),
  );
  const manifest = join(paths.home, "picks-manifest.json");
  writeFileSync(
    manifest,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), clips: rows }, null, 1)}\n`,
  );

  const lines = ["# Motion credits (draft)", "", `${rows.length} clips picked.`, ""];
  for (const source of [...new Set(rows.map((r) => r.source))]) {
    const ids = rows.filter((r) => r.source === source).map((r) => r.id);
    lines.push(
      ...(NOTICES[source] ?? [`## ${source}`]),
      "",
      `${ids.length} clip${ids.length === 1 ? "" : "s"}: ${ids.join(", ")}`,
      "",
    );
  }
  const check = rows.filter((r) => r.flags.some((f) => /choreography|record the prompt/.test(f)));
  if (check.length) {
    lines.push("## Check before shipping", "");
    for (const r of check) lines.push(`- ${r.id}: ${r.flags.join("; ")}`);
    lines.push("");
  }
  const credits = join(paths.home, "CREDITS.md");
  writeFileSync(credits, lines.join("\n"));
  const bySlot: Record<string, number> = {};
  for (const r of rows) bySlot[r.slot] = (bySlot[r.slot] ?? 0) + 1;

  // The last export's copies go first, so a pick taken back leaves none behind.
  const copies = join(paths.home, "export");
  mkdirSync(copies, { recursive: true });
  for (const name of readdirSync(copies)) {
    if (name.endsWith(".vrma")) unlinkSync(join(copies, name));
  }
  const exported = rows.filter((r) => isMotionCategory(r.slot));
  for (const r of exported) {
    copyFileSync(join(paths.home, r.file), join(copies, `${r.slot}__${r.id}.vrma`));
  }
  return {
    manifest,
    credits,
    count: rows.length,
    bySlot,
    copies,
    copied: exported.length,
    untrimmed: exported.filter((r) => r.trim !== null).length,
  };
}
