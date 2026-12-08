// /api/local/personas/:id/models: her character models, imported into her folder in the data home
// once PSD2Live's runtime has loaded them, set active only through PUT settings, and served only to
// the app's pages. The templates' bytes are pinned across this whole file.
import "../../../../packages/config/test/isolated-guard.ts";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHome, envOptional, personaHomeDir, templatesDir } from "@eidolon/config";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { type CharacterModel, MAX_MODEL_BYTES } from "../../src/local/api.ts";
import { modelSlug } from "../../src/local/appearance.ts";
import { type CapturedLogs, captureLogs } from "../fakes.ts";
import { type Booted, bootFixture, cleanUpBoot, fakeModules, raw } from "./harness.ts";

// An ES module's exports can't be spied on in place: every importer gets this renameSync instead.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

function hashTree(root: string): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    const path = join(root, name);
    if (statSync(path).isFile()) {
      hashes.set(name, createHash("sha256").update(readFileSync(path)).digest("hex"));
    }
  }
  return hashes;
}

let templates: Map<string, string>;
beforeAll(() => {
  templates = hashTree(templatesDir());
});
afterAll(() => {
  expect(hashTree(templatesDir())).toEqual(templates);
});

let booted: Booted;
let logs: CapturedLogs;
let calls = 0;
const saved = new Map<string, string | undefined>();

beforeEach(async () => {
  logs = captureLogs();
  calls = 0;
  const fakes = fakeModules();
  const runtime = fakes.modules.runtime;
  booted = await bootFixture({
    fakes: {
      ...fakes,
      modules: {
        ...fakes.modules,
        runtime: {
          ...runtime,
          createSignallingServer: (options) => ({
            ...runtime.createSignallingServer(options),
            get activeSessions() {
              return calls;
            },
          }),
        },
      },
    },
  });
});

afterEach(async () => {
  await booted.stop();
  logs.restore();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  saved.clear();
  cleanUpBoot();
});

const MILKY = "milky-green";
const RIG = readFileSync(join(import.meta.dirname, "fixtures/psd2live/tml.p2lrt"));
const SHA256 = "59c68b11c223d31828261d3420e015c091ce29dc29e23072e71b93c6f283ed81";
const VRM = readFileSync(join(import.meta.dirname, "fixtures/vrm/test.vrm"));
const VRM_SHA256 = "574171bca604608dd8b3197b3424d4b46b1ca0e8a417c4ab5547c011439a4fda";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const NOD = "modifier:m34:6d6f74696f6e";
const MIB = 1024 * 1024;

function api(method: string, path: string, body?: unknown, type = "application/json") {
  const encoded =
    body === undefined || body instanceof Uint8Array || body instanceof ReadableStream
      ? (body as BodyInit | undefined)
      : JSON.stringify(body);
  // Node's fetch sends a stream only as a half-duplex request.
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: { ...booted.session, "Content-Type": type },
    body: encoded,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  };
  return fetch(`${booted.base}/api/local${path}`, init);
}

async function call(method: string, path: string, body?: unknown, type?: string) {
  const response = await api(method, path, body, type);
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: a model's bytes.
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

function upload(filename: string | null, bytes: Uint8Array | ReadableStream = RIG) {
  const query = filename === null ? "" : `?filename=${encodeURIComponent(filename)}`;
  return call("POST", `/personas/${MILKY}/models${query}`, bytes, "application/octet-stream");
}

const folderOf = (model: string) => join(personaHomeDir(MILKY), "models", model);
const manifestOf = (model: string) =>
  JSON.parse(readFileSync(join(folderOf(model), "model.json"), "utf8"));
const personaYaml = () => join(personaHomeDir(MILKY), "persona.yaml");

function setAppearance(model: unknown) {
  return call("PUT", "/settings", {
    scope: "persona",
    persona: MILKY,
    values: { "appearance.model": model },
  });
}

/** The test rig with its META chunk renamed, which the runtime skips: a rig with no generator. */
function withoutMeta(bytes: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(bytes);
  const view = new DataView(copy.buffer);
  const table = view.getUint32(20, true);
  for (let index = 0; index < view.getUint32(16, true); index++) {
    const entry = table + index * 40;
    if (Buffer.from(copy.subarray(entry, entry + 4)).toString("latin1") === "META") {
      copy.set(Buffer.from("XXXX", "latin1"), entry);
    }
  }
  return copy;
}

describe("model ids", () => {
  test("are slugs of the file's name, `model` when it makes none, then -2, -3…", () => {
    const none = new Set<string>();
    expect(modelSlug("Tml.P2LRT", none)).toBe("tml");
    expect(modelSlug("Milky Green Summer Suit.VRM", none)).toBe("milky-green-summer-suit");
    expect(modelSlug("My Model v1.2.p2lrt", none)).toBe("my-model-v1-2");
    expect(modelSlug("__a (1).p2lrt", none)).toBe("a-1");
    expect(modelSlug("奶绿.p2lrt", none)).toBe("model");
    expect(modelSlug(null, none)).toBe("model");
    expect(modelSlug("tml.p2lrt", new Set(["tml", "tml-2"]))).toBe("tml-3");
    const long = modelSlug(`${"a".repeat(80)}.p2lrt`, new Set(["a".repeat(64)]));
    expect(long).toBe(`${"a".repeat(62)}-2`);
    for (const id of ["tml", "my-model-v1-2", "a-1", "model", long]) {
      expect(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)).toBe(true);
    }
  });
});

