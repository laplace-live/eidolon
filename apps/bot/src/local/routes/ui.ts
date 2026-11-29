// /api/local/ui: the app's look, layout and mods as the data home's ui folder has them, which every
// page follows through ui/live while it shows; a mod's main.js, which a page runs; and what a page
// found wrong with one, or a mod turned on or off from Settings.
import { isPlainObject } from "@eidolon/config";
import { isModName, MAX_MOD_ERROR_CHARS } from "@eidolon/config/ui-mods";
import { localError, localJson, NO_STORE, ndjsonResponse, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";
import { UiFolder } from "../ui.ts";

const NO_SUCH_MOD = "There is no such mod";
// A report is a message and the top of a stack; the folder keeps its first MAX_MOD_ERROR_CHARS.
const ERROR_BODY_LIMIT = 64 * 1024;

export function uiRoutes(ui: UiFolder = new UiFolder()): LocalRouteSpec[] {
  return [
    { route: "GET /api/local/ui", handler: () => localJson(200, ui.refresh()) },
    { route: "GET /api/local/ui/live", handler: () => ndjsonResponse(ui.live()) },
    {
      route: "GET /api/local/ui/mods/:name/main.js",
      handler: (_request, { params }) => {
        const read = isModName(params.name ?? "") ? ui.modSource(params.name as string) : null;
        if (read === null) return localError(404, "unknown-mod", NO_SUCH_MOD);
        return new Response(read.source, {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": NO_STORE,
            "x-content-type-options": "nosniff",
            etag: `"${read.hash}"`,
          },
        });
      },
    },
    {
      route: "PUT /api/local/ui/mods/:name",
      async handler(request, { params }) {
        const body = await readJson(request);
        if (!body.ok) return body.response;
        if (!isPlainObject(body.value) || typeof body.value.on !== "boolean") {
          return localError(400, "bad-request", "Send {on: true or false}");
        }
        const name = params.name ?? "";
        if (!isModName(name)) return localError(404, "unknown-mod", NO_SUCH_MOD);
        const changed = ui.setModOn(name, body.value.on);
        if (changed === "invalid-mods") {
          return localError(
            409,
            "invalid-mods-config",
            "mods.json doesn't check out; fix it, then turn mods on and off again",
          );
        }
        if (changed === "unknown-mod") return localError(404, "unknown-mod", NO_SUCH_MOD);
        return localJson(200, changed);
      },
    },
    {
      route: "PUT /api/local/ui/mods/:name/error",
      async handler(request, { params }) {
        const body = await readJson(request, ERROR_BODY_LIMIT);
        if (!body.ok) return body.response;
        const value = body.value;
        if (
          !isPlainObject(value) ||
          typeof value.hash !== "string" ||
          !/^[0-9a-f]{64}$/.test(value.hash) ||
          typeof value.message !== "string"
        ) {
          return localError(400, "bad-request", "Send {hash, message}");
        }
        const name = params.name ?? "";
        if (!isModName(name)) return localError(404, "unknown-mod", NO_SUCH_MOD);
        return localJson(
          200,
          ui.reportModError(name, value.hash, value.message.slice(0, MAX_MOD_ERROR_CHARS)),
        );
      },
    },
  ];
}
