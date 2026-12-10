import { createPrivateKey } from "node:crypto";
import {
  envInt,
  envOptional,
  envStr,
  isPlainObject,
  withoutTrailingSlashes,
} from "@eidolon/config";
import {
  type ApnsConfig,
  DEFAULT_APNS_TOPIC,
  type FcmServiceAccount,
  GOOGLE_TOKEN_URI,
} from "./push.ts";

export interface RelayConfig {
  readonly host: string;
  readonly port: number;
  readonly publicUrl: string;
  readonly dbPath: string;
  readonly authIssuer: string;
  readonly authAudience: string;
  readonly jwksUrl: string;
  /** Null for a platform the relay holds no credentials for: its pushes answer `unconfigured`. */
  readonly push: { readonly apns: ApnsConfig | null; readonly fcm: FcmServiceAccount | null };
}

export const DEFAULT_RELAY_AUTH_ISSUER = "https://id.laplace.live";
export const DEFAULT_RELAY_AUTH_AUDIENCE = "eidolon-relay";

function redactUrlUserinfo(raw: string): string {
  return raw.replace(/(\/\/)[^\r\n/]+@/g, "$1[redacted]@");
}

function readCleanEnvValue(name: string, raw: string, expectation: string, isUrl = false): string {
  const value = raw.trim();
  if (value === "" || /[\s\\]/.test(value)) {
    const shown = isUrl ? redactUrlUserinfo(raw) : raw;
    throw new Error(`${name} ${expectation} (got ${JSON.stringify(shown)})`);
  }
  return value;
}