describe("importing", () => {
  test("keeps the file and what the runtime read in her folder, under an id of its own", async () => {
    const first = await upload("Tml.p2lrt");
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      id: "tml",
      name: "Tml",
      kind: "psd2live",
      size: RIG.length,
      sha256: SHA256,
      framing: { call: null, companion: null },
      look: 1,
      moods: {},
      moodParameters: {},
      gestures: {},
      outfits: [],
      outfit: null,
    });
    expect(first.body.updatedAt).toBe(first.body.importedAt);
    expect(first.body.inventory).toMatchObject({ generator: "psd2live 3.8.4", textures: 6 });
    expect(readdirSync(folderOf("tml")).sort()).toEqual(["model.json", "model.p2lrt"]);
    expect(readFileSync(join(folderOf("tml"), "model.p2lrt"))).toEqual(RIG);
    const { id: _id, ...fields } = first.body as CharacterModel;
    expect(manifestOf("tml")).toEqual({ format: 1, file: "model.p2lrt", ...fields });

    expect((await upload("tml.p2lrt")).body).toMatchObject({ id: "tml-2", name: "tml" });
    expect((await upload("奶绿 (新).p2lrt")).body).toMatchObject({
      id: "model",
      name: "奶绿 (新)",
    });
    expect((await upload(null)).body).toMatchObject({ id: "model-2", name: "model-2" });
    // Importing never makes one hers to show.
    const listed = await call("GET", `/personas/${MILKY}/models`);
    expect([
      listed.body.active,
      listed.body.models.map((model: CharacterModel) => model.id),
    ]).toEqual([null, ["model", "model-2", "tml", "tml-2"]]);
    expect(existsSync(personaYaml())).toBe(false);
  });

  test("imports a .vrm 3D model as model.vrm and switches kinds cleanly on PUT file", async () => {
    const created = await upload("Summer Suit.vrm", VRM);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: "summer-suit",
      name: "Summer Suit",
      kind: "vrm",
      size: VRM.length,
      sha256: VRM_SHA256,
    });
    expect(readdirSync(folderOf("summer-suit")).sort()).toEqual(["model.json", "model.vrm"]);
    expect(manifestOf("summer-suit").file).toBe("model.vrm");

    const file = await api(
      "GET",
      `/personas/${MILKY}/models/summer-suit/file?sha256=${VRM_SHA256}`,
    );
    expect(Buffer.from(await file.arrayBuffer())).toEqual(VRM);

    // Frame the VRM, then replace its file with a .p2lrt: framing resets and model.vrm is removed.
    await call("PATCH", `/personas/${MILKY}/models/summer-suit`, {
      framing: { call: { x: 10, y: 20, width: 300, height: 400 }, companion: null },
    });
    const switched = await call(
      "PUT",
      `/personas/${MILKY}/models/summer-suit/file`,
      RIG,
      "application/octet-stream",
    );
    expect(switched.status).toBe(200);
    expect(switched.body).toMatchObject({
      id: "summer-suit",
      kind: "psd2live",
      sha256: SHA256,
      framing: { call: null, companion: null },
    });
    expect(readdirSync(folderOf("summer-suit")).sort()).toEqual(["model.json", "model.p2lrt"]);
  });

  test("numbers a name another of her models has, so the same file twice lists apart", async () => {
    expect((await upload("tml.p2lrt")).body).toMatchObject({ id: "tml", name: "tml" });
    expect((await upload("tml.p2lrt")).body).toMatchObject({ id: "tml-2", name: "tml 2" });
    // Names clash, not ids: renamed away, a name is free again.
    expect((await call("PATCH", `/personas/${MILKY}/models/tml`, { name: "Spring" })).status).toBe(
      200,
    );
    expect((await upload("tml.p2lrt")).body).toMatchObject({ id: "tml-3", name: "tml" });
    const long = `${"制".repeat(70)}.p2lrt`;
    expect((await upload(long)).body.name).toBe("制".repeat(64));
    expect((await upload(long)).body.name).toBe(`${"制".repeat(62)} 2`);
  });

  test("refuses what isn't a .p2lrt, an empty file, and what the runtime refuses, keeping nothing", async () => {
    const png = await upload("a.p2lrt", PNG);
    expect([png.status, png.body.error.code]).toEqual([415, "unsupported-media-type"]);
    const empty = await upload("a.p2lrt", new Uint8Array(0));
    expect([empty.status, empty.body.error.code]).toEqual([400, "bad-request"]);
    const cut = await upload("a.p2lrt", RIG.subarray(0, RIG.length - 1));
    expect([cut.status, cut.body.error]).toEqual([
      400,
      { code: "invalid-model", message: "Chunk META lies outside the file" },
    ]);
    expect(existsSync(join(personaHomeDir(MILKY), "models"))).toBe(false);
  });

  test("past 200 MiB, declared or counted as it streams, is 413 and keeps nothing", async () => {
    const declared = await raw(
      booted.port,
      [
        `POST /api/local/personas/${MILKY}/models?filename=big.p2lrt HTTP/1.1`,
        `Host: 127.0.0.1:${booted.port}`,
        `Cookie: ${booted.cookie}`,
        `X-Eidolon-Proof: ${booted.proof}`,
        `Origin: ${booted.origin}`,
        "Content-Type: application/octet-stream",
        `Content-Length: ${MAX_MODEL_BYTES + 1}`,
      ].join("\n"),
    );
    expect([declared.status, JSON.parse(declared.body).error.code]).toEqual([
      413,
      "payload-too-large",
    ]);
    // Chunked and endless: a server that waited for the end would never answer.
    const zeros = new Uint8Array(MIB);
    const streamed = await upload(
      "big.p2lrt",
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(zeros);
        },
      }),
    );
    expect([streamed.status, streamed.body.error.code]).toEqual([413, "payload-too-large"]);
    expect(existsSync(join(personaHomeDir(MILKY), "models"))).toBe(false);
  }, 60_000);

  test("waits while a call is on, as a new file for a model does", async () => {
    expect((await upload("tml.p2lrt")).status).toBe(201);
    calls = 1;
    const busy = await upload("other.p2lrt");
    expect([busy.status, busy.body.error.code]).toEqual([409, "call-active"]);
    const replace = await call(
      "PUT",
      `/personas/${MILKY}/models/tml/file`,
      RIG,
      "application/octet-stream",
    );
    expect([replace.status, replace.body.error.code]).toEqual([409, "call-active"]);
    calls = 0;
    // A call connecting while a VRM upload streams must also refuse with 409 call-active.
    let chunkStep = 0;
    const midCallVrm = await upload(
      "streamed.vrm",
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (chunkStep++ === 0) {
            controller.enqueue(VRM.subarray(0, 64));
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
          calls = 1;
          controller.enqueue(VRM.subarray(64));
          controller.close();
        },
      }),
    );
    expect([midCallVrm.status, midCallVrm.body.error.code]).toEqual([409, "call-active"]);
    calls = 0;
    expect(readdirSync(join(personaHomeDir(MILKY), "models"))).toEqual(["tml"]);
  });

  test("only for a persona that exists", async () => {
    const unknown = await call("GET", "/personas/nobody/models");
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "unknown-persona"]);
    const bad = await call("GET", "/personas/Bad%20Id/models");
    expect([bad.status, bad.body.error.code]).toEqual([400, "invalid-persona-id"]);
  });
});

