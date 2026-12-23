// Her character models as the server lists them.
import type { CharacterModel, ModelInventory, ModelOutfit } from "@/lib/api";

export const RIG: ModelInventory = {
  runtime: "0.1.0",
  generator: "psd2live 3.8.4",
  canvas: { width: 2000, height: 3000 },
  clips: [
    { id: "modifier:m32:6d6f74696f6e", name: "Idle", group: "Idle", duration: 12, looping: true },
    { id: "modifier:m34:6d6f74696f6e", name: "Nod", group: "Nod", duration: 1.58, looping: false },
    { id: "wave", name: "Wave", group: "Extra", duration: 2, looping: false },
  ],
  expressions: [
    { id: "smile", name: "微笑" },
    { id: "sad", name: "悲伤" },
    { id: "sleepy", name: "困倦" },
    { id: "angry", name: "生气" },
  ],
  hitAreas: [
    { id: "HitAreaHead", name: "头部" },
    { id: "HitAreaBody", name: "身体" },
  ],
  parameters: [
    { id: "ParamCheek", min: 0, max: 1, default: 0 },
    { id: "ParamAngleX", min: -45, max: 45, default: 0 },
  ],
  parts: [
    { id: "hat", name: "帽子" },
    { id: "bag", name: "包" },
  ],
  poseGroups: [2, 3],
  lipSync: true,
  textures: 6,
};

export function outfit(id: string, extra: Partial<ModelOutfit> = {}): ModelOutfit {
  return { id, name: `Outfit ${id}`, poses: [], parameters: [], hiddenParts: [], ...extra };
}

/** A model of `RIG` as it is imported, the owner having chosen nothing. */
export function characterModel(id: string, extra: Partial<CharacterModel> = {}): CharacterModel {
  return {
    id,
    name: `Model ${id}`,
    kind: "psd2live",
    size: 3_471_396,
    sha256: "59c6".padEnd(64, "0"),
    importedAt: "2026-11-23T00:00:00.000Z",
    updatedAt: "2026-11-23T00:00:00.000Z",
    inventory: RIG,
    framing: { call: null, companion: null },
    look: 1,
    moods: {},
    moodParameters: {},
    gestures: {},
    outfits: [],
    outfit: null,
    motions: {},
    ...extra,
  };
}
