import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { VRMExpressionManager } from "@pixiv/three-vrm";
import { MToonNodeMaterial } from "@pixiv/three-vrm/nodes";
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  Vector3,
} from "three";
import { WebGPURenderer } from "three/webgpu";
import { describe, expect, test, vi } from "vitest";
import {
  AvatarError,
  AvatarStage,
  bustBox,
  companionBox,
  direct,
  directionOf,
  directionState,
  inspectVrm,
  isVrmHeader,
  loadVrmModel,
  resolveSetup,
  type ViewportSize,
  VRM_CANVAS,
  VRM_RUNTIME,
  type VrmSurface,
  viewFor,
} from "../src/avatar/index.ts";
import { motionClip } from "../src/avatar/model.ts";
import {
  adoptSceneTextures,
  closeBitmapOnce,
  createGpuTextures,
  type GpuDeviceLike,
  type GpuTextureLike,
  gpuDeviceOf,
  isWebGPUBackend,
  mipLevelsOf,
  readCanvasAlpha,
  releaseSceneTextures,
  UPLOAD_STRIP_BYTES,
  UPLOAD_WINDOW,
  UploadedTexture,
  uploadStrips,
} from "../src/avatar/vrm/gpu-textures.ts";
import { disposeVrmScene, loadVrmScene } from "../src/avatar/vrm/loader.ts";
import { torsoAreaAt } from "../src/avatar/vrm/regions.ts";
import { readGlb, writeVrma } from "../src/avatar/vrma/file.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const TEST_VRM = new Uint8Array(
  readFileSync(resolve(ROOT, "apps/bot/test/local/fixtures/vrm/test.vrm")),
);

const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function buildGlb(json: Record<string, unknown>, bin?: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonLen = jsonRaw.byteLength + jsonPad;
  const binPad = bin ? (4 - (bin.byteLength % 4)) % 4 : 0;
  const binLen = bin ? bin.byteLength + binPad : 0;
  const total = 12 + 8 + jsonLen + (bin ? 8 + binLen : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonRaw.byteLength + i] = 0x20;
  if (bin) {
    const at = 20 + jsonLen;
    dv.setUint32(at, binLen, true);
    dv.setUint32(at + 4, 0x004e4942, true);
    out.set(bin, at + 8);
  }
  return out;
}

const REQUIRED_BONES = [
  ["hips", [0, 0.9, 0], [1, 3, 6]],
  ["spine", [0, 0.2, 0], [2, 9, 12]],
  ["head", [0, 0.35, 0], []],
  ["leftUpperLeg", [0.1, 0, 0], [4]],
  ["leftLowerLeg", [0, -0.4, 0], [5]],
  ["leftFoot", [0, -0.4, 0], []],
  ["rightUpperLeg", [-0.1, 0, 0], [7]],
  ["rightLowerLeg", [0, -0.4, 0], [8]],
  ["rightFoot", [0, -0.4, 0], []],
  ["leftUpperArm", [0.15, 0.2, 0], [10]],
  ["leftLowerArm", [0.25, 0, 0], [11]],
  ["leftHand", [0.2, 0, 0], []],
  ["rightUpperArm", [-0.15, 0.2, 0], [13]],
  ["rightLowerArm", [-0.25, 0, 0], [14]],
  ["rightHand", [-0.2, 0, 0], []],
] as const;

/** Synthetic VRM 0.x GLB with per-primitive targetNames, LAPLACE_outfit, and an Idle clip. */
function syntheticVrm0(): Uint8Array {
  // 3 vertices (position + morph delta) + 2 animation keyframes (times 0..1.5, translations).
  const floats = new Float32Array([
    // base positions (vec3 * 3)
    -0.2, 1.3, 0, 0.2, 1.3, 0, 0, 1.6, 0,
    // morph delta 0 "A" (vec3 * 3)
    0, -0.05, 0, 0, -0.05, 0, 0, 0, 0,
    // morph delta 1 "Shrink" (vec3 * 3)
    0.01, 0, 0, -0.01, 0, 0, 0, 0, 0,
    // anim times (scalar * 2)
    0, 1.5,
    // anim translations (vec3 * 2)
    0, 0.9, 0, 0, 0.92, 0,
  ]);
  const floatBytes = new Uint8Array(floats.buffer);
  const bin = new Uint8Array(floatBytes.byteLength + TINY_PNG.byteLength);
  bin.set(floatBytes, 0);
  bin.set(TINY_PNG, floatBytes.byteLength);

  const boneNodes = REQUIRED_BONES.map(([name, translation, children]) => ({
    name,
    translation: [...translation],
    ...(children.length > 0 ? { children: [...children] } : {}),
  }));
  const faceNodeIndex = boneNodes.length;
  const jacketNodeIndex = boneNodes.length + 1;

  return buildGlb(
    {
      asset: { version: "2.0", generator: "UniGLTF-2.0" },
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 36 },
        { buffer: 0, byteOffset: 72, byteLength: 36 },
        { buffer: 0, byteOffset: 108, byteLength: 8 },
        { buffer: 0, byteOffset: 116, byteLength: 24 },
        { buffer: 0, byteOffset: floatBytes.byteLength, byteLength: TINY_PNG.byteLength },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [-0.2, 1.3, 0],
          max: [0.2, 1.6, 0],
        },
        {
          bufferView: 1,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, -0.05, 0],
          max: [0, 0, 0],
        },
        {
          bufferView: 2,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [-0.01, 0, 0],
          max: [0.01, 0, 0],
        },
        { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1.5] },
        {
          bufferView: 4,
          componentType: 5126,
          count: 2,
          type: "VEC3",
          min: [0, 0.9, 0],
          max: [0, 0.92, 0],
        },
      ],
      images: [{ bufferView: 5, mimeType: "image/png" }],
      textures: [{ source: 0 }],
      materials: [{ name: "Cloth", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      meshes: [
        {
          name: "FaceMesh",
          primitives: [
            {
              attributes: { POSITION: 0 },
              targets: [{ POSITION: 1 }, { POSITION: 2 }],
              material: 0,
              extras: { targetNames: ["A", "Shrink"] },
            },
          ],
        },
        {
          name: "JacketMesh",
          primitives: [{ attributes: { POSITION: 0 }, material: 0 }],
        },
      ],
      nodes: [
        ...boneNodes,
        { name: "Face", mesh: 0 },
        { name: "袖子.001", mesh: 1 },
        { name: "Body Group", children: [faceNodeIndex] },
      ],
      scenes: [{ nodes: [0, jacketNodeIndex, jacketNodeIndex + 1] }],
      scene: 0,
      animations: [
        {
          name: "Idle",
          samplers: [{ input: 3, output: 4 }],
          channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        },
      ],
      extensionsUsed: ["VRM", "LAPLACE_outfit"],
      extensions: {
        VRM: {
          exporterVersion: "UniVRM-0.115.0",
          meta: { title: "Synthetic0" },
          humanoid: {
            humanBones: REQUIRED_BONES.map(([bone], node) => ({
              bone,
              node,
              useDefaultValues: true,
            })),
          },
          blendShapeMaster: {
            blendShapeGroups: [
              {
                name: "A",
                presetName: "a",
                binds: [{ mesh: 0, index: 0, weight: 100 }],
              },
              {
                name: "Joy",
                presetName: "joy",
                binds: [{ mesh: 0, index: 0, weight: 50 }],
              },
              {
                name: "Fun",
                presetName: "fun",
                binds: [],
              },
              {
                name: "惊",
                presetName: "unknown",
                binds: [],
              },
            ],
          },
        },
        LAPLACE_outfit: {
          expressions: [
            {
              name: "Jacket Off",
              hide: ["袖子.001"],
              morphs: [{ node: "Body Group", target: "Shrink", base: 1, value: 0 }],
            },
          ],
        },
      },
    },
    bin,
  );
}

function fakeCanvas(width = 400, height = 500): HTMLCanvasElement {
  const webgpu = { getCurrentTexture: () => ({ kind: "canvas texture" }) };
  return Object.assign(new EventTarget(), {
    getContext: (type: string) => (type === "webgpu" ? webgpu : null),
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  }) as unknown as HTMLCanvasElement;
}

function fakeSurface(): VrmSurface & {
  renders: { pixelRatio: number; width: number; height: number }[];
  disposed: boolean;
} {
  const renders: { pixelRatio: number; width: number; height: number }[] = [];
  return {
    renders,
    disposed: false,
    render(pixelRatio, size) {
      renders.push({ pixelRatio, width: size.width, height: size.height });
    },
    alphaAt(px, py, size) {
      return px >= 0 && py >= 0 && px < size.width && py < size.height ? 0.75 : 0;
    },
    dispose() {
      this.disposed = true;
    },
  };
}

describe("inspectVrm", () => {
  test("reads the VRM 1.0 test fixture inventory", () => {
    expect(isVrmHeader(TEST_VRM)).toBe(true);
    const inv = inspectVrm(TEST_VRM);
    expect(inv).toMatchObject({
      runtime: VRM_RUNTIME,
      generator: "Handwritten",
      canvas: VRM_CANVAS,
      clips: [],
      expressions: [{ id: "happy", name: "happy" }],
      hitAreas: [
        { id: "HitAreaHead", name: "Head" },
        { id: "HitAreaChest", name: "Chest" },
        { id: "HitAreaHips", name: "Hips" },
        { id: "HitAreaBody", name: "Body" },
      ],
      poseGroups: [],
      lipSync: false,
      textures: 3,
    });
    expect(inv.parameters).toEqual([
      { id: "HeadAngleX", min: -30, max: 30, default: 0 },
      { id: "HeadAngleY", min: -30, max: 30, default: 0 },
      { id: "HeadAngleZ", min: -30, max: 30, default: 0 },
      { id: "blink", min: 0, max: 1, default: 0 },
      { id: "happy", min: 0, max: 1, default: 0 },
    ]);
    expect(inv.parts.map(({ id }) => id)).toEqual([
      "Validation Window",
      "Meter Text",
      "Meter Happy",
      "Meter Blink",
    ]);
  });

  test("normalizes VRM 0.x presets, LAPLACE_outfit expressions, and glTF clips", () => {
    const inv = inspectVrm(syntheticVrm0());
    expect(inv.expressions).toEqual([
      { id: "happy", name: "Joy" },
      { id: "relaxed", name: "Fun" },
      { id: "惊", name: "惊" },
      { id: "Jacket Off", name: "Jacket Off" },
    ]);
    expect(inv.clips).toEqual([
      { id: "anim:0", name: "Idle", group: "Idle", duration: 1.5, looping: true },
    ]);
    expect(inv.lipSync).toBe(true);
    expect(inv.textures).toBe(1);
    const setup = resolveSetup(inv);
    expect(setup.moods.happy).toEqual(["happy"]);
    expect(setup.moods.gentle).toEqual(["relaxed"]);
    expect(setup.moods.lazy).toEqual(["relaxed"]);
    expect(setup.moods.surprised).toEqual(["惊"]);
    expect(setup.gestures.idle).toBe("anim:0");
  });

  test("refuses malformed GLBs, non-VRM GLBs, missing hips, and external textures", () => {
    const fail = (bytes: Uint8Array) => {
      try {
        inspectVrm(bytes);
        throw new Error("passed");
      } catch (error) {
        expect(error).toBeInstanceOf(AvatarError);
        expect((error as AvatarError).code).toBe("rig");
        return (error as AvatarError).message;
      }
    };
    expect(fail(new Uint8Array([1, 2, 3]))).toMatch(/Binary glTF/);
    expect(fail(TEST_VRM.subarray(0, TEST_VRM.byteLength - 4))).toMatch(/header length/);
    expect(fail(buildGlb({ asset: { version: "2.0" } }))).toMatch(/no VRM/);
    expect(
      fail(
        buildGlb({
          asset: { version: "2.0" },
          extensions: { VRMC_vrm: { humanoid: { humanBones: {} } } },
        }),
      ),
    ).toMatch(/specVersion/);
    expect(
      fail(
        buildGlb(
          {
            asset: { version: "2.0" },
            buffers: [{ byteLength: 4 }],
            bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
            accessors: [
              {
                componentType: 5126,
                type: "SCALAR",
                bufferView: 0,
                byteOffset: -100_000,
                count: 1,
              },
            ],
            animations: [{ samplers: [{ input: 0 }] }],
            extensions: {
              VRMC_vrm: {
                specVersion: "1.0",
                humanoid: { humanBones: {} },
              },
            },
          },
          new Uint8Array([0, 0, 0, 0]),
        ),
      ),
    ).toMatch(/missing required bones/);
    expect(
      fail(
        buildGlb({
          asset: { version: "2.0" },
          extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: {} } } },
        }),
      ),
    ).toMatch(/missing required bones/);
    expect(
      fail(
        buildGlb({
          asset: { version: "2.0" },
          nodes: [{ name: "hips" }],
          images: [{ uri: "https://evil.example/tex.png" }],
          extensions: {
            VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 0 } } } },
          },
        }),
      ),
    ).toMatch(/embedded inside/);
    expect(
      fail(
        buildGlb({
          asset: { version: "2.0" },
          extensionsRequired: ["KHR_texture_basisu"],
          nodes: [{ name: "hips" }],
          extensions: {
            VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: { hips: { node: 0 } } } },
          },
        }),
      ),
    ).toMatch(/KHR_texture_basisu/);

    const makeJpeg = (entropyBytes: number, commentPayload?: Uint8Array): Uint8Array => {
      const comLen = commentPayload ? 4 + commentPayload.byteLength : 0;
      const out = new Uint8Array(2 + comLen + 4 + entropyBytes + 2);
      let at = 0;
      out[at++] = 0xff;
      out[at++] = 0xd8;
      if (commentPayload) {
        const segLen = 2 + commentPayload.byteLength;
        out[at++] = 0xff;
        out[at++] = 0xfe;
        out[at++] = (segLen >> 8) & 0xff;
        out[at++] = segLen & 0xff;
        out.set(commentPayload, at);
        at += commentPayload.byteLength;
      }
      out[at++] = 0xff;
      out[at++] = 0xda;
      out[at++] = 0x00;
      out[at++] = 0x02;
      out.fill(0x42, at, at + entropyBytes);
      at += entropyBytes;
      out[at++] = 0xff;
      out[at++] = 0xd9;
      return out;
    };

    const sharedJpeg = makeJpeg(8_192);
    const allBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const allBoneNodes = REQUIRED_BONES.map(([name]) => ({ name }));
    expect(
      inspectVrm(
        buildGlb(
          {
            asset: { version: "2.0" },
            buffers: [{ byteLength: sharedJpeg.byteLength }],
            bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: sharedJpeg.byteLength }],
            images: Array(1_000).fill({ bufferView: 0, mimeType: "image/jpeg" }),
            nodes: allBoneNodes,
            extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: allBones } } },
          },
          sharedJpeg,
        ),
      ).textures,
    ).toBe(1_000);

    const j0 = makeJpeg(16_000);
    const j1 = makeJpeg(4, j0);
    const j2 = makeJpeg(4, j1);
    const j3 = makeJpeg(4, j2);
    expect(
      fail(
        buildGlb(
          {
            asset: { version: "2.0" },
            buffers: [{ byteLength: j3.byteLength }],
            bufferViews: [
              { buffer: 0, byteOffset: 0, byteLength: j3.byteLength },
              { buffer: 0, byteOffset: 6, byteLength: j2.byteLength },
              { buffer: 0, byteOffset: 12, byteLength: j1.byteLength },
              { buffer: 0, byteOffset: 18, byteLength: j0.byteLength },
            ],
            images: [{ bufferView: 0 }, { bufferView: 1 }, { bufferView: 2 }, { bufferView: 3 }],
            nodes: allBoneNodes,
            extensions: { VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: allBones } } },
          },
          j3,
        ),
      ),
    ).toMatch(/Embedded texture bytes exceed inspection limit/);
  });
});

