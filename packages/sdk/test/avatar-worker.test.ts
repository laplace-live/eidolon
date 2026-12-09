// End-to-end OffscreenCanvas worker tests wiring FakeWorker to worker-entry.ts on Node.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WebGPURenderer } from "three/webgpu";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AvatarError,
  AvatarStage,
  compilePsd2liveRuntime,
  directionOf,
  directionState,
  type FrameClock,
  loadAvatarModel,
  loadPsd2liveModel,
  psd2liveRuntimeUrl,
  resolveSetup,
  terminateCanvasWorker,
} from "../src/avatar/index.ts";
import type { MainToStageWorker, StageWorkerToMain } from "../src/avatar/worker-protocol.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const PSD2LIVE_FIXTURE = new Uint8Array(
  readFileSync(resolve(ROOT, "apps/bot/test/local/fixtures/psd2live/tml.p2lrt")),
);
const VRM_FIXTURE = new Uint8Array(
  readFileSync(resolve(ROOT, "apps/bot/test/local/fixtures/vrm/test.vrm")),
);
// Minimal 12-byte Binary glTF header ("glTF", version 2, length 12) so isVrmHeader() routes into worker-entry's VRM loader.
const TRUNCATED_VRM_HEADER = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]);
const WASM_BYTES = new Uint8Array(readFileSync(psd2liveRuntimeUrl()));

class FakeClock implements FrameClock {
  #next = 1;
  readonly pending = new Map<number, (now: number) => void>();

  request = (frame: (now: number) => void): number => {
    const handle = this.#next++;
    this.pending.set(handle, frame);
    return handle;
  };

  cancel = (handle: unknown): void => {
    this.pending.delete(handle as number);
  };

  frame(now: number): void {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const fn of due) fn(now);
  }
}

class FakeWebGLContext {
  readonly UNSIGNED_INT = 0x1405;
  readonly UNSIGNED_SHORT = 0x1403;
  readonly UNSIGNED_BYTE = 0x1401;
  readonly FLOAT = 0x1406;
  readonly VERTEX_SHADER = 0x8b31;
  readonly FRAGMENT_SHADER = 0x8b30;
  readonly COMPILE_STATUS = 0x8b81;
  readonly LINK_STATUS = 0x8b82;
  readonly ARRAY_BUFFER = 0x8892;
  readonly ELEMENT_ARRAY_BUFFER = 0x8893;
  readonly STATIC_DRAW = 0x88e4;
  readonly STREAM_DRAW = 0x88e0;
  readonly TEXTURE_2D = 0x0de1;
  readonly TEXTURE0 = 0x84c0;
  readonly TEXTURE1 = 0x84c1;
  readonly RGBA = 0x1908;
  readonly TEXTURE_MIN_FILTER = 0x2801;
  readonly TEXTURE_MAG_FILTER = 0x2800;
  readonly TEXTURE_WRAP_S = 0x2802;
  readonly TEXTURE_WRAP_T = 0x2803;
  readonly NEAREST = 0x2600;
  readonly LINEAR = 0x2601;
  readonly CLAMP_TO_EDGE = 0x812f;
  readonly FRAMEBUFFER = 0x8d40;
  readonly RENDERBUFFER = 0x8d41;
  readonly COLOR_ATTACHMENT0 = 0x8ce0;
  readonly DEPTH_STENCIL_ATTACHMENT = 0x821a;
  readonly DEPTH_STENCIL = 0x84f9;
  readonly FRAMEBUFFER_COMPLETE = 0x8cd5;
  readonly UNPACK_PREMULTIPLY_ALPHA_WEBGL = 0x9241;
  readonly UNPACK_COLORSPACE_CONVERSION_WEBGL = 0x9243;
  readonly NONE = 0;
  readonly SCISSOR_TEST = 0x0c11;
  readonly STENCIL_TEST = 0x0b90;
  readonly CULL_FACE = 0x0b44;
  readonly BLEND = 0x0be2;
  readonly COLOR_BUFFER_BIT = 0x4000;
  readonly STENCIL_BUFFER_BIT = 0x0400;
  readonly CCW = 0x0901;
  readonly BACK = 0x0405;
  readonly TRIANGLES = 0x0004;
  readonly TRIANGLE_STRIP = 0x0005;
  readonly ONE = 1;
  readonly ZERO = 0;
  readonly DST_COLOR = 0x0306;
  readonly ONE_MINUS_SRC_ALPHA = 0x0303;
  readonly ALWAYS = 0x0207;
  readonly EQUAL = 0x0202;
  readonly NOTEQUAL = 0x0205;
  readonly KEEP = 0x1e00;
  readonly REPLACE = 0x1e01;

  contextLost = false;
  throwOnClear: Error | null = null;
  draws = 0;
  deletedTextures = 0;
  premultiplyAlpha = false;
  uploadedPremultiplied: boolean[] = [];
  pixelAlpha: (glX: number, glY: number) => number = () => 0;

