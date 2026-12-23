// fixtures/time.json holds what CPython's C fromisoformat makes of real and odd stamps, some of
// them from a 17k-case battery (systematic shapes and random mutations) this port matched in full.
import { pyIsoformatUtc, utcIsoDate, wallClockMicros } from "@eidolon/config";
import { describe, expect, test } from "vitest";
import { normalizeIsoTimestampToUtc, parseIsoDate, parseIsoDatetime } from "../src/time.ts";
import { timeFixtures as fixtures } from "./support.ts";

function outcome(run: () => unknown[]): unknown[] {
  try {
    return [true, ...run()];
  } catch (error) {
    return [false, (error as Error).name, (error as Error).message];
  }
}

test("datetime.fromisoformat", () => {
  for (const [input, expected] of fixtures.datetime as [string, unknown[]][]) {
    const got = outcome(() => {
      const { micros, aware } = parseIsoDatetime(input);
      return [String(micros), aware];
    });
    expect([input, got]).toEqual([input, expected]);
  }
});

test("date.fromisoformat", () => {
  for (const [input, expected] of fixtures.date as [string, unknown[]][]) {
    const got = outcome(() => {
      const [y, m, d] = parseIsoDate(input).map(String) as [string, string, string];
      return [`${y.padStart(4, "0")}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`];
    });
    expect([input, got]).toEqual([input, expected]);
  }
});

test("mem0 _normalize_iso_timestamp_to_utc", () => {
  for (const [input, expected] of fixtures.normalize as [unknown, unknown[]][]) {
    const got = outcome(() => [normalizeIsoTimestampToUtc(input)]);
    expect([input, got]).toEqual([input, expected]);
  }
});

describe("isoformat", () => {
  test("microseconds, with the fraction omitted when zero", () => {
    for (const [micros, iso, date] of fixtures.isoformat as [string, string, string][]) {
      expect(pyIsoformatUtc(Number(micros))).toBe(iso);
      expect(utcIsoDate(Number(micros))).toBe(date);
    }
  });

  test("the wall clock tracks Date.now() at microsecond resolution", () => {
    const before = Date.now() * 1000;
    const a = wallClockMicros();
    const b = wallClockMicros();
    const after = Date.now() * 1000 + 1000;
    expect(a).toBeGreaterThanOrEqual(before - 1000);
    expect(b).toBeGreaterThanOrEqual(a);
    expect(b).toBeLessThanOrEqual(after);
    expect(Number.isInteger(a)).toBe(true);
  });
});