describe("VrmModel", () => {
  test("loads VRM 1.0, frames, draws, and disposes", async () => {
    const surface = fakeSurface();
    const canvas = fakeCanvas(400, 500);
    const model = await loadVrmModel(canvas, TEST_VRM, { seed: 42, surface });
    expect(model.kind).toBe("vrm");
    expect(model.roleParameters("AngleX")).toEqual(["HeadAngleX"]);
    expect(model.roleParameters("AngleY")).toEqual(["HeadAngleY"]);
    expect(model.roleParameters("AngleZ")).toEqual(["HeadAngleZ"]);

    model.update(0);
    const whole = model.bounds();
    const head = model.bounds("HitAreaHead");
    expect(whole).not.toBeNull();
    expect(head).not.toBeNull();
    expect(model.bounds("Nope")).toBeNull();

    const bust = bustBox(head, whole!);
    const comp = companionBox(whole!);
    expect(bust.height).toBeLessThan(comp.height);

    // happy in test.vrm authors isBinary: true and overrideBlink: "blend" with textureTransformBinds.
    model.setExpressions(["happy"]);
    model.mouth(0.8);
    model.lookAt(0.5, -0.3);
    model.lookStrength(0.6, { sway: 0.5 });
    model.update(0.25);

    const view = viewFor(bust, model.inventory.canvas, { width: 400, height: 500 });
    model.draw(2, view);
    expect(surface.renders).toEqual([{ pixelRatio: 2, width: 400, height: 500 }]);
    expect(model.alphaAt(200, 250)).toBe(0.75);
    expect(model.alphaAt(-10, 250)).toBe(0);

    model.dispose();
    expect(surface.disposed).toBe(true);
    expect(model.bounds()).toBeNull();
  });

  test("leans her whole body from her hips, a positive z turning her counterclockwise on screen, and flinches her upper body alone", async () => {
    for (const [file, seed] of [
      [TEST_VRM, 3],
      [syntheticVrm0(), 4],
    ] as const) {
      const model = await loadVrmModel(fakeCanvas(300, 400), file, {
        seed,
        surface: fakeSurface(),
      });
      model.lookStrength(0);
      model.update(0);
      const upright = model.bounds("HitAreaHead")!;
      model.lean(0.3, 0, 0);
      model.update(1 / 60);
      // Her head, above her hips, goes left.
      const leaned = upright.x0 - model.bounds("HitAreaHead")!.x0;
      expect(leaned).toBeGreaterThan(2);
      // A flinch turns her from her waist, above her hips: her head goes left, less far.
      model.lean(0, 0, 0.3);
      model.update(1 / 60);
      const flinched = upright.x0 - model.bounds("HitAreaHead")!.x0;
      expect(flinched).toBeGreaterThan(2);
      expect(flinched).toBeLessThan(leaned - 2);
      model.lean(0, 0, 0);
      model.update(1 / 60);
      expect(Math.abs(model.bounds("HitAreaHead")!.x0 - upright.x0)).toBeLessThan(2);
      model.dispose();
    }
  });

  test("plants her feet while she stands: raised out of a motion that sinks them, a hop left be", async () => {
    // Both its meshes hung on her left foot, so the bottom of all of her is where that foot is.
    const { json, bin } = readGlb(syntheticVrm0());
    const nodes = json.nodes as { children?: number[] }[];
    nodes[5] = { ...nodes[5], children: [15, 16] };
    nodes[17] = { ...nodes[17], children: [] };
    (json as unknown as { scenes: { nodes: number[] }[] }).scenes[0]!.nodes = [0, 17];
    const model = await loadVrmModel(
      fakeCanvas(300, 400),
      buildGlb(json as unknown as Record<string, unknown>, bin ?? undefined),
      { seed: 9, surface: fakeSurface() },
    );
    model.update(0);
    const rest = model.bounds()!.y1;
    // Her hips 0.1 m under their rest on straight legs, and 0.1 m over: a hop.
    const hipsAt = (y: number) =>
      writeVrma({
        fps: 30,
        frames: 31,
        rest: { hips: [0, 0.9, 0] },
        rotations: { hips: new Float32Array(31 * 4).map((_, i) => (i % 4 === 3 ? 1 : 0)) },
        hips: new Float32Array(31 * 3).map((_, i) => (i % 3 === 1 ? y : 0)),
        generator: "test",
      });
    model.motions?.([
      { id: "sink", bytes: hipsAt(0.8) },
      { id: "hop", bytes: hipsAt(1) },
    ]);
    model.play(motionClip("sink"), 0, { loop: true, fade: 0 });
    model.update(0.1);
    expect(model.bounds()!.y1).toBeGreaterThan(rest + 2);
    model.play(motionClip("sink"), 0, { loop: true, fade: 0, plant: true });
    model.update(0.1);
    expect(model.bounds()!.y1).toBeCloseTo(rest, 0);
    model.play(motionClip("hop"), 0, { loop: true, fade: 0, plant: true });
    model.update(0.1);
    expect(model.bounds()!.y1).toBeLessThan(rest - 2);
    model.dispose();
  });

  test("bounds her chest and her hips by their circles, her chest above her hips", async () => {
    for (const [file, seed] of [
      [TEST_VRM, 5],
      [syntheticVrm0(), 6],
    ] as const) {
      const model = await loadVrmModel(fakeCanvas(300, 400), file, {
        seed,
        surface: fakeSurface(),
      });
      model.update(0);
      const chest = model.bounds("HitAreaChest")!;
      const hips = model.bounds("HitAreaHips")!;
      for (const box of [chest, hips]) {
        expect(box.x1 - box.x0).toBeGreaterThan(1);
        expect(box.y1 - box.y0).toBeGreaterThan(1);
        expect(box).not.toEqual(model.bounds());
      }
      expect(chest.y0 + chest.y1).toBeLessThan(hips.y0 + hips.y1);
      // An outfit hiding every mesh leaves nothing drawn, and no chest or hips to box.
      model.wear({
        poses: [],
        parameters: [],
        hiddenParts: model.inventory.parts.map(({ id }) => id),
      });
      model.update(0);
      expect(model.bounds()).toBeNull();
      expect(model.bounds("HitAreaChest")).toBeNull();
      expect(model.bounds("HitAreaHips")).toBeNull();
      model.dispose();
    }
  });

  test("loads VRM 0.x with LAPLACE_outfit, plays Idle clip, wears outfits, and nods on AvatarStage", async () => {
    const surface = fakeSurface();
    const canvas = fakeCanvas(300, 400);
    const vrm0 = syntheticVrm0();
    const model = await loadVrmModel(canvas, vrm0, { seed: 7, surface });
    expect(model.inventory.expressions.map(({ id }) => id)).toContain("Jacket Off");

    model.wear({
      poses: [],
      parameters: [{ id: "Jacket Off", value: 1 }],
      hiddenParts: ["袖子.001"],
    });
    model.mouth(0.9);

    // Rest head bounds before playing Idle (hips at y = 0.90).
    model.update(0);
    const restHead = model.bounds("HitAreaHead")!;
    expect(restHead).not.toBeNull();

    // Layer 0 Idle clip translates hips upward (0.90 -> 0.92 over 1.5 s), moving HitAreaHead up
    // on the 2048² virtual canvas without humanoid.update() wiping out raw bone keyframes.
    model.lookAt(0.5, 0.4);
    model.play("anim:0", 0, { loop: true });
    // Prime the bounds cache at t=0 so advance() alone must invalidate #boundsDirty.
    expect(model.bounds("HitAreaHead")).not.toBeNull();
    model.advance(0.75);
    const midHead = model.bounds("HitAreaHead")!;
    expect(midHead.y0).toBeLessThan(restHead.y0 - 2);

    // Procedural spine/chest rotations stay bounded across 120 frames with clip + gaze + breath.
    const settledX = midHead.x0;
    for (let i = 0; i < 120; i++) model.update(1 / 60);
    const afterFrames = model.bounds("HitAreaHead")!;
    expect(Math.abs(afterFrames.x0 - settledX)).toBeLessThan(30);

    // Playing the same clip once on layer 2 must not kill layer 0's loop when layer 2 finishes.
    model.play("anim:0", 2, { priority: 2 });
    model.update(1.6);
    model.play(null, 0);
    model.update(0);
    model.play("anim:0", 0, { loop: true });
    model.play("anim:0", 2, { priority: 2 });
    model.update(1.6);
    // Prime the bounds cache at t=1.6 (near loop start y≈0.90) so update(0.75) alone must invalidate it.
    const beforeStep = model.bounds("HitAreaHead")!;
    model.update(0.75);
    expect(model.bounds("HitAreaHead")!.y0).toBeLessThan(beforeStep.y0 - 1.5);
    expect(model.bounds("HitAreaHead")!.y0).toBeLessThan(restHead.y0 - 2);

    // wear() hiding every part invalidates #boundsDirty immediately without needing update().
    expect(model.bounds(null)).not.toBeNull();
    model.wear({
      poses: [],
      parameters: [],
      hiddenParts: model.inventory.parts.map((p) => p.id),
    });
    expect(model.bounds(null)).toBeNull();
    model.wear(null);
    expect(model.bounds(null)).not.toBeNull();

    const frames: ((now: number) => void)[] = [];
    const stage = new AvatarStage(canvas, {
      clock: {
        request: (fn) => {
          frames.push(fn);
          return frames.length;
        },
        cancel: () => {},
      },
    });
    stage.show(model, resolveSetup(model.inventory));
    stage.gesture("nod");
    frames.shift()?.(0);
    frames.shift()?.(250);
    expect(surface.renders.length).toBeGreaterThanOrEqual(2);

    let state = directionState();
    state = direct(state, { type: "reply", text: "[惊讶] 咦！", at: 100 });
    stage.direct(directionOf(state));
    frames.shift()?.(450);

    stage.dispose();
    expect(surface.disposed).toBe(true);
  });

  test("excludes spring-bone hair from HitAreaHead and skips hidden or faded outfit meshes on hitTest", async () => {
    // Positions:
    // - Body skinned mesh (12 verts): head (0..2), spring twin-tail down to y=0.6 (3..5), torso (6..8), feet (9..11)
    // - Multi-primitive sleeve (6 verts, 2 primitives -> Group) out at x=0.22..0.34, y=1.44..1.60
    // - Veil mesh (3 verts) out at x=-0.34..-0.22, y=1.00..1.20 faded by LAPLACE_outfit "Veil.001 Off"
    const positions = new Float32Array([
      // 0..2: head triangle (y=1.42..1.62, facing +Z)
      -0.12, 1.42, 0.05, 0.12, 1.42, 0.05, 0, 1.62, 0.05,
      // 3..5: spring-bone twin-tail hanging down to y=0.60
      -0.05, 1.45, -0.05, 0.05, 1.45, -0.05, 0, 0.6, -0.05,
      // 6..8: torso triangle (y=0.95..1.30, facing +Z)
      -0.15, 0.95, 0.05, 0.15, 0.95, 0.05, 0, 1.3, 0.05,
      // 9..11: feet base (y=0.0..0.15)
      -0.12, 0, 0, 0.12, 0, 0, 0, 0.15, 0,
      // 12..14: sleeve primitive A (x=0.20..0.36, y=1.44..1.60, facing +Z)
      0.2, 1.44, 0.08, 0.36, 1.44, 0.08, 0.28, 1.6, 0.08,
      // 15..17: sleeve primitive B
      0.2, 1.44, 0.09, 0.36, 1.44, 0.09, 0.28, 1.58, 0.09,
      // 18..20: veil mesh (x=-0.36..-0.20, y=1.00..1.20, facing +Z)
      -0.36, 1.0, 0.08, -0.2, 1.0, 0.08, -0.28, 1.2, 0.08,
    ]);
    // Skin joints: [0 = hips(node 0), 1 = head(node 2), 2 = hairSpring(node 16)]
    const joints = new Uint16Array([
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 0, 0, 1, 2, 0, 0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const weights = new Float32Array([
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0.6, 0.4, 0, 0, 0.6, 0.4, 0, 0, 0.6, 0.4, 0, 0, 1, 0, 0,
      0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
    ]);
    // Inverse bind matrices for [hips(0,0.9,0), head(0,1.48,0), hairSpring(0,0.98,0)]
    const ibm = new Float32Array([
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.9, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0,
      -1.48, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.98, 0, 1,
    ]);

    const posBytes = new Uint8Array(positions.buffer);
    const jointBytes = new Uint8Array(joints.buffer);
    const weightBytes = new Uint8Array(weights.buffer);
    const ibmBytes = new Uint8Array(ibm.buffer);
    const bin = new Uint8Array(
      posBytes.byteLength + jointBytes.byteLength + weightBytes.byteLength + ibmBytes.byteLength,
    );
    let cursor = 0;
    const append = (chunk: Uint8Array) => {
      const start = cursor;
      bin.set(chunk, cursor);
      cursor += chunk.byteLength;
      return { buffer: 0, byteOffset: start, byteLength: chunk.byteLength };
    };
    const posView = append(posBytes);
    const jointView = append(jointBytes);
    const weightView = append(weightBytes);
    const ibmView = append(ibmBytes);

    // Nodes: 0..14 required humanoid bones (spine -> neck(15) -> head(2) -> hairSpring(16) -> hairTip(17))
    const boneNodes = REQUIRED_BONES.map(([name, translation, children], idx) => ({
      name,
      translation: idx === 2 ? [0, 0.08, 0] : [...translation],
      children:
        idx === 1
          ? [15, 9, 12]
          : idx === 2
            ? [16]
            : children.length > 0
              ? [...children]
              : undefined,
    }));
    const humanBones: Record<string, { node: number }> = Object.fromEntries(
      REQUIRED_BONES.map(([bone], node) => [bone, { node }]),
    );
    humanBones.neck = { node: 15 };

    const glb = buildGlb(
      {
        asset: { version: "2.0", generator: "SyntheticSkinnedVRM1" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [posView, jointView, weightView, ibmView],
        accessors: [
          {
            bufferView: 0,
            byteOffset: 0,
            componentType: 5126,
            count: 12,
            type: "VEC3",
            min: [-0.15, 0, -0.05],
            max: [0.15, 1.62, 0.05],
          },
          { bufferView: 1, componentType: 5123, count: 12, type: "VEC4" },
          { bufferView: 2, componentType: 5126, count: 12, type: "VEC4" },
          { bufferView: 3, componentType: 5126, count: 3, type: "MAT4" },
          {
            bufferView: 0,
            byteOffset: 12 * 12,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [0.2, 1.44, 0.08],
            max: [0.36, 1.6, 0.08],
          },
          {
            bufferView: 0,
            byteOffset: 15 * 12,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [0.2, 1.44, 0.09],
            max: [0.36, 1.58, 0.09],
          },
          {
            bufferView: 0,
            byteOffset: 18 * 12,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.36, 1.0, 0.08],
            max: [-0.2, 1.2, 0.08],
          },
        ],
        materials: [{ name: "BodyMat" }, { name: "SleeveMat" }, { name: "VeilMat" }],
        meshes: [
          {
            name: "BodyMesh",
            primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, material: 0 }],
          },
          {
            name: "SleeveMesh",
            primitives: [
              { attributes: { POSITION: 4 }, material: 1 },
              { attributes: { POSITION: 5 }, material: 1 },
            ],
          },
          {
            name: "VeilMesh",
            primitives: [{ attributes: { POSITION: 6 }, material: 2 }],
          },
        ],
        skins: [{ inverseBindMatrices: 3, joints: [0, 2, 16] }],
        nodes: [
          ...boneNodes,
          { name: "neck", translation: [0, 0.25, 0], children: [2] },
          { name: "hairSpring", translation: [0, -0.5, 0], children: [17] },
          { name: "hairTip", translation: [0, -0.3, 0] },
          { name: "AvatarBody", mesh: 0, skin: 0 },
          { name: "袖子.001", mesh: 1 },
          { name: "Veil.001", mesh: 2 },
        ],
        scenes: [{ nodes: [0, 18, 19, 20] }],
        scene: 0,
        extensionsUsed: ["VRMC_vrm", "VRMC_springBone", "LAPLACE_outfit"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: { name: "Skinned1", authors: ["Test"], licenseUrl: "https://vrm.dev/" },
            humanoid: { humanBones },
          },
          VRMC_springBone: {
            specVersion: "1.0",
            springs: [{ name: "Hair", joints: [{ node: 16 }, { node: 17 }] }],
          },
          LAPLACE_outfit: {
            expressions: [{ name: "Veil Off", hide: ["Veil.001"], morphs: [] }],
          },
        },
      },
      bin,
    );

    let lastCamera: Parameters<VrmSurface["render"]>[2] | null = null;
    const surface: VrmSurface = {
      render(_pr, _size, camera) {
        lastCamera = camera;
      },
      alphaAt: () => 1,
      dispose: () => {},
    };
    const width = 480;
    const height = 640;
    const canvas = fakeCanvas(width, height);
    const model = await loadVrmModel(canvas, glb, { seed: 99, surface });
    model.update(0);

    const whole = model.bounds();
    const head = model.bounds("HitAreaHead");
    expect(whole).not.toBeNull();
    expect(head).not.toBeNull();
    // Spring-bone twin-tail down to y=0.60 must not stretch HitAreaHead down her back.
    const bodySpan = whole!.y1 - whole!.y0;
    const headSpan = head!.y1 - head!.y0;
    expect(headSpan).toBeGreaterThan(bodySpan * 0.08);
    expect(headSpan).toBeLessThan(bodySpan * 0.25);

    const view = viewFor(companionBox(whole!), model.inventory.canvas, { width, height });
    model.draw(1, view);
    expect(lastCamera).not.toBeNull();
    const clientPoint = (wx: number, wy: number, wz: number): [number, number] => {
      const p = new Vector3(wx, wy, wz).project(lastCamera as unknown as import("three").Camera);
      return [((p.x + 1) / 2) * width, ((1 - p.y) / 2) * height];
    };

    const [headX, headY] = clientPoint(0, 1.5, 0.05);
    const [torsoX, torsoY] = clientPoint(0, 1.08, 0.05);
    const [sleeveX, sleeveY] = clientPoint(0.28, 1.5, 0.08);
    const [veilX, veilY] = clientPoint(-0.28, 1.08, 0.08);

    expect(model.hitTest(headX, headY)).toBe("HitAreaHead");
    expect(model.hitTest(torsoX, torsoY)).toBe("HitAreaBody");
    expect(model.hitTest(sleeveX, sleeveY)).toBe("HitAreaHead");
    expect(model.hitTest(veilX, veilY)).toBe("HitAreaBody");

    // Hiding the multi-primitive Group ("袖子.001") and fading "Veil.001" via LAPLACE_outfit
    // must both stop intercepting raycasts.
    model.wear({
      poses: [],
      parameters: [{ id: "Veil Off", value: 1 }],
      hiddenParts: ["袖子.001"],
    });
    model.update(0);
    expect(model.hitTest(sleeveX, sleeveY)).toBeNull();
    expect(model.hitTest(veilX, veilY)).toBeNull();
    expect(model.hitTest(headX, headY)).toBe("HitAreaHead");
    expect(model.hitTest(torsoX, torsoY)).toBe("HitAreaBody");

    model.dispose();
  });

  test("handles EXT_texture_webp without blob: fetches and partial VRMC_vrm.meta without licenseUrl", async () => {
    // Minimal 1x1 lossless WebP container header + VP8L chunk
    const tinyWebp = Uint8Array.from([
      0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
      0x4c, 0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88,
      0x88, 0xfe, 0x07, 0x00,
    ]);
    const triFloats = new Float32Array([-0.1, 1.4, 0, 0.1, 1.4, 0, 0, 1.6, 0]);
    const triBytes = new Uint8Array(triFloats.buffer);
    const bin = new Uint8Array(triBytes.byteLength + tinyWebp.byteLength);
    bin.set(triBytes, 0);
    bin.set(tinyWebp, triBytes.byteLength);

    const boneNodes: { name: string; translation: number[]; children?: number[] }[] =
      REQUIRED_BONES.map(([name, translation, children]) => ({
        name,
        translation: [...translation],
        ...(children.length > 0 ? { children: [...children] } : {}),
      }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const glb = buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: triBytes.byteLength },
          { buffer: 0, byteOffset: triBytes.byteLength, byteLength: tinyWebp.byteLength },
        ],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.1, 1.4, 0],
            max: [0.1, 1.6, 0],
          },
        ],
        images: [{ bufferView: 1, mimeType: "image/png" }],
        textures: [
          { extensions: { EXT_texture_webp: { source: 0 } } },
          { extensions: { EXT_texture_webp: { source: 0 } } },
        ],
        materials: [
          {
            name: "SharedAtlas",
            pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
            emissiveTexture: { index: 1 },
          },
        ],
        meshes: [{ name: "Quad", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
        nodes: [...boneNodes, { name: "QuadNode", mesh: 0 }],
        scenes: [{ nodes: [0, boneNodes.length] }],
        scene: 0,
        extensionsUsed: ["VRMC_vrm", "EXT_texture_webp"],
        extensionsRequired: ["EXT_texture_webp"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            // Partial meta omitting licenseUrl must be normalized by vrmCompatPlugin.
            meta: { name: "WebpMetaModel", authors: ["Test"] },
            humanoid: { humanBones },
          },
        },
      },
      bin,
    );

    const decodedBlobs: string[] = [];
    let closedCount = 0;
    const prevBitmap = globalThis.createImageBitmap;
    const prevFetch = globalThis.fetch;
    (globalThis as Record<string, unknown>).createImageBitmap = async (source: Blob) => {
      decodedBlobs.push(source.type);
      return {
        width: 1,
        height: 1,
        close() {
          closedCount++;
        },
      } as ImageBitmap;
    };
    globalThis.fetch = (async () => {
      throw new Error("Unexpected network/blob fetch during embedded VRM texture decode");
    }) as typeof fetch;

    try {
      const surface = fakeSurface();
      const canvas = fakeCanvas(200, 200);
      const model = await loadVrmModel(canvas, glb, { seed: 1, surface });
      expect(model.inventory.textures).toBe(1);
      // Both texture entries share source 0, and byte signature overrides mismatched declared PNG mime.
      expect(decodedBlobs).toEqual(["image/webp"]);
      model.update(0);
      model.dispose();
      expect(closedCount).toBe(1);
    } finally {
      (globalThis as Record<string, unknown>).createImageBitmap = prevBitmap;
      globalThis.fetch = prevFetch;
    }
  });

  test("unblocks overrideMouth during speech, blinks separate eyelids, and keeps lower-layer bones moving under partial gestures", async () => {
    // 3 base vertices + 4 morph targets: 0=happy(+0.1 Y), 1=aa(+0.2 Y), 2=blinkL(-0.1 X), 3=blinkR(+0.1 X)
    // Animation 0 (Idle): hips translation (0.9 -> 1.0 Y) + head rotation (0 -> +0.4 rad Y)
    // Animation 1 (Nod): head rotation only (0 -> +0.6 rad X)
    const floats = new Float32Array([
      // 0: base positions (3 * vec3 = 36B, offset 0)
      -0.1, 0, 0, 0.1, 0, 0, 0, 0.15, 0,
      // 1: morph 0 happy (+0.1 Y on v2, offset 36)
      0, 0, 0, 0, 0, 0, 0, 0.1, 0,
      // 2: morph 1 aa (+0.2 Y on v2, offset 72)
      0, 0, 0, 0, 0, 0, 0, 0.2, 0,
      // 3: morph 2 blinkLeft (-0.1 X on v0, offset 108)
      -0.1, 0, 0, 0, 0, 0, 0, 0, 0,
      // 4: morph 3 blinkRight (+0.1 X on v1, offset 144)
      0, 0, 0, 0.1, 0, 0, 0, 0, 0,
      // 5: anim times [0, 1] (2 * scalar = 8B, offset 180)
      0, 1,
      // 6: idle hips translation [0, 0.9, 0 -> 0, 1.0, 0] (2 * vec3 = 24B, offset 188)
      0, 0.9, 0, 0, 1.0, 0,
      // 7: idle head quaternion [0,0,0,1 -> 0, 0.198669, 0, 0.980067] (2 * vec4 = 32B, offset 212)
      0, 0, 0, 1, 0, 0.1986693, 0, 0.9800666,
      // 8: nod head quaternion [0,0,0,1 -> 0.2955202, 0, 0, 0.9553365] (2 * vec4 = 32B, offset 244)
      0, 0, 0, 1, 0.2955202, 0, 0, 0.9553365,
    ]);
    const bin = new Uint8Array(floats.buffer);
    const boneNodes: { name: string; translation: number[]; children?: number[] }[] =
      REQUIRED_BONES.map(([name, translation, children]) => ({
        name,
        translation: [...translation],
        ...(children.length > 0 ? { children: [...children] } : {}),
      }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const faceNode = boneNodes.length;
    const hipsMeshNode = boneNodes.length + 1;
    // FaceNode sits under head (node 2); HipsMesh sits under hips (node 0) at y=0.90..1.05 so its
    // lower edge (bounds().y1) moves ONLY when Idle's hips.translation track stays active.
    boneNodes[0] = { ...boneNodes[0]!, children: [...boneNodes[0]!.children!, hipsMeshNode] };
    boneNodes[2] = { ...boneNodes[2]!, children: [faceNode] };

    const glb = buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 36 },
          { buffer: 0, byteOffset: 72, byteLength: 36 },
          { buffer: 0, byteOffset: 108, byteLength: 36 },
          { buffer: 0, byteOffset: 144, byteLength: 36 },
          { buffer: 0, byteOffset: 180, byteLength: 8 },
          { buffer: 0, byteOffset: 188, byteLength: 24 },
          { buffer: 0, byteOffset: 212, byteLength: 32 },
          { buffer: 0, byteOffset: 244, byteLength: 32 },
        ],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.1, 0, 0],
            max: [0.1, 0.15, 0],
          },
          { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 2, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 3, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 4, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 5, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
          { bufferView: 6, componentType: 5126, count: 2, type: "VEC3" },
          { bufferView: 7, componentType: 5126, count: 2, type: "VEC4" },
          { bufferView: 8, componentType: 5126, count: 2, type: "VEC4" },
        ],
        meshes: [
          {
            name: "Face",
            primitives: [
              {
                attributes: { POSITION: 0 },
                targets: [{ POSITION: 1 }, { POSITION: 2 }, { POSITION: 3 }, { POSITION: 4 }],
                extras: { targetNames: ["Happy", "Aa", "BlinkL", "BlinkR"] },
              },
            ],
          },
        ],
        nodes: [...boneNodes, { name: "FaceNode", mesh: 0 }, { name: "HipsMesh", mesh: 0 }],
        scenes: [{ nodes: [0] }],
        scene: 0,
        animations: [
          {
            name: "Idle",
            samplers: [
              { input: 5, output: 6 },
              { input: 5, output: 7 },
            ],
            channels: [
              { sampler: 0, target: { node: 0, path: "translation" } },
              { sampler: 1, target: { node: 2, path: "rotation" } },
            ],
          },
          {
            name: "Nod",
            samplers: [{ input: 5, output: 8 }],
            channels: [{ sampler: 0, target: { node: 2, path: "rotation" } }],
          },
        ],
        extensionsUsed: ["VRMC_vrm"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: {
              name: "OverrideAndBlink",
              authors: ["Test"],
              licenseUrl: "https://vrm.dev/licenses/1.0/",
            },
            humanoid: { humanBones },
            expressions: {
              preset: {
                happy: {
                  morphTargetBinds: [{ node: faceNode, index: 0, weight: 1 }],
                  overrideMouth: "block",
                },
                aa: {
                  morphTargetBinds: [{ node: faceNode, index: 1, weight: 1 }],
                },
                blinkLeft: {
                  morphTargetBinds: [{ node: faceNode, index: 2, weight: 1 }],
                },
                blinkRight: {
                  morphTargetBinds: [{ node: faceNode, index: 3, weight: 1 }],
                },
              },
            },
          },
        },
      },
      bin,
    );

    const setSpy = vi.spyOn(VRMExpressionManager.prototype, "setValue");
    try {
      const surface = fakeSurface();
      const canvas = fakeCanvas(300, 400);
      const model = await loadVrmModel(canvas, glb, { seed: 1, surface });

      // 1. Speech unblocks happy's overrideMouth="block": happy attenuates to 1 - 0.5*0.8 = 0.6 while aa = 0.8.
      setSpy.mockClear();
      model.setExpressions(["happy"]);
      model.mouth(0.8);
      model.advance(0.5);
      const speechCalls = new Map(setSpy.mock.calls.map(([k, v]) => [k, v]));
      expect(speechCalls.get("happy")).toBeCloseTo(0.6, 5);
      expect(speechCalls.get("aa")).toBeCloseTo(0.8, 5);

      // 2. Separate-eyelid auto-blink: with no combined "blink" expression, blinkLeft and blinkRight close automatically.
      model.mouth(0);
      model.setExpressions([]);
      model.advance(0.5);
      setSpy.mockClear();
      let maxBlinkL = 0;
      let maxBlinkR = 0;
      for (let i = 0; i < 320; i++) {
        model.update(0.02);
        for (const [k, v] of setSpy.mock.calls) {
          if (k === "blinkLeft") maxBlinkL = Math.max(maxBlinkL, v);
          if (k === "blinkRight") maxBlinkR = Math.max(maxBlinkR, v);
        }
        setSpy.mockClear();
      }
      expect(maxBlinkL).toBeGreaterThan(0.8);
      expect(maxBlinkR).toBeGreaterThan(0.8);

      // 3. Partial layer override: Idle (layer 0) moves hips Y upward; Nod (layer 2) animates head only.
      // Playing Nod on layer 2 must NOT freeze hips Y (bounds().y1 on HipsMesh) driven by Idle on layer 0!
      model.play("anim:0", 0, { loop: true });
      model.update(0);
      const restBounds = model.bounds()!;
      model.play("anim:1", 2, { priority: 2 });
      model.update(0.5);
      const layeredBounds = model.bounds()!;
      expect(layeredBounds.y1).toBeLessThan(restBounds.y1 - 20);

      model.dispose();
    } finally {
      setSpy.mockRestore();
    }
  });

  test("preserves constant and STEP clip poses across mixer frames alongside procedural gaze", async () => {
    // Constant / STEP keyframes on head (procedural bone), leftUpperArm (humanoid bone), and hips.translation.
    const floats = new Float32Array([
      // 0: mesh positions (3 * vec3 = 36B, offset 0) — extends 0.3m along +X/+Y so Z-rotations shift bounds
      0,
      0,
      0,
      0.3,
      0,
      0,
      0,
      0.3,
      0,
      // 1: anim times [0, 1] (2 * scalar = 8B, offset 36)
      0,
      1,
      // 2: constant head rotation (+60 deg Z: sin(30)=0.5, cos(30)=0.8660254) (2 * vec4 = 32B, offset 44)
      0,
      0,
      0.5,
      0.8660254,
      0,
      0,
      0.5,
      0.8660254,
      // 3: STEP arm rotation (+90 deg Z: sin(45)=SQRT1_2, cos(45)=SQRT1_2) (2 * vec4 = 32B, offset 76)
      0,
      0,
      Math.SQRT1_2,
      Math.SQRT1_2,
      0,
      0,
      Math.SQRT1_2,
      Math.SQRT1_2,
      // 4: constant hips translation [0, 1.15, 0] (2 * vec3 = 24B, offset 108)
      0,
      1.15,
      0,
      0,
      1.15,
      0,
    ]);
    const bin = new Uint8Array(floats.buffer);
    const boneNodes: { name: string; translation: number[]; children?: number[] }[] =
      REQUIRED_BONES.map(([name, translation, children]) => ({
        name,
        translation: [...translation],
        ...(children.length > 0 ? { children: [...children] } : {}),
      }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const leftUpperArmIndex = REQUIRED_BONES.findIndex(([name]) => name === "leftUpperArm");
    const headMesh = boneNodes.length;
    const armMesh = boneNodes.length + 1;
    boneNodes[2] = { ...boneNodes[2]!, children: [headMesh] };
    boneNodes[leftUpperArmIndex] = {
      ...boneNodes[leftUpperArmIndex]!,
      children: [...(boneNodes[leftUpperArmIndex]!.children ?? []), armMesh],
    };

    const glb = buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 8 },
          { buffer: 0, byteOffset: 44, byteLength: 32 },
          { buffer: 0, byteOffset: 76, byteLength: 32 },
          { buffer: 0, byteOffset: 108, byteLength: 24 },
        ],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [0, 0, 0],
            max: [0.3, 0.3, 0],
          },
          { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
          { bufferView: 2, componentType: 5126, count: 2, type: "VEC4" },
          { bufferView: 3, componentType: 5126, count: 2, type: "VEC4" },
          { bufferView: 4, componentType: 5126, count: 2, type: "VEC3" },
        ],
        meshes: [{ name: "Flag", primitives: [{ attributes: { POSITION: 0 } }] }],
        nodes: [...boneNodes, { name: "HeadFlag", mesh: 0 }, { name: "ArmFlag", mesh: 0 }],
        scenes: [{ nodes: [0] }],
        scene: 0,
        animations: [
          {
            name: "HoldPose",
            samplers: [
              { input: 1, output: 2, interpolation: "LINEAR" },
              { input: 1, output: 3, interpolation: "STEP" },
              { input: 1, output: 4, interpolation: "STEP" },
            ],
            channels: [
              { sampler: 0, target: { node: 2, path: "rotation" } },
              { sampler: 1, target: { node: leftUpperArmIndex, path: "rotation" } },
              { sampler: 2, target: { node: 0, path: "translation" } },
            ],
          },
        ],
        extensionsUsed: ["VRMC_vrm"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: {
              name: "HeldPose",
              authors: ["Test"],
              licenseUrl: "https://vrm.dev/licenses/1.0/",
            },
            humanoid: { humanBones },
          },
        },
      },
      bin,
    );

    const surface = fakeSurface();
    const canvas = fakeCanvas(300, 400);
    const model = await loadVrmModel(canvas, glb, { seed: 1, surface });
    model.lookAt(0.4, 0);
    model.advance(0.1);
    const restWhole = model.bounds()!;

    model.play("anim:0", 0, { loop: true });
    model.update(0.2);
    const frame1Whole = model.bounds()!;
    // Head rotated +60 deg Z (pushing HeadFlag into -X -> x0 left), leftUpperArm rotated +90 deg Z
    // (pulling ArmFlag inward from +X -> x1 left), and hips rose +0.25m (-> y0 up).
    expect(frame1Whole.x0).toBeLessThan(restWhole.x0 - 150);
    expect(frame1Whole.x1).toBeLessThan(restWhole.x1 - 100);
    expect(frame1Whole.y0).toBeLessThan(restWhole.y0 - 150);

    // Frame 2 has identical keyframe values (accu1 === accu0 in Three.js PropertyMixer):
    // neither head, leftUpperArm, nor hips may snap back toward rest!
    model.update(0.2);
    const frame2Whole = model.bounds()!;
    expect(Math.abs(frame2Whole.x0 - frame1Whole.x0)).toBeLessThan(5);
    expect(Math.abs(frame2Whole.x1 - frame1Whole.x1)).toBeLessThan(5);
    expect(Math.abs(frame2Whole.y0 - frame1Whole.y0)).toBeLessThan(5);

    // Stopping the clip restores the rest pose cleanly.
    model.play(null, 0);
    model.update(0.2);
    const stoppedWhole = model.bounds()!;
    expect(Math.abs(stoppedWhole.x0 - restWhole.x0)).toBeLessThan(5);
    expect(Math.abs(stoppedWhole.x1 - restWhole.x1)).toBeLessThan(5);
    expect(Math.abs(stoppedWhole.y0 - restWhole.y0)).toBeLessThan(5);

    model.dispose();
  });

  const mtoonOutfitGlb = (): Uint8Array => {
    const positions = new Float32Array([
      // 0..2: body triangle spanning y=0..1.6
      -0.1, 0, 0, 0.1, 0, 0, 0, 1.6, 0,
      // 3..5: cape triangle at x=-0.36..-0.20, y=1.00..1.20, z=0.08
      -0.36, 1.0, 0.08, -0.2, 1.0, 0.08, -0.28, 1.2, 0.08,
    ]);
    const posBytes = new Uint8Array(positions.buffer);
    const bin = new Uint8Array(posBytes.byteLength + TINY_PNG.byteLength);
    bin.set(posBytes, 0);
    bin.set(TINY_PNG, posBytes.byteLength);
    const boneNodes = REQUIRED_BONES.map(([name, translation, children]) => ({
      name,
      translation: [...translation],
      ...(children.length > 0 ? { children: [...children] } : {}),
    }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));

    return buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
          { buffer: 0, byteOffset: posBytes.byteLength, byteLength: TINY_PNG.byteLength },
        ],
        accessors: [
          {
            bufferView: 0,
            byteOffset: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.1, 0, 0],
            max: [0.1, 1.6, 0],
          },
          {
            bufferView: 0,
            byteOffset: 36,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.36, 1.0, 0.08],
            max: [-0.2, 1.2, 0.08],
          },
        ],
        images: [{ bufferView: 1, mimeType: "image/png" }],
        textures: [{ source: 0 }],
        materials: [
          {
            name: "BodyMToon",
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 1],
              baseColorTexture: { index: 0 },
            },
            extensions: {
              VRMC_materials_mtoon: {
                specVersion: "1.0",
                shadeColorFactor: [0.8, 0.8, 0.8],
              },
            },
          },
          {
            name: "CapeMToon",
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 1],
              baseColorTexture: { index: 0 },
            },
            extensions: {
              VRMC_materials_mtoon: {
                specVersion: "1.0",
                shadeColorFactor: [0.5, 0.5, 0.5],
              },
            },
          },
          {
            name: "VeilMToon",
            alphaMode: "BLEND",
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 0.5],
              baseColorTexture: { index: 0 },
            },
            extensions: {
              VRMC_materials_mtoon: {
                specVersion: "1.0",
                shadeColorFactor: [0.6, 0.6, 0.6],
              },
            },
          },
        ],
        meshes: [
          { name: "BodyMesh", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
          { name: "CapeMesh", primitives: [{ attributes: { POSITION: 1 }, material: 1 }] },
          { name: "VeilMesh", primitives: [{ attributes: { POSITION: 1 }, material: 2 }] },
        ],
        nodes: [
          ...boneNodes,
          { name: "Body", mesh: 0 },
          { name: "Cape", mesh: 1 },
          { name: "Veil", mesh: 2 },
        ],
        scenes: [{ nodes: [0, boneNodes.length, boneNodes.length + 1, boneNodes.length + 2] }],
        scene: 0,
        extensionsUsed: ["VRMC_vrm", "VRMC_materials_mtoon", "LAPLACE_outfit"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: { name: "MToonMask", authors: ["Test"], licenseUrl: "https://vrm.dev/" },
            humanoid: { humanBones },
            expressions: {
              preset: {
                happy: {
                  materialColorBinds: [
                    { material: 0, type: "shadeColor", targetValue: [1, 0.2, 0.2, 1] },
                    { material: 1, type: "color", targetValue: [0.2, 0.4, 1, 1] },
                  ],
                  textureTransformBinds: [
                    { material: 0, scale: [0.5, 0.5], offset: [0.25, 0.5] },
                    { material: 1, scale: [0.5, 1], offset: [0.5, 0.25] },
                  ],
                },
              },
            },
          },
          LAPLACE_outfit: {
            expressions: [{ name: "Cape Off", hide: ["Cape", "Veil"], morphs: [] }],
          },
        },
      },
      bin,
    );
  };

  test("loads MToonNodeMaterial and wires dithered maskNode on LAPLACE_outfit without flipping transparent", async () => {
    const glb = mtoonOutfitGlb();

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("createImageBitmap", async () => fakeBitmap(8, 8));
    try {
      const loaded = await loadVrmScene(glb, { requireImageBitmap: true });
      try {
        expect(
          warnSpy.mock.calls.filter(([msg]) => String(msg).includes("not supported")),
        ).toHaveLength(0);
        const bodyMesh = loaded.partNodes.get("Body") as Mesh;
        const capeMesh = loaded.partNodes.get("Cape") as Mesh;
        const veilMesh = loaded.partNodes.get("Veil") as Mesh;
        expect(bodyMesh.material).toBeInstanceOf(MToonNodeMaterial);
        expect(capeMesh.material).toBeInstanceOf(MToonNodeMaterial);
        expect(veilMesh.material).toBeInstanceOf(MToonNodeMaterial);
        const bodyMat = bodyMesh.material as MToonNodeMaterial;
        const capeMat = capeMesh.material as MToonNodeMaterial;
        const veilMat = veilMesh.material as MToonNodeMaterial;
        expect(capeMat.isNodeMaterial).toBe(true);
        expect(bodyMat.maskNode).toBeNull();
        expect(capeMat.maskNode).not.toBeNull();
        expect(capeMat.transparent).toBe(false);
        expect(
          (capeMat.userData as { __eidolonOutfitFade?: { value: number } }).__eidolonOutfitFade
            ?.value,
        ).toBe(1);
        // Already-transparent MToon parts must keep maskNode null so rest opacity=0.5 loses no pixels.
        expect(veilMat.transparent).toBe(true);
        expect(veilMat.maskNode).toBeNull();
        expect(veilMat.opacity).toBeCloseTo(0.5, 5);

        const gpu = fakeGpuDevice();
        await adoptSceneTextures(createGpuTextures(gpu.device), loaded.vrm.scene);
        expect(bodyMat.map).toBeInstanceOf(UploadedTexture);
        expect(capeMat.map).toBeInstanceOf(UploadedTexture);
        expect(capeMat.map).not.toBe(bodyMat.map);

        const restBodyShadeR = bodyMat.shadeColorFactor.r;
        const restCapeR = capeMat.color.r;
        loaded.vrm.expressionManager!.setValue("happy", 1);
        loaded.vrm.expressionManager!.update();
        expect(bodyMat.shadeColorFactor.r).toBeCloseTo(1, 5);
        expect(bodyMat.shadeColorFactor.g).toBeCloseTo(0.2, 5);
        expect(capeMat.color.r).toBeCloseTo(0.2, 5);
        expect(capeMat.color.b).toBeCloseTo(1, 5);
        expect([bodyMat.map!.offset.x, bodyMat.map!.offset.y]).toEqual([0.25, 0.5]);
        expect([bodyMat.map!.repeat.x, bodyMat.map!.repeat.y]).toEqual([0.5, 0.5]);
        // LAPLACE_outfit cloned CapeMToon; retargeted TextureTransformBind must move Cape's UploadedTexture.
        expect([capeMat.map!.offset.x, capeMat.map!.offset.y]).toEqual([0.5, 0.25]);
        expect([capeMat.map!.repeat.x, capeMat.map!.repeat.y]).toEqual([0.5, 1]);

        loaded.vrm.expressionManager!.setValue("happy", 0);
        loaded.vrm.expressionManager!.update();
        expect(bodyMat.shadeColorFactor.r).toBeCloseTo(restBodyShadeR, 5);
        expect(capeMat.color.r).toBeCloseTo(restCapeR, 5);
        expect([capeMat.map!.offset.x, capeMat.map!.offset.y]).toEqual([0, 0]);
        expect([capeMat.map!.repeat.x, capeMat.map!.repeat.y]).toEqual([1, 1]);

        loaded.vrm.expressionManager!.setValue("Cape Off", 1);
        loaded.vrm.expressionManager!.update();
        expect(capeMat.opacity).toBe(0);
        expect(capeMat.transparent).toBe(false);
        expect(
          (capeMat.userData as { __eidolonOutfitFade?: { value: number } }).__eidolonOutfitFade
            ?.value,
        ).toBe(0);
        expect(veilMat.opacity).toBe(0);
        expect(veilMat.maskNode).toBeNull();

        loaded.vrm.expressionManager!.setValue("Cape Off", 0);
        loaded.vrm.expressionManager!.update();
        expect(capeMat.opacity).toBe(1);
        expect(
          (capeMat.userData as { __eidolonOutfitFade?: { value: number } }).__eidolonOutfitFade
            ?.value,
        ).toBe(1);
        expect(veilMat.opacity).toBeCloseTo(0.5, 5);
      } finally {
        disposeVrmScene(loaded.vrm.scene, loaded.bitmaps);
      }
    } finally {
      warnSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    let lastCamera: Parameters<VrmSurface["render"]>[2] | null = null;
    let lostTrigger: (() => void) | null = null;
    const renders: ViewportSize[] = [];
    const surface: VrmSurface = {
      render(_pr, size, camera) {
        renders.push(size);
        lastCamera = camera;
      },
      alphaAt: () => 1,
      onLost(handler) {
        lostTrigger = handler;
      },
      dispose: () => {},
    };
    const width = 400;
    const height = 500;
    const offscreenLike = { width, height } as unknown as OffscreenCanvas;
    const model = await loadVrmModel(offscreenLike, glb, { seed: 5, surface });
    model.update(0);
    const view = viewFor(companionBox(model.bounds()!), model.inventory.canvas, { width, height });
    model.draw(1, view);
    expect(renders[0]).toEqual({ width, height });
    const p = new Vector3(-0.28, 1.08, 0.08).project(
      lastCamera as unknown as import("three").Camera,
    );
    const capeX = ((p.x + 1) / 2) * width;
    const capeY = ((1 - p.y) / 2) * height;
    expect(model.hitTest(capeX, capeY)).toBe("HitAreaBody");

    model.wear({ poses: [], parameters: [{ id: "Cape Off", value: 1 }], hiddenParts: [] });
    model.update(0);
    expect(model.hitTest(capeX, capeY)).toBeNull();

    // Context loss before onTrap is registered replays immediately when onTrap attaches.
    lostTrigger!();
    const trapped = vi.fn();
    model.onTrap(trapped);
    expect(trapped).toHaveBeenCalledTimes(1);
    expect(trapped.mock.calls[0]?.[0]).toMatchObject({ code: "lost" });
    model.dispose();
  });

  test("rejects with AvatarError('webgl'), closes bitmaps, and emits no unhandled rejection when WebGPURenderer.init fails", async () => {
    const bitmaps: FakeBitmap[] = [];
    vi.stubGlobal("createImageBitmap", async () => {
      const bm = fakeBitmap(16, 16);
      bitmaps.push(bm);
      return bm;
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const canvas = Object.assign(fakeCanvas(320, 400), {
        width: 320,
        height: 400,
        style: {},
        getContext: () => null,
      }) as unknown as HTMLCanvasElement;
      await expect(loadVrmModel(canvas, TEST_VRM, { forceWebGL: true })).rejects.toMatchObject({
        name: "AvatarError",
        code: "webgl",
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(bitmaps.length).toBeGreaterThan(0);
      expect(bitmaps.every((bm) => bm.closed === 1)).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      vi.unstubAllGlobals();
    }
  });

  test("compiles shaders against the GPU textures while their pixels are still copying in", async () => {
    vi.stubGlobal("createImageBitmap", async () => fakeBitmap(8, 8));
    const gpu = fakeGpuDevice({ manualWorkDone: true });
    vi.spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (
      this: WebGPURenderer,
    ) {
      Object.assign(this as unknown as Record<string, unknown>, {
        _initialized: true,
        backend: { isWebGPUBackend: true, device: gpu.device },
      });
      return this;
    });
    vi.spyOn(WebGPURenderer.prototype, "setClearColor").mockImplementation(() => {});
    vi.spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(async () => {});
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    let atCompile: { readonly copying: number; readonly sampled: unknown[] } | null = null;
    vi.spyOn(WebGPURenderer.prototype, "compileAsync").mockImplementation(async (scene) => {
      await flush();
      const sampled: unknown[] = [];
      scene.traverse((node) => {
        if (node instanceof Mesh && (node.material as MToonNodeMaterial).map) {
          sampled.push((node.material as MToonNodeMaterial).map);
        }
      });
      atCompile = { copying: gpu.workWaiters.length, sampled };
      return {} as never;
    });
    try {
      let loaded = false;
      const loading = loadVrmModel(fakeCanvas(), TEST_VRM).finally(() => {
        loaded = true;
      });
      // No copy lands until compileAsync has started.
      await vi.waitFor(
        () => {
          expect(atCompile).not.toBeNull();
        },
        { timeout: 5000, interval: 1 },
      );
      expect(atCompile!.copying).toBeGreaterThan(0);
      while (!loaded) {
        while (gpu.workWaiters.length > 0) gpu.workWaiters.shift()!();
        await flush();
      }
      const model = await loading;
      expect(atCompile!.sampled.length).toBeGreaterThan(0);
      expect(atCompile!.sampled.every((map) => map instanceof UploadedTexture)).toBe(true);
      model.dispose();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  test("surfaces WebGPU device loss during compileAsync and sticky WebGL2 context loss on render", async () => {
    vi.stubGlobal("createImageBitmap", async () => fakeBitmap(8, 8));
    let loseDuringCompile = true;
    let useWebGPU = true;
    let gpu = fakeGpuDevice();
    const initSpy = vi.spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (
      this: WebGPURenderer,
    ) {
      let resolveLost!: (info: { reason?: string }) => void;
      const lost = new Promise<{ reason?: string }>((r) => {
        resolveLost = r;
      });
      gpu = fakeGpuDevice({ pixelAlpha: 200 });
      const device: GpuDeviceLike = { ...gpu.device, lost };
      Object.assign(this as unknown as Record<string, unknown>, {
        _initialized: true,
        backend: useWebGPU ? { isWebGPUBackend: true, device } : {},
        __triggerLost: () => resolveLost({ reason: "unknown" }),
      });
      return this;
    });
    const clearSpy = vi
      .spyOn(WebGPURenderer.prototype, "setClearColor")
      .mockImplementation(() => {});
    const compileSpy = vi
      .spyOn(WebGPURenderer.prototype, "compileAsync")
      .mockImplementation(async function (this: WebGPURenderer) {
        if (loseDuringCompile) {
          (this as unknown as { __triggerLost(): void }).__triggerLost();
          await Promise.resolve();
        }
        return {} as never;
      });
    const disposeSpy = vi
      .spyOn(WebGPURenderer.prototype, "dispose")
      .mockImplementation(async () => {});
    try {
      const canvasA = Object.assign(fakeCanvas(320, 400), {
        width: 320,
        height: 400,
        style: {},
      }) as unknown as HTMLCanvasElement;
      await expect(loadVrmModel(canvasA, TEST_VRM, { forceWebGL: true })).rejects.toMatchObject({
        name: "AvatarError",
        code: "lost",
      });

      loseDuringCompile = false;
      useWebGPU = false;
      let activeTarget: unknown = null;
      const setSizeSpy = vi.spyOn(WebGPURenderer.prototype, "setSize").mockImplementation(() => {});
      const getTargetSpy = vi
        .spyOn(WebGPURenderer.prototype, "getRenderTarget")
        .mockImplementation(() => activeTarget as never);
      const setTargetSpy = vi
        .spyOn(WebGPURenderer.prototype, "setRenderTarget")
        .mockImplementation((target) => {
          activeTarget = target;
        });
      const clearBufferSpy = vi
        .spyOn(WebGPURenderer.prototype, "clear")
        .mockImplementation(() => {});
      const seenDitherOffsets: [number, number][] = [];
      const seenRenderTargets: unknown[] = [];
      const renderSpy = vi.spyOn(WebGPURenderer.prototype, "render").mockImplementation(() => {});
      const readPixelsSpy = vi
        .spyOn(WebGPURenderer.prototype, "readRenderTargetPixelsAsync")
        .mockResolvedValue(new Uint8Array([0, 0, 0, 200]));
      try {
        const canvasB = Object.assign(fakeCanvas(320, 400), {
          width: 320,
          height: 400,
          style: {},
        }) as unknown as HTMLCanvasElement;
        const model = await loadVrmModel(canvasB, mtoonOutfitGlb(), { forceWebGL: true });
        const findVec2InNode = (
          node: unknown,
          seen = new Set<unknown>(),
        ): { x: number; y: number } | null => {
          if (typeof node !== "object" || node === null || seen.has(node)) return null;
          seen.add(node);
          if ("isVector2" in node && node.isVector2 === true) {
            return node as unknown as { x: number; y: number };
          }
          for (const val of Object.values(node)) {
            const hit = findVec2InNode(val, seen);
            if (hit !== null) return hit;
          }
          return null;
        };
        renderSpy.mockImplementation((scene) => {
          seenRenderTargets.push(activeTarget);
          scene.traverse((obj) => {
            if (!(obj instanceof Mesh)) return;
            const vec = findVec2InNode((obj.material as MToonNodeMaterial).maskNode);
            if (vec && seenDitherOffsets.length < 8) {
              seenDitherOffsets.push([vec.x, vec.y]);
            }
          });
        });
        model.draw(2, { zoom: 1, x: 0, y: 0 });
        expect(seenDitherOffsets[0]).toEqual([0, 0]);
        seenDitherOffsets.length = 0;

        // Top-left corner (0, 0) lies outside the conservative character box and skips GPU readback.
        readPixelsSpy.mockClear();
        expect(model.alphaAt(0, 0)).toBe(0);
        expect(readPixelsSpy).not.toHaveBeenCalled();

        // WebGL 2 draws each read's pixel into the 1×1 target before alphaAt returns, so the next
        // frame can't change it: at DPR=2 (640x800), CSS (140, 120) is pixel (280, 240), dither and all.
        seenRenderTargets.length = 0;
        const w1 = model.alphaAt(140, 120);
        const w2 = model.alphaAt(150, 200);
        expect(seenDitherOffsets).toEqual([
          [280, 240],
          [300, 400],
        ]);
        expect(seenRenderTargets).toHaveLength(2);
        expect(seenRenderTargets.every((t) => t !== null)).toBe(true);
        expect(activeTarget).toBeNull();
        expect(await w1).toBeCloseTo(200 / 255, 5);
        expect(await w2).toBeCloseTo(200 / 255, 5);
        seenDitherOffsets.length = 0;
        model.draw(2, { zoom: 1, x: 0, y: 0 });
        expect(seenDitherOffsets[0]).toEqual([0, 0]);

        canvasB.dispatchEvent(new Event("webglcontextlost"));
        expect(() => model.draw(1, { zoom: 1, x: 0, y: 0 })).toThrow(
          expect.objectContaining({ name: "AvatarError", code: "lost" }),
        );
        model.dispose();

        // WebGPU copies each read's pixel out of the canvas texture this task drew, before alphaAt
        // returns: no second pass and no second set of pipelines to compile.
        useWebGPU = true;
        compileSpy.mockClear();
        readPixelsSpy.mockClear();
        const canvasC = Object.assign(fakeCanvas(320, 400), {
          width: 320,
          height: 400,
          style: {},
        }) as unknown as HTMLCanvasElement;
        const gpuModel = await loadVrmModel(canvasC, mtoonOutfitGlb());
        expect(compileSpy).toHaveBeenCalledTimes(1);
        seenRenderTargets.length = 0;
        gpuModel.draw(2, { zoom: 1, x: 0, y: 0 });
        expect(gpuModel.alphaAt(0, 0)).toBe(0);
        const p1 = gpuModel.alphaAt(140, 120);
        const p2 = gpuModel.alphaAt(150, 200);
        expect(gpu.pixelReads).toEqual([
          { texture: { kind: "canvas texture" }, x: 280, y: 240, bytesPerRow: 256 },
          { texture: { kind: "canvas texture" }, x: 300, y: 400, bytesPerRow: 256 },
        ]);
        const [a1, a2] = await Promise.all([p1, p2]);
        expect(a1).toBeCloseTo(200 / 255, 5);
        expect(a2).toBeCloseTo(200 / 255, 5);
        expect(seenRenderTargets).toEqual([null]);
        expect(readPixelsSpy).not.toHaveBeenCalled();
        expect(compileSpy).toHaveBeenCalledTimes(1);
        expect(gpu.buffers.map((b) => b.destroyed)).toEqual([true, true]);
        gpuModel.dispose();
      } finally {
        setSizeSpy.mockRestore();
        getTargetSpy.mockRestore();
        setTargetSpy.mockRestore();
        clearBufferSpy.mockRestore();
        renderSpy.mockRestore();
        readPixelsSpy.mockRestore();
      }
    } finally {
      initSpy.mockRestore();
      clearSpy.mockRestore();
      compileSpy.mockRestore();
      disposeSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("applies active morph targets to VRM bounds/hitTest/alphaAt and never pre-rejects non-strided spike vertices", async () => {
    // Build a 2,400-vertex skinned mesh (>1,536 sample budget -> step=2, sampling even indices + 2399):
    // - Indices 0, 2, 4, ... sit near x=-0.06..0.06, y=0.0..1.6.
    // - Triangle (1, 3, 5) uses ONLY odd un-sampled indices out at x=0.52..0.64, y=1.05..1.18.
    // - A second skinned mesh has a morph target ("SlideLeft", shifting x by -0.55 to x=-0.65..-0.45).
    const vertCount = 2400;
    const spikePos = new Float32Array(vertCount * 3);
    const spikeJoints = new Uint16Array(vertCount * 4);
    const spikeWeights = new Float32Array(vertCount * 4);
    for (let i = 0; i < vertCount; i++) {
      const t = i / (vertCount - 1);
      spikePos[i * 3] = (i % 6 === 0 ? -0.05 : 0.05) * (i % 2 === 0 ? 1 : 0.5);
      spikePos[i * 3 + 1] = t * 1.6;
      spikePos[i * 3 + 2] = 0.02;
      spikeJoints[i * 4] = 0;
      spikeWeights[i * 4] = 1;
    }
    // Odd indices 1, 3, 5 form a front-facing CCW triangle far right at x=0.52..0.64, y=1.05..1.18.
    spikePos.set([0.52, 1.05, 0.05], 1 * 3);
    spikePos.set([0.64, 1.05, 0.05], 3 * 3);
    spikePos.set([0.58, 1.18, 0.05], 5 * 3);
    const spikeIndices = new Uint16Array([0, 2, 4, 1, 3, 5]);

    const morphBasePos = new Float32Array([-0.1, 1.0, 0.06, 0.1, 1.0, 0.06, 0.0, 1.2, 0.06]);
    const morphDelta = new Float32Array([-0.55, 0, 0, -0.55, 0, 0, -0.55, 0, 0]);
    const morphJoints = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const morphWeights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const invBind = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.9, 0, 1]);

    const chunks = [
      new Uint8Array(spikePos.buffer),
      new Uint8Array(spikeJoints.buffer),
      new Uint8Array(spikeWeights.buffer),
      new Uint8Array(spikeIndices.buffer),
      new Uint8Array(morphBasePos.buffer),
      new Uint8Array(morphDelta.buffer),
      new Uint8Array(morphJoints.buffer),
      new Uint8Array(morphWeights.buffer),
      new Uint8Array(invBind.buffer),
    ];
    const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
    let totalBytes = 0;
    for (const c of chunks) {
      totalBytes = Math.ceil(totalBytes / 4) * 4;
      views.push({ buffer: 0, byteOffset: totalBytes, byteLength: c.byteLength });
      totalBytes += c.byteLength;
    }
    const bin = new Uint8Array(Math.ceil(totalBytes / 4) * 4);
    for (let idx = 0; idx < chunks.length; idx++) {
      bin.set(chunks[idx]!, views[idx]!.byteOffset);
    }

    const boneNodes = REQUIRED_BONES.map(([name, translation, children]) => ({
      name,
      translation: [...translation],
      ...(children.length > 0 ? { children: [...children] } : {}),
    }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const spikeMeshNode = boneNodes.length;
    const morphMeshNode = boneNodes.length + 1;

    const glb = buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: vertCount,
            type: "VEC3",
            min: [-0.05, 0, 0.02],
            max: [0.64, 1.6, 0.05],
          },
          { bufferView: 1, componentType: 5123, count: vertCount, type: "VEC4" },
          { bufferView: 2, componentType: 5126, count: vertCount, type: "VEC4" },
          { bufferView: 3, componentType: 5123, count: spikeIndices.length, type: "SCALAR" },
          {
            bufferView: 4,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.1, 1.0, 0.06],
            max: [0.1, 1.2, 0.06],
          },
          { bufferView: 5, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 6, componentType: 5123, count: 3, type: "VEC4" },
          { bufferView: 7, componentType: 5126, count: 3, type: "VEC4" },
          { bufferView: 8, componentType: 5126, count: 1, type: "MAT4" },
        ],
        materials: [{ name: "Mat" }],
        meshes: [
          {
            name: "SpikeBody",
            primitives: [
              {
                attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 },
                indices: 3,
                material: 0,
              },
            ],
          },
          {
            name: "MorphRibbon",
            primitives: [
              {
                attributes: { POSITION: 4, JOINTS_0: 6, WEIGHTS_0: 7 },
                targets: [{ POSITION: 5 }],
                extras: { targetNames: ["SlideLeft"] },
                material: 0,
              },
            ],
          },
        ],
        skins: [{ inverseBindMatrices: 8, joints: [0] }],
        nodes: [
          ...boneNodes,
          { name: "SpikeBodyNode", mesh: 0, skin: 0 },
          { name: "MorphRibbonNode", mesh: 1, skin: 0 },
        ],
        scenes: [{ nodes: [0, spikeMeshNode, morphMeshNode] }],
        scene: 0,
        extensionsUsed: ["VRMC_vrm", "LAPLACE_outfit"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: {
              name: "MorphAndSpike",
              authors: ["Test"],
              licenseUrl: "https://vrm.dev/licenses/1.0/",
            },
            humanoid: { humanBones },
            expressions: {
              preset: {
                happy: {
                  morphTargetBinds: [{ node: morphMeshNode, index: 0, weight: 1 }],
                },
              },
            },
          },
          LAPLACE_outfit: {
            expressions: [
              {
                name: "Shift Ribbon",
                hide: [],
                morphs: [{ node: "MorphRibbonNode", target: "SlideLeft", value: 1 }],
              },
            ],
          },
        },
      },
      bin,
    );

    vi.stubGlobal("createImageBitmap", async () => fakeBitmap(8, 8));
    let capturedScene: import("three").Scene | null = null;
    let capturedCamera: import("three").Camera | null = null;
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
    const getTargetSpy = vi
      .spyOn(WebGPURenderer.prototype, "getRenderTarget")
      .mockReturnValue(null);
    const setTargetSpy = vi
      .spyOn(WebGPURenderer.prototype, "setRenderTarget")
      .mockImplementation(() => {});
    const clearBufSpy = vi.spyOn(WebGPURenderer.prototype, "clear").mockImplementation(() => {});
    const renderSpy = vi
      .spyOn(WebGPURenderer.prototype, "render")
      .mockImplementation((scene, camera) => {
        if (capturedCamera === null) {
          capturedScene = scene as import("three").Scene;
          capturedCamera = camera;
        }
      });
    const compileSpy = vi
      .spyOn(WebGPURenderer.prototype, "compileAsync")
      .mockResolvedValue({} as never);
    const readPixelsSpy = vi
      .spyOn(WebGPURenderer.prototype, "readRenderTargetPixelsAsync")
      .mockResolvedValue(new Uint8Array([0, 0, 0, 255]));
    const disposeSpy = vi
      .spyOn(WebGPURenderer.prototype, "dispose")
      .mockImplementation(async () => {});

    try {
      const width = 480;
      const height = 640;
      const canvas = Object.assign(fakeCanvas(width, height), {
        width,
        height,
        style: {},
      }) as unknown as HTMLCanvasElement;
      const model = await loadVrmModel(canvas, glb, { forceWebGL: true, seed: 5 });
      model.update(0);
      const restBounds = model.bounds()!;
      const view = { zoom: 1, x: 0, y: 0 };
      model.draw(1, view);
      expect(capturedCamera).not.toBeNull();

      const clientOf = (wx: number, wy: number, wz: number): [number, number] => {
        const p = new Vector3(wx, wy, wz).project(capturedCamera!);
        return [((p.x + 1) / 2) * width, ((1 - p.y) / 2) * height];
      };

      // 1. Odd-index spike at (0.58, 1.09, 0.05) is skipped by step=2 bounds sampling, yet exact
      // conservative per-bone cullBox keeps both hitTest and alphaAt working with zero false negatives.
      const [spikeX, spikeY] = clientOf(0.58, 1.09, 0.05);
      expect(model.hitTest(spikeX, spikeY)).toBe("HitAreaBody");
      readPixelsSpy.mockClear();
      expect(await model.alphaAt(spikeX, spikeY)).toBe(1);
      expect(readPixelsSpy).toHaveBeenCalledTimes(1);

      // 2. Morph target at (-0.55, 1.08, 0.06) is empty at rest (hitTest=null, alphaAt=0 without GPU readback),
      // then becomes hittable, updates bounds().x0, and passes alphaAt pre-check once activated.
      const [morphedX, morphedY] = clientOf(-0.55, 1.08, 0.06);
      expect(model.hitTest(morphedX, morphedY)).toBeNull();
      readPixelsSpy.mockClear();
      expect(model.alphaAt(morphedX, morphedY)).toBe(0);
      expect(readPixelsSpy).not.toHaveBeenCalled();

      model.setExpressions(["happy"]);
      model.advance(0.5);
      const morphedBounds = model.bounds()!;
      expect(morphedBounds.x0).toBeLessThan(restBounds.x0 - 150);
      expect(model.hitTest(morphedX, morphedY)).toBe("HitAreaBody");
      readPixelsSpy.mockClear();
      expect(await model.alphaAt(morphedX, morphedY)).toBe(1);
      expect(readPixelsSpy).toHaveBeenCalledTimes(1);

      // 3. LAPLACE_outfit MorphOffsetBind + absolute morphTargetsRelative=false geometry also update
      // bounds, hitTest, and alphaAt accurately.
      model.setExpressions([]);
      model.wear({ poses: [], parameters: [{ id: "Shift Ribbon", value: 1 }], hiddenParts: [] });
      model.advance(0.5);
      let ribbonMesh: Mesh | null = null;
      capturedScene!.traverse((obj) => {
        if (obj instanceof Mesh && obj.morphTargetDictionary?.SlideLeft !== undefined) {
          ribbonMesh = obj;
        }
      });
      expect(ribbonMesh).not.toBeNull();
      const absGeom = ribbonMesh!.geometry;
      absGeom.morphTargetsRelative = false;
      const absTarget = absGeom.morphAttributes.position![0]!;
      for (let i = 0; i < 3; i++) {
        absTarget.setXYZ(
          i,
          morphBasePos[i * 3]! - 0.55,
          morphBasePos[i * 3 + 1]!,
          morphBasePos[i * 3 + 2]!,
        );
      }
      // Reset cached morph max-abs via update(0) and verify absolute morph target bounds + hitTest.
      model.update(0);
      expect(model.bounds()!.x0).toBeLessThan(restBounds.x0 - 150);
      expect(model.hitTest(morphedX, morphedY)).toBe("HitAreaBody");

      // 4. Wide MToon outlines in both worldCoordinates and screenCoordinates expand alphaAt cull bounds
      // from material settings rather than pre-rejecting outline pixels outside the base mesh box.
      model.wear(null);
      model.advance(0.5);
      const [outlineX, outlineY] = clientOf(-0.35, 1.08, 0.06);
      readPixelsSpy.mockClear();
      expect(model.alphaAt(outlineX, outlineY)).toBe(0);
      expect(readPixelsSpy).not.toHaveBeenCalled();

      const origMat = ribbonMesh!.material as import("three").Material;
      const worldOutlineMat = Object.assign(origMat.clone(), {
        isOutline: true,
        outlineWidthMode: "worldCoordinates",
        outlineWidthFactor: 0.3,
      });
      ribbonMesh!.material = [origMat, worldOutlineMat];
      model.update(0);
      readPixelsSpy.mockClear();
      expect(await model.alphaAt(outlineX, outlineY)).toBe(1);
      expect(readPixelsSpy).toHaveBeenCalledTimes(1);
      expect(model.alphaAt(0, 0)).toBe(0);

      const screenOutlineMat = Object.assign(origMat.clone(), {
        isOutline: true,
        outlineWidthMode: "screenCoordinates",
        outlineWidthFactor: 0.25,
      });
      ribbonMesh!.material = [origMat, screenOutlineMat];
      model.update(0);
      readPixelsSpy.mockClear();
      expect(await model.alphaAt(outlineX, outlineY)).toBe(1);
      expect(readPixelsSpy).toHaveBeenCalledTimes(1);
      expect(model.alphaAt(0, 0)).toBe(0);
      worldOutlineMat.dispose();
      screenOutlineMat.dispose();

      model.dispose();
    } finally {
      initSpy.mockRestore();
      clearSpy.mockRestore();
      setSizeSpy.mockRestore();
      getTargetSpy.mockRestore();
      setTargetSpy.mockRestore();
      clearBufSpy.mockRestore();
      renderSpy.mockRestore();
      compileSpy.mockRestore();
      readPixelsSpy.mockRestore();
      disposeSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  test("hits mirrored negative-scale SkinnedMesh front faces and EXT_mesh_gpu_instancing copies", async () => {
    // 1. MirroredSleeve: FrontSide SkinnedMesh on a node with scale [-1, 1, 1] and local CCW triangle
    //    at x=0.22..0.42, y=1.0..1.2 -> mirrors in world space to x=-0.42..-0.22 with CW world winding.
    // 2. InstancedPins: EXT_mesh_gpu_instancing mesh with 600 instances: instance 0 at (+0.35, 1.48)
    //    in HitAreaHead, instance 1 outermost right at (+0.62, 1.25), instances 2..598 clustered at
    //    (+0.35, 1.25), and instance 599 at (+0.35, 1.05) in HitAreaBody.
    const bodyPos = new Float32Array([-0.08, 0, 0, 0.08, 0, 0, 0, 1.6, 0]);
    const sleeveLocalPos = new Float32Array([0.22, 1.0, 0.06, 0.42, 1.0, 0.06, 0.32, 1.2, 0.06]);
    const sleeveJoints = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const sleeveWeights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const invBind = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.9, 0, 1]);
    const pinLocalPos = new Float32Array([-0.08, -0.08, 0, 0.08, -0.08, 0, 0, 0.08, 0]);
    const instCount = 600;
    const instanceTrans = new Float32Array(instCount * 3);
    instanceTrans.set([0.35, 1.48, 0.06], 0);
    instanceTrans.set([0.62, 1.25, 0.06], 3);
    for (let k = 2; k < instCount - 1; k++) {
      instanceTrans.set([0.35, 1.25, 0.06], k * 3);
    }
    instanceTrans.set([0.35, 1.05, 0.06], (instCount - 1) * 3);

    const chunks = [
      new Uint8Array(bodyPos.buffer),
      new Uint8Array(sleeveLocalPos.buffer),
      new Uint8Array(sleeveJoints.buffer),
      new Uint8Array(sleeveWeights.buffer),
      new Uint8Array(invBind.buffer),
      new Uint8Array(pinLocalPos.buffer),
      new Uint8Array(instanceTrans.buffer),
    ];
    const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
    let totalBytes = 0;
    for (const c of chunks) {
      totalBytes = Math.ceil(totalBytes / 4) * 4;
      views.push({ buffer: 0, byteOffset: totalBytes, byteLength: c.byteLength });
      totalBytes += c.byteLength;
    }
    const bin = new Uint8Array(Math.ceil(totalBytes / 4) * 4);
    for (let idx = 0; idx < chunks.length; idx++) {
      bin.set(chunks[idx]!, views[idx]!.byteOffset);
    }

    const boneNodes: {
      name: string;
      translation?: number[];
      scale?: number[];
      children?: number[];
    }[] = REQUIRED_BONES.map(([name, translation, children]) => ({
      name,
      translation: [...translation],
      ...(children.length > 0 ? { children: [...children] } : {}),
    }));
    const humanBones = Object.fromEntries(REQUIRED_BONES.map(([bone], node) => [bone, { node }]));
    const mirroredJointNode = boneNodes.length;
    boneNodes[0] = {
      ...boneNodes[0]!,
      children: [...(boneNodes[0]!.children ?? []), mirroredJointNode],
    };
    boneNodes.push({ name: "mirroredJoint", scale: [-1, 1, 1] });
    const bodyNode = boneNodes.length;
    const sleeveNode = boneNodes.length + 1;
    const pinsNode = boneNodes.length + 2;

    const glb = buildGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.08, 0, 0],
            max: [0.08, 1.6, 0],
          },
          {
            bufferView: 1,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [0.22, 1.0, 0.06],
            max: [0.42, 1.2, 0.06],
          },
          { bufferView: 2, componentType: 5123, count: 3, type: "VEC4" },
          { bufferView: 3, componentType: 5126, count: 3, type: "VEC4" },
          { bufferView: 4, componentType: 5126, count: 1, type: "MAT4" },
          {
            bufferView: 5,
            componentType: 5126,
            count: 3,
            type: "VEC3",
            min: [-0.08, -0.08, 0],
            max: [0.08, 0.08, 0],
          },
          { bufferView: 6, componentType: 5126, count: instCount, type: "VEC3" },
        ],
        materials: [{ name: "SingleSidedMat", doubleSided: false }],
        meshes: [
          { name: "Body", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
          {
            name: "MirroredSleeve",
            primitives: [{ attributes: { POSITION: 1, JOINTS_0: 2, WEIGHTS_0: 3 }, material: 0 }],
          },
          { name: "Pin", primitives: [{ attributes: { POSITION: 5 }, material: 0 }] },
        ],
        skins: [{ inverseBindMatrices: 4, joints: [mirroredJointNode] }],
        nodes: [
          ...boneNodes,
          { name: "BodyNode", mesh: 0 },
          { name: "MirroredSleeveNode", mesh: 1, skin: 0, scale: [-1, 1, 1] },
          {
            name: "InstancedPinsNode",
            mesh: 2,
            extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 6 } } },
          },
        ],
        scenes: [{ nodes: [0, bodyNode, sleeveNode, pinsNode] }],
        scene: 0,
        extensionsUsed: ["VRMC_vrm", "EXT_mesh_gpu_instancing"],
        extensions: {
          VRMC_vrm: {
            specVersion: "1.0",
            meta: {
              name: "MirroredAndInstanced",
              authors: ["Test"],
              licenseUrl: "https://vrm.dev/licenses/1.0/",
            },
            humanoid: { humanBones },
          },
        },
      },
      bin,
    );

    vi.stubGlobal("createImageBitmap", async () => fakeBitmap(8, 8));
    let capturedScene: import("three").Scene | null = null;
    let capturedCamera: import("three").Camera | null = null;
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
    const getTargetSpy = vi
      .spyOn(WebGPURenderer.prototype, "getRenderTarget")
      .mockReturnValue(null);
    const setTargetSpy = vi
      .spyOn(WebGPURenderer.prototype, "setRenderTarget")
      .mockImplementation(() => {});
    const clearBufSpy = vi.spyOn(WebGPURenderer.prototype, "clear").mockImplementation(() => {});
    const renderSpy = vi
      .spyOn(WebGPURenderer.prototype, "render")
      .mockImplementation((scene, camera) => {
        if (capturedCamera === null) {
          capturedScene = scene as import("three").Scene;
          capturedCamera = camera;
        }
      });
    const compileSpy = vi
      .spyOn(WebGPURenderer.prototype, "compileAsync")
      .mockResolvedValue({} as never);
    const readPixelsSpy = vi
      .spyOn(WebGPURenderer.prototype, "readRenderTargetPixelsAsync")
      .mockResolvedValue(new Uint8Array([0, 0, 0, 255]));
    const disposeSpy = vi
      .spyOn(WebGPURenderer.prototype, "dispose")
      .mockImplementation(async () => {});

    try {
      const width = 480;
      const height = 640;
      const canvas = Object.assign(fakeCanvas(width, height), {
        width,
        height,
        style: {},
      }) as unknown as HTMLCanvasElement;
      const model = await loadVrmModel(canvas, glb, { forceWebGL: true, seed: 3 });
      model.update(0);
      model.draw(1, { zoom: 1, x: 0, y: 0 });
      expect(capturedCamera).not.toBeNull();

      const clientOf = (wx: number, wy: number, wz: number): [number, number] => {
        const p = new Vector3(wx, wy, wz).project(capturedCamera!);
        return [((p.x + 1) / 2) * width, ((1 - p.y) / 2) * height];
      };

      // Mirrored negative-scale SkinnedMesh at (-0.32, 1.06, 0.06) hits its visible front face.
      const [sleeveX, sleeveY] = clientOf(-0.32, 1.06, 0.06);
      expect(model.hitTest(sleeveX, sleeveY)).toBe("HitAreaBody");

      // Both EXT_mesh_gpu_instancing copies hit their respective head/body regions and pass alphaAt culling.
      const [headPinX, headPinY] = clientOf(0.35, 1.48, 0.06);
      const [bodyPinX, bodyPinY] = clientOf(0.35, 1.05, 0.06);
      expect(model.hitTest(headPinX, headPinY)).toBe("HitAreaHead");
      expect(model.hitTest(bodyPinX, bodyPinY)).toBe("HitAreaBody");

      readPixelsSpy.mockClear();
      expect(await model.alphaAt(headPinX, headPinY)).toBe(1);
      expect(await model.alphaAt(bodyPinX, bodyPinY)).toBe(1);
      expect(readPixelsSpy).toHaveBeenCalledTimes(2);
      expect(model.alphaAt(0, 0)).toBe(0);

      // Cached instancedRestBox encloses all 600 copies (including outermost instance 1 at x=+0.62..+0.70)
      // while per-frame bounds() refreshes reuse the cached union in O(1) without re-reading instanceMatrix.
      let instMesh: import("three").InstancedMesh | null = null;
      capturedScene!.traverse((obj) => {
        if ("isInstancedMesh" in obj && obj.isInstancedMesh === true) {
          instMesh = obj as import("three").InstancedMesh;
        }
      });
      expect(instMesh).not.toBeNull();
      const [outerRightX] = clientOf(0.69, 1.25, 0.06);
      const getMatSpy = vi.spyOn(instMesh!, "getMatrixAt");
      model.update(0.016);
      const refreshedBounds = model.bounds()!;
      expect(refreshedBounds.x1).toBeGreaterThan((outerRightX / width) * 2048 - 15);
      expect(getMatSpy).not.toHaveBeenCalled();
      getMatSpy.mockRestore();

      model.dispose();
    } finally {
      initSpy.mockRestore();
      clearSpy.mockRestore();
      setSizeSpy.mockRestore();
      getTargetSpy.mockRestore();
      setTargetSpy.mockRestore();
      clearBufSpy.mockRestore();
      renderSpy.mockRestore();
      compileSpy.mockRestore();
      readPixelsSpy.mockRestore();
      disposeSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

interface FakeBitmap extends ImageBitmap {
  closed: number;
}

function fakeBitmap(width: number, height: number): FakeBitmap {
  return {
    width,
    height,
    closed: 0,
    close() {
      this.closed++;
    },
  } as FakeBitmap;
}

function fakeGpuDevice(
  options: { manualWorkDone?: boolean; failOnCopy?: number; pixelAlpha?: number } = {},
) {
  const textures: (GpuTextureLike & { destroyed: boolean; usage: number })[] = [];
  const pixelReads: { texture: unknown; x: number; y: number; bytesPerRow: number }[] = [];
  const buffers: { usage: number; destroyed: boolean }[] = [];
  const copies: {
    originY: number;
    dstOriginY: number;
    premultipliedAlpha: boolean;
    width: number;
    rows: number;
  }[] = [];
  const shaderModules: string[] = [];
  const pipelines: string[] = [];
  const passes: { targetMip: number; sourceMip: number; vertices: number }[] = [];
  const workWaiters: (() => void)[] = [];
  let submissions = 0;

  const device: GpuDeviceLike = {
    createTexture(desc) {
      const tex = {
        width: desc.size[0],
        height: desc.size[1],
        format: desc.format,
        mipLevelCount: desc.mipLevelCount,
        label: desc.label,
        usage: desc.usage,
        destroyed: false,
        createView(viewDesc?: { readonly baseMipLevel?: number; readonly mipLevelCount?: number }) {
          return {
            baseMipLevel: viewDesc?.baseMipLevel ?? 0,
            mipLevelCount: viewDesc?.mipLevelCount ?? 1,
          };
        },
        destroy() {
          this.destroyed = true;
        },
      };
      textures.push(tex);
      return tex;
    },
    createShaderModule(desc) {
      shaderModules.push(desc.code);
      return { code: desc.code };
    },
    createSampler() {
      return { kind: "sampler" };
    },
    createRenderPipeline(desc) {
      pipelines.push(desc.fragment.targets[0].format);
      return { getBindGroupLayout: () => ({ kind: "layout" }) };
    },
    createBindGroup(desc) {
      const viewEntry = desc.entries.find((e) => e.binding === 1);
      const resource = viewEntry?.resource as { baseMipLevel: number } | undefined;
      return { sourceMip: resource?.baseMipLevel ?? -1 };
    },
    createBuffer(desc) {
      const data = new ArrayBuffer(desc.size);
      const buffer = {
        usage: desc.usage,
        destroyed: false,
        mapAsync: async () => {},
        getMappedRange: () => data,
        destroy() {
          this.destroyed = true;
        },
      };
      buffers.push(buffer);
      return buffer;
    },
    createCommandEncoder() {
      return {
        copyTextureToBuffer(src, dst) {
          pixelReads.push({
            texture: src.texture,
            x: src.origin.x,
            y: src.origin.y,
            bytesPerRow: dst.bytesPerRow,
          });
          new Uint8Array(dst.buffer.getMappedRange())[3] = options.pixelAlpha ?? 0;
        },
        beginRenderPass(desc) {
          const targetMip = (desc.colorAttachments[0].view as { baseMipLevel: number })
            .baseMipLevel;
          let sourceMip = -1;
          let vertices = 0;
          return {
            setPipeline() {},
            setBindGroup(_index, group: { sourceMip: number }) {
              sourceMip = group.sourceMip;
            },
            draw(count) {
              vertices += count;
            },
            end() {
              passes.push({ targetMip, sourceMip, vertices });
            },
          };
        },
        finish() {
          return { kind: "cmd" };
        },
      };
    },
    queue: {
      copyExternalImageToTexture(src, dst, size) {
        if (options.failOnCopy !== undefined && copies.length === options.failOnCopy) {
          throw new Error("GPU copy failed");
        }
        copies.push({
          originY: src.origin[1],
          dstOriginY: dst.origin[1],
          premultipliedAlpha: dst.premultipliedAlpha,
          width: size[0],
          rows: size[1],
        });
      },
      onSubmittedWorkDone() {
        if (!options.manualWorkDone) return Promise.resolve();
        return new Promise<void>((resolve) => {
          workWaiters.push(resolve);
        });
      },
      submit() {
        submissions++;
      },
    },
  };

  return {
    device,
    textures,
    copies,
    shaderModules,
    pipelines,
    passes,
    workWaiters,
    pixelReads,
    buffers,
    get submissions() {
      return submissions;
    },
  };
}

describe("gpu-textures", () => {
  test("computes mip counts and 2 MiB horizontal strip slices", () => {
    expect(UPLOAD_STRIP_BYTES).toBe(2 * 1024 * 1024);
    expect(mipLevelsOf(1, 1)).toBe(1);
    expect(mipLevelsOf(2048, 2048)).toBe(12);
    expect(mipLevelsOf(4096, 512)).toBe(13);

    // 2048px RGBA row = 8192 bytes -> 256 rows per 2 MiB strip.
    expect(uploadStrips(2048 * 4, 600)).toEqual([
      { y: 0, rows: 256 },
      { y: 256, rows: 256 },
      { y: 512, rows: 88 },
    ]);
    // Oversized single rows still make forward progress one row at a time.
    expect(uploadStrips(UPLOAD_STRIP_BYTES + 4096, 2)).toEqual([
      { y: 0, rows: 1 },
      { y: 1, rows: 1 },
    ]);
  });

  test("keeps a window of strips copying across textures, closes each bitmap once its strips land, and renders WGSL mipmaps", async () => {
    const gpu = fakeGpuDevice({ manualWorkDone: true });
    const uploader = createGpuTextures(gpu.device);
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
    const strips = UPLOAD_WINDOW + 2;
    const atlas = fakeBitmap(2048, 256 * strips);
    const small = fakeBitmap(2048, 600);

    const a = uploader.upload(atlas, {
      srgb: true,
      premultiplied: false,
      mipmaps: true,
      label: "BodyAtlas",
    });
    const b = uploader.upload(small, { srgb: false, premultiplied: true, mipmaps: false });
    // Both textures exist at once, for materials to bind while their pixels copy in.
    expect(a.texture).toMatchObject({
      width: 2048,
      height: 256 * strips,
      format: "rgba8unorm-srgb",
      mipLevelCount: 13,
      label: "BodyAtlas",
    });
    expect(b.texture).toMatchObject({ format: "rgba8unorm", mipLevelCount: 1 });

    await flush();
    expect(gpu.copies.map((c) => c.originY)).toEqual(
      Array.from({ length: UPLOAD_WINDOW }, (_, i) => i * 256),
    );
    // Once the window is full, each strip waits for the oldest one in flight to land.
    gpu.workWaiters.shift()!();
    await flush();
    expect(gpu.copies).toHaveLength(UPLOAD_WINDOW + 1);
    gpu.workWaiters.shift()!();
    await flush();
    // The atlas's last strip and its mips are queued; the next texture waits for a slot.
    expect(gpu.copies).toHaveLength(strips);
    expect(gpu.copies.at(-1)).toEqual({
      originY: 256 * (strips - 1),
      dstOriginY: 256 * (strips - 1),
      premultipliedAlpha: false,
      width: 2048,
      rows: 256,
    });
    expect(gpu.passes).toHaveLength(12);
    expect(atlas.closed).toBe(0);
    gpu.workWaiters.shift()!();
    await flush();
    expect(gpu.copies).toHaveLength(strips + 1);
    expect(gpu.copies.at(-1)).toEqual({
      originY: 0,
      dstOriginY: 0,
      premultipliedAlpha: true,
      width: 2048,
      rows: 256,
    });

    while (gpu.workWaiters.length > 0) {
      gpu.workWaiters.shift()!();
      await flush();
    }
    await a.done;
    await b.done;
    expect(gpu.copies).toHaveLength(strips + 3);
    expect(gpu.copies.at(-1)).toMatchObject({ originY: 512, rows: 88 });
    expect(atlas.closed).toBe(1);
    expect(small.closed).toBe(1);
    closeBitmapOnce(atlas);
    expect(atlas.closed).toBe(1);

    expect(gpu.shaderModules).toHaveLength(1);
    expect(gpu.shaderModules[0]).toContain("textureSample");
    expect(gpu.pipelines).toEqual(["rgba8unorm-srgb"]);
    expect(gpu.passes).toEqual(
      Array.from({ length: 12 }, (_, i) => ({
        targetMip: i + 1,
        sourceMip: i,
        vertices: 3,
      })),
    );
    expect(gpu.submissions).toBe(1);

    // A failed copy destroys its texture, closes its bitmap, and rejects its upload.
    const failing = fakeGpuDevice({ failOnCopy: 1 });
    const failUploader = createGpuTextures(failing.device);
    const badBitmap = fakeBitmap(2048, 400);
    await expect(
      failUploader.upload(badBitmap, { srgb: false, premultiplied: true, mipmaps: false }).done,
    ).rejects.toThrow("GPU copy failed");
    expect(failing.textures[0]?.destroyed).toBe(true);
    expect(badBitmap.closed).toBe(1);
  });

  test("reads a canvas pixel's alpha through a copy queued before it returns", async () => {
    const gpu = fakeGpuDevice({ pixelAlpha: 51 });
    const frame = { kind: "current texture" };
    const read = readCanvasAlpha(gpu.device, { getCurrentTexture: () => frame }, 7, 9);
    expect(gpu.pixelReads).toEqual([{ texture: frame, x: 7, y: 9, bytesPerRow: 256 }]);
    expect(gpu.submissions).toBe(1);
    expect(await read).toBeCloseTo(0.2, 5);
    expect(gpu.buffers.map((buffer) => [buffer.usage, buffer.destroyed])).toEqual([[0x09, true]]);
  });

  test("deduplicates shared scene texture sources, preserves per-slot transforms, and releases GPU textures", async () => {
    const gpu = fakeGpuDevice();
    const uploader = createGpuTextures(gpu.device);
    const sharedBitmap = fakeBitmap(1024, 1024);

    const base = new Texture(sharedBitmap);
    base.flipY = false;
    base.colorSpace = SRGBColorSpace;
    base.generateMipmaps = true;

    const slotA = base.clone();
    slotA.wrapS = RepeatWrapping;
    slotA.offset.set(0.25, 0.5);

    const slotB = base.clone();
    slotB.repeat.set(2, 3);

    // Same decoded ImageBitmap sampled in linear space (e.g. packed roughness) uploads a second
    // rgba8unorm texture and closes the bitmap only after the final pass.
    const linearSlot = base.clone();
    linearSlot.colorSpace = NoColorSpace;
    linearSlot.generateMipmaps = false;

    const mat1 = new MeshStandardMaterial({ map: slotA, roughnessMap: linearSlot });
    const mat2 = new MeshBasicMaterial({ map: slotB });
    const geom = new BoxGeometry(1, 1, 1);
    const root = new Group();
    root.add(new Mesh(geom, mat1), new Mesh(geom, mat2));

    await adoptSceneTextures(uploader, root);

    expect(gpu.textures).toHaveLength(2);
    expect(gpu.textures.map((t) => [t.format, t.mipLevelCount])).toEqual([
      ["rgba8unorm-srgb", 11],
      ["rgba8unorm", 1],
    ]);
    expect(sharedBitmap.closed).toBe(1);

    const adoptedA = mat1.map as unknown as UploadedTexture;
    const adoptedB = mat2.map as unknown as UploadedTexture;
    const adoptedLinear = mat1.roughnessMap as unknown as UploadedTexture;
    expect(adoptedA).toBeInstanceOf(UploadedTexture);
    expect(adoptedB).toBeInstanceOf(UploadedTexture);
    expect(adoptedA).not.toBe(adoptedB);
    expect(adoptedA.isExternalTexture).toBe(true);
    expect(adoptedA.sourceTexture).toBe(adoptedB.sourceTexture);
    expect(adoptedLinear.sourceTexture).not.toBe(adoptedA.sourceTexture);
    expect(adoptedA.wrapS).toBe(RepeatWrapping);
    expect([adoptedA.offset.x, adoptedA.offset.y]).toEqual([0.25, 0.5]);
    expect([adoptedB.repeat.x, adoptedB.repeat.y]).toEqual([2, 3]);

    expect(isWebGPUBackend({ backend: { isWebGPUBackend: true } })).toBe(true);
    expect(isWebGPUBackend({ backend: {} })).toBe(false);
    expect(gpuDeviceOf({ backend: { isWebGPUBackend: true, device: gpu.device } })).toBe(
      gpu.device,
    );
    expect(gpuDeviceOf({ backend: {} })).toBeNull();

    releaseSceneTextures(root);
    expect(gpu.textures.slice(0, 2).every((t) => t.destroyed)).toBe(true);
    const submissionsAfterRelease = gpu.submissions;
    releaseSceneTextures(root);
    expect(gpu.submissions).toBe(submissionsAfterRelease);
    geom.dispose();
    mat1.dispose();
    mat2.dispose();
  });
});

describe("where a hit lands on her torso", () => {
  const bones = { hips: { x: 0, y: 0.9 }, chest: { x: 0, y: 1.15 }, neck: { x: 0, y: 1.4 } };

  test("her hips around and just below her hips bone, her chest up to her neck, else her body", () => {
    expect(torsoAreaAt({ x: 0, y: 0.82 }, bones, 1.6)).toBe("HitAreaHips");
    expect(torsoAreaAt({ x: 0.1, y: 0.86 }, bones, 1.6)).toBe("HitAreaHips");
    expect(torsoAreaAt({ x: 0, y: 1.27 }, bones, 1.6)).toBe("HitAreaChest");
    // Her arm beside her chest, and her thigh.
    expect(torsoAreaAt({ x: 0.2, y: 1.2 }, bones, 1.6)).toBeNull();
    expect(torsoAreaAt({ x: 0.05, y: 0.62 }, bones, 1.6)).toBeNull();
    // A model without a chest bone has no chest to hit.
    expect(torsoAreaAt({ x: 0, y: 1.27 }, { ...bones, chest: null }, 1.6)).toBeNull();
    // A figure twice as tall has circles twice as large.
    const tall = { hips: { x: 0, y: 1.8 }, chest: { x: 0, y: 2.3 }, neck: { x: 0, y: 2.8 } };
    expect(torsoAreaAt({ x: 0.2, y: 1.64 }, tall, 3.2)).toBe("HitAreaHips");
  });

  test("her chest between her bones as a motion turns her, and on her chest bone without a neck", () => {
    // Turned sideways, her neck to one side of her chest: their midpoint is her chest.
    const turned = { ...bones, chest: { x: 0, y: 1.15 }, neck: { x: 0.25, y: 1.2 } };
    expect(torsoAreaAt({ x: 0.125, y: 1.175 }, turned, 1.6)).toBe("HitAreaChest");
    // VRM 1.0 leaves the neck optional.
    expect(torsoAreaAt({ x: 0, y: 1.2 }, { ...bones, neck: null }, 1.6)).toBe("HitAreaChest");
  });
});