describe("the active model", () => {
  test("is her appearance.model, only ever one of her models", async () => {
    await upload("tml.p2lrt");
    for (const bad of ["../../etc", "nope", "Tml", "tml/../tml"]) {
      const refused = await setAppearance(bad);
      expect([bad, refused.status, refused.body.error.code]).toEqual([bad, 400, "invalid-setting"]);
      expect(JSON.stringify(refused.body)).not.toContain(bad);
    }
    expect(existsSync(personaYaml())).toBe(false);

    const set = await setAppearance("tml");
    expect([set.status, set.body.restartRequired]).toEqual([200, false]);
    expect(parseYaml(readFileSync(personaYaml(), "utf8")).appearance).toEqual({ model: "tml" });
    expect(envOptional("APPEARANCE_MODEL")).toBe("tml");
    const { sha256, updatedAt } = manifestOf("tml");
    const active = { id: "tml", name: "tml", kind: "psd2live", sha256, updatedAt };
    expect((await call("GET", `/personas/${MILKY}/models`)).body.active).toBe("tml");
    const personas = (await call("GET", "/personas")).body.personas;
    expect(personas.find((p: { id: string }) => p.id === MILKY).appearance).toEqual({
      model: active,
    });
    expect((await call("GET", "/status")).body.persona.appearance).toEqual({ model: active });

    expect((await setAppearance(null)).status).toBe(200);
    expect(parseYaml(readFileSync(personaYaml(), "utf8")).appearance).toBeUndefined();
    expect((await call("GET", "/status")).body.persona.appearance).toEqual({ model: null });
  });

  test("a setting written by hand that names no model of hers shows none", async () => {
    mkdirSync(personaHomeDir(MILKY), { recursive: true });
    writeFileSync(personaYaml(), "appearance:\n  model: ../../etc\n");
    const listed = await call("GET", `/personas/${MILKY}/models`);
    expect([listed.status, listed.body]).toEqual([200, { active: null, models: [] }]);
    const personas = (await call("GET", "/personas")).body.personas;
    expect(personas[0].appearance).toEqual({ model: null });
  });
});

