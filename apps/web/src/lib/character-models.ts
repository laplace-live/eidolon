// Her character models as the pages read them: the list and each model's file through the cache,
// and the framing, outfit and setup a model shows when the owner chose none.
import {
  type AvatarModel,
  type Bounds,
  type Box,
  bustBox,
  companionBox,
  MOTION_ROOM,
  type ResolvedSetup,
  resolveSetup,
} from "@laplace.live/eidolon-sdk/avatar";
import { queryOptions } from "@tanstack/react-query";
import { bytes, type CharacterModel, call, type ModelInventory, type ModelOutfit } from "./api";
import { poolsOf } from "./motion-pools";

/** Her models, and which one her appearance.model makes active. */
export function characterModelsQuery(persona: string) {
  return queryOptions({
    queryKey: ["personas", persona, "models"],
    queryFn: ({ signal }) =>
      call("GET /api/local/personas/:id/models", { params: { id: persona }, signal }),
  });
}

/** How long a model's file stays cached once nothing shows it: the runtime keeps its own copy. */
const FILE_GC_MS = 60_000;

/**
 * A model's file by its sha256, which a key never outlives: beside the list's key rather than under
 * it, so refreshing the list never fetches megabytes again.
 */
export function characterModelFileQuery(persona: string, model: string, sha256: string) {
  return queryOptions({
    queryKey: ["personas", persona, "model-file", model, sha256],
    queryFn: ({ signal }) =>
      bytes("GET /api/local/personas/:id/models/:model/file", {
        params: { id: persona, model },
        query: { sha256 },
        signal,
      }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: FILE_GC_MS,
  });
}

/** The hit area a call frames: the first whose id or name holds "head", any case; null for none. */
export function headAreaOf(inventory: Pick<ModelInventory, "hitAreas">): string | null {
  const head = inventory.hitAreas.find(({ id, name }) => /head/i.test(id) || /head/i.test(name));
  return head?.id ?? null;
}

/**
 * What a call frames of a loaded model while the owner framed none, and what Studio's Reset Framing
 * goes back to: her bust around her head's hit area, or the top third of her without one, read at
 * the pose the model was last updated to.
 */
export function defaultCallBox(model: Pick<AvatarModel, "inventory" | "bounds">): Box {
  const character = characterOf(model);
  const head = headAreaOf(model.inventory);
  return bustBox(head === null ? null : model.bounds(head), character);
}

/**
 * What her desktop companion frames of a loaded model while the owner framed none: all of her, at
 * its last update's pose, and for a VRM model the room its motions take.
 */
export function defaultCompanionBox(
  model: Pick<AvatarModel, "kind" | "inventory" | "bounds">,
): Box {
  return companionBox(characterOf(model), model.kind === "vrm" ? MOTION_ROOM : undefined);
}

/**
 * How far a VRM model's motions reach from her middle on each side, as a share of her height: lying
 * down for a doze or along an edge, her crown and her toes about half her height from her hips. A
 * sleeping clip that lays her flat measured 0.57 out on one side.
 */
export const MOTION_REACH = 0.65;

/** How far her desktop companion's window reaches from her middle on each side: none for a PSD2Live model. */
export function companionReach(model: Pick<AvatarModel, "kind">): number {
  return model.kind === "vrm" ? MOTION_REACH : 0;
}

/**
 * All of her as she stands, at its last update's pose, and nothing more: her feet on its bottom,
 * so her companion's window stands them on the edge below her.
 */
export function standingBox(model: Pick<AvatarModel, "inventory" | "bounds">): Box {
  const { x0, y0, x1, y1 } = characterOf(model);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Every mesh drawn at the last update; with none, the whole canvas stands for her. */
function characterOf(model: Pick<AvatarModel, "inventory" | "bounds">): Bounds {
  const { width, height } = model.inventory.canvas;
  return model.bounds(null) ?? { x0: 0, y0: 0, x1: width, y1: height };
}

/** The outfit `model.outfit` names; null for none, or for one it no longer lists. */
export function outfitOf(model: Pick<CharacterModel, "outfits" | "outfit">): ModelOutfit | null {
  if (model.outfit === null) return null;
  return model.outfits.find(({ id }) => id === model.outfit) ?? null;
}

/**
 * Each mood's expressions and each gesture's clip, the owner's choices, then the defaults; the
 * parameters each mood holds; how far her gaze turns her; and a VRM model's motion pools.
 */
export function setupOf(
  model: Pick<
    CharacterModel,
    "kind" | "inventory" | "moods" | "moodParameters" | "gestures" | "look" | "motions"
  >,
): ResolvedSetup {
  const { inventory, moods, moodParameters, gestures, look } = model;
  return resolveSetup(inventory, {
    moods,
    moodParameters,
    gestures,
    look,
    motions: poolsOf(model),
  });
}
