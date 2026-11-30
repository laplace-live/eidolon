// Uploads decoded VRM ImageBitmaps to WebGPU in 2 MiB horizontal strips, a window of them in flight
// so Dawn recycles staging buffers instead of mapping whole atlases, and closes each bitmap once its
// strips land. Also reads one pixel of a WebGPU canvas back.
import { type Material, type Object3D, SRGBColorSpace, Texture } from "three";
import { serialQueue } from "../serial.ts";

export const UPLOAD_STRIP_BYTES = 2 * 1024 * 1024;
/**
 * Strips copying at once, across textures (32 MiB of staging). A 110 MB VRM's 966 strips took
 * 0.7 s one at a time and 0.4 s with 16; 32 and 64 slowed the shader compile that runs alongside.
 */
export const UPLOAD_WINDOW = 16;

type GpuPixelFormat = "rgba8unorm" | "rgba8unorm-srgb";

const COPY_SRC = 0x01;
const COPY_DST = 0x02;
const TEXTURE_BINDING = 0x04;
const RENDER_ATTACHMENT = 0x10;
const USAGE = TEXTURE_BINDING | COPY_SRC | COPY_DST | RENDER_ATTACHMENT;
const BUFFER_MAP_READ = 0x01;
const BUFFER_COPY_DST = 0x08;
const MAP_READ = 0x01;

export interface GpuTextureSpec {
  readonly srgb: boolean;
  readonly premultiplied: boolean;
  readonly mipmaps: boolean;
  readonly label?: string;
}

export interface GpuTextureLike {
  readonly width: number;
  readonly height: number;
  readonly format?: string;
  readonly mipLevelCount?: number;
  readonly label?: string;
  createView?(descriptor?: {
    readonly baseMipLevel?: number;
    readonly mipLevelCount?: number;
  }): any;
  destroy(): void;
}

export interface GpuDeviceLike {
  createTexture(descriptor: {
    label?: string;
    size: [number, number];
    format: GpuPixelFormat;
    mipLevelCount: number;
    usage: number;
  }): GpuTextureLike;
  createShaderModule(descriptor: { label?: string; code: string }): any;
  createSampler(descriptor: { minFilter: "linear" }): any;
  createRenderPipeline(descriptor: {
    label?: string;
    layout: "auto";
    vertex: { module: any; entryPoint: string };
    fragment: { module: any; entryPoint: string; targets: [{ format: GpuPixelFormat }] };
  }): { getBindGroupLayout(index: number): any };
  createBindGroup(descriptor: { layout: any; entries: { binding: number; resource: any }[] }): any;
  createBuffer(descriptor: { size: number; usage: number }): GpuBufferLike;
  createCommandEncoder(descriptor?: { label?: string }): {
    beginRenderPass(descriptor: {
      colorAttachments: [{ view: any; loadOp: "clear"; storeOp: "store" }];
    }): {
      setPipeline(pipeline: any): void;
      setBindGroup(index: number, bindGroup: any): void;
      draw(vertexCount: number): void;
      end(): void;
    };
    copyTextureToBuffer(
      source: { texture: any; origin: { x: number; y: number } },
      destination: { buffer: GpuBufferLike; bytesPerRow: number },
      copySize: { width: number; height: number },
    ): void;
    finish(): any;
  };
  readonly queue: {
    copyExternalImageToTexture(
      source: { source: ImageBitmap; origin: [number, number] },
      destination: {
        texture: any;
        origin: [number, number];
        premultipliedAlpha: boolean;
      },
      copySize: [number, number],
    ): void;
    onSubmittedWorkDone(): Promise<unknown>;
    submit(commandBuffers: any[]): void;
  };
  readonly lost?: Promise<{ readonly reason?: string }>;
}

export interface GpuBufferLike {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  destroy(): void;
}

/** A WebGPU canvas's context: its current texture is the frame drawn in this task. */
export interface GpuCanvasContextLike {
  getCurrentTexture(): any;
}

export interface GpuTextures {
  /** Makes `image`'s texture at once and copies its pixels in; `done` settles once they're in. */
  upload(
    image: ImageBitmap,
    spec: GpuTextureSpec,
    keep?: boolean,
  ): { readonly texture: GpuTextureLike; readonly done: Promise<void> };
  release(textures: readonly GpuTextureLike[]): void;
}

