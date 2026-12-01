// /api/local/mods: the mods' stores and their server halves' actions, which a mod's main.js reaches
// through app.store, app.useStore and app.call. Outside /api/local/ui, so under Subspace these are
// the active server's, where her side of a mod runs, while a page still runs this computer's mods.
import { isPlainObject } from "@eidolon/config";
import { MAX_MOD_STORE_BYTES } from "@eidolon/config/ui-mods";
import { ModServerError, type ModServers } from "../mods/servers.ts";
import { localError, localJson, ndjsonResponse, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";

/** A store's JSON and the `{"value": …}` around it. */
const STORE_BODY_LIMIT = MAX_MOD_STORE_BYTES + 1024;
const ACTION_BODY_LIMIT = 256 * 1024;

/** `{value}`, what `run` gives, or the answer to what a mod's store or action refuses. */
async function answer(run: () => unknown): Promise<Response> {
  try {
    return localJson(200, { value: await run() });
  } catch (error) {
    if (error instanceof RangeError) {
      return localError(413, "payload-too-large", "A store holds at most 1 MiB of JSON");
    }
    if (!(error instanceof ModServerError)) throw error;
    switch (error.code) {
      case "unknown-mod":
        return localError(404, "unknown-mod", "There is no such mod");
      case "unknown-mod-action":
        return localError(404, "unknown-mod-action", error.message);
      case "mod-not-running":
        return localError(503, "mod-not-running", "The mod's server.js isn't running");
      case "mod-action-failed":
        // The mod's own words, for its own page: nothing of the server's.
        return localError(422, "mod-action-failed", error.message);
    }
  }
}

export function modsRoutes(servers: ModServers): LocalRouteSpec[] {
  return [
    {
      route: "GET /api/local/mods/live",
      handler: () => ndjsonResponse(servers.live()),
    },
    {
      route: "GET /api/local/mods/:name/store",
      handler: (_request, { params }) => answer(() => servers.store(params.name ?? "")),
    },
    {
      route: "PUT /api/local/mods/:name/store",
      async handler(request, { params }) {
        const body = await readJson(request, STORE_BODY_LIMIT);
        if (!body.ok) return body.response;
        if (!isPlainObject(body.value) || !("value" in body.value)) {
          return localError(400, "bad-request", "Send {value}");
        }
        const { value } = body.value;
        return answer(() => servers.setStore(params.name ?? "", value));
      },
    },
    {
      route: "POST /api/local/mods/:name/actions/:action",
      async handler(request, { params }) {
        const body = await readJson(request, ACTION_BODY_LIMIT);
        if (!body.ok) return body.response;
        if (!isPlainObject(body.value)) return localError(400, "bad-request", "Send {input}");
        const { input } = body.value;
        return answer(() => servers.action(params.name ?? "", params.action ?? "", input));
      },
    },
  ];
}
