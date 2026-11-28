import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RigCheck } from "../../src/local/psd2live.ts";
import { checkVrm, isVrmFile } from "../../src/local/vrm.ts";

const VRM = new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures/vrm/test.vrm")));
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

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

function refusal(checked: RigCheck): [string, string] {
  if (checked.ok) throw new Error("the VRM passed");
  expect(/\p{Cc}/u.test(checked.message) || checked.message.length > 200).toBe(false);
  return [checked.code, checked.message];
}

const REQUIRED_BONES = [
  "hips",
  "spine",
  "head",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
] as const;

const FULL_NODES = REQUIRED_BONES.map((name) => ({ name }));
const FULL_HUMAN_BONES = Object.fromEntries(REQUIRED_BONES.map((bone, node) => [bone, { node }]));

describe("checkVrm", () => {
  test("reads the VRM 1.0 test fixture", () => {
    expect(isVrmFile(VRM)).toBe(true);
    const checked = checkVrm(VRM);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.inventory).toMatchObject({
      runtime: "@pixiv/three-vrm 3.6.0",
      generator: "Handwritten",
      canvas: { width: 2048, height: 2048 },
      expressions: [{ id: "happy", name: "happy" }],
      poseGroups: [],
      lipSync: false,
      textures: 3,
    });
  });

  test("reads VRM 0.x presets, jaw lipSync, and grouped LAPLACE_outfit morph targets", () => {
    const checked = checkVrm(
      buildGlb({
        asset: { version: "2.0" },
        meshes: [
          {
            name: "BodyMesh",
            primitives: [{ attributes: {}, extras: { targetNames: ["Shrink"] } }],
          },
        ],
        nodes: [
          ...FULL_NODES,
          { name: "jaw" },
          { name: "袖子.001", mesh: 0 },
          { name: "Body Group", children: [FULL_NODES.length + 1] },
        ],
        extensions: {
          VRM: {
            exporterVersion: "UniVRM-0.115.0",
            humanoid: {
              humanBones: [
                ...REQUIRED_BONES.map((bone, node) => ({ bone, node })),
                { bone: "jaw", node: FULL_NODES.length },
              ],
            },
            blendShapeMaster: {
              blendShapeGroups: [
                { name: "Joy", presetName: "Joy" },
                { name: "Surprised", presetName: "surprised" },
                { name: "Wink", presetName: "constructor" },
                { name: "惊", presetName: "unknown" },
                { name: "constructor", presetName: "unknown" },
              ],
            },
          },
          LAPLACE_outfit: {
            expressions: [
              {
                name: "Original Suit",
                hide: [],
                morphs: [{ node: "Body Group", target: "Shrink", value: 0 }],
              },
              {
                name: "Dead Bind",
                hide: ["Missing"],
                morphs: [{ node: "Body Group", target: "Nope", value: 0 }],
              },
            ],
          },
        },
      }),
    );
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.inventory.generator).toBe("UniVRM-0.115.0");
    expect(checked.inventory.lipSync).toBe(true);
    expect(checked.inventory.parts).toEqual([{ id: "袖子.001", name: "袖子.001" }]);
    expect(checked.inventory.expressions.map(({ id }) => id)).toEqual([
      "happy",
      "Surprised",
      "Wink",
      "惊",
      "Original Suit",
    ]);
  });

  test("refuses non-GLB bytes as unsupported-media-type", () => {
    for (const bytes of [PNG, new Uint8Array(0), VRM.subarray(0, 8)]) {
      expect(refusal(checkVrm(bytes))[0]).toBe("unsupported-media-type");
    }
  });

  test("refuses truncated GLBs, non-VRM GLBs, missing hips, bad textures, and >1 MiB inventories", () => {
    expect(refusal(checkVrm(VRM.subarray(0, VRM.byteLength - 1)))[0]).toBe("invalid-model");
    expect(refusal(checkVrm(buildGlb({ asset: { version: "2.0" } })))).toEqual([
      "invalid-model",
      "The GLB file has no VRM 0.x or 1.0 avatar extension",
    ]);
    expect(
      refusal(
        checkVrm(
          buildGlb(
            {
              asset: { version: "2.0" },
              buffers: [{ byteLength: 4 }],
              bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
              images: [{ bufferView: 0, mimeType: "image/ktx2" }],
              nodes: FULL_NODES,
              extensions: {
                VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: FULL_HUMAN_BONES } },
              },
            },
            new Uint8Array([1, 2, 3, 4]),
          ),
        ),
      ),
    ).toEqual([
      "invalid-model",
      "Its textures must be PNG, JPEG, or WebP images embedded inside the .vrm file",
    ]);
    expect(
      refusal(
        checkVrm(
          buildGlb({
            asset: { version: "2.0" },
            nodes: FULL_NODES,
            extensions: {
              VRMC_vrm: {
                specVersion: "1.0",
                humanoid: { humanBones: FULL_HUMAN_BONES },
                expressions: { custom: { ["头".repeat(400_000)]: {} } },
              },
            },
          }),
        ),
      ),
    ).toEqual(["invalid-model", "Its inventory passes 1 MiB, far more than any VRM export holds"]);

    const { hips: _, ...withoutHips } = FULL_HUMAN_BONES;
    expect(
      refusal(
        checkVrm(
          buildGlb({
            asset: { version: "2.0" },
            nodes: FULL_NODES,
            extensions: {
              VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: withoutHips } },
            },
          }),
        ),
      ),
    ).toEqual(["invalid-model", "The VRM humanoid is missing required bones: hips"]);

    // Truncated PNG (header without IEND) and excessive animation samplers must fail upload cleanly.
    expect(
      refusal(
        checkVrm(
          buildGlb(
            {
              asset: { version: "2.0" },
              buffers: [{ byteLength: PNG.byteLength }],
              bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: PNG.byteLength }],
              images: [{ bufferView: 0, mimeType: "image/png" }],
              nodes: FULL_NODES,
              extensions: {
                VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: FULL_HUMAN_BONES } },
              },
            },
            PNG,
          ),
        ),
      ),
    ).toEqual([
      "invalid-model",
      "Its textures must be PNG, JPEG, or WebP images embedded inside the .vrm file",
    ]);
    expect(
      refusal(
        checkVrm(
          buildGlb({
            asset: { version: "2.0" },
            animations: [{ name: "Flood", samplers: Array(20_000).fill({ input: 0 }) }],
            nodes: FULL_NODES,
            extensions: {
              VRMC_vrm: { specVersion: "1.0", humanoid: { humanBones: FULL_HUMAN_BONES } },
            },
          }),
        ),
      )[0],
    ).toBe("invalid-model");
    expect(
      refusal(
        checkVrm(
          buildGlb({
            asset: { version: "2.0" },
            nodes: FULL_NODES,
            extensions: { VRMC_vrm: { humanoid: { humanBones: FULL_HUMAN_BONES } } },
          }),
        ),
      )[0],
    ).toBe("invalid-model");
    expect(
      refusal(
        checkVrm(
          buildGlb({
            asset: { version: "2.0" },
            nodes: FULL_NODES,
            extensions: {
              VRMC_vrm: {
                specVersion: "1.0",
                humanoid: { humanBones: FULL_HUMAN_BONES },
                expressions: { custom: { wink: null } },
              },
            },
          }),
        ),
      )[0],
    ).toBe("invalid-model");

    // Negative/non-integer accessor offsets in animations must not throw RangeError.
    const negChecked = checkVrm(
      buildGlb(
        {
          asset: { version: "2.0" },
          buffers: [{ byteLength: 4 }],
          bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 4 }],
          accessors: [
            { componentType: 5126, type: "SCALAR", bufferView: 0, byteOffset: -100_000, count: 1 },
          ],
          animations: [{ name: "Idle", samplers: [{ input: 0 }] }],
          nodes: FULL_NODES,
          extensions: {
            VRMC_vrm: {
              specVersion: "1.0",
              humanoid: { humanBones: FULL_HUMAN_BONES },
              expressions: {
                preset: { ih: {}, happy: null, unknownPreset: {} },
                custom: JSON.parse('{"__proto__":{},"constructor":{},"happy":{},"wink":{}}'),
              },
            },
          },
        },
        new Uint8Array([0, 0, 0, 0]),
      ),
    );
    if (!negChecked.ok) throw new Error(negChecked.message);
    expect(negChecked.inventory.clips[0]?.duration).toBe(0);
    expect(negChecked.inventory.lipSync).toBe(false);
    expect(negChecked.inventory.expressions.map(({ id }) => id)).toEqual(["wink"]);
  });
});