describe("editing", () => {
  const OUTFIT = {
    id: "plain",
    name: "Plain",
    poses: [],
    parameters: [{ id: "ParamCheek", value: 1 }],
    hiddenParts: [] as string[],
  };

  test("PATCH replaces each field it sends, checked against the model's file", async () => {
    const imported = (await upload("tml.p2lrt")).body as CharacterModel;
    const part = imported.inventory.parts[0]?.id as string;
    const patch = {
      name: "  奶绿的模型  ",
      framing: { call: { x: 640, y: 120, width: 760, height: 900 }, companion: null },
      look: 0.4,
      moods: { happy: ["smile"], lazy: ["sleepy", "smile"], thinking: [] },
      moodParameters: {
        happy: [
          { id: "ParamCheek", value: 1 },
          { id: "ParamMouthForm", value: -0.5 },
        ],
        shy: [],
      },
      gestures: { nod: NOD },
      outfits: [{ ...OUTFIT, hiddenParts: [part] }],
      outfit: "plain",
    };
    const patched = await call("PATCH", `/personas/${MILKY}/models/tml`, patch);
    expect(patched.status).toBe(200);
    expect(patched.body).toEqual({
      ...imported,
      ...patch,
      name: "奶绿的模型",
      updatedAt: patched.body.updatedAt,
    });
    expect(patched.body.updatedAt >= imported.updatedAt).toBe(true);
    expect(manifestOf("tml")).toMatchObject({ format: 1, name: "奶绿的模型", outfit: "plain" });

    const before = readFileSync(join(folderOf("tml"), "model.json"));
    for (const refused of [
      { color: "red" },
      { name: "" },
      { name: "a\nb" },
      { name: "a".repeat(65) },
      { framing: { call: { x: 0, y: 0, width: 0, height: 10 }, companion: null } },
      { framing: { call: null } },
      { look: 1.5 },
      { look: -0.1 },
      { look: "1" },
      { look: null },
      { moodParameters: { happy: [{ id: "ParamCheek", value: 2 }] } },
      { moodParameters: { happy: [{ id: "ParamNope", value: 0 }] } },
      { moodParameters: { happy: [{ id: "ParamCheek", value: 1, weight: 1 }] } },
      { moodParameters: { happy: [{ id: "ParamCheek" }] } },
      {
        moodParameters: {
          happy: [
            { id: "ParamCheek", value: 1 },
            { id: "ParamCheek", value: 0 },
          ],
        },
      },
      {
        moodParameters: {
          happy: imported.inventory.parameters
            .slice(0, 9)
            .map(({ id, min }) => ({ id, value: min })),
        },
      },
      { moodParameters: { Happy: [] } },
      { moodParameters: { happy: { id: "ParamCheek", value: 1 } } },
      { moodParameters: [] },
      { moods: { happy: ["grin"] } },
      { moods: { happy: ["smile", "sad", "angry"] } },
      { moods: { happy: ["smile", "smile"] } },
      { moods: { Happy: ["smile"] } },
      { gestures: { nod: "Nod" } },
      { outfits: [{ ...OUTFIT, parameters: [{ id: "ParamCheek", value: 2 }] }] },
      { outfits: [{ ...OUTFIT, parameters: [{ id: "ParamNope", value: 0 }] }] },
      { outfits: [{ ...OUTFIT, hiddenParts: ["nope"] }] },
      { outfits: [{ ...OUTFIT, poses: [{ group: 0, entry: 0 }] }] },
      { outfits: [OUTFIT, OUTFIT] },
      { outfits: Array.from({ length: 33 }, (_, i) => ({ ...OUTFIT, id: `o${i}` })) },
      { outfit: "nope" },
      [],
    ]) {
      const answer = await call("PATCH", `/personas/${MILKY}/models/tml`, refused);
      expect([refused, answer.status, answer.body.error?.code]).toEqual([
        refused,
        400,
        "bad-request",
      ]);
    }
    expect(readFileSync(join(folderOf("tml"), "model.json"))).toEqual(before);

    // Outfits without the one she wears take it off her; nothing sent changes nothing.
    const bare = await call("PATCH", `/personas/${MILKY}/models/tml`, { outfits: [] });
    expect([bare.body.outfits, bare.body.outfit]).toEqual([[], null]);
    expect((await call("PATCH", `/personas/${MILKY}/models/tml`, {})).body).toEqual(bare.body);
    const missing = await call("PATCH", `/personas/${MILKY}/models/nope`, { name: "x" });
    expect([missing.status, missing.body.error.code]).toEqual([404, "unknown-model"]);
  });

  test("PUT file puts a new rig in place, keeping the settings that still name what it holds", async () => {
    const imported = (await upload("tml.p2lrt")).body as CharacterModel;
    const part = imported.inventory.parts[0]?.id as string;
    const framing = { call: { x: 1, y: 2, width: 3, height: 4 }, companion: null };
    // Settings a file once held: written by hand, as a model's earlier export would have left them.
    const manifest = manifestOf("tml");
    writeFileSync(
      join(folderOf("tml"), "model.json"),
      JSON.stringify({
        ...manifest,
        framing,
        look: 0.3,
        moods: { happy: ["smile", "grin"], wry: ["smirk"], thinking: [] },
        moodParameters: {
          happy: [
            { id: "ParamCheek", value: 5 },
            { id: "ParamGone", value: 1 },
          ],
          sad: [{ id: "ParamGone", value: 0 }],
        },
        gestures: { nod: NOD, wave: "modifier:m99:gone" },
        outfits: [
          {
            id: "party",
            name: "Party",
            poses: [{ group: 0, entry: 1 }],
            parameters: [
              { id: "ParamCheek", value: 5 },
              { id: "ParamGone", value: 1 },
            ],
            hiddenParts: [part, "gone"],
          },
        ],
        outfit: "party",
      }),
    );

    const other = withoutMeta(RIG);
    const replaced = await call(
      "PUT",
      `/personas/${MILKY}/models/tml/file`,
      other,
      "application/octet-stream",
    );
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({
      id: "tml",
      name: "tml",
      size: other.length,
      sha256: createHash("sha256").update(other).digest("hex"),
      importedAt: imported.importedAt,
      framing,
      look: 0.3,
      moods: { happy: ["smile"], thinking: [] },
      moodParameters: { happy: [{ id: "ParamCheek", value: 1 }] },
      gestures: { nod: NOD },
      outfits: [
        {
          id: "party",
          name: "Party",
          poses: [],
          parameters: [{ id: "ParamCheek", value: 1 }],
          hiddenParts: [part],
        },
      ],
      outfit: "party",
    });
    expect(replaced.body.inventory.generator).toBeNull();
    expect(readFileSync(join(folderOf("tml"), "model.p2lrt"))).toEqual(Buffer.from(other));
    const { id: _id, ...fields } = replaced.body as CharacterModel;
    expect(manifestOf("tml")).toEqual({ format: 1, file: "model.p2lrt", ...fields });

    const png = await call("PUT", `/personas/${MILKY}/models/tml/file`, PNG, "image/png");
    expect([png.status, png.body.error.code]).toEqual([415, "unsupported-media-type"]);
    const missing = await call(
      "PUT",
      `/personas/${MILKY}/models/nope/file`,
      RIG,
      "application/octet-stream",
    );
    expect([missing.status, missing.body.error.code]).toEqual([404, "unknown-model"]);
  });

  test("PUT file that can't save model.json puts the old file back", async () => {
    await upload("tml.p2lrt");
    const manifest = readFileSync(join(folderOf("tml"), "model.json"));
    const rename = vi.mocked(fs.renameSync);
    const through = rename.getMockImplementation() as typeof fs.renameSync;
    rename.mockImplementation((from, to) => {
      if (String(to).endsWith("model.json")) {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      }
      through(from, to);
    });
    let failed: Awaited<ReturnType<typeof call>>;
    try {
      failed = await call(
        "PUT",
        `/personas/${MILKY}/models/tml/file`,
        withoutMeta(RIG),
        "application/octet-stream",
      );
    } finally {
      rename.mockImplementation(through);
    }
    expect([failed.status, failed.body.error.code]).toEqual([500, "internal"]);
    expect(readdirSync(folderOf("tml")).sort()).toEqual(["model.json", "model.p2lrt"]);
    expect(readFileSync(join(folderOf("tml"), "model.json"))).toEqual(manifest);
    expect(readFileSync(join(folderOf("tml"), "model.p2lrt"))).toEqual(RIG);
    const file = await api("GET", `/personas/${MILKY}/models/tml/file?sha256=${SHA256}`);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(RIG);
  });

  test("DELETE removes the model, and her appearance.model with it when it named it", async () => {
    await upload("tml.p2lrt");
    await upload("tml.p2lrt");
    expect((await setAppearance("tml")).status).toBe(200);

    expect((await call("DELETE", `/personas/${MILKY}/models/tml-2`)).body).toEqual({ ok: true });
    expect(existsSync(folderOf("tml-2"))).toBe(false);
    expect(parseYaml(readFileSync(personaYaml(), "utf8")).appearance).toEqual({ model: "tml" });

    expect((await call("DELETE", `/personas/${MILKY}/models/tml`)).status).toBe(200);
    expect(existsSync(folderOf("tml"))).toBe(false);
    expect(parseYaml(readFileSync(personaYaml(), "utf8")).appearance).toBeUndefined();
    expect(envOptional("APPEARANCE_MODEL")).toBeUndefined();
    const again = await call("DELETE", `/personas/${MILKY}/models/tml`);
    expect([again.status, again.body.error.code]).toEqual([404, "unknown-model"]);
  });

  test("DELETE leaves the environment's appearance.model, which isn't hers, alone", async () => {
    await upload("tml.p2lrt");
    saved.set("APPEARANCE_MODEL", process.env.APPEARANCE_MODEL);
    process.env.APPEARANCE_MODEL = "tml";
    expect((await call("GET", `/personas/${MILKY}/models`)).body.active).toBe("tml");
    expect((await call("DELETE", `/personas/${MILKY}/models/tml`)).status).toBe(200);
    expect(existsSync(personaYaml())).toBe(false);
    expect((await call("GET", `/personas/${MILKY}/models`)).body.active).toBeNull();
  });
});

