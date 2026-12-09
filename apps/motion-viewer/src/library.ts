// The candidate library: every clip from the redistributable sources, with its license, credit, a
// slot guess, quality numbers, and a "shortlist" flag marking the subset worth auditioning first.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { readVrma } from "@laplace.live/eidolon-sdk/avatar";
import type { ViewerPaths } from "./home.ts";
import { type ClipMetrics, MEASURE_VERSION, measure } from "./metrics.ts";
import type { Slot } from "./slots.ts";
import { STAYSTILL_LICENSE, type StayStillMeta } from "./staystill.ts";

export interface Clip {
  readonly id: string;
  readonly source: string;
  /** The .vrma, relative to the viewer home (library clips) or absolute (references). */
  readonly path: string;
  readonly name: string;
  readonly description: string;
  readonly slot: string;
  shortlist: boolean;
  readonly license: string;
  readonly credit: string;
  readonly authors: readonly string[];
  readonly sourceUrl: string;
  readonly tags: Readonly<Record<string, unknown>>;
  readonly loopable: boolean;
  readonly flags: string[];
  readonly metrics: ClipMetrics;
  /** Set on reference clips: playable here, never bundled. */
  readonly reference?: string;
}

export interface Library {
  readonly generatedAt: string;
  readonly clips: Clip[];
}

// Slot guesses from CMU descriptions; the first match wins. "choreo" is a set routine whose
// choreographer may hold rights the mocap license doesn't cover.
const RULES: readonly [Slot, RegExp][] = [
  [
    "exclude",
    /calibrat|range ?of ?motion|t-?pose|^unknown$|^unspecified$|^clean(ed)?$|bad amc|lost marker|no movie|movie and trial|digital ?8|sequesnce|badstart|^start$|^forward$|^\d+(\.\d+)? ?(lbs?)?$|\.amc$/,
  ],
  ["choreo", /macarena|chicken dance|ymca|teapot|cock robin|ring around|nursery rhyme/],
  [
    "skip",
    /jumping jacks|jump ?twist|jumping twists|jump up to grab|tiptoe, reach|balance on one leg|vignettes|smoking|beer|chug|martin|deoderant|bow and arrow|stretch and spin|stretches and jumps|flashlight|duck to avoid/,
  ],
  [
    "animal",
    /\(human subject\)|^(cat|dog|bear|bird|chicken|cow|elephant|fish|gorilla|horse|monkey|mouse|panther|penguin|snake|tiger|t-rex|dinosaur|chip ?monk|prairie dog|squirrel|devil|genie|ghost|insect|dragon|hummingbird|pterosaur|roadrunner|tyrannosaurus)\b/,
  ],
  [
    "appear",
    /\bbow\b|curtsey|\bwav(e|ing)\b|salute|hand ?shake|shak(e|ing) hands|high[- ]five|hello|greet/,
  ],
  ["talk", /\bstory\b|conversation|explain|teaching|giving directions|arguing|talk|quarrel/],
  ["walk", /walk|march|sneak|tiptoe|on toes|pacing/],
  [
    "react",
    /laugh|shrug|\bjoy\b|elated|happy|\bsad\b|upset|depressed|mope|crying|scared|\bshy\b|surprised|^cool$|flexing|superhero|thinker|peek ?a ?boo|peekaboo|peeping|clap|cheer|angry|frustrat|childish|clumsy|excited|^rushed$|lavish|^cold$|freezing|^sexy$/,
  ],
  [
    "fidget",
    /playing (piano|violin|drums)|drumming|look(ing)? around|stretch|yawn|scratch|comb(ing)? hair|fix hair|swat|headphones|sipping|coffee mug|drink|channel surfing|\btv\b|typing|palm pilot|answering|dialing|phone|eating|brushing teeth|putting on/,
  ],
  [
    "idle",
    /\bidle\b|standing|stand still|static pose|shifting weight|\bwait(ing)?\b|wait for bus|relaxed/,
  ],
  ["sit", /\bsit|sitting|chin in hand/],
  ["doze", /\blay down\b|\blaying\b|\blying\b|roll over/],
  ["dance", /danc|salsa|charleston|lindy|lambada|moonwalk|twist|tai chi|sun salutation/],
];
const STYLED_WALK =
  /happy|shy|\bsad\b|cool|childish|clumsy|elated|excited|graceful|lady|confident|bouncy|sneak|tiptoe|on toes|stiff|mope|depressed|scared|angry|old man|elderly|march|proud|attitude|stern|lavish|silent|careful walk|slow walk|happygoluck|ghetto|macho|toocool/;
