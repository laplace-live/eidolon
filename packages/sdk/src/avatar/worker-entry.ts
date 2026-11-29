// Dedicated OffscreenCanvas worker driving a 2D (.p2lrt) or 3D (.vrm) AvatarModel off the main thread.
import type { Bounds } from "./framing.ts";
import { AvatarError, type AvatarModel, avatarErrorOf, isPsd2liveHeader } from "./model.ts";
import { instantiatePsd2liveModel } from "./psd2live/model.ts";
import { compilePsd2liveRuntime } from "./psd2live/runtime.ts";
import { isVrmHeader } from "./vrm/inspect.ts";
import type { MainToStageWorker, StageAlphaRead, StageWorkerToMain } from "./worker-protocol.ts";

const PSD2LIVE_ROLES = [
  "AngleX",
  "AngleY",
  "AngleZ",
  "BodyAngleX",
  "Breath",
  "EyeBlink",
  "EyeBallX",
  "EyeBallY",
  "LipSync",
] as const;

function zeroAlphas(
  reads: readonly StageAlphaRead[] | undefined,
): { readonly id: number; readonly alpha: number }[] | undefined {
  return reads?.map((r) => ({ id: r.id, alpha: 0 }));
}

function snapshotBounds(current: AvatarModel): {
  readonly fullBounds: Bounds | null;
  readonly bounds: Record<string, Bounds | null>;
} {
  const fullBounds = current.bounds(null);
  const bounds: Record<string, Bounds | null> = {};
  for (const area of current.inventory.hitAreas) {
    bounds[area.id] = current.bounds(area.id);
  }
  return { fullBounds, bounds };
}

interface WorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MainToStageWorker>) => void,
  ): void;
  postMessage(message: StageWorkerToMain): void;
}

const scope = globalThis as unknown as WorkerScope;
const post = (message: StageWorkerToMain): void => {
  scope.postMessage(message);
};

let canvas: OffscreenCanvas | null = null;
let model: AvatarModel | null = null;
let loadSeq = 0;
// Serializes loads, frame draws, async WebGPU alpha readbacks, hit tests, and model teardown.
let work: Promise<void> = Promise.resolve();

function enqueue<T>(step: () => T | Promise<T>): Promise<T> {
  const result = work.then(step);
  work = result.then(
    () => {},
    () => {},
  );
  return result;
}

function disposeCurrentModel(): void {
  const prev = model;
  model = null;
  if (prev === null) return;
  try {
    prev.dispose();
  } catch {}
}

async function loadModelOnSurface(
  surface: OffscreenCanvas,
  msg: Extract<MainToStageWorker, { type: "load" }>,
): Promise<AvatarModel> {
  if (isPsd2liveHeader(msg.bytes)) {
    if (msg.psd2liveRuntime !== undefined && !(msg.psd2liveRuntime instanceof WebAssembly.Module)) {
      throw new AvatarError("runtime", "Expected compiled PSD2Live WebAssembly.Module");
    }
    const module = msg.psd2liveRuntime ?? (await compilePsd2liveRuntime());
    return instantiatePsd2liveModel(surface, msg.bytes, module, msg.seed);
  }
  if (isVrmHeader(msg.bytes)) {
    let vrmMod: typeof import("./vrm/model.ts");
    try {
      vrmMod = await import("./vrm/model.ts");
    } catch (error) {
      throw avatarErrorOf(error, "runtime");
    }
    return vrmMod.loadVrmModel(surface, msg.bytes, {
      seed: msg.seed,
      forceWebGL: msg.forceWebGL,
    });
  }
  throw new AvatarError("rig", "Unsupported character model format; expected .p2lrt or .vrm");
}

function handleLoad(seq: number, msg: Extract<MainToStageWorker, { type: "load" }>): Promise<void> {
  return enqueue(async () => {
    disposeCurrentModel();
    if (seq !== loadSeq) return;
    const surface = canvas;
    if (surface === null) {
      post({
        type: "loadFailed",
        id: msg.id,
        code: "webgl",
        message: "OffscreenCanvas is not initialized",
      });
      return;
    }
    let loaded: AvatarModel | null = null;
    try {
      loaded = await loadModelOnSurface(surface, msg);
      if (seq !== loadSeq) {
        try {
          loaded.dispose();
        } catch {}
        return;
      }
      const ready = loaded;
      model = ready;
      ready.onTrap?.((err) => {
        if (model !== ready) return;
        disposeCurrentModel();
        post({ type: "trap", code: err.code, message: err.message });
      });
      ready.setViewport?.(msg.viewport.width, msg.viewport.height);
      ready.update(0);
      const roles: Record<string, readonly string[]> = {};
      for (const role of PSD2LIVE_ROLES) {
        const ids = ready.roleParameters(role);
        if (ids.length > 0) roles[role] = ids;
      }
      const { fullBounds, bounds } = snapshotBounds(ready);
      post({
        type: "loaded",
        id: msg.id,
        kind: ready.kind,
        inventory: ready.inventory,
        roles,
        fullBounds,
        bounds,
      });
    } catch (error) {
      if (loaded !== null) {
        if (model === loaded) model = null;
        try {
          loaded.dispose();
        } catch {}
      }
      if (seq !== loadSeq) return;
      const err = avatarErrorOf(error, "webgl");
      post({ type: "loadFailed", id: msg.id, code: err.code, message: err.message });
    }
  });
}