describe("the file", () => {
  test("is served under its sha256 to the app's pages alone, and kept for good", async () => {
    await upload("tml.p2lrt");
    const path = `/personas/${MILKY}/models/tml/file`;
    const response = await api("GET", `${path}?sha256=${SHA256}`);
    expect(response.status).toBe(200);
    expect(
      Object.fromEntries(
        ["content-type", "x-content-type-options", "cache-control", "content-length"].map(
          (name) => [name, response.headers.get(name)],
        ),
      ),
    ).toEqual({
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
      "content-length": String(RIG.length),
    });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(RIG);

    await upload("avatar.vrm", VRM);
    const vrmResponse = await api(
      "GET",
      `/personas/${MILKY}/models/avatar/file?sha256=${VRM_SHA256}`,
    );
    expect([vrmResponse.status, vrmResponse.headers.get("content-type")]).toEqual([
      200,
      "model/gltf-binary",
    ]);
    expect(Buffer.from(await vrmResponse.arrayBuffer())).toEqual(VRM);

    // The cookie alone reads pictures, never a model.
    const cookie = await fetch(`${booted.base}/api/local${path}?sha256=${SHA256}`, {
      headers: { Cookie: booted.cookie },
    });
    expect([cookie.status, ((await cookie.json()) as any).error.code]).toEqual([
      401,
      "proof-missing",
    ]);
    const unnamed = await call("GET", path);
    expect([unnamed.status, unnamed.body.error.code]).toEqual([400, "bad-request"]);
    const other = await call("GET", `${path}?sha256=${"0".repeat(64)}`);
    expect([other.status, other.body.error.code, other.headers.get("cache-control")]).toEqual([
      404,
      "not-found",
      "no-store",
    ]);
    const missing = await call("GET", `/personas/${MILKY}/models/nope/file?sha256=${SHA256}`);
    expect([missing.status, missing.body.error.code]).toEqual([404, "unknown-model"]);
  });
});

