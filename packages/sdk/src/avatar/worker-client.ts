// Main-thread AvatarModel proxy and per-HTMLCanvasElement OffscreenCanvas worker host.
import type { Bounds, View } from "./framing.ts";
import {
  AvatarError,
  type AvatarErrorCode,
  type AvatarModel,
  avatarErrorOf,
  type CharacterModelKind,
  isPsd2liveHeader,
  type ModelInventory,
  type ModelOutfitLike,
  type ParameterHold,
  type ViewportSize,
} from "./model.ts";
import { compilePsd2liveRuntime, type Psd2liveRuntimeSource } from "./psd2live/runtime.ts";
import type {
  MainToStageWorker,
  StageAlphaRead,
  StageTimelineOp,
  StageWorkerToMain,
} from "./worker-protocol.ts";

export interface LoadAvatarModelOptions {
  readonly runtime?: Psd2liveRuntimeSource;
  readonly seed?: number;
  readonly forceWebGL?: boolean;
}

// AvatarStage clamps wall-clock dt to 0.1 s and scales by pace (up to 4); cap only backpressure accumulation.
const MAX_COALESCED_STEP_S = 0.4;
const DEFAULT_VIEW: View = { zoom: 1, x: 0, y: 0 };

function measureCanvasViewport(canvas: HTMLCanvasElement): ViewportSize {
  if (canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    return { width: canvas.clientWidth, height: canvas.clientHeight };
  }
  if (typeof canvas.getBoundingClientRect === "function") {
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { width: rect.width, height: rect.height };
    }
  }
  return { width: canvas.clientWidth || 0, height: canvas.clientHeight || 0 };
}

function resolvePageUrl(source: string): string {
  const base =
    typeof document !== "undefined" && typeof document.baseURI === "string" && document.baseURI
      ? document.baseURI
      : typeof location !== "undefined" && typeof location.href === "string" && location.href
        ? location.href
        : undefined;
  if (base !== undefined) {
    try {
      return new URL(source, base).href;
    } catch {}
  }
  return source;
}

function resolveRuntimeSource(
  source: Psd2liveRuntimeSource | undefined,
): Psd2liveRuntimeSource | undefined {
  return typeof source === "string" ? resolvePageUrl(source) : source;
}

interface StagedMutations {
  expressions?: readonly string[];
  outfit?: { readonly value: ModelOutfitLike | null };
  holds?: readonly ParameterHold[];
  lookStrength?: { readonly strength: number; readonly sway?: number };
  ops: StageTimelineOp[];
  stepTotal: number;
}

interface PendingFrame extends StagedMutations {
  mouth: number;
  lookAt: readonly [number, number];
  pixelRatio: number;
  view: View;
  viewport: ViewportSize;
  alphaReads: StageAlphaRead[];
}

interface PendingLoad {
  readonly resolve: (model: AvatarModel) => void;
  readonly reject: (error: AvatarError) => void;
}

function emptyMutations(): StagedMutations {
  return { ops: [], stepTotal: 0 };
}

function appendStepOp(ops: StageTimelineOp[], dt: number): void {
  if (!(dt > 0)) return;
  const last = ops.at(-1);
  if (last?.op === "step") {
    ops[ops.length - 1] = { op: "step", dt: last.dt + dt };
  } else {
    ops.push({ op: "step", dt });
  }
}

function appendTimelineOps(
  target: PendingFrame,
  incoming: readonly StageTimelineOp[],
  batchStep: number,
): void {
  const cap = Math.max(MAX_COALESCED_STEP_S, target.stepTotal, batchStep);
  for (const op of incoming) {
    if (op.op === "step") {
      const budget = Math.max(0, cap - target.stepTotal);
      const allowed = Math.min(op.dt, budget);
      if (allowed > 0) {
        appendStepOp(target.ops, allowed);
        target.stepTotal += allowed;
      }
    } else if (op.op === "advance") {
      const last = target.ops.at(-1);
      if (last?.op === "advance") {
        target.ops[target.ops.length - 1] = { op: "advance", seconds: last.seconds + op.seconds };
      } else {
        target.ops.push(op);
      }
    } else {
      target.ops.push(op);
    }
  }
}

