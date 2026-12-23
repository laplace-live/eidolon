import { describe, expect, test } from "vitest";
import type { CharacterModels } from "@/lib/api";
import type { CompanionPick } from "@/lib/desktop";
import { characterModel, outfit } from "@/test/models";
import { menuState, menuTarget, pageAction, pickHolds } from "./menu";
import { type CompanionCall, NO_COMPANION_CALL } from "./protocol";

const UP: CompanionCall = { up: true, live: true, hers: true, micOn: false, callable: false };
const CALLABLE: CompanionCall = { ...NO_COMPANION_CALL, callable: true };

describe("menuState", () => {
  const school = outfit("school");
  const worn = characterModel("a", { outfits: [school, outfit("summer")], outfit: "summer" });
  const state = (models?: CharacterModels, call = NO_COMPANION_CALL, linked = true) =>
    menuState({ linked, call, models });

  test("the call: up while one is, Call places hers while linked and callable, else opens /call", () => {
    expect(state(undefined, UP)).toMatchObject({ call: "up", live: true, micOn: false });
    expect(state(undefined, UP, false).call).toBe("up");
    expect(state(undefined, { ...UP, live: false, micOn: true })).toMatchObject({
      live: false,
      micOn: true,
    });
    expect(state(undefined, CALLABLE).call).toBe("idle");
    expect(state(undefined, CALLABLE, false).call).toBe("open");
    expect(state(undefined, NO_COMPANION_CALL).call).toBe("open");
  });

  test("her models by id and name, the active one's outfits and the one she wears", () => {
    expect(state({ active: "a", models: [worn, characterModel("b")] })).toMatchObject({
      models: [
        { id: "a", name: "Model a" },
        { id: "b", name: "Model b" },
      ],
      model: "a",
      outfits: [
        { id: "school", name: "Outfit school" },
        { id: "summer", name: "Outfit summer" },
      ],
      outfit: "summer",
    });
    const none = { model: null, outfits: [], outfit: null };
    expect(state({ active: null, models: [worn] })).toMatchObject({
      models: [{ id: "a", name: "Model a" }],
      ...none,
    });
    expect(state()).toMatchObject({ models: [], ...none });
  });

  test("lists are capped, and a worn outfit past the cap reads as none", () => {
    const outfits = Array.from({ length: 40 }, (_, i) => outfit(`o${i}`));
    const models = Array.from({ length: 60 }, (_, i) =>
      characterModel(`m${i}`, i === 55 ? { outfits, outfit: "o35" } : {}),
    );
    const many = state({ active: "m55", models });
    expect(many.models).toHaveLength(50);
    // The active model can fall past the cap: it is still named, so main checks no item.
    expect(many.model).toBe("m55");
    expect(many.outfits).toHaveLength(32);
    expect(many.outfit).toBeNull();
  });
});

test("a pick of a model or an outfit is her page's to act on, and none of main's own", () => {
  expect(pageAction("model:b")).toEqual({ kind: "model", id: "b" });
  expect(pageAction("outfit:school")).toEqual({ kind: "outfit", id: "school" });
  // As Exported takes the outfit off.
  expect(pageAction("outfit:")).toEqual({ kind: "outfit", id: null });
  const mains: (CompanionPick | null)[] = ["call", "hang-up", "mute", "size:large", "model:", null];
  for (const pick of mains) expect([pick, pageAction(pick)]).toEqual([pick, null]);
});

test("a pick holds while the persona, and for an outfit the model, are those her menu listed", () => {
  const listed = { active: "b", models: [characterModel("a"), characterModel("b")] };
  const opened = menuTarget("milky-green", listed);
  const model = { kind: "model", id: "a" } as const;
  const summer = { kind: "outfit", id: "summer" } as const;
  const holds = (now: typeof opened) => [model, summer].map((pick) => pickHolds(opened, now, pick));
  expect(holds(menuTarget("milky-green", listed))).toEqual([true, true]);
  expect(holds(menuTarget("milky-green", { ...listed, active: "a" }))).toEqual([true, false]);
  expect(holds(menuTarget("milky-green", { ...listed, active: null }))).toEqual([true, false]);
  expect(holds(menuTarget("hazel", listed))).toEqual([false, false]);
  const unread = menuTarget(undefined, undefined);
  expect(pickHolds(unread, unread, model)).toBe(false);
});