describe("model ids that try to leave their folder", () => {
  test("never read or change a file outside, by any spelling", async () => {
    await upload("tml.p2lrt");
    const write = (rel: string, text: string) => {
      const path = join(dataHome(), rel);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
      return path;
    };
    const sentinels = [
      write("secret.txt", "SENTINEL-HOME"),
      write(`personas/${MILKY}/secret.txt`, "SENTINEL-PERSONA"),
      write(`personas/${MILKY}/model.json`, '{"name":"SENTINEL-MANIFEST"}'),
    ];
    const before = sentinels.map((path) => readFileSync(path));
    const spellings = [
      "..%2F..%2Fsecret.txt",
      "%2e%2e%2f%2e%2e",
      "..%5C..%5Csecret.txt",
      "%2Fetc%2Fpasswd",
      "tml%00",
      "..",
      "%2e%2e",
      "TML",
      "tml%2F..%2F..",
    ];
    const paths = [
      ...spellings.map((s) => `/api/local/personas/${MILKY}/models/${s}`),
      ...spellings.map((s) => `/api/local/personas/${MILKY}/models/${s}/file?sha256=${SHA256}`),
      ...spellings.map((s) => `/api/local/personas/${s}/models`),
      `/api/local/personas/${MILKY}/models/../../secret.txt`,
    ];
    const body = '{"name":"OVERWRITTEN"}';
    for (const path of paths) {
      for (const method of ["GET", "PUT", "PATCH", "DELETE", "POST"]) {
        const response = await raw(
          booted.port,
          [
            `${method} ${path} HTTP/1.1`,
            `Host: 127.0.0.1:${booted.port}`,
            `Cookie: ${booted.cookie}`,
            `X-Eidolon-Proof: ${booted.proof}`,
            `Origin: ${booted.origin}`,
            "Content-Type: application/json",
            `Content-Length: ${body.length}`,
          ].join("\n"),
          body,
        );
        expect([method, path, response.status < 500, response.status < 300]).toEqual([
          method,
          path,
          true,
          false,
        ]);
        expect(response.body).not.toContain("SENTINEL");
      }
    }
    expect(sentinels.map((path) => readFileSync(path))).toEqual(before);
    expect(readdirSync(join(personaHomeDir(MILKY), "models"))).toEqual(["tml"]);
  });

  test("never by an id written into model.json: the folder's name is the id", async () => {
    await upload("tml.p2lrt");
    const other = withoutMeta(RIG);
    await upload("other.p2lrt", other);
    const sentinel = join(dataHome(), "keep.txt");
    writeFileSync(sentinel, "SENTINEL");
    const claim = (id: string) =>
      writeFileSync(
        join(folderOf("tml"), "model.json"),
        JSON.stringify({ ...manifestOf("tml"), id, extra: true }),
      );

    claim("other");
    const listed = (await call("GET", `/personas/${MILKY}/models`)).body.models;
    expect(listed.map((model: CharacterModel) => model.id)).toEqual(["other", "tml"]);
    expect(listed[1]).not.toHaveProperty("extra");
    const file = await api("GET", `/personas/${MILKY}/models/tml/file?sha256=${SHA256}`);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(RIG);
    const renamed = await call("PATCH", `/personas/${MILKY}/models/tml`, { name: "Renamed" });
    expect([renamed.body.id, manifestOf("tml").name, manifestOf("other").name]).toEqual([
      "tml",
      "Renamed",
      "other",
    ]);
    const manifest = manifestOf("tml");
    expect(["id" in manifest, "extra" in manifest]).toEqual([false, false]);

    claim("../../..");
    expect((await call("DELETE", `/personas/${MILKY}/models/tml`)).body).toEqual({ ok: true });
    expect(readdirSync(join(personaHomeDir(MILKY), "models"))).toEqual(["other"]);
    expect(readFileSync(sentinel, "utf8")).toBe("SENTINEL");
  });
});