class WorkerAvatarModel implements AvatarModel {
  readonly kind: CharacterModelKind;
  readonly inventory: ModelInventory;
  readonly #host: CanvasWorkerHost;
  readonly #loadId: number;
  readonly #roles: Readonly<Record<string, readonly string[]>>;
  readonly #knownExpressions: ReadonlySet<string>;
  #fullBounds: Bounds | null;
  #bounds: Readonly<Record<string, Bounds | null>>;
  #viewport: ViewportSize | null = null;
  #mutations: StagedMutations = emptyMutations();
  #mouth = 0;
  #lookAt: readonly [number, number] = [0, 0];
  #lastPixelRatio = 1;
  #lastView: View = DEFAULT_VIEW;
  #queuedFrame: PendingFrame | null = null;
  #inFlightFrameId: number | null = null;
  #flushScheduled = false;
  #nextFrameId = 1;
  #nextAlphaId = 1;
  #nextHitId = 1;
  readonly #alphaWaiters = new Map<number, (alpha: number) => void>();
  readonly #hitWaiters = new Map<number, (area: string | null) => void>();
  #trapHandler: ((error: AvatarError) => void) | null = null;
  #trapped: AvatarError | null = null;
  #disposed = false;

  constructor(
    host: CanvasWorkerHost,
    loadId: number,
    kind: CharacterModelKind,
    inventory: ModelInventory,
    roles: Readonly<Record<string, readonly string[]>>,
    fullBounds: Bounds | null,
    bounds: Readonly<Record<string, Bounds | null>>,
  ) {
    this.#host = host;
    this.#loadId = loadId;
    this.kind = kind;
    this.inventory = inventory;
    this.#roles = roles;
    this.#fullBounds = fullBounds;
    this.#bounds = bounds;
    this.#knownExpressions = new Set(inventory.expressions.map(({ id }) => id));
  }

