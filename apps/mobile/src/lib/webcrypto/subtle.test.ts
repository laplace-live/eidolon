import { createCipheriv, createDecipheriv, webcrypto } from "node:crypto";
import {
  acceptHostHandshake,
  generateX25519KeyPair,
  importX25519PrivateKey,
  startClientHandshake,
} from "@eidolon/subspace/protocol";
import { afterEach, expect, test, vi } from "vitest";
import { type AesGcm, createSubtle } from "./subtle";

const nodeAes: AesGcm = {
  importKey: (raw) => raw,
  async encrypt(key, iv, aad, plaintext) {
    const cipher = createCipheriv("aes-256-gcm", key as Uint8Array, iv);
    cipher.setAAD(aad);
    return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  },
  async decrypt(key, iv, aad, sealed) {
    const decipher = createDecipheriv("aes-256-gcm", key as Uint8Array, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - 16)),
      decipher.final(),
    ]);
  },
};

const phoneCrypto = {
  getRandomValues: <T extends ArrayBufferView>(array: T) =>
    webcrypto.getRandomValues(array as never),
  subtle: createSubtle(nodeAes),
};

/** Runs `fn` with the phone's crypto as the global one; the host's steps run on Node's. */
async function onPhone<T>(fn: () => Promise<T>): Promise<T> {
  vi.stubGlobal("crypto", phoneCrypto);
  try {
    return await fn();
  } finally {
    vi.unstubAllGlobals();
  }
}

afterEach(() => vi.unstubAllGlobals());

test("the phone's crypto completes Subspace's handshake with a host on WebCrypto, both ways", async () => {
  const hostKeys = await generateX25519KeyPair();
  const hostStatic = {
    publicKeyB64: hostKeys.publicKeyB64,
    privateKey: await importX25519PrivateKey(hostKeys.privateKeyPkcs8B64),
  };

  const handshake = await onPhone(() => startClientHandshake(hostKeys.publicKeyB64));
  const { readyRaw, session: host } = await acceptHostHandshake(hostStatic, handshake.helloRaw);
  const phone = await onPhone(() => handshake.finish(readyRaw));
  expect(phone.authBinding).toBe(host.authBinding);

  const fromPhone = new TextEncoder().encode("你好，奶绿");
  for (let round = 0; round < 3; round += 1) {
    const sealed = await onPhone(() => phone.seal(fromPhone));
    expect(new TextDecoder().decode(await host.open(sealed))).toBe("你好，奶绿");
    const reply = await host.seal(new Uint8Array(70_000).fill(round));
    const opened = await onPhone(() => phone.open(reply));
    expect(opened.byteLength).toBe(70_000);
    expect(opened[69_999]).toBe(round);
  }
});

test("a frame changed on the way fails the phone's authentication", async () => {
  const hostKeys = await generateX25519KeyPair();
  const hostStatic = {
    publicKeyB64: hostKeys.publicKeyB64,
    privateKey: await importX25519PrivateKey(hostKeys.privateKeyPkcs8B64),
  };
  const handshake = await onPhone(() => startClientHandshake(hostKeys.publicKeyB64));
  const { readyRaw, session: host } = await acceptHostHandshake(hostStatic, handshake.helloRaw);
  const phone = await onPhone(() => handshake.finish(readyRaw));
  const sealed = await host.seal(new Uint8Array([1, 2, 3]));
  sealed[sealed.length - 1]! ^= 1;
  await expect(onPhone(() => phone.open(sealed))).rejects.toMatchObject({ code: "decrypt-failed" });
});
