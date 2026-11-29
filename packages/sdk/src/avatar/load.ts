// Dispatches a character model's bytes by magic header to its dedicated OffscreenCanvas worker,
// or loads a VRM model directly onto a canvas surface on demand.
import {
  AvatarError,
  type AvatarModel,
  avatarErrorOf,
  type CanvasSurface,
  isPsd2liveHeader,
} from "./model.ts";
import { isVrmHeader } from "./vrm/inspect.ts";
import type { LoadVrmModelOptions, VrmModel } from "./vrm/model.ts";
import { type LoadAvatarModelOptions, loadWorkerAvatarModel } from "./worker-client.ts";

export { isPsd2liveHeader } from "./model.ts";
export { type LoadAvatarModelOptions, terminateCanvasWorker } from "./worker-client.ts";

/** Loads a `.vrm` model to draw on `canvas`, pulling in the VRM / Three.js adapter on demand. */
export async function loadVrmModel(
  canvas: CanvasSurface,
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

/** Loads a `.p2lrt` or `.vrm` character model onto `canvas` inside a dedicated OffscreenCanvas worker. */
export async function loadAvatarModel(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  o: LoadAvatarModelOptions = {},
): Promise<AvatarModel> {
  if (!isPsd2liveHeader(bytes) && !isVrmHeader(bytes)) {
    throw new AvatarError("rig", "Unsupported character model format; expected .p2lrt or .vrm");
  }
  return loadWorkerAvatarModel(canvas, bytes, o);
}
