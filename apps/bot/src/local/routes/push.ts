// /api/local/push: a paired phone registers its push token and sealing key, for the Subspace grant
// its tunnel belongs to. Only a tunneled request has a grant, so no other caller gets in.
import type { SubspaceManager } from "@eidolon/subspace";
import { z } from "zod";
import type { PushRegistered } from "../api.ts";
import { PUSH_KEY_BYTES } from "../push/seal.ts";
import { localError, localJson, readJson } from "../responses.ts";
import type { LocalRouteSpec } from "../router.ts";

export interface PushRoutesDeps {
  readonly subspace: SubspaceManager;
  /** The grant of the paired device whose tunnel `request` came through; null for any other. */
  readonly grantOf: (request: Request) => string | null;
}

const BODY_LIMIT = 16 * 1024;
// APNs's token is a path segment of the Relay's request to Apple.
const APNS_TOKEN = /^[0-9a-f]{2,200}$/i;
const FCM_TOKEN = /^[\x21-\x7e]{1,4096}$/;

const RegistrationSchema = z
  .object({
    platform: z.enum(["ios", "android"]),
    token: z.string(),
    environment: z.enum(["sandbox", "production"]).optional(),
    keyB64: z.string().max(64),
    locale: z.string().max(64),
    previews: z.boolean(),
  })
  .refine(({ platform, token }) => (platform === "ios" ? APNS_TOKEN : FCM_TOKEN).test(token))
  .refine(({ keyB64 }) => {
    const key = Buffer.from(keyB64, "base64");
    return key.byteLength === PUSH_KEY_BYTES && key.toString("base64") === keyB64;
  });

export function pushRoutes(deps?: PushRoutesDeps): LocalRouteSpec[] {
  const forGrant = (
    request: Request,
    answer: (subspace: SubspaceManager, grantId: string) => Response | Promise<Response>,
  ): Response | Promise<Response> => {
    if (deps === undefined) {
      return localError(503, "unavailable", "Subspace is not initialized on this server");
    }
    const grantId = deps.grantOf(request);
    if (grantId === null) {
      return localError(
        403,
        "forbidden",
        "Only a paired device registers for push notifications, through its Subspace tunnel",
      );
    }
    return answer(deps.subspace, grantId);
  };

  return [
    {
      route: "PUT /api/local/push",
      handler: (request) =>
        forGrant(request, async (subspace, grantId) => {
          const body = await readJson(request, BODY_LIMIT);
          if (!body.ok) return body.response;
          const parsed = RegistrationSchema.safeParse(body.value);
          if (!parsed.success) {
            return localError(
              400,
              "bad-request",
              "Send {platform, token, environment?, keyB64, locale, previews}: an APNs token in hex or an FCM token, and a 32-byte key in base64",
            );
          }
          const { platform, token, environment, keyB64, locale, previews } = parsed.data;
          const saved = subspace.store.savePushRegistration({
            grantId,
            platform,
            token,
            ...(platform === "ios" && environment !== undefined ? { environment } : {}),
            keyB64,
            locale: locale === "zh-Hans" ? "zh-Hans" : "en",
            previews,
            updatedAt: Date.now(),
          });
          if (!saved) return localError(403, "forbidden", "This device is no longer paired");
          const registered: PushRegistered = { ok: true, relay: subspace.relaySignedIn };
          return localJson(200, registered);
        }),
    },
    {
      route: "DELETE /api/local/push",
      handler: (request) =>
        forGrant(request, (subspace, grantId) => {
          subspace.store.removePushRegistration(grantId);
          return localJson(200, { ok: true });
        }),
    },
  ];
}