const closedBitmaps = new WeakSet<ImageBitmap>();

export function closeBitmapOnce(image: ImageBitmap): void {
  if (closedBitmaps.has(image)) return;
  closedBitmaps.add(image);
  image.close();
}

export function mipLevelsOf(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}

export function uploadStrips(rowBytes: number, rowCount: number): { y: number; rows: number }[] {
  const rows = Math.max(1, Math.floor(UPLOAD_STRIP_BYTES / rowBytes));
  const strips: { y: number; rows: number }[] = [];
  for (let y = 0; y < rowCount; y += rows) {
    strips.push({ y, rows: Math.min(rows, rowCount - y) });
  }
  return strips;
}

const MIP_SHADER = /* wgsl */ `
struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vertex(@builtin(vertex_index) index: u32) -> Varyings {
  const corners = array(vec2f(-1, -1), vec2f(-1, 3), vec2f(3, -1));
  let corner = corners[index];
  return Varyings(vec4f(corner, 0, 1), corner * vec2f(0.5, -0.5) + 0.5);
}
@group(0) @binding(0) var level_sampler: sampler;
@group(0) @binding(1) var level: texture_2d<f32>;
@fragment fn fragment(in: Varyings) -> @location(0) vec4f {
  return textureSample(level, level_sampler, in.uv);
}`;

export function createGpuTextures(device: GpuDeviceLike): GpuTextures {
  let mips: {
    module: any;
    sampler: any;
    pipelines: Map<GpuPixelFormat, { getBindGroupLayout(index: number): any }>;
  } | null = null;

  const mipPipeline = (format: GpuPixelFormat) => {
    mips ??= {
      module: device.createShaderModule({ label: "eidolon mip", code: MIP_SHADER }),
      sampler: device.createSampler({ minFilter: "linear" }),
      pipelines: new Map(),
    };
    let pipeline = mips.pipelines.get(format);
    if (!pipeline) {
      pipeline = device.createRenderPipeline({
        label: `eidolon mip ${format}`,
        layout: "auto",
        vertex: { module: mips.module, entryPoint: "vertex" },
        fragment: { module: mips.module, entryPoint: "fragment", targets: [{ format }] },
      });
      mips.pipelines.set(format, pipeline);
    }
    return { pipeline, sampler: mips.sampler };
  };

  const generateMips = (texture: GpuTextureLike, format: GpuPixelFormat, levels: number): void => {
    if (!texture.createView) return;
    const { pipeline, sampler } = mipPipeline(format);
    const layout = pipeline.getBindGroupLayout(0);
    const encoder = device.createCommandEncoder({ label: "eidolon mips" });
    let prevView = texture.createView({ baseMipLevel: 0, mipLevelCount: 1 });
    for (let level = 1; level < levels; level++) {
      const nextView = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: nextView, loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout,
          entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: prevView },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
      prevView = nextView;
    }
    device.queue.submit([encoder.finish()]);
  };

  // Each strip's copy, until done: a strip waits for the oldest once the window is full.
  const inFlight: Promise<unknown>[] = [];

  /** Queues the strips and their mips; resolves once queued, with the last strip's completion. */
  const copyIn = async (
    image: ImageBitmap,
    texture: GpuTextureLike,
    format: GpuPixelFormat,
    levels: number,
    premultipliedAlpha: boolean,
  ): Promise<{ readonly landed: Promise<unknown> }> => {
    const { width, height } = image;
    let landed: Promise<unknown> = Promise.resolve();
    for (const { y, rows } of uploadStrips(width * 4, height)) {
      if (inFlight.length >= UPLOAD_WINDOW) await inFlight.shift();
      device.queue.copyExternalImageToTexture(
        { source: image, origin: [0, y] },
        { texture, origin: [0, y], premultipliedAlpha },
        [width, rows],
      );
      landed = device.queue.onSubmittedWorkDone();
      inFlight.push(landed);
    }
    // The queue runs these passes after the strips they sample.
    if (levels > 1) generateMips(texture, format, levels);
    return { landed };
  };

  // Textures queue their strips one after another, sharing the window.
  const oneAtATime = serialQueue();
  return {
    upload: (image, spec, keep = false) => {
      const format: GpuPixelFormat = spec.srgb ? "rgba8unorm-srgb" : "rgba8unorm";
      const levels = spec.mipmaps ? mipLevelsOf(image.width, image.height) : 1;
      const texture = device.createTexture({
        label: spec.label,
        size: [image.width, image.height],
        format,
        mipLevelCount: levels,
        usage: USAGE,
      });
      const done = oneAtATime(() => copyIn(image, texture, format, levels, spec.premultiplied))
        .then(
          ({ landed }) => landed,
          (error: unknown) => {
            texture.destroy();
            throw error;
          },
        )
        .finally(() => {
          if (!keep) closeBitmapOnce(image);
        })
        .then(() => {});
      return { texture, done };
    },
    release: (textures) => {
      for (const texture of textures) texture.destroy();
      device.queue.submit([]);
    },
  };
}