const AVOID_WALK =
  /sexy|drunk|zombie|hurt|limp|wounded|mummy|frankenstein|spastic|drag|crawl|uneven|stairs|backward|sideway|figure|turn|veer|zigzag|obstacle|carry|pick up|2 subjects/;

export function cmuSlot(description: string): Slot {
  const d = description.toLowerCase().trim();
  for (const [slot, re] of RULES) if (re.test(d)) return slot;
  return "other";
}

const QUATERNIUS: Readonly<Record<string, Slot>> = {
  Idle_Loop: "idle",
  Idle_FoldArms_Loop: "idle",
  Idle_Rail_Loop: "idle",
  Idle_Rail_Call: "appear",
  Idle_Talking_Loop: "talk",
  Idle_TalkingPhone_Loop: "fidget",
  Idle_No_Loop: "shake",
  Yes: "nod",
  Consume: "fidget",
  Interact: "fidget",
  Sitting_Idle_Loop: "sit",
  Sitting_Talking_Loop: "talk",
  Sitting_Enter: "sit",
  Sitting_Exit: "sit",
  Crouch_Idle_Loop: "sit",
  LayToIdle: "doze",
  Dance_Loop: "dance",
  Walk_Loop: "walk",
  Walk_Formal_Loop: "walk",
};
const KAYKIT: Readonly<Record<string, Slot>> = {
  waving: "appear",
  cheering: "react",
  idle_a: "idle",
  idle_b: "idle",
  sit_chair_idle: "sit",
  sit_floor_idle: "sit",
  sit_chair_down: "sit",
  sit_chair_standup: "sit",
  sit_floor_down: "sit",
  sit_floor_standup: "sit",
  lie_idle: "doze",
  lie_down: "doze",
  lie_standup: "doze",
  flexing: "react",
  walking_a: "walk",
  walking_b: "walk",
  walking_c: "walk",
};
const STAYSTILL_SLOT: Readonly<Record<string, Slot>> = {
  idle: "idle",
  wei_lr: "idle",
  wei_rl: "idle",
  phone: "fidget",
};

// Drop-in folders: ARDY generations and the owner's own recordings, named <slot>__<name>.vrma, with
// an optional <name>.motion.json sidecar for description, credit and flags.
const DROP_INS: Readonly<
  Record<string, Pick<Clip, "license" | "credit" | "authors" | "sourceUrl" | "flags">>
> = {
  ardy: {
    license: "LicenseRef-NVIDIA-OMA-Output",
    credit:
      "Generated with NVIDIA ARDY; NVIDIA claims no ownership of outputs (NVIDIA Open Model Agreement).",
    authors: ["Generated with NVIDIA ARDY"],
    sourceUrl: "https://github.com/nv-tlabs/ardy",
    flags: ["generated: record the prompt and seed before shipping"],
  },
  own: {
    license: "LicenseRef-Owner",
    credit: "Recorded by LAPLACE Live!",
    authors: ["LAPLACE Live!"],
    sourceUrl: "",
    flags: [],
  },
};

interface MetricsCacheEntry {
  readonly size: number;
  readonly mtimeMs: number;
  /** MEASURE_VERSION when measured; none before it existed. */
  readonly version?: number;
  readonly metrics: ClipMetrics;
}

interface OpenVrmaRow {
  readonly id: string;
  readonly file: string;
  readonly name: string;
  readonly description?: string;
  readonly kind?: string;
  readonly energy?: number;
  readonly locomotion?: string;
  readonly keywords?: readonly string[];
  readonly loopable?: boolean;
  readonly airborne?: boolean;
  readonly floorWork?: boolean;
}

interface OpenVrmaMeta {
  readonly license: {
    readonly spdx: string;
    readonly attribution?: string;
    readonly url?: string;
    readonly authors?: readonly { readonly name: string }[];
    readonly source?: { readonly url?: string };
  };
}