describe("a model.json from before look and moodParameters", () => {
  test("reads as all of the runtime's turn and moods of expressions alone, and saves them", async () => {
    const {
      id: _id,
      look,
      moodParameters,
      ...fields
    } = (await upload("tml.p2lrt")).body as CharacterModel;
    expect([look, moodParameters]).toEqual([1, {}]);
    writeFileSync(
      join(folderOf("tml"), "model.json"),
      JSON.stringify({ format: 1, file: "model.p2lrt", ...fields }),
    );
    const listed = (await call("GET", `/personas/${MILKY}/models`)).body.models;
    expect(listed).toEqual([{ id: "tml", look: 1, moodParameters: {}, ...fields }]);
    const renamed = await call("PATCH", `/personas/${MILKY}/models/tml`, { name: "Spring" });
    expect([renamed.status, renamed.body.look, renamed.body.moodParameters]).toEqual([200, 1, {}]);
    expect(manifestOf("tml")).toMatchObject({ name: "Spring", look: 1, moodParameters: {} });
  });
});

describe("a model.json the app didn't write", () => {
  test("lists nothing, and no route reads its fields or changes the model", async () => {
    const { id: _id, ...fields } = (await upload("tml.p2lrt")).body as CharacterModel;
    const { inventory } = fields;
    const outfit = { id: "plain", name: "Plain", poses: [], parameters: [], hiddenParts: [] };
    const manifest = join(folderOf("tml"), "model.json");
    const other = withoutMeta(RIG);
    for (const broken of [
      { inventory: {} },
      { inventory: { ...inventory, clips: [{ id: NOD }] } },
      { framing: {} },
      { look: 2 },
      { look: "1" },
      { look: null },
      { moods: { happy: "smile" } },
      { moodParameters: { happy: "ParamCheek" } },
      { moodParameters: { happy: [{ id: "ParamCheek" }] } },
      { moodParameters: null },
      { gestures: { nod: [NOD] } },
      { outfits: [{}] },
      { outfits: [{ ...outfit, poses: [null] }] },
    ]) {
      const text = JSON.stringify({ format: 1, file: "model.p2lrt", ...fields, ...broken });
      writeFileSync(manifest, text);
      const listed = await call("GET", `/personas/${MILKY}/models`);
      const patched = await call("PATCH", `/personas/${MILKY}/models/tml`, { moods: {} });
      const replaced = await call(
        "PUT",
        `/personas/${MILKY}/models/tml/file`,
        other,
        "application/octet-stream",
      );
      expect([
        broken,
        listed.body.models,
        [patched.status, patched.body.error?.code],
        [replaced.status, replaced.body.error?.code],
      ]).toEqual([broken, [], [404, "unknown-model"], [404, "unknown-model"]]);
      expect(readFileSync(manifest, "utf8")).toBe(text);
      expect(readFileSync(join(folderOf("tml"), "model.p2lrt"))).toEqual(RIG);
    }
  });
});

