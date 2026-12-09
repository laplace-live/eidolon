// The push gateway's senders: APNs over HTTP/2 with a provider token, FCM v1 with a service
// account's access token. Each takes one device's token and a sealed notice only that device opens.
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { type ClientHttp2Session, connect } from "node:http2";
import { errorText, logger } from "@eidolon/config";
import type { PushFailure, PushSendMessage } from "@eidolon/subspace/relay-contract";

export type PushPlatform = PushSendMessage["platform"];
export type PushSendOutcome = "ok" | Exclude<PushFailure, "unconfigured">;

export interface PushRequest {
  readonly token: string;
  /** APNs's; production when absent. */
  readonly environment?: "sandbox" | "production";
  readonly e: string;
}

export interface PushSender {
  send(push: PushRequest): Promise<PushSendOutcome>;
  close(): void;
}

export type PushSenders = Readonly<Partial<Record<PushPlatform, PushSender>>>;

export interface ApnsConfig {
  /** The .p8 key's PEM. */
  readonly keyPem: string;
  readonly keyId: string;
  readonly teamId: string;
  /** The app's bundle id. */
  readonly topic: string;
}

export interface FcmServiceAccount {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly tokenUri: string;
}

export interface ApnsOrigins {
  readonly production: string;
  readonly sandbox: string;
}

export const DEFAULT_APNS_TOPIC = "live.laplace.eidolon.mobile";
export const GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";

const APNS_ORIGINS: ApnsOrigins = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};
// APNs refuses a provider token older than an hour, and one replaced within 20 minutes.
const APNS_JWT_TTL_MS = 50 * 60_000;
// The token is a path segment of the request.
const APNS_DEVICE_TOKEN = /^[0-9a-f]{2,200}$/i;
const FCM_ORIGIN = "https://fcm.googleapis.com";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_TOKEN_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

function signedJwt(
  header: Record<string, string>,
  claims: Record<string, string | number>,
  signer: (data: Buffer) => Buffer,
): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part(header)}.${part(claims)}`;
  return `${body}.${signer(Buffer.from(body)).toString("base64url")}`;
}

function field(text: string, read: (body: Record<string, unknown>) => unknown): string | null {
  try {
    const value = read(JSON.parse(text) as Record<string, unknown>);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

export function createApnsSender(
  config: ApnsConfig,
  options: { readonly origins?: ApnsOrigins; readonly now?: () => number } = {},
): PushSender {
  const key: KeyObject = createPrivateKey(config.keyPem);
  const origins = options.origins ?? APNS_ORIGINS;
  const now = options.now ?? Date.now;
  const sessions = new Map<string, ClientHttp2Session>();
  let jwt: { readonly token: string; readonly at: number } | null = null;

  const bearer = (): string => {
    const at = now();
    if (jwt === null || at - jwt.at >= APNS_JWT_TTL_MS) {
      const token = signedJwt(
        { alg: "ES256", kid: config.keyId },
        { iss: config.teamId, iat: Math.floor(at / 1000) },
        (data) => sign("sha256", data, { key, dsaEncoding: "ieee-p1363" }),
      );
      jwt = { token, at };
    }
    return jwt.token;
  };

  const sessionFor = (origin: string): ClientHttp2Session => {
    const open = sessions.get(origin);
    if (open !== undefined && !open.closed && !open.destroyed) return open;
    const session = connect(origin);
    const drop = () => {
      if (sessions.get(origin) === session) sessions.delete(origin);
    };
    session.on("error", drop);
    session.on("close", drop);
    // APNs sends GOAWAY before it closes an idle or long-lived connection; the next push reconnects.
    session.on("goaway", drop);
    sessions.set(origin, session);
    return session;
  };

  const post = (origin: string, path: string, body: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const session = sessionFor(origin);
      const request = session.request({
        ":method": "POST",
        ":path": path,
        authorization: `bearer ${bearer()}`,
        "apns-topic": config.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      });
      let status = 0;
      const chunks: Buffer[] = [];
      // A connection dropped silently on the way answers no later push either: the next reconnects.
      request.setTimeout(REQUEST_TIMEOUT_MS, () => session.destroy());
      request.on("response", (headers) => {
        status = Number(headers[":status"]);
      });
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => resolve({ status, text: Buffer.concat(chunks).toString("utf8") }));
      request.on("error", reject);
      request.on("close", () => reject(new Error("the request closed with no answer")));
      request.end(body);
    });

  return {
    async send({ token, environment, e }) {
      if (!APNS_DEVICE_TOKEN.test(token)) return "rejected";
      let answer: { status: number; text: string };
      try {
        answer = await post(
          origins[environment ?? "production"],
          `/3/device/${token}`,
          JSON.stringify({
            // What shows when the app's notification service extension can't open `e`.
            aps: {
              alert: { title: "LAPLACE Eidolon", body: "New activity" },
              "mutable-content": 1,
              sound: "default",
            },
            e,
          }),
        );
      } catch (error) {
        logger.warning(`[relay] APNs didn't answer a push: ${errorText(error)}`);
        return "failed";
      }
      if (answer.status === 200) return "ok";
      const reason = field(answer.text, (body) => body.reason) ?? "no reason";
      if (answer.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered") {
        return "unregistered";
      }
      if (answer.status === 429) return "rate-limited";
      logger.warning(`[relay] APNs refused a push: ${answer.status} ${reason}`);
      if (answer.status !== 403 && answer.status < 500) return "rejected";
      // A 403 refuses the provider token: the next push signs a new one.
      if (answer.status === 403) jwt = null;
      return "failed";
    },
    close() {
      for (const session of sessions.values()) session.destroy();
      sessions.clear();
    },
  };
}