  getExtension(name: string) {
    return name === "OES_element_index_uint" ? {} : null;
  }
  createShader() {
    return {};
  }
  shaderSource() {}
  compileShader() {}
  getShaderParameter() {
    return true;
  }
  getShaderInfoLog() {
    return "";
  }
  createProgram() {
    return {};
  }
  attachShader() {}
  bindAttribLocation() {}
  linkProgram() {}
  getProgramParameter() {
    return true;
  }
  getProgramInfoLog() {
    return "";
  }
  getUniformLocation(_program: unknown, name: string) {
    return { name };
  }
  useProgram() {}
  deleteProgram() {}
  uniform1i() {}
  uniform1f() {}
  uniform2f() {}
  uniform3f() {}
  uniform4f() {}
  enableVertexAttribArray() {}
  disableVertexAttribArray() {}
  vertexAttribPointer() {}
  createBuffer() {
    return {};
  }
  bindBuffer() {}
  bufferData() {}
  deleteBuffer() {}
  createTexture() {
    return {};
  }
  bindTexture() {}
  texParameteri() {}
  texImage2D(...args: unknown[]) {
    // 6-arg texImage2D uploads decoded ImageBitmaps; 9-arg allocates render targets.
    if (args.length === 6) this.uploadedPremultiplied.push(this.premultiplyAlpha);
  }
  copyTexSubImage2D() {}
  activeTexture() {}
  deleteTexture() {
    this.deletedTextures++;
  }
  createRenderbuffer() {
    return {};
  }
  bindRenderbuffer() {}
  renderbufferStorage() {}
  deleteRenderbuffer() {}
  createFramebuffer() {
    return {};
  }
  bindFramebuffer() {}
  framebufferTexture2D() {}
  framebufferRenderbuffer() {}
  checkFramebufferStatus() {
    return this.FRAMEBUFFER_COMPLETE;
  }
  deleteFramebuffer() {}
  pixelStorei(pname: number, param: unknown) {
    if (pname === this.UNPACK_PREMULTIPLY_ALPHA_WEBGL) {
      this.premultiplyAlpha = Boolean(param);
    }
  }
  viewport() {}
  scissor() {}
  enable() {}
  disable() {}
  colorMask() {}
  clearColor() {}
  clearStencil() {}
  clear() {
    if (this.throwOnClear !== null) throw this.throwOnClear;
    this.draws++;
  }
  frontFace() {}
  cullFace() {}
  blendFuncSeparate() {}
  stencilFunc() {}
  stencilOp() {}
  drawElements() {}
  drawArrays() {}
  isContextLost() {
    return this.contextLost;
  }
  readPixels(
    x: number,
    y: number,
    _w: number,
    _h: number,
    _format: number,
    _type: number,
    out: Uint8Array,
  ) {
    out[3] = this.pixelAlpha(x, y);
  }
}

// Intentionally omits clientWidth/clientHeight and getBoundingClientRect, matching OffscreenCanvas in a Worker.
class FakeOffscreenCanvas extends EventTarget {
  width = 300;
  height = 150;
  readonly gl = new FakeWebGLContext();
  enableWebGL = true;

  getContext(kind: string): FakeWebGLContext | null {
    if (kind === "webgl" && this.enableWebGL) return this.gl;
    return null;
  }
}

class FakeDomCanvas extends EventTarget {
  clientWidth: number;
  clientHeight: number;
  rectScale = 1;
  left: number;
  top: number;
  transferred = 0;
  readonly offscreen = new FakeOffscreenCanvas();

  constructor(width = 400, height = 500, left = 100, top = 50) {
    super();
    this.clientWidth = width;
    this.clientHeight = height;
    this.left = left;
    this.top = top;
  }

  getBoundingClientRect() {
    const w = this.clientWidth * this.rectScale;
    const h = this.clientHeight * this.rectScale;
    return {
      left: this.left,
      top: this.top,
      right: this.left + w,
      bottom: this.top + h,
      width: w,
      height: h,
      x: this.left,
      y: this.top,
      toJSON: () => ({}),
    };
  }

  transferControlToOffscreen(): OffscreenCanvas {
    if (this.transferred > 0) {
      throw new DOMException("Canvas control was already transferred", "InvalidStateError");
    }
    this.transferred++;
    return this.offscreen as unknown as OffscreenCanvas;
  }
}

let entryListener: ((event: MessageEvent<MainToStageWorker>) => void) | null = null;
let activeWorker: FakeWorker | null = null;
let prevAddEventListener: unknown;
let prevPostMessage: unknown;
let wasmModule: WebAssembly.Module;

class FakeWorker extends EventTarget {
  static instances: FakeWorker[] = [];

  readonly url: string;
  readonly options: WorkerOptions | undefined;
  readonly sent: MainToStageWorker[] = [];
  readonly received: StageWorkerToMain[] = [];
  terminated = false;
  holdLoads = false;
  holdFrames = false;
  readonly #heldToEntry: MainToStageWorker[] = [];
  readonly #heldToMain: StageWorkerToMain[] = [];

  constructor(scriptURL: string | URL, options?: WorkerOptions) {
    super();
    this.url = String(scriptURL);
    this.options = options;
    FakeWorker.instances.push(this);
    activeWorker = this;
  }

  postMessage(msg: MainToStageWorker, transfer?: Transferable[]): void {
    if (this.terminated) return;
    let delivered: MainToStageWorker = msg;
    if (transfer) {
      for (const item of transfer) {
        if (item instanceof ArrayBuffer) {
          // Really detach transferred ArrayBuffers so tests catch accidental transfer of caller buffers.
          const moved = structuredClone(item, { transfer: [item] });
          if (msg.type === "load" && msg.bytes.buffer === item) {
            delivered = { ...delivered, bytes: new Uint8Array(moved) } as MainToStageWorker;
          }
        }
      }
    }
    this.sent.push(delivered);
    activeWorker = this;
    if (this.holdLoads && delivered.type === "load") {
      this.#heldToEntry.push(delivered);
      return;
    }
    queueMicrotask(() => {
      entryListener?.(new MessageEvent("message", { data: delivered }));
    });
  }