describe("her motions", () => {
  const NOD_VRMA = readFileSync(join(import.meta.dirname, "fixtures/vrma/nod.vrma"));
  const NOD_SHA256 = "5b8aeae93283d75538664c76d79f39441f423d57089b0da7fe9428fcdf5305f5";
  const motionsFolder = join(personaHomeDir(MILKY), "motions");

  function addMotion(filename: string, bytes: Uint8Array = NOD_VRMA) {
    const query = `?filename=${encodeURIComponent(filename)}`;
    return call("POST", `/personas/${MILKY}/motions${query}`, bytes, "application/octet-stream");
  }

  test("keeps a .vrma in her folder under an id of its own, and serves it by its sha256", async () => {
    const added = await addMotion("Head Nod.vrma");
    expect(added.status).toBe(201);
    expect(added.body).toEqual({
      id: "head-nod",
      name: "Head Nod",
      size: NOD_VRMA.length,
      sha256: NOD_SHA256,
      duration: 1,
      importedAt: added.body.importedAt,
    });
    expect(readdirSync(join(motionsFolder, "head-nod")).sort()).toEqual([
      "motion.json",
      "motion.vrma",
    ]);
    expect((await addMotion("Head Nod.anim")).body).toMatchObject({
      id: "head-nod-2",
      name: "Head Nod 2",
    });
    const listed = await call("GET", `/personas/${MILKY}/motions`);
    expect(listed.body.map(({ id }: { id: string }) => id)).toEqual(["head-nod", "head-nod-2"]);

    const file = await api("GET", `/personas/${MILKY}/motions/head-nod/file?sha256=${NOD_SHA256}`);
    expect([file.status, file.headers.get("cache-control")]).toEqual([
      200,
      "private, max-age=31536000, immutable",
    ]);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(NOD_VRMA);
    const stale = await call("GET", `/personas/${MILKY}/motions/head-nod/file?sha256=${SHA256}`);
    expect(stale.status).toBe(404);
  });

  test("refuses what isn't a VRM Animation, keeping nothing", async () => {
    for (const [bytes, status, code] of [
      [PNG, 415, "unsupported-media-type"],
      [VRM, 400, "invalid-motion"],
      [new Uint8Array(0), 400, "bad-request"],
    ] as const) {
      const refused = await addMotion("bad.vrma", bytes);
      expect([refused.status, refused.body.error.code]).toEqual([status, code]);
    }
    expect(existsSync(motionsFolder)).toBe(false);
  });

  test("a VRM model's pools name her motions, each once, and lose one she deletes", async () => {
    await upload("Summer Suit.vrm", VRM);
    await addMotion("sway.vrma");
    await addMotion("perch.vrma");
    const model = `/personas/${MILKY}/models/summer-suit`;
    for (const motions of [
      { idle: ["gone"] },
      { idle: ["sway", "sway"] },
      { idle: "sway" },
      { "Not A Key": ["sway"] },
      { idle: Array.from({ length: 17 }, () => "sway") },
    ]) {
      const refused = await call("PATCH", model, { motions });
      expect([motions, refused.status]).toEqual([motions, 400]);
    }
    const pools = { idle: ["sway", "perch"], sit: ["perch"], drag: [] };
    const patched = await call("PATCH", model, { motions: pools });
    expect([patched.status, patched.body.motions]).toEqual([200, pools]);
    expect(manifestOf("summer-suit").motions).toEqual(pools);

    // A pool it empties plays the app's own again; one left empty by hand stays so.
    expect((await call("DELETE", `/personas/${MILKY}/motions/perch`)).status).toBe(200);
    expect(manifestOf("summer-suit").motions).toEqual({ idle: ["sway"], drag: [] });
    expect(existsSync(join(motionsFolder, "perch"))).toBe(false);
    const gone = await call("DELETE", `/personas/${MILKY}/motions/perch`);
    expect([gone.status, gone.body.error.code]).toEqual([404, "unknown-motion"]);
  });
});
