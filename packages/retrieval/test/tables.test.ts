import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataHome, PROJECT_ROOT } from "@eidolon/config";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  closeAllReadTables,
  closeReadTablesUnder,
  decodeTopics,
  hybridSearch,
  listTableNames,
  openTable,
  PERSONA_FACTS,
  personaFactsSearchParams,
  resolveDbPath,
  STREAM_ARCHIVE,
  scanStreamDates,
  streamArchiveSearchParams,
  streamChunksSchema,
  writeTable,
} from "../src/index.ts";
import { CURRENT_FILE, readCurrentBuildId } from "../src/tables.ts";
import { buildOnce, captureLogs, FACT_ROWS, isolateEnv, messages, writeFacts } from "./helpers.ts";

const records = captureLogs();
isolateEnv();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "retrieval-tables-"));
});
afterEach(() => {
  closeAllReadTables();
  rmSync(dir, { recursive: true, force: true });
});

/** Where openTable copies what it can't write beside: gone when the process exits, but Vitest ends its workers first. */
const SHADOWS = join(
  tmpdir(),
  `eidolon-zvec-ro-${process.getuid?.() ?? "user"}`,
  String(process.pid),
);
afterAll(() => rmSync(SHADOWS, { recursive: true, force: true }));

/** `fileMode` for every file under `root`, and `dirMode` for it and every folder. */
function setModes(root: string, dirMode: number, fileMode: number): void {
  if (dirMode >= 0o700) chmodSync(root, dirMode);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) setModes(full, dirMode, fileMode);
    else chmodSync(full, fileMode);
  }
  if (dirMode < 0o700) chmodSync(root, dirMode);
}

describe("openTable / listTableNames", () => {
  const facts = buildOnce(writeFacts);

  test("a missing directory is never opened, so nothing is created", async () => {
    const missing = join(dir, "index");
    expect(await openTable(missing, "persona_facts")).toBeNull();
    expect(await listTableNames(missing)).toEqual([]);
    expect(existsSync(missing)).toBe(false);
  });

  test("a directory without a table stays untouched", async () => {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    expect(await openTable(empty, "persona_facts")).toBeNull();
    expect(readdirSync(empty)).toEqual([]);
  });

  test("an existing table opens; another name is null", async () => {
    expect(await listTableNames(facts.dir)).toEqual(["persona_facts"]);
    expect(await (await openTable(facts.dir, "persona_facts"))?.countRows()).toBe(5);
    expect(await openTable(facts.dir, "stream_chunks")).toBeNull();
  });

  test("a read-only index tree opens and searches without mutating dbPath", async () => {
    const copy = facts.copy();
    setModes(copy, 0o555, 0o444);
    try {
      const table = await openTable(copy, "persona_facts");
      expect(table).not.toBeNull();
      expect(await table!.countRows()).toBe(5);
      const hits = await hybridSearch(table!, {
        vector: FACT_ROWS[0]!.vector,
        queryText: FACT_ROWS[0]!.text,
        candidates: 5,
        finalK: 3,
        rerank: false,
      });
      expect(hits[0]?.id).toBe(FACT_ROWS[0]!.id);
    } finally {
      closeAllReadTables();
      setModes(copy, 0o755, 0o644);
    }
  });

  test("reopening a newer build retires the superseded handle, waits for in-flight reads, and prunes shadows", async () => {
    const copy = facts.copy();
    setModes(copy, 0o555, 0o444);
    try {
      const first = (await openTable(copy, "persona_facts"))!;
      let releaseRead!: () => void;
      const gate = new Promise<void>((resolveGate) => {
        releaseRead = resolveGate;
      });
      const inFlight = first.run(async (col) => {
        await gate;
        const fetched = col.fetchSync({ ids: ["4"], outputFields: ["id", "text"] });
        const queried = await col.query({
          fieldName: "vector",
          vector: Float32Array.from(FACT_ROWS[4]!.vector),
          topk: 2,
          outputFields: ["id"],
        });
        return {
          docCount: col.stats.docCount,
          fetchedId: fetched["4"]?.fields.id,
          fetchedText: fetched["4"]?.fields.text,
          topHitId: queried[0]?.fields.id,
        };
      });

      // What another process's ingest leaves: its build in place of the one being read.
      setModes(copy, 0o755, 0o644);
      const root = join(copy, "persona_facts.zvec");
      cpSync(join(root, first.buildId), join(root, "newer"), { recursive: true });
      writeFileSync(join(root, CURRENT_FILE), "newer\n");
      rmSync(join(root, first.buildId), { recursive: true });
      setModes(copy, 0o555, 0o444);

      const second = (await openTable(copy, "persona_facts"))!;
      expect(first.isClosed).toBe(true);
      expect(second.buildId).toBe("newer");
      // Still usable by the already-running read until it settles, even after the old build is gone.
      releaseRead();
      expect(await inFlight).toEqual({
        docCount: 5,
        fetchedId: "f4",
        fetchedText: FACT_ROWS[4]!.text,
        topHitId: "f4",
      });
      expect(await second.countRows()).toBe(5);

      const buckets = readdirSync(SHADOWS).filter((name) => name.endsWith("-persona_facts"));
      for (const b of buckets) {
        expect(readdirSync(join(SHADOWS, b))).not.toContain(first.buildId);
      }
    } finally {
      closeAllReadTables();
      setModes(copy, 0o755, 0o644);
    }
  });

  test("rejects path-traversal CURRENT pointers and closes handles opened across symlinks", async () => {
    const copy = facts.copy();
    const link = join(dir, "alias");
    symlinkSync(copy, link, "dir");
    const viaLink = (await openTable(link, "persona_facts"))!;
    expect(viaLink.isClosed).toBe(false);
    closeReadTablesUnder(copy);
    expect(viaLink.isClosed).toBe(true);

    writeFileSync(join(copy, "persona_facts.zvec", CURRENT_FILE), "../../escape\n");
    expect(readCurrentBuildId(copy, "persona_facts")).toBeNull();
    expect(await openTable(copy, "persona_facts")).toBeNull();
  });
});

