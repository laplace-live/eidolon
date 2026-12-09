// A push as the phone opens it. The computer seals each notice under a key this phone gave it
// (apps/bot/src/local/push/seal.ts): AES-256-GCM, nonce || ciphertext || tag in base64, with
// `eidolon-push-v1` as additional data. The Relay and the push services see the sealed text only.
// iOS opens it in targets/notification-service; this is Android's, and what both do with a tap.
import { bytesOfBase64 } from "~/lib/base64";
import type { PushNotice } from "../../../../bot/src/local/api";

export type { PushNotice };

const ADDITIONAL_DATA = "eidolon-push-v1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Where a notice leads: a chat, or a task and the chat it was started in. */
export type PushTarget =
  | { readonly host: string; readonly kind: "message"; readonly chat: string }
  | {
      readonly host: string;
      readonly kind: "task";
      readonly task: string;
      readonly chat: string | null;
    };

export interface OpenedPush {
  /** The paired computer whose key opened it. */
  readonly host: string;
  readonly notice: PushNotice;
}

type Decrypt = (
  key: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
  sealed: Uint8Array,
) => Promise<ArrayBuffer>;

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

function noticeOf(value: unknown): PushNotice | null {
  if (typeof value !== "object" || value === null) return null;
  const notice = value as Record<string, unknown>;
  if (typeof notice.title !== "string" || typeof notice.body !== "string") return null;
  if (notice.kind === "message") return text(notice.chat) ? (notice as PushNotice) : null;
  if (notice.kind === "task") return text(notice.task) ? (notice as PushNotice) : null;
  return null;
}

async function subtleDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  aad: Uint8Array,
  sealed: Uint8Array,
): Promise<ArrayBuffer> {
  const subtle = globalThis.crypto.subtle;
  const imported = await subtle.importKey("raw", key as BufferSource, "AES-GCM", false, [
    "decrypt",
  ]);
  return await subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad as BufferSource },
    imported,
    sealed as BufferSource,
  );
}

/**
 * The notice sealed text `e` holds, opened with whichever paired computer's key fits; null when
 * none does, as for a computer this phone has since forgotten.
 */
export async function openPush(
  e: string,
  keys: Readonly<Record<string, string>>,
  decrypt: Decrypt = subtleDecrypt,
): Promise<OpenedPush | null> {
  let bytes: Uint8Array;
  try {
    bytes = bytesOfBase64(e);
  } catch {
    return null;
  }
  if (bytes.length <= NONCE_BYTES + TAG_BYTES) return null;
  const aad = new TextEncoder().encode(ADDITIONAL_DATA);
  for (const [host, keyB64] of Object.entries(keys)) {
    try {
      const plain = await decrypt(
        bytesOfBase64(keyB64),
        bytes.subarray(0, NONCE_BYTES),
        aad,
        bytes.subarray(NONCE_BYTES),
      );
      const notice = noticeOf(JSON.parse(new TextDecoder().decode(plain)));
      return notice === null ? null : { host, notice };
    } catch {
      // Another computer's key.
    }
  }
  return null;
}

export function targetOf({ host, notice }: OpenedPush): PushTarget {
  return notice.kind === "message"
    ? { host, kind: "message", chat: notice.chat }
    : { host, kind: "task", task: notice.task, chat: notice.chat ?? null };
}

/** The target a shown notification carries, under `eidolon` in its data; null for anything else. */
export function targetFrom(data: unknown): PushTarget | null {
  if (typeof data !== "object" || data === null) return null;
  const target = (data as { eidolon?: unknown }).eidolon;
  if (typeof target !== "object" || target === null) return null;
  const { host, kind, chat, task } = target as Record<string, unknown>;
  if (!text(host)) return null;
  if (kind === "message") return text(chat) ? { host, kind, chat } : null;
  if (kind === "task")
    return text(task) ? { host, kind, task, chat: text(chat) ? chat : null } : null;
  return null;
}
