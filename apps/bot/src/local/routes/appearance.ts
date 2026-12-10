// /api/local/personas/:id/models: her character models, each a .p2lrt or .vrm validated before it
// was kept. Importing one never makes it hers to show: PUT settings' appearance.model does.
// /api/local/personas/:id/motions: her motions, each a .vrma her VRM models' pools may name.
import { readSettingsLayers } from "@eidolon/config";
import { readBytes } from "../../responses.ts";
import {
  type CharacterModel,
  type CharacterModelKind,
  type CharacterMotion,
  MAX_MODEL_BYTES,
  MAX_MOTION_BYTES,
  type ModelInventory,
} from "../api.ts";
import {
  activeModel,
  checkPatch,
  deleteModel,
  importModel,
  isModelId,
  listModels,
  modelFilePath,
  patchModel,
  readModel,
  replaceRig,
} from "../appearance.ts";
import {
  deleteMotion,
  importMotion,
  isMotionId,
  listMotions,
  motionFilePath,
  poolMotionIds,
  readMotion,
} from "../motions.ts";
import {
  editPersonaYaml,
  personaRefusal,
  personaSetting,
  setDotted,
  writeFailure,
} from "../personas.ts";
import { checkRig, isRigFile, type RigCheck, slowRefusal } from "../psd2live.ts";
import { fileResponse } from "../ranges.ts";
import { imageHeaders, localError, localJson, readJson } from "../responses.ts";
import { reinstallSettings } from "../restart.ts";
import type { LocalApp, LocalRequestContext, LocalRouteSpec } from "../router.ts";
import { checkVrm, isVrmFile } from "../vrm.ts";
import { checkVrma } from "../vrma.ts";

// A model is named by its file's hash: a URL never changes what it serves.
const IMMUTABLE = "private, max-age=31536000, immutable";

type Handler<T> = (
  request: Request,
  context: LocalRequestContext,
  id: string,
  target: T,
) => Response | Promise<Response>;

/** A route on persona `:id`, run only for a persona that exists. */
function forPersona(handler: Handler<null>): LocalRouteSpec["handler"] {
  return (request, context) => {
    const id = context.params.id as string;
    return personaRefusal(id) ?? handler(request, context, id, null);
  };
}

const unknownModel = () => localError(404, "unknown-model", "She has no model by that id");

/** A route on her model `:model`, run only for one of hers. */
function forModel(handler: Handler<CharacterModel>): LocalRouteSpec["handler"] {
  return forPersona((request, context, id) => {
    const raw = context.params.model as string;
    if (!isModelId(raw)) return localError(400, "bad-request", "A model id is a lowercase slug");
    const model = readModel(id, raw);
    return model === null ? unknownModel() : handler(request, context, id, model);
  });
}

/** A route on her motion `:motion`, run only for one of hers. */
function forMotion(handler: Handler<CharacterMotion>): LocalRouteSpec["handler"] {
  return forPersona((request, context, id) => {
    const raw = context.params.motion as string;
    if (!isMotionId(raw)) return localError(400, "bad-request", "A motion id is a lowercase slug");
    const motion = readMotion(id, raw);
    return motion === null
      ? localError(404, "unknown-motion", "She has no motion by that id")
      : handler(request, context, id, motion);
  });
}

function callRefusal(app: LocalApp): Response | null {
  return app.activeCalls() > 0
    ? localError(409, "call-active", "Importing a model waits until the call ends")
    : null;
}

/** An upload's bytes, kind and what the check read of them, or the answer to give instead. */
async function readUpload(
  app: LocalApp,
  request: Request,
): Promise<{ bytes: Uint8Array; kind: CharacterModelKind; inventory: ModelInventory } | Response> {
  const busy = callRefusal(app);
  if (busy !== null) return busy;
  const bytes = await readBytes(request, MAX_MODEL_BYTES);
  if (bytes === null) return localError(413, "payload-too-large", "A model is 200 MiB at most");
  if (bytes.byteLength === 0) return localError(400, "bad-request", "The file is empty");
  let kind: CharacterModelKind;
  let checked: RigCheck;
  if (isRigFile(bytes)) {
    const slow = await slowRefusal(bytes);
    if (slow !== null) return localError(400, slow.code, slow.message);
    // Loading a rig holds the server for a while, which a call that started meanwhile would hear.
    const started = callRefusal(app);
    if (started !== null) return started;
    kind = "psd2live";
    checked = checkRig(bytes);
  } else if (isVrmFile(bytes)) {
    const started = callRefusal(app);
    if (started !== null) return started;
    kind = "vrm";
    checked = checkVrm(bytes);
  } else {
    return localError(
      415,
      "unsupported-media-type",
      "A model is a .p2lrt file from PSD2Live or a .vrm 3D model",
    );
  }
  if (!checked.ok) return localError(400, checked.code, checked.message);
  return { bytes, kind, inventory: checked.inventory };
}

