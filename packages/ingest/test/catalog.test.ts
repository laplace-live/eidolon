// writeStreamCatalog's events, built_at, and what a failed or cancelled build leaves behind. The
// golden runs replay through the command (apps/cli/test/build_stream_catalog.test.ts).
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consoleSink, logger } from "@eidolon/config";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { catalog, type ProgressEvent } from "../src/index.ts";
import { materialize } from "./ingest_streams_golden.ts";

let work = "";
let streams = "";

beforeEach(() => {
  work = realpathSync(mkdtempSync(join(tmpdir(), "stream-catalog-")));
  streams = materialize("streams", join(work, "streams"));
  materialize("bad_date", join(work, "bad"));
  logger.setSink(() => {});
});

afterEach(() => {
  logger.setSink(consoleSink);
  rmSync(work, { recursive: true, force: true });
});

describe("writeStreamCatalog", () => {
  test("built_at is datetime.now(timezone.utc).isoformat() at microseconds", async () => {
    const db = join(work, "db");
    const clock = () => 1_762_300_923_000_123;
    expect((await catalog.writeStreamCatalog({ streamsDir: streams, dbPath: db, clock })).ok).toBe(
      true,
    );
    const text = readFileSync(join(db, "stream_catalog.json"), "utf8");
    expect(text.slice(0, text.indexOf(', "broadcasts"'))).toBe(
      '{"schema_version": 1, "built_at": "2025-11-05T00:02:03.000123+00:00", "source_parts": 11',
    );
  });

  test("reports through progress events and ends with the stage's summary", async () => {
    const events: ProgressEvent[] = [];
    await catalog.writeStreamCatalog({
      streamsDir: streams,
      dbPath: join(work, "db"),
      onProgress: (e) => events.push(e),
    });
    expect(events[0]).toEqual({ type: "stage", stage: "catalog", status: "start", total: 11 });
    expect(events.filter((e) => e.type === "progress")).toHaveLength(11);
    expect(events.at(-2)).toEqual({ type: "stage", stage: "catalog", status: "done" });
    expect({ ...events.at(-1), durationSec: 0 }).toEqual({
      type: "summary",
      stage: "catalog",
      ok: true,
      counts: { broadcasts: 9, parts: 11 },
      durationSec: 0,
    });
  });

  test("a failed or cancelled build leaves the old file, and no temporary one", async () => {
    const db = join(work, "db");
    await catalog.writeStreamCatalog({ streamsDir: streams, dbPath: db });
    const before = readFileSync(join(db, "stream_catalog.json"), "utf8");

    const events: ProgressEvent[] = [];
    const failed = await catalog.writeStreamCatalog({
      streamsDir: join(work, "bad"),
      dbPath: db,
      onProgress: (e) => events.push(e),
    });
    expect([failed.ok, failed.error]).toEqual([false, "Invalid isoformat string: '2021-7-2'"]);
    expect(events.slice(-2)).toEqual([
      {
        type: "stage",
        stage: "catalog",
        status: "failed",
        message: "Invalid isoformat string: '2021-7-2'",
      },
      {
        type: "summary",
        stage: "catalog",
        ok: false,
        counts: { broadcasts: 0, parts: 0 },
        durationSec: (events.at(-1) as { durationSec: number }).durationSec,
        failures: [{ item: "stream_catalog.json", error: "Invalid isoformat string: '2021-7-2'" }],
      },
    ]);

    const controller = new AbortController();
    const cancelled = await catalog.writeStreamCatalog({
      streamsDir: streams,
      dbPath: db,
      signal: controller.signal,
      onProgress: (e) => {
        if (e.type === "progress" && e.done === 3) {
          controller.abort(new DOMException("Interrupted by SIGINT", "AbortError"));
        }
      },
    });
    expect([cancelled.ok, cancelled.cancelled]).toEqual([false, true]);

    expect(readFileSync(join(db, "stream_catalog.json"), "utf8")).toBe(before);
    expect(readdirSync(db)).toEqual(["stream_catalog.json"]);
  });
});

describe("broadcastId", () => {
  test("a BV id joins its date; otherwise the id without its part suffix", () => {
    expect(
      [
        ["2021-07-02-BV1RL411p72W_p1", "2021-07-02"],
        ["BV1RL411p72W_p2", "2021-07-02"],
        ["compact-BV1cmp9", "2026-09-06"],
        ["2026-09-07-live_p2", "2026-09-07"],
        ["live_p2", "2026-09-07"],
        ["nofm", ""],
        ["x_p1\n", ""],
        ["-dash", ""],
      ].map(([id, date]) => catalog.broadcastId(id as string, date as string)),
    ).toEqual([
      "2021-07-02-BV1RL411p72W",
      "2021-07-02-BV1RL411p72W",
      "2026-09-06-BV1cmp9",
      "2026-09-07-live",
      "2026-09-07-live",
      "nofm",
      "x\n",
      "-dash",
    ]);
  });
});