export function buildLibrary(paths: ViewerPaths, log: (line: string) => void = () => {}): Library {
  const cachePath = join(paths.library, "metrics-cache.json");
  const cache: Record<string, MetricsCacheEntry> = existsSync(cachePath)
    ? (JSON.parse(readFileSync(cachePath, "utf8")) as Record<string, MetricsCacheEntry>)
    : {};
  const metricsFor = (file: string): ClipMetrics => {
    const st = statSync(file);
    const key = relative(paths.home, file);
    const hit = cache[key];
    if (
      hit &&
      hit.size === st.size &&
      hit.mtimeMs === st.mtimeMs &&
      hit.version === MEASURE_VERSION
    ) {
      return hit.metrics;
    }
    const metrics = measure(readVrma(readFileSync(file)));
    cache[key] = { size: st.size, mtimeMs: st.mtimeMs, version: MEASURE_VERSION, metrics };
    return metrics;
  };
  const clips: Clip[] = [];

  // open-vrma: CMU (CMU's terms), Quaternius and KayKit (CC0); its conversion and tags are CC0.
  const openVrma = join(paths.sources, "open-vrma", "repo");
  const catalog = join(openVrma, "catalog.jsonl");
  if (existsSync(catalog)) {
    for (const line of readFileSync(catalog, "utf8").trim().split("\n")) {
      const row = JSON.parse(line) as OpenVrmaRow;
      const file = join(openVrma, row.file);
      // The catalog is downloaded, and the server and export read the file a row names.
      if (!file.startsWith(`${openVrma}${sep}`)) {
        throw new Error(`open-vrma: ${row.file} is outside the clone`);
      }
      const meta = JSON.parse(
        readFileSync(file.replace(/\.vrma$/, ".motion.json"), "utf8"),
      ) as OpenVrmaMeta;
      const source = row.file.split("/")[0] ?? "open-vrma";
      const description = (row.description ?? "").trim();
      const lower = description.toLowerCase();
      const metrics = metricsFor(file);
      const flags: string[] = [];
      let slot: Slot;
      let shortlist: boolean;
      if (source === "cmu") {
        slot = cmuSlot(description);
        if (/^dance - /.test(lower) && /^05_/.test(row.name)) slot = "dance-noisy";
        const twoPeople = /2 subjects|subjects - subject/.test(lower);
        if (slot === "choreo") flags.push("set choreography: check rights before shipping");
        if (twoPeople) flags.push("acted with a partner");
        shortlist =
          (
            ["appear", "talk", "react", "fidget", "idle", "sit", "doze", "dance", "walk"] as Slot[]
          ).includes(slot) &&
          (!twoPeople || slot === "talk") &&
          metrics.duration >= 1 &&
          metrics.duration <= 60 &&
          !row.airborne &&
          (slot === "dance" || slot === "walk" || (metrics.maxTravel ?? 0) <= 1) &&
          (slot === "sit" || slot === "doze" || !row.floorWork) &&
          (slot !== "walk" || (STYLED_WALK.test(lower) && !AVOID_WALK.test(lower)));
      } else if (source === "quaternius") {
        slot = QUATERNIUS[row.name] ?? "other";
        shortlist = slot !== "other";
      } else {
        const key = row.name.toLowerCase();
        slot = KAYKIT[key] ?? "other";
        shortlist =
          slot !== "other" && row.file.startsWith("kaykit/medium") === !key.startsWith("flexing");
        flags.push("hand-keyed for a 2-head chibi rig: arms sit wide on a human body");
      }
      if ((metrics.maxTravel ?? 0) > 0.5) flags.push("travels: shown in place by default");
      clips.push({
        id: row.id,
        source,
        path: relative(paths.home, file),
        name: row.name,
        description: description || row.name,
        slot,
        shortlist,
        license: meta.license.spdx,
        credit: meta.license.attribution ?? "",
        authors: (meta.license.authors ?? []).map((a) => a.name),
        sourceUrl: meta.license.source?.url ?? meta.license.url ?? "",
        tags: {
          kind: row.kind,
          energy: row.energy,
          locomotion: row.locomotion,
          keywords: row.keywords,
        },
        loopable: Boolean(row.loopable),
        flags,
        metrics,
      });
    }
    log(`open-vrma: ${clips.length} clips`);
  }
  // CMU repeats some takes under two subject numbers (91 = 105, 93 = 103): keep the first. Then
  // shortlist at most 3 takes per description and slot, the steadiest first.
  const seen = new Map<string, string>();
  const groups = new Map<string, Clip[]>();
  for (const c of clips.filter((c) => c.source === "cmu")) {
    const sig = `${c.description.toLowerCase()}|${c.metrics.duration}|${c.metrics.jitter}`;
    const first = seen.get(sig);
    if (first) {
      c.shortlist = false;
      c.flags.push(`same take as ${first}`);
      continue;
    }
    seen.set(sig, c.id);
    if (!c.shortlist) continue;
    const key = `${c.slot}|${c.description
      .toLowerCase()
      .replace(/[\d_]+/g, "")
      .replace(/\(.*\)/, "")
      .trim()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.metrics.jitter - b.metrics.jitter);
    for (const c of list.slice(3)) c.shortlist = false;
  }

  // StayStill (MIT), converted by `build` into library/staystill.
  const staystill: Clip[] = [];
  for (const subset of ["actions", "idle", "phone"]) {
    const dir = join(paths.library, "staystill", subset);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".motion.json"))) {
      const meta = JSON.parse(readFileSync(join(dir, file), "utf8")) as StayStillMeta;
      const vrma = join(dir, file.replace(/\.motion\.json$/, ".vrma"));
      const clip: Clip = {
        id: meta.id,
        source: "staystill",
        path: relative(paths.home, vrma),
        name: meta.name,
        description: `${meta.description} (subject ${meta.subject}${meta.take ? `, take ${meta.take}` : ""})`,
        slot: STAYSTILL_SLOT[meta.action] ?? "fidget",
        shortlist: false,
        license: STAYSTILL_LICENSE.spdx,
        credit: STAYSTILL_LICENSE.attribution,
        authors: STAYSTILL_LICENSE.authors,
        sourceUrl: STAYSTILL_LICENSE.url,
        tags: { action: meta.action, subject: meta.subject, subset: meta.subset },
        loopable: false,
        flags: ["markerless capture, lightly smoothed; wrists kept straight"],
        metrics: metricsFor(vrma),
      };
      staystill.push(clip);
      clips.push(clip);
    }
  }
  // The steadiest takes: 4 per idle action, 16 idle stretches of 12 s or more, 4 phone stretches.
  const byGroup = new Map<string, Clip[]>();
  for (const c of staystill) {
    const key = c.tags.subset === "actions" ? String(c.tags.action) : String(c.tags.subset);
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key)!.push(c);
  }
  for (const [key, list] of byGroup) {
    const long = key === "idle" || key === "phone";
    list
      .filter((c) => c.metrics.duration >= (long ? 12 : 2))
      .sort((a, b) => a.metrics.jitter - b.metrics.jitter)
      .slice(0, key === "idle" ? 16 : 4)
      .forEach((c) => {
        c.shortlist = true;
      });
  }
  if (staystill.length) log(`StayStill: ${staystill.length} clips`);

  // pixiv ChatVRM's idle (MIT).
  const chatvrm = join(paths.sources, "chatvrm", "idle_loop.vrma");
  if (existsSync(chatvrm)) {
    clips.push({
      id: "chatvrm_idle_loop",
      source: "chatvrm",
      path: relative(paths.home, chatvrm),
      name: "idle_loop",
      description: "ChatVRM standing idle (pixiv)",
      slot: "idle",
      shortlist: true,
      license: "MIT",
      credit: "idle_loop.vrma from pixiv/ChatVRM, MIT License, Copyright (c) 2023 pixiv Inc.",
      authors: ["pixiv Inc."],
      sourceUrl: "https://github.com/pixiv/ChatVRM",
      tags: {},
      loopable: true,
      flags: [],
      metrics: metricsFor(chatvrm),
    });
  }

  for (const [source, defaults] of Object.entries(DROP_INS)) {
    const dir = join(paths.sources, source);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith(".vrma"))
      .sort()) {
      const base = file.replace(/\.vrma$/, "");
      const [slotPart, namePart] = base.includes("__") ? base.split("__", 2) : ["other", base];
      const sidecar = join(dir, `${base}.motion.json`);
      const extra = (
        existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, "utf8")) : {}
      ) as Partial<Clip>;
      const name = namePart ?? base;
      clips.push({
        id: `${source}_${base}`.replace(/[^A-Za-z0-9_.-]/g, "-"),
        source,
        path: relative(paths.home, join(dir, file)),
        name,
        description: extra.description ?? name.replace(/[-_]+/g, " "),
        slot: extra.slot ?? slotPart ?? "other",
        shortlist: true,
        license: extra.license ?? defaults.license,
        credit: extra.credit ?? defaults.credit,
        authors: extra.authors ?? defaults.authors,
        sourceUrl: extra.sourceUrl ?? defaults.sourceUrl,
        tags: extra.tags ?? {},
        loopable: Boolean(extra.loopable),
        flags: [...defaults.flags, ...(extra.flags ?? [])],
        metrics: metricsFor(join(dir, file)),
      });
    }
  }

  const ids = new Set<string>();
  for (const c of clips) {
    if (ids.has(c.id)) throw new Error(`duplicate clip id ${c.id}`);
    ids.add(c.id);
  }
  writeFileSync(cachePath, JSON.stringify(cache));
  const library: Library = { generatedAt: new Date().toISOString(), clips };
  writeFileSync(paths.libraryJson, JSON.stringify(library));
  const shortlisted = clips.filter((c) => c.shortlist).length;
  log(`library: ${clips.length} clips, ${shortlisted} shortlisted → ${paths.libraryJson}`);
  return library;
}
