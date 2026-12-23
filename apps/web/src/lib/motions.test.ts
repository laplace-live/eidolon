// A call reads the motions its stage can play, on the computer and the phone alike: her desktop
// companion's stances and reactions stay behind, and a PSD2Live model reads none.
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import * as api from "@/lib/api";
import * as bundledMotions from "@/lib/bundled-motions";
import { loadCallMotions } from "./motions";

const LIBRARY: api.CharacterMotion[] = ["wave", "hop", "perch", "giggle"].map((id) => ({
  id,
  name: id,
  size: 1,
  sha256: "0".repeat(64),
  duration: 1,
  importedAt: "2026-12-10T00:00:00.000Z",
}));
const read: string[] = [];

beforeEach(() => {
  read.length = 0;
  vi.spyOn(api, "call").mockImplementation(async (route) => {
    read.push(route);
    return LIBRARY as never;
  });
  vi.spyOn(api, "bytes").mockImplementation(async (_route, options) => {
    read.push(`hers ${(options as { params: { motion: string } }).params.motion}`);
    return new ArrayBuffer(1);
  });
  vi.spyOn(bundledMotions, "bundledMotionFile").mockImplementation(async (id) => {
    read.push(`bundled ${id}`);
    return new ArrayBuffer(1);
  });
});

test("a VRM model's call reads her idle, talk and mood motions, not her companion's", async () => {
  const motions = await loadCallMotions(new QueryClient(), "milky-green", {
    kind: "vrm",
    motions: { talk: ["wave"], happy: ["hop"], sit: ["perch"], "tap-head": ["giggle"] },
  });
  expect(motions.map(({ id }) => id).toSorted()).toEqual([
    "chatvrm-idle",
    "hop",
    "staystill-idle-06",
    "staystill-idle-21",
    "wave",
  ]);
  expect(read.toSorted()).toEqual([
    "GET /api/local/personas/:id/motions",
    "bundled chatvrm-idle",
    "bundled staystill-idle-06",
    "bundled staystill-idle-21",
    "hers hop",
    "hers wave",
  ]);
});

test("a PSD2Live model's call reads no motion", async () => {
  const motions = await loadCallMotions(new QueryClient(), "milky-green", {
    kind: "psd2live",
    motions: {},
  });
  expect(motions).toEqual([]);
  expect(read).toEqual([]);
});