  receiveFromEntry(msg: StageWorkerToMain): void {
    if (this.terminated) return;
    this.received.push(msg);
    if (this.holdFrames && msg.type === "frameDone") {
      this.#heldToMain.push(msg);
      return;
    }
    // Separate macrotasks mirror real Worker postMessage task boundaries.
    setImmediate(() => {
      if (!this.terminated) {
        this.dispatchEvent(new MessageEvent("message", { data: msg }));
      }
    });
  }

  releaseLoads(): void {
    this.holdLoads = false;
    for (const msg of this.#heldToEntry.splice(0)) {
      queueMicrotask(() => {
        entryListener?.(new MessageEvent("message", { data: msg }));
      });
    }
  }

  releaseFrames(): void {
    this.holdFrames = false;
    for (const msg of this.#heldToMain.splice(0)) {
      setImmediate(() => {
        if (!this.terminated) {
          this.dispatchEvent(new MessageEvent("message", { data: msg }));
        }
      });
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

async function settle(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

beforeAll(async () => {
  wasmModule = await compilePsd2liveRuntime(WASM_BYTES);
  const g = globalThis as Record<string, unknown>;
  prevAddEventListener = g.addEventListener;
  prevPostMessage = g.postMessage;
  g.addEventListener = (
    type: string,
    listener: (event: MessageEvent<MainToStageWorker>) => void,
  ) => {
    if (type === "message") entryListener = listener;
  };
  g.postMessage = (msg: StageWorkerToMain) => {
    activeWorker?.receiveFromEntry(msg);
  };
  await import("../src/avatar/worker-entry.ts");
});

afterAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.addEventListener = prevAddEventListener;
  g.postMessage = prevPostMessage;
});

beforeEach(() => {
  FakeWorker.instances = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 2048,
    height: 2048,
    close() {},
  }));
});

