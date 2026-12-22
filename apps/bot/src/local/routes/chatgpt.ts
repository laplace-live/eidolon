// /api/local/chatgpt: the owner's ChatGPT sign-in, which no answer carries a token of.
import { isPlainObject } from "@eidolon/config";
import type { ChatGptAuth } from "../chatgpt.ts";
import type { SkydiveHost } from "../hands/host.ts";
import { localError, localJson, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";

/** A pasted address is a URL with its query; nothing near this long. */
const MAX_PASTED_CHARS = 8192;

export function chatgptRoutes(auth: ChatGptAuth, skydive: SkydiveHost): LocalRouteSpec[] {
  return [
    { route: "GET /api/local/chatgpt", handler: () => localJson(200, auth.status()) },
    {
      route: "DELETE /api/local/chatgpt",
      handler: () => {
        // Its session runs on this sign-in.
        skydive.close();
        auth.signOut();
        return localJson(200, auth.status());
      },
    },
    {
      route: "POST /api/local/chatgpt/sign-in",
      handler: async () => localJson(200, await auth.start()),
    },
    {
      route: "POST /api/local/chatgpt/sign-in/finish",
      handler: async (request) => {
        const body = await readJson(request);
        if (!body.ok) return body.response;
        const url = isPlainObject(body.value) ? body.value.url : undefined;
        if (typeof url !== "string" || url.trim() === "" || url.length > MAX_PASTED_CHARS) {
          return localError(400, "bad-request", "url must be the address the sign-in ended on");
        }
        return localJson(200, await auth.finish(url));
      },
    },
    {
      route: "DELETE /api/local/chatgpt/sign-in",
      handler: () => {
        auth.cancel();
        return localJson(200, auth.status());
      },
    },
  ];
}