async function applyFrame(
  current: AvatarModel,
  msg: Extract<MainToStageWorker, { type: "frame" }>,
): Promise<{
  readonly fullBounds: Bounds | null;
  readonly bounds: Record<string, Bounds | null>;
  readonly alphas: { readonly id: number; readonly alpha: number }[] | undefined;
}> {
  current.setViewport?.(msg.viewport.width, msg.viewport.height);
  if (msg.outfit !== undefined) current.wear(msg.outfit.value);
  if (msg.lookStrength !== undefined) {
    current.lookStrength(
      msg.lookStrength.strength,
      msg.lookStrength.sway === undefined ? undefined : { sway: msg.lookStrength.sway },
    );
  }
  if (msg.expressions !== undefined) current.setExpressions(msg.expressions);
  if (msg.holds !== undefined) current.hold(msg.holds);
  current.lookAt(msg.lookAt[0], msg.lookAt[1]);
  current.mouth(msg.mouth);
  if (msg.ops !== undefined && msg.ops.length > 0) {
    let stepped = false;
    for (const entry of msg.ops) {
      if (entry.op === "play") {
        current.play(entry.clip, entry.layer, { loop: entry.loop, priority: entry.priority });
      } else if (entry.op === "step") {
        current.update(entry.dt);
        stepped = true;
      } else {
        if (!stepped) {
          current.update(0);
          stepped = true;
        }
        current.advance?.(entry.seconds);
      }
    }
    if (!stepped) current.update(0);
  } else {
    current.update(0);
  }
  current.draw(msg.pixelRatio, msg.view);
  const { fullBounds, bounds } = snapshotBounds(current);
  if (msg.alphaReads === undefined || msg.alphaReads.length === 0) {
    return { fullBounds, bounds, alphas: undefined };
  }
  const alphas: { readonly id: number; readonly alpha: number }[] = [];
  for (const r of msg.alphaReads) {
    const alpha = await Promise.resolve(current.alphaAt(r.x, r.y));
    alphas.push({ id: r.id, alpha });
  }
  return { fullBounds, bounds, alphas };
}

scope.addEventListener("message", (event: MessageEvent<MainToStageWorker>) => {
  const msg = event.data;
  switch (msg.type) {
    case "init": {
      void enqueue(() => {
        canvas = msg.canvas;
      });
      break;
    }
    case "load": {
      void handleLoad(++loadSeq, msg);
      break;
    }
    case "frame": {
      void enqueue(async () => {
        if (model === null) {
          post({ type: "frameDone", frameId: msg.frameId, alphas: zeroAlphas(msg.alphaReads) });
          return;
        }
        const current = model;
        try {
          const { fullBounds, bounds, alphas } = await applyFrame(current, msg);
          post({ type: "frameDone", frameId: msg.frameId, fullBounds, bounds, alphas });
        } catch (error) {
          const wasCurrent = model === current;
          if (wasCurrent) disposeCurrentModel();
          const err = avatarErrorOf(error, "trap");
          if (wasCurrent) post({ type: "trap", code: err.code, message: err.message });
          post({ type: "frameDone", frameId: msg.frameId, alphas: zeroAlphas(msg.alphaReads) });
        }
      });
      break;
    }
    case "hitTest": {
      void enqueue(async () => {
        if (model === null) {
          post({ type: "hitResult", id: msg.id, area: null });
          return;
        }
        const current = model;
        try {
          current.setViewport?.(msg.viewport.width, msg.viewport.height);
          const area = await Promise.resolve(current.hitTest(msg.x, msg.y));
          post({ type: "hitResult", id: msg.id, area });
        } catch (error) {
          const wasCurrent = model === current;
          if (wasCurrent) disposeCurrentModel();
          const err = avatarErrorOf(error, "trap");
          if (wasCurrent) post({ type: "trap", code: err.code, message: err.message });
          post({ type: "hitResult", id: msg.id, area: null });
        }
      });
      break;
    }
    case "disposeModel": {
      ++loadSeq;
      void enqueue(disposeCurrentModel);
      break;
    }
    case "dispose": {
      ++loadSeq;
      void enqueue(() => {
        disposeCurrentModel();
        canvas = null;
      });
      break;
    }
  }
});