afterEach(async () => {
  await settle(4);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("loadAvatarModel & OffscreenCanvas worker stage", () => {
  test("rejects unrecognized bytes with AvatarError('rig') before touching canvas or spawning a worker", async () => {
    const canvas = new FakeDomCanvas();
    await expect(
      loadAvatarModel(canvas as unknown as HTMLCanvasElement, new Uint8Array([1, 2, 3, 4])),
    ).rejects.toMatchObject({
      name: "AvatarError",
      code: "rig",
    });
    expect(canvas.transferred).toBe(0);
    expect(FakeWorker.instances).toHaveLength(0);
  });

  test("rejects with AvatarError('runtime') when Worker or transferControlToOffscreen is unavailable", async () => {
    vi.stubGlobal("Worker", undefined);
    const canvasA = new FakeDomCanvas();
    await expect(
      loadAvatarModel(canvasA as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
        runtime: wasmModule,
      }),
    ).rejects.toMatchObject({
      name: "AvatarError",
      code: "runtime",
    });
    expect(canvasA.transferred).toBe(0);

    vi.stubGlobal("Worker", FakeWorker);
    const noOffscreen = new EventTarget() as unknown as HTMLCanvasElement;
    await expect(
      loadAvatarModel(noOffscreen, PSD2LIVE_FIXTURE, { runtime: wasmModule }),
    ).rejects.toMatchObject({
      name: "AvatarError",
      code: "runtime",
    });
    expect(FakeWorker.instances).toHaveLength(0);

    const alreadyTransferred = new FakeDomCanvas();
    alreadyTransferred.transferControlToOffscreen();
    await expect(
      loadAvatarModel(alreadyTransferred as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
        runtime: wasmModule,
      }),
    ).rejects.toMatchObject({
      name: "AvatarError",
      code: "runtime",
    });
    expect(FakeWorker.instances).toHaveLength(0);
  });

  test("copies model and runtime bytes so the caller's cached ArrayBuffers are never detached", async () => {
    const callerRig = new Uint8Array(PSD2LIVE_FIXTURE.byteLength);
    callerRig.set(PSD2LIVE_FIXTURE);
    const callerWasm = new Uint8Array(WASM_BYTES.byteLength);
    callerWasm.set(WASM_BYTES);
    const rigLen = callerRig.buffer.byteLength;
    const wasmLen = callerWasm.buffer.byteLength;

    const canvas = new FakeDomCanvas();
    const model = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, callerRig, {
      runtime: callerWasm,
      seed: 42,
    });
    expect(callerRig.buffer.byteLength).toBe(rigLen);
    expect(callerWasm.buffer.byteLength).toBe(wasmLen);
    expect(callerRig.subarray(0, 5)).toEqual(PSD2LIVE_FIXTURE.subarray(0, 5));
    expect(model.kind).toBe("psd2live");
    expect(FakeWorker.instances[0]?.options).toEqual({ type: "module" });
    expect(FakeWorker.instances[0]?.url).toContain("worker-entry.ts");

    terminateCanvasWorker(canvas as unknown as HTMLCanvasElement);
  });

  test("coalesces synchronous frame + alphaAt into one packet, coalesces backpressure, and hit-tests in worker", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const clock = new FakeClock();
    const canvas = new FakeDomCanvas(400, 500, 100, 50);
    // For client (300, 168) on a 400x500 canvas at (100, 50) with DPR=2:
    // local=(200, 118), fb=(800x1000), glX=400, glY=1000-1-236=763.
    canvas.offscreen.gl.pixelAlpha = (glX, glY) => (glX === 400 && glY === 763 ? 204 : 0);

    const model = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 7,
    });
    const worker = FakeWorker.instances[0]!;
    expect(model.roleParameters("AngleX")).toEqual(["ParamAngleX"]);
    expect(model.roleParameters("EyeBlink")).toEqual(["ParamEyeLOpen", "ParamEyeROpen"]);
    expect(model.roleParameters("LipSync")).toEqual(["ParamMouthOpenY"]);
    expect(model.roleParameters("toString")).toEqual([]);
    expect(model.bounds("HitAreaHead")).not.toBeNull();
    expect(model.bounds("")).toBeNull();
    expect(model.bounds("constructor")).toBeNull();

    const stage = new AvatarStage(canvas as unknown as HTMLCanvasElement, {
      clock,
      pace: 3,
      offset: 3,
      sway: 0.8,
    });
    const setup = resolveSetup(model.inventory);
    stage.show(model, setup);
    stage.wear({ poses: [], parameters: [{ id: "ParamCheek", value: 1 }], hiddenParts: [] });
    stage.direct({
      ...directionOf(directionState()),
      mood: ["happy"],
      speaking: true,
      gesture: { name: "nod", seq: 1 },
    });
    stage.mouth({ read: () => 0.65 });

    const alphaHit = stage.alphaAt(300, 168);
    const alphaMiss = stage.alphaAt(110, 60);
    clock.frame(0);

    expect(worker.sent.filter((m) => m.type === "frame")).toHaveLength(0);

    expect(await alphaHit).toBeCloseTo(204 / 255, 5);
    expect(await alphaMiss).toBe(0);

    const framesAfterFirst = worker.sent.filter(
      (m): m is Extract<MainToStageWorker, { type: "frame" }> => m.type === "frame",
    );
    expect(framesAfterFirst).toHaveLength(1);
    expect(framesAfterFirst[0]).toMatchObject({
      type: "frame",
      frameId: 1,
      expressions: ["smile"],
      ops: [
        { op: "play", clip: setup.gestures.idle, layer: 0, loop: true },
        { op: "play", clip: setup.gestures.talk, layer: 1, loop: true },
        { op: "advance", seconds: 3 },
        { op: "play", clip: setup.gestures.nod, layer: 2, priority: 2 },
      ],
      mouth: 0.65,
      pixelRatio: 2,
      viewport: { width: 400, height: 500 },
      alphaReads: [
        { id: 1, x: 200, y: 118 },
        { id: 2, x: 10, y: 10 },
      ],
    });

    // Hold frameDone for frameId=2 (50 ms * pace 3 = 0.15 s > 0.1 s) so frames 3 and 4 coalesce under backpressure.
    worker.holdFrames = true;
    clock.frame(50);
    await settle(4);
    const sentBeforeRelease = worker.sent.filter(
      (m): m is Extract<MainToStageWorker, { type: "frame" }> => m.type === "frame",
    );
    expect(sentBeforeRelease).toHaveLength(2);
    expect(sentBeforeRelease[1]?.ops).toEqual([{ op: "step", dt: expect.closeTo(0.15, 5) }]);

    stage.mouth({ read: () => 0.2 });
    stage.direct({ ...directionOf(directionState()), mood: ["sad"], speaking: false });
    clock.frame(70);
    // An unknown-only setExpressions call must leave the staged "sad" expression intact.
    model.setExpressions(["nonexistent-expression"]);
    stage.mouth({ read: () => 0.9 });
    // Starting a new gesture on a later coalesced frame must NOT apply earlier 60 ms step to the new gesture.
    stage.direct({
      ...directionOf(directionState()),
      mood: ["sad"],
      speaking: false,
      gesture: { name: "shake", seq: 2 },
    });
    clock.frame(100);
    await settle(4);
    expect(worker.sent.filter((m) => m.type === "frame")).toHaveLength(2);

    worker.releaseFrames();
    await settle(6);
    const allFrames = worker.sent.filter(
      (m): m is Extract<MainToStageWorker, { type: "frame" }> => m.type === "frame",
    );
    expect(allFrames).toHaveLength(3);
    expect(allFrames[2]).toMatchObject({
      frameId: 3,
      expressions: ["sad"],
      mouth: 0.9,
      ops: [
        { op: "play", clip: null, layer: 1 },
        { op: "step", dt: expect.closeTo(0.06, 5) },
        { op: "play", clip: setup.gestures.shake, layer: 2, priority: 2 },
        { op: "step", dt: expect.closeTo(0.09, 5) },
      ],
    });

    expect(await stage.hitTest(300, 168)).toBe("HitAreaHead");
    expect(await stage.hitTest(105, 55)).toBeNull();
    expect(await model.hitTest(300, 168)).toBe("HitAreaHead");
    expect(await model.hitTest(50, 50)).toBeNull();

    // Under CSS transform: scale(0.5), getBoundingClientRect() is 200x250 while viewport is 400x500;
    // client (200, 109) maps to local (200, 118) in viewport space.
    canvas.rectScale = 0.5;
    model.setViewport?.(400, 500);
    expect(await model.hitTest(200, 109)).toBe("HitAreaHead");
    expect(await stage.hitTest(200, 109)).toBe("HitAreaHead");
    const scaledAlpha = stage.alphaAt(200, 109);
    clock.frame(116);
    expect(await scaledAlpha).toBeCloseTo(204 / 255, 5);

    // Hiding every part refreshes WorkerAvatarModel.bounds() to null on frameDone.
    expect(model.bounds(null)).not.toBeNull();
    stage.wear({
      poses: [],
      parameters: [],
      hiddenParts: model.inventory.parts.map((p) => p.id),
    });
    clock.frame(132);
    await settle(6);
    expect(model.bounds(null)).toBeNull();

    stage.dispose();
    expect(worker.terminated).toBe(true);
    expect(worker.sent.at(-1)).toEqual({ type: "dispose" });
  });

  test("measures bounds in the worker only for the frame after a read, and keeps alpha ids per worker", async () => {
    const clock = new FakeClock();
    const canvas = new FakeDomCanvas();
    const model = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 3,
    });
    const worker = FakeWorker.instances[0]!;
    const frames = () =>
      worker.sent.filter(
        (m): m is Extract<MainToStageWorker, { type: "frame" }> => m.type === "frame",
      );
    const frameDones = () =>
      worker.received.filter(
        (m): m is Extract<StageWorkerToMain, { type: "frameDone" }> => m.type === "frameDone",
      );
    const stage = new AvatarStage(canvas as unknown as HTMLCanvasElement, { clock });
    stage.show(model, resolveSetup(model.inventory));
    clock.frame(0);
    await settle(6);
    clock.frame(16);
    await settle(6);
    expect(frames().map((f) => f.wantBounds)).toEqual([false, false]);
    expect(frameDones()).toHaveLength(2);
    expect(frameDones().every((m) => m.fullBounds === undefined && m.bounds === undefined)).toBe(
      true,
    );

    // A read returns the last snapshot (the load's) and asks the next frame, only, for a fresh one.
    expect(model.bounds(null)).not.toBeNull();
    clock.frame(32);
    await settle(6);
    expect(frames().at(-1)?.wantBounds).toBe(true);
    expect(frameDones().at(-1)).toMatchObject({
      fullBounds: expect.objectContaining({ x0: expect.any(Number) }),
      bounds: { HitAreaHead: expect.any(Object), HitAreaBody: expect.any(Object) },
    });
    clock.frame(48);
    await settle(6);
    expect(frames().at(-1)?.wantBounds).toBe(false);

    const first = stage.alphaAt(300, 300);
    clock.frame(64);
    await first;
    const firstId = frames().at(-1)?.alphaReads?.[0]?.id;
    expect(firstId).toBeGreaterThan(0);

    // A model swapped in on the same worker numbers its reads on from the last one, so a late
    // read of the model before it can't answer one of its own.
    stage.dispose();
    const swappedCanvas = new FakeDomCanvas();
    const before = await loadAvatarModel(
      swappedCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 4 },
    );
    const swapWorker = FakeWorker.instances.at(-1)!;
    const beforeRead = before.alphaAt(300, 300);
    before.draw(1, { zoom: 1, x: 0, y: 0 });
    await beforeRead;
    const after = await loadAvatarModel(
      swappedCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 5 },
    );
    expect(FakeWorker.instances.at(-1)).toBe(swapWorker);
    const afterRead = after.alphaAt(300, 300);
    swapWorker.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "alphas", alphas: [{ id: 1, alpha: 0.5 }] } satisfies StageWorkerToMain,
      }),
    );
    after.draw(1, { zoom: 1, x: 0, y: 0 });
    expect(await afterRead).not.toBe(0.5);
    const swapIds = swapWorker.sent.flatMap((m) =>
      m.type === "frame" ? (m.alphaReads ?? []).map((r) => r.id) : [],
    );
    expect(swapIds).toEqual([1, 2]);
    after.dispose();
    terminateCanvasWorker(swappedCanvas as unknown as HTMLCanvasElement);
  });

  test("carries her lean and flinch to the worker as they change, the latest of frames held back", async () => {
    const clock = new FakeClock();
    const canvas = new FakeDomCanvas();
    const model = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 8,
    });
    const worker = FakeWorker.instances.at(-1)!;
    const frames = () =>
      worker.sent.filter(
        (m): m is Extract<MainToStageWorker, { type: "frame" }> => m.type === "frame",
      );
    const stage = new AvatarStage(canvas as unknown as HTMLCanvasElement, { clock });
    stage.show(model, resolveSetup(model.inventory));
    // The stage leans a VRM model alone; a frame carries what its model is given, as it changes.
    model.lean?.(0.1, 0.02, 0.05);
    clock.frame(0);
    await settle(6);
    expect(frames().at(-1)?.lean).toEqual([0.1, 0.02, 0.05]);
    clock.frame(16);
    await settle(6);
    expect(frames().at(-1)?.lean).toBeUndefined();
    // Changed twice while frames wait on the worker, she goes upright with the next frame sent.
    worker.holdFrames = true;
    clock.frame(32);
    await settle(6);
    model.lean?.(0.2, 0, 0);
    clock.frame(48);
    model.lean?.(0, 0, 0);
    clock.frame(64);
    await settle(6);
    worker.releaseFrames();
    await settle(6);
    expect(frames().at(-1)?.lean).toEqual([0, 0, 0]);
    stage.dispose();
  });

  test("answers a frame before its alpha reads come back, so the next frame needn't wait", async () => {
    const clock = new FakeClock();
    const canvas = new FakeDomCanvas();
    vi.spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (
      this: WebGPURenderer,
    ) {
      Object.assign(this as unknown as Record<string, unknown>, {
        _initialized: true,
        backend: {},
      });
      return this;
    });
    vi.spyOn(WebGPURenderer.prototype, "setClearColor").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "setSize").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "render").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "clear").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "getRenderTarget").mockReturnValue(null);
    vi.spyOn(WebGPURenderer.prototype, "setRenderTarget").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "compileAsync").mockResolvedValue({} as never);
    vi.spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(async () => {});
    const readbacks: ((data: Uint8Array) => void)[] = [];
    vi.spyOn(WebGPURenderer.prototype, "readRenderTargetPixelsAsync").mockImplementation(
      () =>
        new Promise((resolve) => {
          readbacks.push(resolve as (data: Uint8Array) => void);
        }),
    );
    const model = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, VRM_FIXTURE, {
      forceWebGL: true,
      seed: 30,
    });
    const worker = FakeWorker.instances[0]!;
    const stage = new AvatarStage(canvas as unknown as HTMLCanvasElement, { clock });
    stage.show(model, resolveSetup(model.inventory));
    let alpha: number | null = null;
    void stage.alphaAt(300, 300).then((value) => {
      alpha = value;
    });
    clock.frame(0);
    await settle(6);
    expect(readbacks).toHaveLength(1);
    expect(worker.received.map((m) => m.type)).toEqual(["loaded", "frameDone"]);

    clock.frame(16);
    await settle(6);
    expect(worker.sent.filter((m) => m.type === "frame")).toHaveLength(2);
    expect(alpha).toBeNull();

    readbacks[0]!(new Uint8Array([0, 0, 0, 255]));
    await settle(6);
    expect(alpha).toBe(1);
    expect(worker.received.at(-1)).toEqual({ type: "alphas", alphas: [{ id: 1, alpha: 1 }] });
    stage.dispose();
  });

  test("surfaces async worker context loss ('lost') and frame traps ('trap') through AvatarStage.onError", async () => {
    const lostClock = new FakeClock();
    const lostCanvas = new FakeDomCanvas();
    const onLostError = vi.fn();
    const lostModel = await loadAvatarModel(
      lostCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 1 },
    );
    const lostStage = new AvatarStage(lostCanvas as unknown as HTMLCanvasElement, {
      clock: lostClock,
      onError: onLostError,
    });
    lostStage.show(lostModel, resolveSetup(lostModel.inventory));
    lostClock.frame(0);
    await settle(4);

    lostCanvas.offscreen.dispatchEvent(new Event("webglcontextlost"));
    await settle(4);
    expect(onLostError).toHaveBeenCalledTimes(1);
    expect(onLostError.mock.calls[0]?.[0]).toBeInstanceOf(AvatarError);
    expect(onLostError.mock.calls[0]?.[0]).toMatchObject({ code: "lost" });
    expect(lostStage.model).toBeNull();
    expect(lostClock.pending.size).toBe(0);
    lostStage.dispose();

    const trapClock = new FakeClock();
    const trapCanvas = new FakeDomCanvas();
    const onTrapError = vi.fn();
    const trapModel = await loadAvatarModel(
      trapCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 2 },
    );
    const trapStage = new AvatarStage(trapCanvas as unknown as HTMLCanvasElement, {
      clock: trapClock,
      onError: onTrapError,
    });
    trapStage.show(trapModel, resolveSetup(trapModel.inventory));
    trapCanvas.offscreen.gl.throwOnClear = new Error("driver fault");
    const pendingAlpha = trapStage.alphaAt(250, 200);
    trapClock.frame(0);

    // trap must arrive before frameDone so stage.model is already null as soon as alphaAt settles.
    expect(await pendingAlpha).toBe(0);
    expect(trapStage.model).toBeNull();
    expect(onTrapError).toHaveBeenCalledTimes(1);
    expect(onTrapError.mock.calls[0]?.[0]).toBeInstanceOf(AvatarError);
    expect(onTrapError.mock.calls[0]?.[0]).toMatchObject({
      code: "trap",
      message: "driver fault",
    });
    trapStage.dispose();
  });

  test("reuses one OffscreenCanvas worker across model swaps on the same canvas and routes VRM loads", async () => {
    const canvas = new FakeDomCanvas();
    const firstLoad = loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 10,
    });
    const worker = FakeWorker.instances[0]!;
    worker.holdLoads = true;

    const first = await firstLoad;
    expect(canvas.transferred).toBe(1);
    expect(FakeWorker.instances).toHaveLength(1);

    const superseded = loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 11,
    });
    const active = loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 12,
    });
    await expect(superseded).rejects.toMatchObject({
      name: "AvatarError",
      code: "trap",
      message: "Model load was superseded",
    });

    worker.releaseLoads();
    const second = await active;
    expect(second.kind).toBe("psd2live");
    expect(canvas.transferred).toBe(1);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(await first.alphaAt(200, 200)).toBe(0);

    await expect(
      loadAvatarModel(canvas as unknown as HTMLCanvasElement, TRUNCATED_VRM_HEADER, {
        forceWebGL: true,
      }),
    ).rejects.toMatchObject({
      name: "AvatarError",
      code: "rig",
    });
    expect(FakeWorker.instances).toHaveLength(1);

    // Full VRM success path on the same reused worker, including raycast hitTest returning null in empty bounds corners.
    const initSpy = vi.spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (
      this: WebGPURenderer,
    ) {
      Object.assign(this as unknown as Record<string, unknown>, {
        _initialized: true,
        backend: {},
      });
      return this;
    });
    const clearSpy = vi
      .spyOn(WebGPURenderer.prototype, "setClearColor")
      .mockImplementation(() => {});
    const setSizeSpy = vi.spyOn(WebGPURenderer.prototype, "setSize").mockImplementation(() => {});
    const renderSpy = vi.spyOn(WebGPURenderer.prototype, "render").mockImplementation(() => {});
    const compileSpy = vi
      .spyOn(WebGPURenderer.prototype, "compileAsync")
      .mockResolvedValue({} as never);
    const disposeSpy = vi
      .spyOn(WebGPURenderer.prototype, "dispose")
      .mockImplementation(async () => {});
    try {
      const vrmModel = await loadAvatarModel(canvas as unknown as HTMLCanvasElement, VRM_FIXTURE, {
        forceWebGL: true,
        seed: 20,
      });
      expect(vrmModel.kind).toBe("vrm");
      expect(vrmModel.inventory.expressions.map((e) => e.id)).toEqual(["happy"]);
      expect(vrmModel.bounds(null)).not.toBeNull();
      expect(FakeWorker.instances).toHaveLength(1);
      // Corner (101, 51) is inside the canvas at (100, 50) -> local (1, 1), where no VRM mesh sits.
      expect(await vrmModel.hitTest(101, 51)).toBeNull();
    } finally {
      initSpy.mockRestore();
      clearSpy.mockRestore();
      setSizeSpy.mockRestore();
      renderSpy.mockRestore();
      compileSpy.mockRestore();
      disposeSpy.mockRestore();
    }

    // String runtime URLs are fetched as given on the main thread (so relative ones resolve against
    // the page), compile there, and post a WebAssembly.Module; workers reject non-Module payloads.
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
    const fetchedUrls: string[] = [];
    let releaseSecondFetch: () => void = () => {};
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const href = String(input);
      fetchedUrls.push(href);
      if (href.endsWith("/missing.wasm")) {
        return new Response("not found", { status: 404 });
      }
      if (href.endsWith("/slow.wasm")) {
        await new Promise<void>((r) => {
          releaseSecondFetch = r;
        });
      }
      return new Response(WASM_BYTES, { status: 200 });
    });
    const relCanvas = new FakeDomCanvas();
    const relModel = await loadAvatarModel(
      relCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: "./wasm/p2l_runtime.wasm" },
    );
    expect(relModel.kind).toBe("psd2live");
    expect(fetchedUrls).toEqual(["./wasm/p2l_runtime.wasm"]);
    const relWorker = FakeWorker.instances.at(-1)!;
    const relLoad = relWorker.sent.find(
      (m): m is Extract<MainToStageWorker, { type: "load" }> => m.type === "load",
    );
    expect(relLoad?.psd2liveRuntime).toBeInstanceOf(WebAssembly.Module);

    // If a superseding load's main-thread runtime fetch/compile fails, the superseded worker model
    // must still receive disposeModel immediately rather than leaking GPU/WASM resources.
    expect(relCanvas.offscreen.gl.deletedTextures).toBe(0);
    await expect(
      loadAvatarModel(relCanvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
        runtime: "./missing.wasm",
      }),
    ).rejects.toMatchObject({ code: "runtime" });
    await settle(4);
    expect(relWorker.sent.some((m) => m.type === "disposeModel")).toBe(true);
    expect(relCanvas.offscreen.gl.deletedTextures).toBeGreaterThanOrEqual(6);

    // Terminating while main-thread runtime compilation is still awaiting rejects cleanly without posting.
    const sentCountBeforeSlow = relWorker.sent.length;
    const slowPromise = loadAvatarModel(
      relCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: "./slow.wasm" },
    );
    terminateCanvasWorker(relCanvas as unknown as HTMLCanvasElement);
    await expect(slowPromise).rejects.toMatchObject({ code: "trap" });
    releaseSecondFetch();
    await settle(4);
    expect(relWorker.sent.filter((m) => m.type === "load")).toHaveLength(1);
    expect(relWorker.sent.length).toBe(sentCountBeforeSlow + 1); // only { type: "dispose" }

    // Forged non-Module psd2liveRuntime messages sent directly to worker-entry fail closed with AvatarError("runtime").
    const badCanvas = new FakeDomCanvas();
    await loadAvatarModel(badCanvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
    });
    const badWorker = FakeWorker.instances.at(-1)!;
    const badReply = new Promise<StageWorkerToMain>((resolve) => {
      badWorker.addEventListener(
        "message",
        (ev) => resolve((ev as MessageEvent<StageWorkerToMain>).data),
        { once: true },
      );
    });
    activeWorker = badWorker;
    entryListener?.(
      new MessageEvent("message", {
        data: {
          type: "load",
          id: 999,
          bytes: PSD2LIVE_FIXTURE,
          psd2liveRuntime: "https://evil.example/p2l.wasm" as unknown as WebAssembly.Module,
          viewport: { width: 100, height: 100 },
        },
      }),
    );
    expect(await badReply).toEqual({
      type: "loadFailed",
      id: 999,
      code: "runtime",
      message: "Expected compiled PSD2Live WebAssembly.Module",
    });
    terminateCanvasWorker(badCanvas as unknown as HTMLCanvasElement);

    const clock = new FakeClock();
    const stage = new AvatarStage(canvas as unknown as HTMLCanvasElement, { clock });
    stage.dispose();
    expect(worker.terminated).toBe(true);
  });

  test("serializes overlapping worker loads on the shared OffscreenCanvas, prevents 0x0 DPR blow-up, and terminates dead workers", async () => {
    const bitmapGates: (() => void)[] = [];
    vi.stubGlobal(
      "createImageBitmap",
      () =>
        new Promise<{ width: number; height: number; close(): void }>((resolve) => {
          bitmapGates.push(() => resolve({ width: 2048, height: 2048, close() {} }));
        }),
    );

    const canvas = new FakeDomCanvas(0, 0);
    // If an in-flight worker load (activeModel still null) is superseded by a load whose main-thread
    // runtime fetch fails, disposeModel must still cancel the in-flight worker load so it frees GPU/WASM.
    vi.stubGlobal("fetch", async () => new Response("not found", { status: 404 }));
    const pendingInFlight = loadAvatarModel(
      canvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 99 },
    );
    await settle(3);
    expect(bitmapGates.length).toBeGreaterThan(0);
    const failedSuperseder = loadAvatarModel(
      canvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: "https://app.example.test/broken.wasm" },
    );
    await expect(pendingInFlight).rejects.toMatchObject({ code: "trap" });
    await expect(failedSuperseder).rejects.toMatchObject({ code: "runtime" });
    while (bitmapGates.length > 0) {
      bitmapGates.shift()!();
      await settle(2);
    }
    expect(canvas.offscreen.gl.deletedTextures).toBeGreaterThanOrEqual(6);
    canvas.offscreen.gl.uploadedPremultiplied.length = 0;

    const load1 = loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 1,
    });
    await settle(3);
    expect(bitmapGates.length).toBeGreaterThan(0);

    // Start load2 while load1 is suspended mid-loadTextures() on the shared WebGL context.
    const load2 = loadAvatarModel(canvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
      runtime: wasmModule,
      seed: 2,
    });
    await expect(load1).rejects.toMatchObject({
      code: "trap",
      message: "Model load was superseded",
    });

    while (bitmapGates.length > 0) {
      bitmapGates.shift()!();
      await settle(2);
    }
    const model = await load2;
    // Every texture upload across both loads saw UNPACK_PREMULTIPLY_ALPHA_WEBGL === true (6 + 6 pages).
    expect(canvas.offscreen.gl.uploadedPremultiplied).toHaveLength(12);
    expect(canvas.offscreen.gl.uploadedPremultiplied.every(Boolean)).toBe(true);

    // Drawing a 0x0 viewport at DPR=2 must keep OffscreenCanvas 0x0 instead of multiplying 300x150.
    const view = { zoom: 1, x: 0, y: 0 };
    model.draw(2, view);
    await settle(4);
    expect([canvas.offscreen.width, canvas.offscreen.height]).toEqual([0, 0]);
    expect(canvas.offscreen.gl.draws).toBe(0);
    terminateCanvasWorker(canvas as unknown as HTMLCanvasElement);

    // Direct loadPsd2liveModel on an OffscreenCanvas without setViewport sizes once to initialSize * DPR.
    vi.stubGlobal("createImageBitmap", async () => ({ width: 2048, height: 2048, close() {} }));
    const directOffscreen = new FakeOffscreenCanvas();
    const directModel = await loadPsd2liveModel(
      directOffscreen as unknown as OffscreenCanvas,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule, seed: 3 },
    );
    directModel.draw(2, view);
    directModel.draw(2, view);
    directModel.draw(2, view);
    expect([directOffscreen.width, directOffscreen.height]).toEqual([600, 300]);
    directModel.setViewport(0, 0);
    directModel.draw(2, view);
    expect([directOffscreen.width, directOffscreen.height]).toEqual([0, 0]);
    directModel.dispose();

    // Uncaught worker ErrorEvent terminates the broken host and rejects subsequent loads immediately.
    const deadCanvas = new FakeDomCanvas();
    const pendingDead = loadAvatarModel(
      deadCanvas as unknown as HTMLCanvasElement,
      PSD2LIVE_FIXTURE,
      { runtime: wasmModule },
    );
    const deadWorker = FakeWorker.instances.at(-1)!;
    deadWorker.holdLoads = true;
    const errEvent = Object.assign(new Event("error"), { message: "worker script blocked" });
    deadWorker.dispatchEvent(errEvent);
    await expect(pendingDead).rejects.toMatchObject({
      code: "runtime",
      message: "worker script blocked",
    });
    expect(deadWorker.terminated).toBe(true);
    await expect(
      loadAvatarModel(deadCanvas as unknown as HTMLCanvasElement, PSD2LIVE_FIXTURE, {
        runtime: wasmModule,
      }),
    ).rejects.toMatchObject({ code: "runtime" });
  });
});
