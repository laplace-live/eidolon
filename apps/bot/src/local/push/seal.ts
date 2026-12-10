// A push notice sealed for one paired phone, which opens it natively against this spec: AES-256-GCM
// under the phone's own 32-byte key, a random 12-byte nonce, additional data the UTF-8 of
// `eidolon-push-v1`; on the wire, standard base64 of nonce || ciphertext || 16-byte tag. The
// plaintext is the notice's JSON in UTF-8.
import { createCipheriv, randomBytes } from "node:crypto";

const ADDITIONAL_DATA = Buffer.from("eidolon-push-v1", "utf8");
const NONCE_BYTES = 12;
export const PUSH_KEY_BYTES = 32;

export function sealPush(key: Uint8Array, notice: unknown): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(ADDITIONAL_DATA);
  const sealed = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(notice), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return sealed.toString("base64");
}
