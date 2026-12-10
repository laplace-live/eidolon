// What Hermes lacks and Subspace's protocol uses; imported before anything else runs.
import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
  getRandomValues,
  randomUUID,
} from "expo-crypto";
import { type AesGcm, createSubtle } from "~/lib/webcrypto/subtle";

const nativeAes: AesGcm = {
  importKey: (raw) => AESEncryptionKey.import(raw),
  async encrypt(key, iv, aad, plaintext) {
    const sealed = await aesEncryptAsync(plaintext, key as AESEncryptionKey, {
      nonce: { bytes: iv },
      additionalData: aad,
    });
    return await sealed.ciphertext({ includeTag: true });
  },
  async decrypt(key, iv, aad, sealed) {
    return await aesDecryptAsync(AESSealedData.fromParts(iv, sealed, 16), key as AESEncryptionKey, {
      additionalData: aad,
    });
  },
};

const scope = globalThis as { crypto?: { subtle?: unknown } };
if (scope.crypto?.subtle === undefined) {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues, randomUUID, subtle: createSubtle(nativeAes) },
  });
}

const promise = Promise as { withResolvers?: unknown };
if (promise.withResolvers === undefined) {
  promise.withResolvers = function withResolvers<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const made = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise: made, resolve, reject };
  };
}
