import { type Bounds, bustBox, companionBox, MOTION_ROOM } from "@laplace.live/eidolon-sdk/avatar";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { characterModel, outfit, RIG } from "@/test/models";
import type { ModelInventory } from "./api";
import {
  characterModelFileQuery,
  characterModelsQuery,
  companionReach,
  defaultCallBox,
  defaultCompanionBox,
  headAreaOf,
  MOTION_REACH,
  outfitOf,
  setupOf,
  standingBox,
} from "./character-models";

test("a model's file is asked for by its sha256, and refreshing her list never asks again", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(Uint8Array.of(0x50, 0x32)));
  const queryClient = new QueryClient();
  const file = characterModelFileQuery("milky-green", "tml", "ab12");
  expect(new Uint8Array(await queryClient.fetchQuery(file))).toEqual(Uint8Array.of(0x50, 0x32));
  await queryClient.invalidateQueries({ queryKey: characterModelsQuery("milky-green").queryKey });
  await queryClient.fetchQuery(file);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/local/personas/milky-green/models/tml/file?sha256=ab12",
  ]);
  queryClient.clear();
  fetch.mockRestore();
});

test("her head is the first hit area with one in its id or its name, in any case", () => {
  const head = (...hitAreas: ModelInventory["hitAreas"]) => headAreaOf({ hitAreas });
  expect(head(...RIG.hitAreas)).toBe("HitAreaHead");
  expect(head({ id: "area1", name: "Body" }, { id: "area2", name: "Head" })).toBe("area2");
  expect(head({ id: "HEAD_box", name: "" }, { id: "headB", name: "" })).toBe("HEAD_box");
  expect(head({ id: "HitAreaBody", name: "身体" })).toBeNull();
});

describe("a loaded model's framing", () => {
  const HEAD: Bounds = { x0: 900, y0: 400, x1: 1100, y1: 610 };
  const ALL: Bounds = { x0: 500, y0: 300, x1: 1500, y1: 2900 };

  /** `RIG` loaded, drawing `drawn` of each hit area and, under "", of all of her. */
  function loaded(
    drawn: Readonly<Record<string, Bounds>>,
    extra: { kind?: "psd2live" | "vrm"; hitAreas?: ModelInventory["hitAreas"] } = {},
  ) {
    const { kind = "psd2live", hitAreas = RIG.hitAreas } = extra;
    return {
      kind,
      inventory: { ...RIG, hitAreas },
      bounds: (area?: string | null) => drawn[area ?? ""] ?? null,
    };
  }

  test("a call frames her bust around her head's hit area, or the top of all of her without one", () => {
    expect(defaultCallBox(loaded({ HitAreaHead: HEAD, "": ALL }))).toEqual(bustBox(HEAD, ALL));
    // Her whole bounds never stand for her head.
    expect(defaultCallBox(loaded({ "": ALL }, { hitAreas: [] }))).toEqual(bustBox(null, ALL));
  });

  test("the desktop companion frames all of her, with room for a VRM model's motions", () => {
    const rig = loaded({ HitAreaHead: HEAD, "": ALL });
    expect(defaultCompanionBox(rig)).toEqual(companionBox(ALL));
    expect(companionReach(rig)).toBe(0);
    const vrm = loaded({ "": ALL }, { kind: "vrm" });
    expect(defaultCompanionBox(vrm)).toEqual(companionBox(ALL, MOTION_ROOM));
    // Her window stands by all of her as she stands, the room and the margin left out: her feet on
    // its bottom.
    expect(standingBox(vrm)).toEqual({ x: 500, y: 300, width: 1000, height: 2600 });
    // Her window reaches where her motions lie her down, on each side of her middle.
    expect(companionReach(vrm)).toBe(MOTION_REACH);
  });

  test("with nothing drawn, the whole canvas stands for her", () => {
    expect(standingBox(loaded({}))).toEqual({ x: 0, y: 0, width: 2000, height: 3000 });
  });
});

test("she wears the outfit her model names, or none once it is no longer listed", () => {
  const school = outfit("school");
  expect(outfitOf({ outfits: [school], outfit: "school" })).toBe(school);
  expect(outfitOf({ outfits: [school], outfit: null })).toBeNull();
  expect(outfitOf({ outfits: [school], outfit: "summer" })).toBeNull();
});

test("a model is set up with each of the owner's choices", () => {
  const chosen = {
    moods: { happy: ["sad"] },
    moodParameters: { shy: [{ id: "ParamCheek", value: 1 }] },
    gestures: { nod: "wave" },
    look: 0.25,
    motions: { idle: ["sway"] },
  };
  const setup = setupOf(characterModel("tml", { kind: "vrm", ...chosen }));
  expect(setup).toMatchObject(chosen);
  // The rest are the defaults the model has.
  expect(setup.moods.lazy).toEqual(["sleepy"]);
  expect(setup.gestures.idle).toBe("modifier:m32:6d6f74696f6e");
});
