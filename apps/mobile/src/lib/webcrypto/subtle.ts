// Hermes has no WebCrypto. This is the part of SubtleCrypto that Subspace's client calls
// (packages/subspace/src/protocol/e2ee.ts): X25519, HKDF-SHA-256, SHA-256 and AES-256-GCM. The curve
// and the hashes run once a connection, in JavaScript; AES runs on every frame, natively.
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

type Bytes = ArrayBuffer | ArrayBufferView;

/** AES-256-GCM with a 16-byte tag: `encrypt` gives the ciphertext with the tag after it. */
export interface AesGcm {
  importKey(raw: Uint8Array): unknown | Promise<unknown>;
  encrypt(
    key: unknown,
    iv: Uint8Array,
    aad: Uint8Array,
    plaintext: Uint8Array,
  ): Promise<Uint8Array>;
  decrypt(key: unknown, iv: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Promise<Uint8Array>;
}

type KeyKind = "x25519-private" | "x25519-public" | "hkdf" | "aes";

class Key {
  readonly kind: KeyKind;
  readonly bytes: Uint8Array;
  readonly handle: unknown;

  constructor(kind: KeyKind, bytes: Uint8Array, handle?: unknown) {
    this.kind = kind;
    this.bytes = bytes;
    this.handle = handle;
  }
}

function unsupported(what: string): Error {
  const error = new Error(`This WebCrypto subset has no ${what}`);
  error.name = "NotSupportedError";
  return error;
}

function bytesOf(data: Bytes): Uint8Array {
  return data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
}

/** A fresh result as an ArrayBuffer, copied only when it shares a larger one: AES runs every frame. */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function nameOf(algorithm: string | { readonly name: string }): string {
  return typeof algorithm === "string" ? algorithm : algorithm.name;
}

function keyOf(key: unknown, kind: KeyKind): Key {
  if (!(key instanceof Key) || key.kind !== kind) throw new TypeError(`Expected a ${kind} key`);
  return key;
}

interface AesGcmParams {
  readonly name: string;
  readonly iv: Bytes;
  readonly additionalData?: Bytes;
  readonly tagLength?: number;
}

function gcmParams(params: AesGcmParams): { iv: Uint8Array; aad: Uint8Array } {
  if (nameOf(params) !== "AES-GCM") throw unsupported(nameOf(params));
  if (params.tagLength !== undefined && params.tagLength !== 128) throw unsupported("tag length");
  return {
    iv: bytesOf(params.iv),
    aad: params.additionalData === undefined ? new Uint8Array(0) : bytesOf(params.additionalData),
  };
}

export function createSubtle(aes: AesGcm) {
  return {
    async digest(algorithm: string | { readonly name: string }, data: Bytes): Promise<ArrayBuffer> {
      if (nameOf(algorithm) !== "SHA-256") throw unsupported(nameOf(algorithm));
      return bufferOf(sha256(bytesOf(data)));
    },

    async generateKey(
      algorithm: string | { readonly name: string },
    ): Promise<{ privateKey: Key; publicKey: Key }> {
      if (nameOf(algorithm) !== "X25519") throw unsupported(nameOf(algorithm));
      const secret = x25519.utils.randomSecretKey();
      return {
        privateKey: new Key("x25519-private", secret),
        publicKey: new Key("x25519-public", x25519.getPublicKey(secret)),
      };
    },

    async exportKey(format: string, key: unknown): Promise<ArrayBuffer> {
      if (format !== "raw") throw unsupported(`${format} export`);
      return bufferOf(keyOf(key, "x25519-public").bytes.slice());
    },

    async importKey(
      format: string,
      data: Bytes,
      algorithm: string | { readonly name: string },
    ): Promise<Key> {
      if (format !== "raw") throw unsupported(`${format} import`);
      const bytes = bytesOf(data).slice();
      switch (nameOf(algorithm)) {
        case "X25519":
          return new Key("x25519-public", bytes);
        case "HKDF":
          return new Key("hkdf", bytes);
        case "AES-GCM":
          if (bytes.byteLength !== 32) throw unsupported("AES key size");
          return new Key("aes", bytes, await aes.importKey(bytes));
        default:
          throw unsupported(nameOf(algorithm));
      }
    },

    async deriveBits(
      algorithm: {
        readonly name: string;
        readonly public?: unknown;
        readonly hash?: string;
        readonly salt?: Bytes;
        readonly info?: Bytes;
      },
      key: unknown,
      length: number,
    ): Promise<ArrayBuffer> {
      if (algorithm.name === "X25519") {
        if (length !== 256) throw unsupported("X25519 length");
        return bufferOf(
          x25519.getSharedSecret(
            keyOf(key, "x25519-private").bytes,
            keyOf(algorithm.public, "x25519-public").bytes,
          ),
        );
      }
      if (algorithm.name === "HKDF") {
        if (algorithm.hash !== "SHA-256" || length % 8 !== 0) throw unsupported("HKDF variant");
        return bufferOf(
          hkdf(
            sha256,
            keyOf(key, "hkdf").bytes,
            algorithm.salt === undefined ? undefined : bytesOf(algorithm.salt),
            algorithm.info === undefined ? undefined : bytesOf(algorithm.info),
            length / 8,
          ),
        );
      }
      throw unsupported(algorithm.name);
    },

    async encrypt(params: AesGcmParams, key: unknown, data: Bytes): Promise<ArrayBuffer> {
      const { iv, aad } = gcmParams(params);
      return bufferOf(await aes.encrypt(keyOf(key, "aes").handle, iv, aad, bytesOf(data)));
    },

    async decrypt(params: AesGcmParams, key: unknown, data: Bytes): Promise<ArrayBuffer> {
      const { iv, aad } = gcmParams(params);
      return bufferOf(await aes.decrypt(keyOf(key, "aes").handle, iv, aad, bytesOf(data)));
    },
  };
}