export function createFcmSender(
  account: FcmServiceAccount,
  options: {
    readonly fetch?: typeof fetch;
    readonly origin?: string;
    readonly now?: () => number;
  } = {},
): PushSender {
  const key: KeyObject = createPrivateKey(account.privateKey);
  const fetchImpl = options.fetch ?? fetch;
  const origin = options.origin ?? FCM_ORIGIN;
  const now = options.now ?? Date.now;
  let access: { readonly token: string; readonly expiresAt: number } | null = null;
  let minting: Promise<string> | null = null;

  const mint = async (): Promise<string> => {
    const at = Math.floor(now() / 1000);
    const assertion = signedJwt(
      { alg: "RS256", typ: "JWT" },
      {
        iss: account.clientEmail,
        scope: FCM_SCOPE,
        aud: account.tokenUri,
        iat: at,
        exp: at + 3600,
      },
      (data) => sign("RSA-SHA256", data, key),
    );
    const response = await fetchImpl(account.tokenUri, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Google's token endpoint answered ${response.status}`);
    }
    const granted = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof granted.access_token !== "string" || typeof granted.expires_in !== "number") {
      throw new Error("Google's token endpoint granted no access token");
    }
    access = { token: granted.access_token, expiresAt: now() + granted.expires_in * 1000 };
    return granted.access_token;
  };

  const accessToken = (): Promise<string> => {
    if (access !== null && now() < access.expiresAt - FCM_TOKEN_MARGIN_MS) {
      return Promise.resolve(access.token);
    }
    minting ??= mint().finally(() => {
      minting = null;
    });
    return minting;
  };

  return {
    async send({ token, e }) {
      let response: Response;
      try {
        response = await fetchImpl(
          `${origin}/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${await accessToken()}`,
              "content-type": "application/json",
            },
            // Data alone: the app builds the notification once it has opened `e`.
            body: JSON.stringify({
              message: { token, data: { e }, android: { priority: "HIGH" } },
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          },
        );
      } catch (error) {
        logger.warning(`[relay] FCM didn't answer a push: ${errorText(error)}`);
        return "failed";
      }
      if (response.ok) {
        await response.body?.cancel();
        return "ok";
      }
      const text = await response.text();
      const code =
        field(text, (body) => {
          const details = (body.error as { details?: unknown } | undefined)?.details;
          const fcm = Array.isArray(details)
            ? details.find((detail) => typeof detail?.errorCode === "string")
            : undefined;
          return fcm?.errorCode;
        }) ?? "no error code";
      if (response.status === 404 || code === "UNREGISTERED") return "unregistered";
      if (response.status === 429) return "rate-limited";
      logger.warning(`[relay] FCM refused a push: ${response.status} ${code}`);
      if (response.status !== 401 && response.status < 500) return "rejected";
      if (response.status === 401) access = null;
      return "failed";
    },
    close() {},
  };
}

/** The senders the relay's credentials allow: a platform with none is left out. */
export function createPushSenders(config: {
  readonly apns: ApnsConfig | null;
  readonly fcm: FcmServiceAccount | null;
}): PushSenders {
  return {
    ...(config.apns === null ? {} : { ios: createApnsSender(config.apns) }),
    ...(config.fcm === null ? {} : { android: createFcmSender(config.fcm) }),
  };
}
