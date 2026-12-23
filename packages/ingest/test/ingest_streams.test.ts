// What the golden runs, which the CLI's tests replay, don't cover: progress events, cancellation,
// the meta file and the skip-type settings. The golden's rows are compared here, before any table.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consoleSink, installSettings, logger, pyRepr, resetSettings } from "@eidolon/config";
import type { EmbeddingModel } from "@eidolon/providers";
import { afterEach, beforeEach, describe, expect, onTestFinished, test } from "vitest";
import { buildOnce } from "../../retrieval/test/helpers.ts";
import { ingestStreams, type ProgressEvent } from "../src/index.ts";
import { cancelMidRebuild } from "./forced_exit.ts";
import {
  fakeModel,
  GOLDEN,
  GOLDEN_DIM,
  GOLDEN_MODEL,
  materialize,
  readTable,
} from "./ingest_streams_golden.ts";

const DEFAULT_SKIP = ingestStreams.parseSkipTypes(ingestStreams.DEFAULT_SKIP_TYPES);
const NOW = () => new Date("2026-11-05T01:02:03.456Z");

/** A run in `root`, from its streams/ through its cache/ into its db/. */
function options(
  root: string,
  extra: Partial<ingestStreams.IngestStreamsOptions> = {},
): ingestStreams.IngestStreamsOptions {
  return {
    streamsDir: join(root, "streams"),
    dbPath: join(root, "db"),
    skipTypes: DEFAULT_SKIP,
    cachePath: join(root, "cache", "embed_cache.db"),
    dim: GOLDEN_DIM,
    embedding: fakeModel([]),
    now: NOW,
    ...extra,
  };
}

/** What the first run into an empty folder reported. */
const cold: ProgressEvent[] = [];
const built = buildOnce(async (dir) => {
  symlinkSync(materialize("streams", join(dir, "streams")), join(dir, "linked"));
  const streamsDir = join(dir, "linked");
  await ingestStreams.ingestStreams(options(dir, { streamsDir, onProgress: (e) => cold.push(e) }));
});

const records: [string, string][] = [];
beforeEach(() => {
  records.length = 0;
  logger.setSink((record) => records.push([record.level, record.message]));
});
afterEach(() => {
  logger.setSink(consoleSink);
});

describe("loadStreams", () => {
  for (const scenario of GOLDEN.load_streams) {
    test(`load_streams' rows and log lines, skip_types=${pyRepr(scenario.skip_types)}`, async () => {
      const rows = await ingestStreams.loadStreams(join(built.dir, "streams"), {
        skipTypes: new Set(scenario.skip_types),
      });
      expect(rows).toStrictEqual(scenario.rows as unknown as ingestStreams.StreamRow[]);
      expect(records).toEqual(scenario.logs);
    });
  }
});

