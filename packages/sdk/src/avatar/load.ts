// Dispatches a character model's bytes by magic header to its 2D (.p2lrt) or 3D (.vrm) loader.
import { AvatarError, type AvatarModel, avatarErrorOf } from "./model.ts";
import type { Psd2liveRuntimeSource } from "./psd2live/runtime.ts";
import { isVrmHeader } from "./vrm/inspect.ts";
import type { LoadVrmModelOptions, VrmModel, VrmSurface } from "./vrm/model.ts";

const P2LRT_MAGIC = [0x50, 0x32, 0x4c, 0x52, 0x54, 0, 0, 0] as const;

export function isPsd2liveHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= P2LRT_MAGIC.length &&
    P2LRT_MAGIC.every((byte, index) => bytes[index] === byte)
  );
}

export interface LoadAvatarModelOptions {
  readonly runtime?: Psd2liveRuntimeSource;
  readonly seed?: number;
  readonly vrmSurface?: VrmSurface;
}

/** Loads a `.vrm` model to draw on `canvas`, pulling in the VRM / Three.js adapter on demand. */
export async function loadVrmModel(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  o: LoadVrmModelOptions = {},
): Promise<VrmModel> {
  let mod: typeof import("./vrm/model.ts");
  try {
    mod = await import("./vrm/model.ts");
  } catch (error) {
    throw avatarErrorOf(error, "runtime");
  }
  return mod.loadVrmModel(canvas, bytes, o);
}

/** Loads a `.p2lrt` or `.vrm` character model onto `canvas` based on its file header. */
export async function loadAvatarModel(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  o: LoadAvatarModelOptions = {},
): Promise<AvatarModel> {
  if (isPsd2liveHeader(bytes)) {
    let mod: typeof import("./psd2live/model.ts");
    try {
      mod = await import("./psd2live/model.ts");
    } catch (error) {
      throw avatarErrorOf(error, "runtime");
    }
    return mod.loadPsd2liveModel(canvas, bytes, { runtime: o.runtime, seed: o.seed });
  }
  if (isVrmHeader(bytes)) {
    return loadVrmModel(canvas, bytes, { seed: o.seed, surface: o.vrmSurface });
  }
  throw new AvatarError("rig", "Unsupported character model format; expected .p2lrt or .vrm");
}