function readNormalizedUrl(
  name: string,
  raw: string,
  options: { readonly stripTrailingSlashes: boolean; readonly preserveRawValue?: boolean },
): string {
  // Reject shell line-continuation characters and single-slash typos before URL parsing.
  const value = readCleanEnvValue(
    name,
    raw,
    "must be a valid http(s) URL without whitespace or backslashes",
    true,
  );
  if (!/^https?:\/\//i.test(value)) {
    throw new Error(
      `${name} must be a valid http(s) URL (got ${JSON.stringify(redactUrlUserinfo(raw))})`,
    );
  }
  const parsed = URL.parse(value);
  if (parsed === null) {
    throw new Error(
      `${name} must be a valid http(s) URL (got ${JSON.stringify(redactUrlUserinfo(raw))})`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `${name} must use http or https (got ${JSON.stringify(redactUrlUserinfo(raw))})`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${name} must not include URL credentials`);
  }
  if (options.preserveRawValue) {
    return options.stripTrailingSlashes ? withoutTrailingSlashes(value) : value;
  }
  // Preserve explicit default port (e.g. :443) while canonicalizing scheme/host case.
  const explicitPortMatch = /^https?:\/\/(?:\[[^\]]+\]|[^/:]+):(\d+)/i.exec(value);
  const authority =
    explicitPortMatch !== null && parsed.port === ""
      ? `${parsed.hostname}:${explicitPortMatch[1]}`
      : parsed.host;
  const canonical = `${parsed.protocol}//${authority}${parsed.pathname}${parsed.search}${parsed.hash}`;
  return options.stripTrailingSlashes ? withoutTrailingSlashes(canonical) : canonical;
}

function readNormalizedToken(name: string, raw: string): string {
  return readCleanEnvValue(name, raw, "must not be empty or contain whitespace or backslashes");
}

function isPrivateKey(pem: string, type: "p256" | "rsa"): boolean {
  try {
    const key = createPrivateKey(pem);
    // ES256, which signs the APNs provider token, is ECDSA on P-256 alone.
    return type === "p256"
      ? key.asymmetricKeyDetails?.namedCurve === "prime256v1"
      : key.asymmetricKeyType === "rsa";
  } catch {
    return false;
  }
}

function readApnsConfig(): ApnsConfig | null {
  const names = [
    "EIDOLON_RELAY_APNS_KEY",
    "EIDOLON_RELAY_APNS_KEY_ID",
    "EIDOLON_RELAY_APNS_TEAM_ID",
  ] as const;
  const [key, keyId, teamId] = names.map((name) => envOptional(name));
  if (key === undefined && keyId === undefined && teamId === undefined) return null;
  if (key === undefined || keyId === undefined || teamId === undefined) {
    throw new Error(`${names.join(", ")} are set together or not at all`);
  }
  // An env file holds one line a value, so the PEM's line breaks may come as \n.
  const keyPem = key.replaceAll("\\n", "\n");
  if (!isPrivateKey(keyPem, "p256")) {
    throw new Error("EIDOLON_RELAY_APNS_KEY must be the PEM of an APNs .p8 key");
  }
  return {
    keyPem,
    keyId: readNormalizedToken("EIDOLON_RELAY_APNS_KEY_ID", keyId),
    teamId: readNormalizedToken("EIDOLON_RELAY_APNS_TEAM_ID", teamId),
    topic: readNormalizedToken(
      "EIDOLON_RELAY_APNS_TOPIC",
      envStr("EIDOLON_RELAY_APNS_TOPIC", DEFAULT_APNS_TOPIC),
    ),
  };
}

function readFcmServiceAccount(): FcmServiceAccount | null {
  const name = "EIDOLON_RELAY_FCM_SERVICE_ACCOUNT";
  const raw = envOptional(name);
  if (raw === undefined) return null;
  let account: unknown;
  try {
    account = JSON.parse(raw);
  } catch {
    account = null;
  }
  const { project_id, client_email, private_key, token_uri } = isPlainObject(account)
    ? account
    : {};
  if (
    typeof project_id !== "string" ||
    project_id.trim() === "" ||
    typeof client_email !== "string" ||
    client_email.trim() === "" ||
    typeof private_key !== "string" ||
    !isPrivateKey(private_key, "rsa")
  ) {
    throw new Error(`${name} must be a Firebase service account's JSON key`);
  }
  return {
    projectId: project_id,
    clientEmail: client_email,
    privateKey: private_key,
    tokenUri:
      typeof token_uri === "string"
        ? readNormalizedUrl(`${name} token_uri`, token_uri, {
            stripTrailingSlashes: false,
            // The assertion's `aud` is this URI as the key file spells it.
            preserveRawValue: true,
          })
        : GOOGLE_TOKEN_URI,
  };
}

export function loadRelayConfig(): RelayConfig {
  const host = envStr("EIDOLON_RELAY_HOST", "0.0.0.0").trim() || "0.0.0.0";
  const port = envInt("EIDOLON_RELAY_PORT", 8788);
  const publicUrl = readNormalizedUrl(
    "EIDOLON_RELAY_PUBLIC_URL",
    envStr("EIDOLON_RELAY_PUBLIC_URL", `http://localhost:${port}`),
    { stripTrailingSlashes: true },
  );
  const dbPath = envStr("EIDOLON_RELAY_DB_PATH", "./data/relay.sqlite");
  // Keep authIssuer's configured string intact (aside from trailing slashes) for exact JWT `iss` checks.
  const authIssuer = readNormalizedUrl(
    "EIDOLON_RELAY_AUTH_ISSUER",
    envStr("EIDOLON_RELAY_AUTH_ISSUER", DEFAULT_RELAY_AUTH_ISSUER),
    { stripTrailingSlashes: true, preserveRawValue: true },
  );
  const authAudience = readNormalizedToken(
    "EIDOLON_RELAY_AUTH_AUDIENCE",
    envStr("EIDOLON_RELAY_AUTH_AUDIENCE", DEFAULT_RELAY_AUTH_AUDIENCE),
  );
  const explicitJwks = envOptional("EIDOLON_RELAY_JWKS_URL");
  const jwksUrl =
    explicitJwks === undefined
      ? `${authIssuer}/.well-known/jwks.json`
      : readNormalizedUrl("EIDOLON_RELAY_JWKS_URL", explicitJwks, {
          stripTrailingSlashes: false,
        });

  return {
    host,
    port,
    publicUrl,
    dbPath,
    authIssuer,
    authAudience,
    jwksUrl,
    push: { apns: readApnsConfig(), fcm: readFcmServiceAccount() },
  };
}