// Duck-types Three.js ExternalTexture via isExternalTexture + sourceTexture while keeping a sized
// image descriptor so Three's memory accounting never sees null.
export class UploadedTexture extends Texture<{ width: number; height: number }> {
  readonly isExternalTexture = true as const;
  sourceTexture: GpuTextureLike | null;

  constructor(gpu: GpuTextureLike | null = null) {
    super({ width: gpu?.width ?? 1, height: gpu?.height ?? 1 });
    this.sourceTexture = gpu;
    this.generateMipmaps = false;
  }

  override copy(source: UploadedTexture): this {
    super.copy(source);
    this.sourceTexture = source.sourceTexture;
    return this;
  }
}

function sampledLike(gpu: GpuTextureLike, like: Texture): UploadedTexture {
  const texture = new UploadedTexture(gpu);
  texture.name = like.name;
  texture.mapping = like.mapping;
  texture.channel = like.channel;
  texture.wrapS = like.wrapS;
  texture.wrapT = like.wrapT;
  texture.magFilter = like.magFilter;
  texture.minFilter = like.minFilter;
  texture.anisotropy = like.anisotropy;
  texture.colorSpace = like.colorSpace;
  texture.flipY = like.flipY;
  texture.premultiplyAlpha = like.premultiplyAlpha;
  texture.offset.copy(like.offset);
  texture.repeat.copy(like.repeat);
  texture.center.copy(like.center);
  texture.rotation = like.rotation;
  texture.matrixAutoUpdate = like.matrixAutoUpdate;
  texture.matrix.copy(like.matrix);
  texture.userData = like.userData;
  return texture;
}

const specOf = (texture: Texture): GpuTextureSpec => ({
  srgb: texture.colorSpace === SRGBColorSpace,
  premultiplied: texture.premultiplyAlpha,
  mipmaps: texture.generateMipmaps,
  label: texture.name,
});

function isImageBitmap(data: unknown): data is ImageBitmap {
  return (
    typeof data === "object" &&
    data !== null &&
    "close" in data &&
    typeof data.close === "function" &&
    "width" in data &&
    typeof data.width === "number" &&
    data.width > 0 &&
    "height" in data &&
    typeof data.height === "number" &&
    data.height > 0
  );
}

function decodedImageOf(texture: Texture): ImageBitmap | null {
  // Strip origins count from top row 0; flipY textures rely on whole-image flip during copy.
  if (texture.flipY) return null;
  const data: unknown = texture.source.data;
  return isImageBitmap(data) ? data : null;
}

function isTexture(value: unknown): value is Texture {
  return (
    typeof value === "object" && value !== null && "isTexture" in value && value.isTexture === true
  );
}

function isMaterialCarrier(o: Object3D): o is Object3D & { material: Material | Material[] } {
  return (
    ("isMesh" in o && o.isMesh === true) ||
    ("isLine" in o && o.isLine === true) ||
    ("isPoints" in o && o.isPoints === true) ||
    ("isSprite" in o && o.isSprite === true)
  );
}

function materialsOf(root: Object3D): Material[] {
  const found = new Set<Material>();
  root.traverse((o) => {
    if (!isMaterialCarrier(o)) return;
    if (Array.isArray(o.material)) {
      for (const m of o.material) if (m) found.add(m);
    } else if (o.material) {
      found.add(o.material);
    }
  });
  return [...found];
}

