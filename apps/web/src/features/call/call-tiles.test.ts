// A group call's tiles, and the stage view in each, follow their own persona's direction, over a
// call's real signals and stages.
import type { AvatarModel, ResolvedSetup } from "@laplace.live/eidolon-sdk/avatar";
import { createElement, type ReactNode } from "react";
import { expect, test } from "vitest";
import { classesOf, markup } from "@/test/app";
import { castMember, inCall, LIVE, MODEL } from "@/test/call";
import { AvatarView } from "./avatar-view";
import { CallTiles } from "./call-tiles";
import { CallSignals } from "./signals";
import { CallStages, type StageLike } from "./stages";
import { type CallTarget, chatTarget, soloTarget } from "./target";

const MILKY = castMember("milky-green", "明前奶绿", "奶绿", MODEL);
const MINT = castMember("mint", "薄荷", "薄荷", MODEL);
const PLAIN = castMember("plain", "黑川茶茶", "茶茶");
const BROKEN = castMember("broken", "白桃", "白桃", MODEL);

const STAGE: StageLike = {
  show() {},
  motions() {},
  frame() {},
  direct() {},
  mouth() {},
  wear() {},
  dispose() {},
};

const PARTS = {
  canvas: () => ({ remove() {} }) as unknown as HTMLCanvasElement,
  stage: async () => STAGE,
};

/**
 * Stages on fake parts: `ready` loads at once, `failing` is refused, any other member's load never
 * ends.
 */
function staged(
  signals: CallSignals,
  target: CallTarget,
  ready: readonly string[],
  failing: readonly string[] = [],
): CallStages {
  const stages = new CallStages(signals, PARTS);
  stages.load(target, {
    load: (who) =>
      ready.includes(who.id)
        ? Promise.resolve({
            model: { dispose() {} } as unknown as AvatarModel,
            setup: {} as ResolvedSetup,
            box: { x: 0, y: 0, width: 1, height: 1 },
            outfit: null,
            motions: [],
          })
        : failing.includes(who.id)
          ? Promise.reject(new Error("load refused"))
          : new Promise(() => {}),
    reducedMotion: false,
  });
  return stages;
}

function render(
  target: CallTarget,
  signals: CallSignals,
  stages: CallStages,
  node: ReactNode,
): string {
  return markup(inCall(node, { phase: LIVE, target, signals, stages }));
}

/** The markup of the tile for `id`, up to the next tile. */
function tile(tiles: string, id: string): string {
  const at = tiles.indexOf(`<div data-tile="${id}"`);
  const next = tiles.indexOf("<div data-tile=", at + 1);
  return at === -1 ? "" : tiles.slice(at, next === -1 ? undefined : next);
}

/** The letters of her picture, undefined where none shows. */
const letters = (view: string) => view.match(/data-slot="avatar-fallback"[^>]*>([^<]+)</)?.[1];

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const quiet = () => ({ now: () => 0, every: () => () => {} });

test("a tile per persona, host first: her model once it draws, else her picture", async () => {
  const target = chatTarget("c1", MILKY, [MINT, MILKY, PLAIN, BROKEN]);
  const signals = new CallSignals(quiet());
  const stages = staged(signals, target, ["milky-green"], ["broken"]);
  await settled();
  const tiles = render(target, signals, stages, createElement(CallTiles, { cast: target.cast }));

  expect([...tiles.matchAll(/data-tile="([^"]+)"/g)].map((match) => match[1])).toEqual([
    "milky-green",
    "mint",
    "plain",
    "broken",
  ]);
  expect(classesOf(tiles)).toContain("grid-cols-2");
  const host = tile(tiles, "milky-green");
  expect(host).toContain('data-avatar="milky-green" data-state="ready"');
  expect(letters(host)).toBeUndefined();
  const loading = tile(tiles, "mint");
  expect(loading).toContain('data-avatar="mint" data-state="loading"');
  expect(letters(loading)).toBe("薄荷");
  const plain = tile(tiles, "plain");
  expect(plain).not.toContain("data-avatar");
  expect(letters(plain)).toBe("茶茶");
  // Her ring, like the tile's, changes at once under reduced motion.
  const ring = classesOf(plain.match(/<span [^>]*data-slot="avatar"[^>]*>/)?.[0] ?? "");
  expect(ring).toContain("motion-safe:transition-shadow");
  expect(ring).not.toContain("transition-shadow");
  const failed = tile(tiles, "broken");
  expect(failed).toContain('data-avatar="broken" data-state="failed"');
  expect(letters(failed)).toBe("白桃");
  expect(tiles).not.toContain('data-speaking="true"');
});

test("only the speaking persona's tile lights, with her mood on her stage", async () => {
  const target = chatTarget("c1", MILKY, [MILKY, MINT]);
  const signals = new CallSignals(quiet());
  const stages = staged(signals, target, ["milky-green", "mint"]);
  await settled();
  signals.feed({ type: "speaker", at: 1, persona: "mint" });
  signals.feed({ type: "bot-started-speaking", at: 2 });
  signals.feed({
    type: "bot-output",
    at: 3,
    segment: 1,
    text: "[开心地] 看得到呀，你也在笑！",
    status: "new",
  });
  const tiles = render(target, signals, stages, createElement(CallTiles, { cast: target.cast }));

  expect(classesOf(tiles)).toEqual(expect.arrayContaining(["grid-cols-1", "sm:grid-cols-2"]));
  const mint = tile(tiles, "mint");
  expect(mint).toMatch(/^<div data-tile="mint" data-speaking="true"/);
  expect(mint).toContain(
    'data-avatar="mint" data-state="ready" data-speaking="true" data-mood="happy"',
  );
  const milky = tile(tiles, "milky-green");
  expect(milky).toMatch(/^<div data-tile="milky-green" data-speaking="false"/);
  expect(milky).toContain('data-speaking="false" data-mood=""');
});

test("a view with no stage of hers shows her picture, as none", () => {
  const signals = new CallSignals(quiet());
  const view = render(
    soloTarget(PLAIN),
    signals,
    new CallStages(signals, PARTS),
    createElement(AvatarView, { member: PLAIN, face: "sm", className: "absolute inset-0" }),
  );
  expect(view).toMatch(
    /^<div data-avatar="plain" data-state="none"[^>]* class="absolute inset-0">/,
  );
  expect(letters(view)).toBe("茶茶");
  expect(view).not.toContain("data-mouth");
});
