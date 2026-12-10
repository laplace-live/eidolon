// Dedicated OffscreenCanvas worker driving a 2D (.p2lrt) or 3D (.vrm) AvatarModel off the main thread.
import type { Bounds } from "./framing.ts";
import { AvatarError, type AvatarModel, avatarErrorOf, isPsd2liveHeader } from "./model.ts";
import { instantiatePsd2liveModel } from "./psd2live/model.ts";
import { serialQueue } from "./serial.ts";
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
/** The bytes of the motions the model knows, kept so a list naming them again needn't resend them. */
let motionBytes = new Map<string, Uint8Array>();
let loadSeq = 0;
// Serializes loads, frame draws, hit tests, and model teardown.
const enqueue = serialQueue();

function disposeQuietly(target: AvatarModel): void {
  try {
    target.dispose();
  } catch {}
}

function disposeCurrentModel(): void {
  const prev = model;
  model = null;
  motionBytes = new Map();
  if (prev !== null) disposeQuietly(prev);
}

/** Drops a model that failed while it was still the one shown, and tells the main thread. */
function trap(failed: AvatarModel, error: unknown): void {
  if (model !== failed) return;
  disposeCurrentModel();
  const err = avatarErrorOf(error, "trap");
  post({ type: "trap", code: err.code, message: err.message });
}

// Outside handleLoad, so the handler doesn't hold its load message's bytes for the model's life.
function forwardTraps(ready: AvatarModel): void {
  ready.onTrap?.((error) => trap(ready, error));
}

async function loadModelOnSurface(
  surface: OffscreenCanvas,
  msg: Extract<MainToStageWorker, { type: "load" }>,
): Promise<AvatarModel> {
  if (isPsd2liveHeader(msg.bytes)) {
    // The main thread compiles the runtime once for every stage worker on the page.
    if (!(msg.psd2liveRuntime instanceof WebAssembly.Module)) {
      throw new AvatarError("runtime", "Expected compiled PSD2Live WebAssembly.Module");
    }
    return instantiatePsd2liveModel(surface, msg.bytes, msg.psd2liveRuntime, msg.seed);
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
        disposeQuietly(loaded);
        return;
      }
      const ready = loaded;
      model = ready;
      forwardTraps(ready);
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
        disposeQuietly(loaded);
      }
      if (seq !== loadSeq) return;
      const err = avatarErrorOf(error, "webgl");
      post({ type: "loadFailed", id: msg.id, code: err.code, message: err.message });
    }
  });
}

/**
 * Draws a frame, then snapshots bounds if asked and starts its alpha reads: right after the draw,
 * before the canvas swaps buffers at the task's end.
 */
function applyFrame(
  current: AvatarModel,
  msg: Extract<MainToStageWorker, { type: "frame" }>,
): {
  readonly snapshot: ReturnType<typeof snapshotBounds> | undefined;
  readonly reads: readonly Promise<number>[];
} {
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
  if (msg.lean !== undefined) current.lean?.(msg.lean[0], msg.lean[1], msg.lean[2]);
  current.lookAt(msg.lookAt[0], msg.lookAt[1]);
  current.mouth(msg.mouth);
  let stepped = false;
  for (const entry of msg.ops ?? []) {
    if (entry.op === "play") {
      current.play(entry.clip, entry.layer, {
        loop: entry.loop,
        priority: entry.priority,
        fade: entry.fade,
        mirror: entry.mirror,
        seat: entry.seat,
        plant: entry.plant,
      });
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
  current.draw(msg.pixelRatio, msg.view);
  const snapshot = msg.wantBounds ? snapshotBounds(current) : undefined;
  // A read that throws fails with the others, as one rejection.
  const reads = (msg.alphaReads ?? []).map(async (r) => current.alphaAt(r.x, r.y));
  return { snapshot, reads };
}

async function postAlphas(
  current: AvatarModel,
  requested: readonly StageAlphaRead[],
  reads: readonly Promise<number>[],
): Promise<void> {
  let alphas: readonly number[];
  try {
    alphas = await Promise.all(reads);
  } catch (error) {
    trap(current, error);
    alphas = [];
  }
  post({ type: "alphas", alphas: requested.map((r, i) => ({ id: r.id, alpha: alphas[i] ?? 0 })) });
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
      void enqueue(() => {
        const requested = msg.alphaReads ?? [];
        if (model === null) {
          post({ type: "frameDone", frameId: msg.frameId });
          if (requested.length > 0) {
            post({ type: "alphas", alphas: requested.map((r) => ({ id: r.id, alpha: 0 })) });
          }
          return;
        }
        const current = model;
        let frame: ReturnType<typeof applyFrame>;
        try {
          frame = applyFrame(current, msg);
        } catch (error) {
          trap(current, error);
          post({ type: "frameDone", frameId: msg.frameId });
          return;
        }
        post({ type: "frameDone", frameId: msg.frameId, ...frame.snapshot });
        // Outside the queue: the next frame draws while these read back.
        if (requested.length > 0) void postAlphas(current, requested, frame.reads);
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
          const area = await current.hitTest(msg.x, msg.y);
          post({ type: "hitResult", id: msg.id, area });
        } catch (error) {
          trap(current, error);
          post({ type: "hitResult", id: msg.id, area: null });
        }
      });
      break;
    }
    case "motions": {
      void enqueue(() => {
        const current = model;
        if (current === null) return;
        const next = new Map<string, Uint8Array>();
        for (const { id, bytes } of msg.motions) {
          const known = bytes ?? motionBytes.get(id);
          if (known !== undefined) next.set(id, known);
        }
        motionBytes = next;
        try {
          current.motions?.([...next].map(([id, bytes]) => ({ id, bytes })));
        } catch (error) {
          trap(current, error);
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