export function appearanceRoutes(app: LocalApp): LocalRouteSpec[] {
  return [
    {
      route: "GET /api/local/personas/:id/models",
      handler: forPersona((_request, _context, id) => {
        const active = activeModel(id, personaSetting(id, "APPEARANCE_MODEL"));
        return localJson(200, { active: active?.id ?? null, models: listModels(id) });
      }),
    },
    {
      route: "POST /api/local/personas/:id/models",
      handler: forPersona(async (request, { url }, id) => {
        const upload = await readUpload(app, request);
        if (upload instanceof Response) return upload;
        const filename = url.searchParams.get("filename");
        try {
          return localJson(
            201,
            importModel(id, filename, upload.bytes, upload.inventory, upload.kind),
          );
        } catch (error) {
          return writeFailure(error);
        }
      }),
    },
    {
      route: "PUT /api/local/personas/:id/models/:model/file",
      handler: forModel(async (request, _context, id, model) => {
        const upload = await readUpload(app, request);
        if (upload instanceof Response) return upload;
        // Removed while the file arrived: a write now would bring it back.
        const current = readModel(id, model.id);
        if (current === null) return unknownModel();
        try {
          return localJson(
            200,
            replaceRig(id, current, upload.bytes, upload.inventory, upload.kind),
          );
        } catch (error) {
          return writeFailure(error);
        }
      }),
    },
    {
      route: "PATCH /api/local/personas/:id/models/:model",
      handler: forModel(async (request, _context, id, model) => {
        const body = await readJson(request);
        if (!body.ok) return body.response;
        const current = readModel(id, model.id);
        if (current === null) return unknownModel();
        const patch = checkPatch(current, body.value, poolMotionIds(id));
        if (typeof patch === "string") return localError(400, "bad-request", patch);
        if (Object.keys(patch).length === 0) return localJson(200, current);
        try {
          return localJson(200, patchModel(id, current, patch));
        } catch (error) {
          return writeFailure(error);
        }
      }),
    },
    {
      route: "DELETE /api/local/personas/:id/models/:model",
      handler: forModel((_request, _context, id, model) => {
        if (!deleteModel(id, model.id)) {
          return localError(403, "forbidden", "Eidolon deletes only in its data home");
        }
        // Only her own: the environment's value is the default for every persona.
        const setting = readSettingsLayers(id).values.get("APPEARANCE_MODEL");
        if (setting?.source === "persona" && setting.value === model.id) {
          try {
            editPersonaYaml(id, (tree) => setDotted(tree, "appearance.model", null));
          } catch (error) {
            return writeFailure(error);
          }
          reinstallSettings(app);
        }
        return localJson(200, { ok: true });
      }),
    },
    {
      route: "GET /api/local/personas/:id/models/:model/file",
      cache: IMMUTABLE,
      handler: forModel((request, { url }, id, model) => {
        const sha256 = url.searchParams.get("sha256");
        if (sha256 === null) return localError(400, "bad-request", "Name the file by its sha256");
        if (sha256 !== model.sha256) return localError(404, "not-found", "No such file");
        return fileResponse(
          request,
          modelFilePath(id, model),
          imageHeaders(model.kind === "vrm" ? "model/gltf-binary" : "application/octet-stream"),
        );
      }),
    },
    {
      route: "GET /api/local/personas/:id/motions",
      handler: forPersona((_request, _context, id) => localJson(200, listMotions(id))),
    },
    {
      route: "POST /api/local/personas/:id/motions",
      handler: forPersona(async (request, { url }, id) => {
        const bytes = await readBytes(request, MAX_MOTION_BYTES);
        if (bytes === null)
          return localError(413, "payload-too-large", "A motion is 32 MiB at most");
        if (bytes.byteLength === 0) return localError(400, "bad-request", "The file is empty");
        const checked = checkVrma(bytes);
        if (!checked.ok) {
          return localError(
            checked.code === "invalid-motion" ? 400 : 415,
            checked.code,
            checked.message,
          );
        }
        try {
          return localJson(
            201,
            importMotion(id, url.searchParams.get("filename"), bytes, checked.duration),
          );
        } catch (error) {
          return writeFailure(error);
        }
      }),
    },
    {
      route: "DELETE /api/local/personas/:id/motions/:motion",
      handler: forMotion((_request, _context, id, motion) => {
        try {
          if (!deleteMotion(id, motion.id)) {
            return localError(403, "forbidden", "Eidolon deletes only in its data home");
          }
        } catch (error) {
          return writeFailure(error);
        }
        return localJson(200, { ok: true });
      }),
    },
    {
      route: "GET /api/local/personas/:id/motions/:motion/file",
      cache: IMMUTABLE,
      handler: forMotion((request, { url }, id, motion) => {
        const sha256 = url.searchParams.get("sha256");
        if (sha256 === null) return localError(400, "bad-request", "Name the file by its sha256");
        if (sha256 !== motion.sha256) return localError(404, "not-found", "No such file");
        return fileResponse(
          request,
          motionFilePath(id, motion.id),
          imageHeaders("model/gltf-binary"),
        );
      }),
    },
  ];
}