test("resolveDbPath: the persona's index by default, else INDEX_PATH or legacy LANCEDB_PATH", () => {
  const personaIndex = join(dataHome(), "personas", "milky-green", "index");
  expect(resolveDbPath()).toBe(personaIndex);
  process.env.INDEX_PATH = "";
  process.env.LANCEDB_PATH = "";
  expect(resolveDbPath()).toBe(personaIndex);
  process.env.LANCEDB_PATH = "elsewhere/legacy";
  expect(resolveDbPath()).toBe(join(PROJECT_ROOT, "elsewhere/legacy"));
  process.env.INDEX_PATH = "elsewhere/db";
  expect(resolveDbPath()).toBe(join(PROJECT_ROOT, "elsewhere/db"));
  process.env.INDEX_PATH = "/srv/index";
  expect(resolveDbPath()).toBe("/srv/index");
});

test.each([
  [null, []],
  ["[]", []],
  ["x", []],
  ["{}", []],
  ["[null,true]", ["None", "True"]],
  ['["深夜","ASMR"]', ["深夜", "ASMR"]],
])("decodeTopics(%j)", (topics, expected) => {
  expect(decodeTopics({ topics })).toEqual(expected);
});

test("scanStreamDates: raw non-empty values, duplicates kept; null without the table", async () => {
  expect(await scanStreamDates(dir)).toBeNull();
  // A scan reads 1,000 rows at a time.
  const dates = ["2026-09-08", "", "2026-09-09", "2026-09-08"];
  dates[1_001] = "2026-09-10";
  const rows = Array.from(dates, (stream_date = "", i) => ({
    id: `c${i}`,
    stream_id: `s${i}`,
    stream_date,
    heading: "",
    text: "",
    summary: "",
    details: "",
    chunk_type: "",
    topics: "[]",
    mentions: "[]",
    extras_json: "{}",
    refined: false,
    tokens: "",
    source_path: "",
  }));
  await writeTable(
    dir,
    "stream_chunks",
    rows,
    streamChunksSchema(4),
    new Float32Array(rows.length * 4),
  );
  expect((await scanStreamDates(dir))?.sort()).toEqual([
    "2026-09-08",
    "2026-09-08",
    "2026-09-09",
    "2026-09-10",
  ]);
});

describe("search params", () => {
  test("defaults", () => {
    expect(personaFactsSearchParams()).toEqual({ candidates: 30, topK: 8 });
    expect(streamArchiveSearchParams()).toEqual({ candidates: 15, topK: 3 });
  });

  // 0 is out of range, and passes unvalidated.
  test.each([50, 0])("CANDIDATES=%j", (value) => {
    process.env.PERSONA_FACTS_CANDIDATES = String(value);
    process.env.STREAM_ARCHIVE_CANDIDATES = String(value);
    expect(personaFactsSearchParams().candidates).toBe(value);
    expect(streamArchiveSearchParams().candidates).toBe(value);
  });

  test("an invalid value warns and keeps the default", () => {
    process.env.STREAM_ARCHIVE_CANDIDATES = "abc";
    expect(streamArchiveSearchParams().candidates).toBe(15);
    expect(messages(records, "WARNING").length).toBe(1);
  });
});

describe("presets", () => {
  test("persona facts summary", () => {
    const hits = [
      { source: "b.txt", date: "2026-05-09" },
      { source: "a.txt", date: "" },
      { source: "b.txt", date: "2026-05-10" },
      { date: "" },
    ];
    expect(PERSONA_FACTS.summarize(hits)).toBe("sources=['?', 'a.txt', 'b.txt'], dated=2/4");
  });

  test("stream archive summary", () => {
    const hits = [
      { stream_date: "2026-09-08", refined: true, chunk_type: "karaoke" },
      { stream_date: "2026-09-07", refined: false, chunk_type: "" },
      { refined: true, chunk_type: "commentary" },
    ];
    expect(STREAM_ARCHIVE.summarize(hits)).toBe(
      "dates=['2026-09-07', '2026-09-08', '?'], refined=2/3, types=['commentary', 'karaoke', 'raw']",
    );
  });
});