describe("ingestStreams", () => {
  test("source_path names the folder a symlink resolves to, as Path.resolve() did", async () => {
    const { rows } = await readTable(join(built.dir, "db"));
    expect(new Set(rows.map((row) => String(row.source_path).split("/")[0]))).toEqual(
      new Set(["streams"]),
    );
  });

  test("records the build beside the table: model, size, sources as read, skip types", () => {
    const [db, streams] = [join(built.dir, "db"), join(built.dir, "streams")];
    const meta = JSON.parse(readFileSync(join(db, "stream_chunks.meta.json"), "utf8"));
    const names = readdirSync(streams)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .flatMap((md) => {
        const sidecar = md.replace(/\.md$/, ".refined.json");
        return existsSync(join(streams, sidecar)) ? [md, sidecar] : [md];
      });
    expect(meta).toEqual({
      embedModel: GOLDEN_MODEL,
      embedDim: GOLDEN_DIM,
      rows: 13,
      builtAt: "2026-11-05T01:02:03.456Z",
      sources: names.map((name) => {
        const stat = statSync(join(streams, name));
        return { name, size: stat.size, mtime: stat.mtime.toISOString() };
      }),
      skipTypes: ["anime_audio", "karaoke"],
    });
    expect(readdirSync(db).sort()).toEqual(["stream_chunks.meta.json", "stream_chunks.zvec"]);
  });

  test("reports through progress events and ends with the stage's summary", async () => {
    const files = cold.filter((e) => e.type === "progress" && e.unit === "files");
    expect(cold[0]).toEqual({
      type: "stage",
      stage: "ingest-streams",
      status: "start",
      total: 11,
    });
    expect(files.map((e) => (e.type === "progress" ? [e.done, e.total] : null))).toEqual(
      Array.from({ length: 11 }, (_, i) => [i + 1, 11]),
    );
    expect(cold.filter((e) => e.type === "progress" && e.unit === "chunks")).toEqual([
      { type: "progress", stage: "ingest-streams", done: 13, total: 13, unit: "chunks" },
    ]);
    expect(cold.at(-2)).toEqual({ type: "stage", stage: "ingest-streams", status: "done" });
    const summary = cold.at(-1) as Extract<ProgressEvent, { type: "summary" }>;
    expect({ ...summary, durationSec: 0 }).toEqual({
      type: "summary",
      stage: "ingest-streams",
      ok: true,
      counts: { rows: 13, cacheHits: 0, embedded: 13 },
      durationSec: 0,
      costUsd: 0.000001 * 13,
      costSource: "reported",
    });

    const events: ProgressEvent[] = [];
    await ingestStreams.ingestStreams(
      options(built.dir, { dryRun: true, onProgress: (e) => events.push(e) }),
    );
    const dry = events.at(-1) as Extract<ProgressEvent, { type: "summary" }>;
    expect([dry.ok, dry.counts, "costUsd" in dry]).toEqual([
      true,
      { rows: 13, cacheHits: 0, embedded: 0 },
      false,
    ]);
  });

  test("a signal before the run starts it on nothing: no folder, a cancelled summary", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("Interrupted by SIGINT", "AbortError"));
    const events: ProgressEvent[] = [];
    const dbPath = join(built.dir, "nowhere");
    const report = await ingestStreams.ingestStreams(
      options(built.dir, { dbPath, signal: controller.signal, onProgress: (e) => events.push(e) }),
    );
    expect([report.ok, report.cancelled, report.written]).toEqual([false, true, false]);
    expect(existsSync(dbPath)).toBe(false);
    expect(events.slice(-2)).toEqual([
      { type: "stage", stage: "ingest-streams", status: "cancelled", code: "cancelled" },
      {
        type: "summary",
        stage: "ingest-streams",
        ok: false,
        cancelled: true,
        counts: { rows: 0, cacheHits: 0, embedded: 0 },
        durationSec: (events.at(-1) as { durationSec: number }).durationSec,
      },
    ]);
  });

  test("a signal while embedding, or a provider failing, leaves the table and its meta", async () => {
    const root = built.copy();
    const db = join(root, "db");
    const before = await readTable(db);
    const meta = readFileSync(join(db, "stream_chunks.meta.json"), "utf8");

    const controller = new AbortController();
    const aborting: EmbeddingModel = {
      provider: "openrouter",
      model: GOLDEN_MODEL,
      async embed() {
        controller.abort(new DOMException("Interrupted by SIGINT", "AbortError"));
        throw controller.signal.reason;
      },
    };
    const cancelled = await ingestStreams.ingestStreams(
      options(root, { cachePath: null, embedding: aborting, signal: controller.signal }),
    );
    expect([cancelled.ok, cancelled.cancelled, cancelled.written]).toEqual([false, true, false]);

    const events: ProgressEvent[] = [];
    records.length = 0;
    const failing: EmbeddingModel = {
      provider: "openrouter",
      model: GOLDEN_MODEL,
      embed: () => Promise.reject(new Error("provider down")),
    };
    const failed = await ingestStreams.ingestStreams(
      options(root, { cachePath: null, embedding: failing, onProgress: (e) => events.push(e) }),
    );
    expect([failed.ok, failed.cancelled, failed.error]).toEqual([false, false, "provider down"]);
    expect(records.at(-1)).toEqual(["ERROR", "Stream ingest failed: provider down"]);
    expect(events.at(-2)).toEqual({
      type: "stage",
      stage: "ingest-streams",
      status: "failed",
      message: "provider down",
    });
    expect(events.at(-1)).toMatchObject({
      ok: false,
      counts: { rows: 13, cacheHits: 0, embedded: 0 },
      failures: [{ item: "stream_chunks", error: "provider down" }],
    });

    expect(await readTable(db)).toEqual(before);
    expect(readFileSync(join(db, "stream_chunks.meta.json"), "utf8")).toBe(meta);
    expect(readdirSync(db).sort()).toEqual(["stream_chunks.meta.json", "stream_chunks.zvec"]);
  });

  test("a cancel's forced exit waits until the partial build is gone, on a run the cache serves without a key", async () => {
    const root = built.copy();
    const db = join(root, "db");
    const before = await readTable(db);
    const finished = readdirSync(join(db, "stream_chunks.zvec")).sort();
    const events: ProgressEvent[] = [];
    const { code, exits } = await cancelMidRebuild(
      (signal) =>
        ingestStreams.ingestStreams(
          options(root, { embedding: undefined, signal, onProgress: (e) => events.push(e) }),
        ),
      join(db, "stream_chunks.zvec"),
    );
    expect([code, exits]).toEqual([130, [finished]]);
    expect(await readTable(db)).toEqual(before);
    expect(events.at(-1)).toMatchObject({
      cancelled: true,
      counts: { rows: 13, cacheHits: 13, embedded: 0 },
      costUsd: 0,
    });
    expect(events.at(-1)).not.toHaveProperty("costSource");
  });
});

describe("skip types", () => {
  test("parseSkipTypes splits on commas, strips each and drops blanks; '' drops nothing", () => {
    expect(ingestStreams.parseSkipTypes(" anime_audio , karaoke,, x ")).toEqual(
      new Set(["anime_audio", "karaoke", "x"]),
    );
    expect(ingestStreams.parseSkipTypes("")).toEqual(new Set());
  });

  test("knowledge.archive.skipTypes: [] is the default, none drops nothing", () => {
    const home = mkdtempSync(join(tmpdir(), "skip-types-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const savedHome = process.env.EIDOLON_HOME;
    const savedPersona = process.env.EIDOLON_PERSONA;
    const savedTypes = process.env.INGEST_SKIP_TYPES;
    process.env.EIDOLON_HOME = home;
    delete process.env.EIDOLON_PERSONA;
    delete process.env.INGEST_SKIP_TYPES;
    const persona = join(home, "personas", "milky-green");
    mkdirSync(persona, { recursive: true });
    try {
      for (const [value, expected] of [
        ["[]", "anime_audio,karaoke"],
        ["none", ""],
        ["[karaoke, mixed]", "karaoke,mixed"],
      ] as const) {
        writeFileSync(
          join(persona, "persona.yaml"),
          `knowledge:\n  archive:\n    skipTypes: ${value}\n`,
        );
        installSettings();
        expect([value, ingestStreams.defaultSkipTypes()]).toEqual([value, expected]);
      }
    } finally {
      resetSettings();
      if (savedHome === undefined) delete process.env.EIDOLON_HOME;
      else process.env.EIDOLON_HOME = savedHome;
      if (savedPersona !== undefined) process.env.EIDOLON_PERSONA = savedPersona;
      if (savedTypes !== undefined) process.env.INGEST_SKIP_TYPES = savedTypes;
    }
  });
});
