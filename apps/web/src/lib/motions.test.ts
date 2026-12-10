// A call reads the motions its stage can play, on the computer and the phone alike: her desktop
// companion's stances and reactions stay behind, and a PSD2Live model reads none.
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, test, vi } from "vitest";
import type { CharacterMotion } from "@/lib/api";

const LIBRARY: CharacterMotion[] = ["wave", "hop", "perch", "giggle"].map((id) => ({
  id,
  name: id,
  size: 1,
  sha256: "0".repeat(64),
  duration: 1,
  importedAt: "2026-12-10T00:00:00.000Z",
}));
const read: string[] = [];
vi.doMock("@/lib/api", () => ({
  call: (route: string) => {
    read.push(route);
    return Promise.resolve(LIBRARY);
  },
  bytes: (_route: string, { params }: { params: { motion: string } }) => {
    read.push(`hers ${params.motion}`);
    return Promise.resolve(new ArrayBuffer(1));
  },
}));
vi.doMock("@/lib/bundled-motions", () => ({
  bundledMotionFile: (id: string) => {
    read.push(`bundled ${id}`);
    return Promise.resolve(new ArrayBuffer(1));
  },
}));
const { loadCallMotions } = await import("./motions");

beforeEach(() => {
  read.length = 0;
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