const adopted = new WeakMap<
  Object3D,
  { textures: Pick<GpuTextures, "release">; owned: readonly GpuTextureLike[] }
>();

/**
 * Swaps every material slot sampling a decoded bitmap to its GPU texture before returning, so
 * shaders can compile while the pixels copy in; resolves once they are in.
 */
export async function adoptSceneTextures(
  textures: Pick<GpuTextures, "upload" | "release">,
  root: Object3D,
): Promise<void> {
  const slots: { material: Material; key: string; texture: Texture }[] = [];
  const groups = new Map<
    string,
    { image: ImageBitmap; spec: GpuTextureSpec; members: Set<Texture> }
  >();
  const enlist = (texture: Texture): boolean => {
    const image = decodedImageOf(texture);
    if (!image) return false;
    const spec = specOf(texture);
    const key = `${texture.source.uuid}:${spec.srgb ? "s" : "l"}:${spec.premultiplied ? "p" : "n"}:${spec.mipmaps ? "m" : "f"}`;
    let group = groups.get(key);
    if (!group) {
      group = { image, spec, members: new Set() };
      groups.set(key, group);
    }
    group.members.add(texture);
    return true;
  };

  for (const material of materialsOf(root)) {
    for (const [key, value] of Object.entries(material)) {
      if (isTexture(value) && enlist(value)) slots.push({ material, key, texture: value });
    }
  }
  if (groups.size === 0) return;

  // One bitmap sampled in both sRGB and linear uploads twice and closes only after the final pass.
  const lastUse = new Map<ImageBitmap, string>();
  for (const [id, { image }] of groups) lastUse.set(image, id);
  const owned: GpuTextureLike[] = [];
  const copies: Promise<void>[] = [];
  const replaced = new Map<Texture, UploadedTexture>();
  for (const [id, { image, spec, members }] of groups) {
    const { texture, done } = textures.upload(image, spec, lastUse.get(image) !== id);
    owned.push(texture);
    copies.push(done);
    for (const member of members) replaced.set(member, sampledLike(texture, member));
  }
  for (const { material, key, texture } of slots) {
    const uploaded = replaced.get(texture);
    if (uploaded) Reflect.set(material, key, uploaded);
  }
  // Disposing the scene releases them, even mid-copy.
  adopted.set(root, { textures, owned });
  await Promise.all(copies);
}

/**
 * The alpha, 0..1, of one pixel of a WebGPU canvas drawn in this task: its texture is swapped at the
 * task's end, so the copy goes on the queue now and only the read waits.
 */
export async function readCanvasAlpha(
  device: GpuDeviceLike,
  context: GpuCanvasContextLike,
  x: number,
  y: number,
): Promise<number> {
  // A canvas is bgra8unorm or rgba8unorm, so alpha is each pixel's fourth byte.
  const buffer = device.createBuffer({ size: 4, usage: BUFFER_MAP_READ | BUFFER_COPY_DST });
  try {
    const encoder = device.createCommandEncoder({ label: "eidolon alpha read" });
    encoder.copyTextureToBuffer(
      { texture: context.getCurrentTexture(), origin: { x, y } },
      { buffer, bytesPerRow: 256 },
      { width: 1, height: 1 },
    );
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(MAP_READ);
    return (new Uint8Array(buffer.getMappedRange())[3] ?? 0) / 255;
  } finally {
    buffer.destroy();
  }
}

export function releaseSceneTextures(root: Object3D): void {
  const entry = adopted.get(root);
  if (!entry) return;
  adopted.delete(root);
  entry.textures.release(entry.owned);
}

export function isWebGPUBackend(renderer: { readonly backend: object }): boolean {
  return "isWebGPUBackend" in renderer.backend && renderer.backend.isWebGPUBackend === true;
}

export function gpuDeviceOf(renderer: { readonly backend: object }): GpuDeviceLike | null {
  if (!isWebGPUBackend(renderer)) return null;
  const device = (renderer.backend as { readonly device?: GpuDeviceLike | null }).device;
  return device ?? null;
}
