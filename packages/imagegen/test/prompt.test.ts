import { afterEach, describe, expect, test } from "vitest";
import {
  ambience,
  buildSelfiePrompt,
  fillTime,
  INDOORS,
  OUTDOORS,
  personaClock,
} from "../src/index.ts";
import { captureLogs, restoreEnv, restoreLogs, setEnv } from "./helpers.ts";

afterEach(() => {
  restoreEnv();
  restoreLogs();
});

describe("ambience", () => {
  test("each row starts on its hour, and the early hours take the last row", () => {
    const hours = [0, 4, 5, 8, 9, 11, 12, 14, 15, 17, 18, 20, 21, 22, 23];
    expect(hours.map((hour) => `${hour} ${ambience(hour).label}`)).toEqual([
      "0 late night",
      "4 late night",
      "5 early morning",
      "8 early morning",
      "9 mid-morning",
      "11 mid-morning",
      "12 midday",
      "14 midday",
      "15 late afternoon",
      "17 late afternoon",
      "18 dusk",
      "20 dusk",
      "21 night",
      "22 night",
      "23 late night",
    ]);
  });
});

describe("fillTime", () => {
  test("fills every slot occurrence, indoors and out", () => {
    const clock = { hour: 9, minute: 5 };
    const time = "mid-morning, about 09:05 local time";
    const { indoor, outdoor } = ambience(9);
    expect(indoor).not.toBe(outdoor);
    expect(fillTime("{time}|{light}|{x}{time}", { clock })).toBe(`${time}|${indoor}|{x}${time}`);
    expect(fillTime("{time}|{light}", { outdoors: true, clock })).toBe(`${time}|${outdoor}`);
  });

  test("reads the persona clock when none is given", () => {
    setEnv("PERSONA_TIMEZONE", "UTC");
    const label = (c: { hour: number; minute: number }) => fillTime("{time}", { clock: c });
    const before = label(personaClock());
    const filled = fillTime("{time}");
    const after = label(personaClock());
    expect([before, after]).toContain(filled);
  });
});

describe("buildSelfiePrompt", () => {
  test("alone is indoors, and with friends outdoors, each named and counted", () => {
    const solo = buildSelfiePrompt([], { hour: 9, minute: 5 });
    expect(solo).toContain("Exactly one person is in the picture");
    expect(solo).toContain("Time: it is mid-morning, about 09:05 local time.");
    expect(solo).toContain(`Light: ${ambience(9).indoor}, `);
    expect(solo).toContain(INDOORS);
    const group = buildSelfiePrompt(["七海Nana7mi", "A"], { hour: 22, minute: 30 });
    expect(group).toContain("Also in frame: 七海Nana7mi, A. Exactly 3 people");
    expect(group).not.toContain("Exactly one person");
    expect(group).toContain(`Light: ${ambience(22).outdoor}, `);
    expect(group).toContain(OUTDOORS);
    for (const prompt of [solo, group]) expect(prompt).not.toMatch(/\{\w+\}/);
  });

  test("a name carrying replacement patterns stays literal", () => {
    const prompt = buildSelfiePrompt(["A$&B$'C$$"], { hour: 12, minute: 0 });
    expect(prompt).toContain("Also in frame: A$&B$'C$$. Exactly 2 people");
  });
});

describe("personaClock", () => {
  const instant = new Date("2026-11-03T01:05:00Z");

  test("defaults to Asia/Shanghai, blank included", () => {
    setEnv("PERSONA_TIMEZONE", undefined);
    expect(personaClock(instant)).toMatchObject({ hour: 9, minute: 5 });
    setEnv("PERSONA_TIMEZONE", "");
    expect(personaClock(instant)).toMatchObject({ hour: 9, minute: 5 });
  });

  test("an unknown zone falls back to UTC", () => {
    captureLogs();
    setEnv("PERSONA_TIMEZONE", "Not/AZone");
    expect(personaClock(instant)).toMatchObject({ hour: 1, minute: 5 });
  });
});