  setExpressions(ids: readonly string[]): void {
    if (this.#disposed) return;
    if (ids.length > 0 && !ids.some((id) => this.#knownExpressions.has(id))) return;
    this.#mutations.expressions = [...ids];
  }

  play(
    clip: string | null,
    layer: 0 | 1 | 2,
    o?: { readonly loop?: boolean; readonly priority?: number },
  ): void {
    if (this.#disposed) return;
    this.#mutations.ops.push({
      op: "play",
      clip,
      layer,
      ...(o?.loop !== undefined ? { loop: o.loop } : {}),
      ...(o?.priority !== undefined ? { priority: o.priority } : {}),
    });
  }

  mouth(level: number): void {
    if (this.#disposed) return;
    this.#mouth = Number.isFinite(level) ? Math.min(Math.max(level, 0), 1) : 0;
  }

  lookAt(x: number, y: number): void {
    if (this.#disposed) return;
    this.#lookAt = [
      Number.isFinite(x) ? Math.min(Math.max(x, -1), 1) : 0,
      Number.isFinite(y) ? Math.min(Math.max(y, -1), 1) : 0,
    ];
  }

  lookStrength(strength: number, o?: { readonly sway?: number }): void {
    if (this.#disposed) return;
    this.#mutations.lookStrength =
      o?.sway === undefined ? { strength } : { strength, sway: o.sway };
  }

  advance(seconds: number): void {
    if (this.#disposed || !Number.isFinite(seconds) || !(seconds > 0)) return;
    const last = this.#mutations.ops.at(-1);
    if (last?.op === "advance") {
      this.#mutations.ops[this.#mutations.ops.length - 1] = {
        op: "advance",
        seconds: last.seconds + seconds,
      };
    } else {
      this.#mutations.ops.push({ op: "advance", seconds });
    }
  }

  roleParameters(role: string): readonly string[] {
    return Object.hasOwn(this.#roles, role) ? (this.#roles[role] ?? []) : [];
  }

  wear(outfit: ModelOutfitLike | null): void {
    if (this.#disposed) return;
    this.#mutations.outfit = { value: outfit };
  }

  hold(holds: readonly ParameterHold[]): void {
    if (this.#disposed) return;
    this.#mutations.holds = [...holds];
  }

  bounds(area?: string | null): Bounds | null {
    if (this.#disposed) return null;
    if (area === undefined || area === null) return this.#fullBounds;
    return Object.hasOwn(this.#bounds, area) ? (this.#bounds[area] ?? null) : null;
  }

  setViewport(width: number, height: number): void {
    this.#viewport =
      Number.isFinite(width) && Number.isFinite(height) && width >= 0 && height >= 0
        ? { width, height }
        : null;
  }

  update(dt: number): void {
    if (this.#disposed) return;
    if (Number.isFinite(dt) && dt > 0) {
      appendStepOp(this.#mutations.ops, dt);
      this.#mutations.stepTotal += dt;
    }
  }

  draw(pixelRatio: number, view: View): void {
    if (this.#disposed || !this.#isActive()) return;
    this.#lastPixelRatio = pixelRatio;
    this.#lastView = view;
    const batch = this.#mutations;
    this.#mutations = emptyMutations();
    this.#coalesce(batch, pixelRatio, view);
    this.#scheduleFlush();
  }

  hitTest(clientX: number, clientY: number): Promise<string | null> {
    if (this.#disposed || !this.#isActive()) return Promise.resolve(null);
    const local = this.#localPoint(clientX, clientY);
    if (local === null) return Promise.resolve(null);
    const id = this.#nextHitId++;
    const { x, y, viewport } = local;
    return new Promise<string | null>((resolve) => {
      this.#hitWaiters.set(id, resolve);
      this.#host.post({ type: "hitTest", id, x, y, viewport });
    });
  }

  alphaAt(clientX: number, clientY: number): Promise<number> {
    if (this.#disposed || !this.#isActive()) return Promise.resolve(0);
    const local = this.#localPoint(clientX, clientY);
    if (local === null) return Promise.resolve(0);
    const id = this.#nextAlphaId++;
    const { x, y } = local;
    if (this.#queuedFrame === null) {
      // If called outside a synchronous draw() turn, piggyback on a zero-step frame at the last view.
      const batch = this.#mutations;
      this.#mutations = emptyMutations();
      this.#coalesce(batch, this.#lastPixelRatio, this.#lastView);
    }
    this.#queuedFrame!.alphaReads.push({ id, x, y });
    this.#scheduleFlush();
    return new Promise<number>((resolve) => {
      this.#alphaWaiters.set(id, resolve);
    });
  }

  onTrap(handler: (error: AvatarError) => void): void {
    this.#trapHandler = handler;
    if (this.#trapped !== null) {
      const error = this.#trapped;
      this.#trapped = null;
      handler(error);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const wasActive = this.#isActive();
    this.#settlePending();
    if (wasActive) {
      this.#host.activeModel = null;
      this.#host.hasWorkerModel = false;
      this.#host.post({ type: "disposeModel" });
    }
  }

  detachFromWorker(): void {
    this.#disposed = true;
    this.#settlePending();
  }

  handleFrameDone(
    frameId: number,
    fullBounds: Bounds | null | undefined,
    bounds: Readonly<Record<string, Bounds | null>> | undefined,
    alphas: readonly { readonly id: number; readonly alpha: number }[] | undefined,
  ): void {
    if (this.#inFlightFrameId === frameId) {
      this.#inFlightFrameId = null;
    }
    if (!this.#disposed) {
      if (fullBounds !== undefined) this.#fullBounds = fullBounds;
      if (bounds !== undefined) this.#bounds = bounds;
    }
    if (alphas !== undefined) {
      for (const { id, alpha } of alphas) {
        const done = this.#alphaWaiters.get(id);
        if (done !== undefined) {
          this.#alphaWaiters.delete(id);
          done(this.#disposed ? 0 : alpha);
        }
      }
    }
    if (!this.#disposed && this.#inFlightFrameId === null && this.#queuedFrame !== null) {
      this.#scheduleFlush();
    }
  }

  handleHitResult(id: number, area: string | null): void {
    const done = this.#hitWaiters.get(id);
    if (done === undefined) return;
    this.#hitWaiters.delete(id);
    done(this.#disposed ? null : area);
  }

  handleTrap(error: AvatarError): void {
    if (this.#disposed && this.#trapHandler === null) return;
    this.#disposed = true;
    this.#settlePending();
    if (this.#trapHandler !== null) {
      this.#trapHandler(error);
    } else {
      this.#trapped = error;
    }
  }

  #isActive(): boolean {
    return !this.#host.terminated && this.#host.activeLoadId === this.#loadId;
  }

  #currentViewport(): ViewportSize {
    return this.#viewport ?? measureCanvasViewport(this.#host.canvas);
  }

  #localPoint(
    clientX: number,
    clientY: number,
  ): { readonly x: number; readonly y: number; readonly viewport: ViewportSize } | null {
    const hasRect = typeof this.#host.canvas.getBoundingClientRect === "function";
    const rect = hasRect ? this.#host.canvas.getBoundingClientRect() : null;
    const cw = this.#host.canvas.clientWidth;
    const ch = this.#host.canvas.clientHeight;
    const viewport =
      this.#viewport ??
      (cw > 0 && ch > 0
        ? { width: cw, height: ch }
        : rect !== null && rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : { width: cw || 0, height: ch || 0 });
    if (!(viewport.width > 0 && viewport.height > 0)) return null;
    if (rect !== null) {
      const scaleX = rect.width > 0 ? viewport.width / rect.width : 1;
      const scaleY = rect.height > 0 ? viewport.height / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
        viewport,
      };
    }
    return { x: clientX, y: clientY, viewport };
  }

  #coalesce(batch: StagedMutations, pixelRatio: number, view: View): void {
    const viewport = this.#currentViewport();
    const existing = this.#queuedFrame;
    if (existing === null) {
      this.#queuedFrame = {
        expressions: batch.expressions,
        outfit: batch.outfit,
        holds: batch.holds,
        lookStrength: batch.lookStrength,
        mouth: this.#mouth,
        lookAt: this.#lookAt,
        ops: batch.ops,
        stepTotal: batch.stepTotal,
        pixelRatio,
        view,
        viewport,
        alphaReads: [],
      };
      return;
    }
    if (batch.outfit !== undefined) existing.outfit = batch.outfit;
    if (batch.lookStrength !== undefined) existing.lookStrength = batch.lookStrength;
    if (batch.expressions !== undefined) existing.expressions = batch.expressions;
    if (batch.holds !== undefined) existing.holds = batch.holds;
    existing.mouth = this.#mouth;
    existing.lookAt = this.#lookAt;
    appendTimelineOps(existing, batch.ops, batch.stepTotal);
    existing.pixelRatio = pixelRatio;
    existing.view = view;
    existing.viewport = viewport;
  }

  readonly #flushMicrotask = (): void => {
    this.#flushScheduled = false;
    this.#flushFrame();
  };

  // Deferring postMessage to the end of the turn lets AvatarStage.#frame attach synchronous
  // alphaAt() reads from right after draw() onto the same single frame message.
  #scheduleFlush(): void {
    if (this.#flushScheduled || this.#inFlightFrameId !== null || this.#queuedFrame === null) {
      return;
    }
    this.#flushScheduled = true;
    queueMicrotask(this.#flushMicrotask);
  }

  #flushFrame(): void {
    if (
      this.#disposed ||
      !this.#isActive() ||
      this.#inFlightFrameId !== null ||
      this.#queuedFrame === null
    ) {
      return;
    }
    const frame = this.#queuedFrame;
    this.#queuedFrame = null;
    const frameId = this.#nextFrameId++;
    this.#inFlightFrameId = frameId;
    const msg: MainToStageWorker = {
      type: "frame",
      frameId,
      ...(frame.expressions !== undefined ? { expressions: frame.expressions } : {}),
      ...(frame.outfit !== undefined ? { outfit: frame.outfit } : {}),
      ...(frame.holds !== undefined ? { holds: frame.holds } : {}),
      ...(frame.lookStrength !== undefined ? { lookStrength: frame.lookStrength } : {}),
      mouth: frame.mouth,
      lookAt: frame.lookAt,
      ...(frame.ops.length > 0 ? { ops: frame.ops } : {}),
      pixelRatio: frame.pixelRatio,
      view: frame.view,
      viewport: frame.viewport,
      ...(frame.alphaReads.length > 0 ? { alphaReads: frame.alphaReads } : {}),
    };
    this.#host.post(msg);
  }

  #settlePending(): void {
    this.#queuedFrame = null;
    this.#inFlightFrameId = null;
    for (const done of this.#alphaWaiters.values()) done(0);
    this.#alphaWaiters.clear();
    for (const done of this.#hitWaiters.values()) done(null);
    this.#hitWaiters.clear();
  }
}

class CanvasWorkerHost {
  readonly canvas: HTMLCanvasElement;
  readonly worker: Worker;
  nextId = 1;
  activeLoadId = 0;
  activeModel: WorkerAvatarModel | null = null;
  hasWorkerModel = false;
  readonly pendingLoads = new Map<number, PendingLoad>();
  terminated = false;

  constructor(canvas: HTMLCanvasElement, offscreen: OffscreenCanvas, worker: Worker) {
    this.canvas = canvas;
    this.worker = worker;
    worker.addEventListener("message", this.#onMessage);
    worker.addEventListener("error", this.#onError);
    worker.addEventListener("messageerror", this.#onMessageError);
    worker.postMessage({ type: "init", canvas: offscreen } satisfies MainToStageWorker, [
      offscreen,
    ]);
  }

  post(msg: MainToStageWorker, transfer?: Transferable[]): void {
    if (this.terminated) return;
    if (transfer !== undefined) this.worker.postMessage(msg, transfer);
    else this.worker.postMessage(msg);
  }

  load(bytes: Uint8Array, o: LoadAvatarModelOptions): Promise<AvatarModel> {
    const id = this.nextId++;
    this.activeLoadId = id;
    this.#resetActive("Model load was superseded");

    // Copy caller bytes so shared caches (e.g. React Query ArrayBuffer) are never detached by transfer.
    const payload = new Uint8Array(bytes.byteLength);
    payload.set(bytes);
    const viewport = measureCanvasViewport(this.canvas);
    const isPsd2live = isPsd2liveHeader(payload);
    const runtimeSource = isPsd2live ? resolveRuntimeSource(o.runtime) : undefined;

    return new Promise<AvatarModel>((resolve, reject) => {
      this.pendingLoads.set(id, { resolve, reject });
      const postLoad = (psd2liveRuntime: WebAssembly.Module | undefined): void => {
        const msg: MainToStageWorker = {
          type: "load",
          id,
          bytes: payload,
          ...(o.seed !== undefined ? { seed: o.seed } : {}),
          ...(psd2liveRuntime !== undefined ? { psd2liveRuntime } : {}),
          ...(o.forceWebGL !== undefined ? { forceWebGL: o.forceWebGL } : {}),
          viewport,
        };
        try {
          this.hasWorkerModel = true;
          this.post(msg, [payload.buffer]);
        } catch (error) {
          this.hasWorkerModel = false;
          if (!this.pendingLoads.delete(id)) return;
          reject(avatarErrorOf(error, "runtime"));
        }
      };

      if (!isPsd2live) {
        postLoad(undefined);
        return;
      }
      if (runtimeSource instanceof WebAssembly.Module) {
        postLoad(runtimeSource);
        return;
      }
      // Compile on the main thread so pages share one cached WebAssembly.Module across stage workers.
      void compilePsd2liveRuntime(runtimeSource).then(
        (mod) => {
          if (this.terminated || this.activeLoadId !== id || !this.pendingLoads.has(id)) return;
          postLoad(mod);
        },
        (error) => {
          if (!this.pendingLoads.delete(id)) return;
          reject(avatarErrorOf(error, "runtime"));
        },
      );
    });
  }

  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.activeLoadId++;
    this.#resetActive("Avatar stage was disposed");
    this.worker.removeEventListener("message", this.#onMessage);
    this.worker.removeEventListener("error", this.#onError);
    this.worker.removeEventListener("messageerror", this.#onMessageError);
    try {
      this.worker.postMessage({ type: "dispose" } satisfies MainToStageWorker);
    } catch {}
    this.worker.terminate();
  }

  #resetActive(reason: string): void {
    const needDispose = this.activeModel !== null || this.hasWorkerModel;
    this.hasWorkerModel = false;
    if (this.activeModel !== null) {
      const prev = this.activeModel;
      this.activeModel = null;
      prev.detachFromWorker();
    }
    if (needDispose) {
      this.post({ type: "disposeModel" });
    }
    for (const waiter of this.pendingLoads.values()) {
      waiter.reject(new AvatarError("trap", reason));
    }
    this.pendingLoads.clear();
  }

  #failWorker(loadCode: AvatarErrorCode, message: string): void {
    if (this.terminated) return;
    const pending = [...this.pendingLoads.values()];
    this.pendingLoads.clear();
    const model = this.activeModel;
    this.activeModel = null;
    hosts.delete(this.canvas);
    this.terminate();
    for (const waiter of pending) {
      waiter.reject(new AvatarError(loadCode, message));
    }
    model?.handleTrap(new AvatarError("trap", message));
  }

  readonly #onMessage = (event: MessageEvent<StageWorkerToMain>): void => {
    if (this.terminated) return;
    const msg = event.data;
    switch (msg.type) {
      case "loaded": {
        const waiter = this.pendingLoads.get(msg.id);
        this.pendingLoads.delete(msg.id);
        if (waiter === undefined || msg.id !== this.activeLoadId) return;
        const model = new WorkerAvatarModel(
          this,
          msg.id,
          msg.kind,
          msg.inventory,
          msg.roles,
          msg.fullBounds,
          msg.bounds,
        );
        this.activeModel = model;
        waiter.resolve(model);
        break;
      }
      case "loadFailed": {
        if (msg.id === this.activeLoadId) this.hasWorkerModel = false;
        const waiter = this.pendingLoads.get(msg.id);
        this.pendingLoads.delete(msg.id);
        waiter?.reject(new AvatarError(msg.code, msg.message));
        break;
      }
      case "frameDone": {
        this.activeModel?.handleFrameDone(msg.frameId, msg.fullBounds, msg.bounds, msg.alphas);
        break;
      }
      case "hitResult": {
        this.activeModel?.handleHitResult(msg.id, msg.area);
        break;
      }
      case "trap": {
        this.hasWorkerModel = false;
        const model = this.activeModel;
        this.activeModel = null;
        model?.handleTrap(new AvatarError(msg.code, msg.message));
        break;
      }
    }
  };

  readonly #onError = (event: ErrorEvent): void => {
    this.#failWorker("runtime", event.message || "Avatar stage worker failed");
  };

  readonly #onMessageError = (): void => {
    this.#failWorker("trap", "Avatar stage worker message could not be deserialized");
  };
}

const hosts = new WeakMap<HTMLCanvasElement, CanvasWorkerHost>();

function getOrCreateHost(canvas: HTMLCanvasElement): CanvasWorkerHost {
  const existing = hosts.get(canvas);
  if (existing !== undefined && !existing.terminated) return existing;
  if (
    typeof Worker !== "function" ||
    canvas == null ||
    typeof canvas.transferControlToOffscreen !== "function"
  ) {
    throw new AvatarError("runtime", "OffscreenCanvas worker rendering is not available");
  }
  let offscreen: OffscreenCanvas;
  try {
    offscreen = canvas.transferControlToOffscreen();
  } catch (error) {
    throw avatarErrorOf(error, "runtime");
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker-entry.ts", import.meta.url), { type: "module" });
  } catch (error) {
    throw avatarErrorOf(error, "runtime");
  }
  const host = new CanvasWorkerHost(canvas, offscreen, worker);
  hosts.set(canvas, host);
  return host;
}

export async function loadWorkerAvatarModel(
  canvas: HTMLCanvasElement,
  bytes: Uint8Array,
  o: LoadAvatarModelOptions = {},
): Promise<AvatarModel> {
  return getOrCreateHost(canvas).load(bytes, o);
}

export function terminateCanvasWorker(canvas: HTMLCanvasElement): void {
  const host = hosts.get(canvas);
  if (host === undefined) return;
  hosts.delete(canvas);
  host.terminate();
}
