// What the dev smoke would pass wrongly by, without Electron: a step that threw or checked nothing,
// a wait that gave up, and looks at the window server's list its window watch missed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Steps, until } from "../scripts/dev-smoke/steps.ts";
import { parseLook, watchWindows } from "../scripts/dev-smoke/windows.ts";
import { Checks } from "../scripts/smoke/kit.ts";
import { standIn } from "./stand-in.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "eidolon-dev-smoke-test-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

test("each step adds one check, and a throw fails it with what it had checked", async () => {
  const checks = new Checks();
  const steps = new Steps(checks, folder);
  let during: string | null = null;
  expect(
    await steps.run("passes", async (step) => {
      during = steps.current;
      step.check("a check", true, "found");
    }),
  ).toBe(true);
  expect(during).toBe("passes");
  expect(steps.current).toBeNull();
  expect(
    await steps.run("throws", async (step) => {
      step.check("before it", false, "wrong");
      throw new Error("gone\nstack");
    }),
  ).toBe(false);
  expect(await steps.run("checks nothing", async () => {})).toBe(false);
  expect(checks.list.map(({ name, pass, detail }) => [name, pass, detail])).toEqual([
    ["passes", true, "found"],
    ["throws", false, "before it: wrong; it stopped: gone"],
    ["checks nothing", false, "it stopped: it checked nothing"],
  ]);
  expect(steps.records.map((record) => [record.name, record.pass, record.error])).toEqual([
    ["passes", true, null],
    ["throws", false, "gone"],
    ["checks nothing", false, "it checked nothing"],
  ]);
});

test("a step's wait throws at the timeout, naming what it waited for and the last error a read threw", async () => {
  const read = () => {
    throw new Error("page.evaluate: Target page, context or browser has been closed");
  };
  await expect(until("the page's status", read, 1, 1)).rejects.toThrow(
    "no the page's status within 0.0 s; the last error a read threw: page.evaluate: Target page, context or browser has been closed",
  );
  await expect(until("a value", () => null, 1, 1)).rejects.toThrow(/^no a value within 0\.0 s$/);
});

describe("the window watch's looks", () => {
  test("reads each look the script prints", () => {
    expect(parseLook('{"looks":3,"maxGapMs":61,"windows":58,"fresh":[615,10609]}')).toEqual({
      looks: 3,
      maxGapMs: 61,
      windows: 58,
      fresh: [615, 10609],
    });
    expect(parseLook('{"looks":4,"maxGapMs":61,"windows":58,"fresh":[]}')?.fresh).toEqual([]);
  });

  test("takes nothing else osascript prints for a look", () => {
    expect(
      parseLook("execution error: Error: ReferenceError: Can't find variable (-2700)"),
    ).toBeNull();
    expect(parseLook("null")).toBeNull();
    expect(parseLook('{"looks":3,"maxGapMs":61,"windows":58}')).toBeNull();
    expect(parseLook('{"looks":3,"maxGapMs":61,"windows":58,"fresh":["615"]}')).toBeNull();
    expect(parseLook('{"looks":"3","maxGapMs":61,"windows":58,"fresh":[]}')).toBeNull();
  });

  // The stand-in osascript is a POSIX script.
  test.skipIf(process.platform === "win32")(
    "reads every look osascript printed before it stops, the last after it exits",
    async () => {
      // A child of its own, there before the first look, prints the last once the stop's SIGTERM
      // has ended it.
      standIn(
        join(folder, "osascript"),
        [
          `(while kill -0 $$ 2>/dev/null; do sleep 0.01; done; echo '{"looks":2,"maxGapMs":50,"windows":4,"fresh":[]}' >&2) &`,
          `echo '{"looks":1,"maxGapMs":0,"windows":3,"fresh":[]}' >&2`,
          "exec sleep 30",
        ].join("\n"),
      );
      vi.stubEnv("PATH", `${folder}${delimiter}${process.env.PATH}`);
      const watch = watchWindows({ ours: async () => [], skip: null, doing: () => "the test" });
      await watch.ready;
      expect(await watch.stop()).toMatchObject({ looks: 2, windows: 4, failures: [] });
    },
  );
});
