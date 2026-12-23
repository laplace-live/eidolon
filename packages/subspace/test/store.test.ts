import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { SubspaceStore } from "../src/index.ts";
import { tempDir } from "./harness.ts";

describe("SubspaceStore", () => {
  test("throws on corrupt JSON instead of wiping identity, grants, or servers, and guards concurrent identity creation", async () => {
    // As on a first run, the data home isn't there yet.
    const store = new SubspaceStore(join(tempDir(), "home"));

    // Concurrent loadOrCreateIdentity calls resolve to the exact same keypair.
    const [id1, id2] = await Promise.all([
      store.loadOrCreateIdentity(),
      store.loadOrCreateIdentity(),
    ]);
    expect(id1.publicKeyB64).toBe(id2.publicKeyB64);
    expect(id1.privateKeyPkcs8B64).toBe(id2.privateKeyPkcs8B64);

    // saveRelayAuth(null) round-trips cleanly.
    store.saveRelayAuth(null);
    expect(store.readRelayAuth()).toBeNull();

    // Corrupt files must throw rather than silently returning null or regenerating keys.
    writeFileSync(join(store.dir, "host.json"), "{corrupt-json", "utf8");
    await expect(store.loadOrCreateIdentity()).rejects.toThrow();

    writeFileSync(join(store.dir, "grants.json"), '{"grants":"not-an-array"}', "utf8");
    expect(() => store.readGrants()).toThrow();

    writeFileSync(join(store.dir, "servers.json"), "{bad", "utf8");
    expect(() => store.readServers()).toThrow();

    writeFileSync(join(store.dir, "relay-auth.json"), "{bad", "utf8");
    expect(() => store.readRelayAuth()).toThrow();
  });

  test("keeps one push registration a paired grant, and drops it with the grant or its dead token", () => {
    const store = new SubspaceStore(tempDir());
    const phone = {
      grantId: "grant-phone",
      platform: "ios",
      token: "ab".repeat(32),
      environment: "sandbox",
      keyB64: Buffer.alloc(32, 7).toString("base64"),
      locale: "zh-Hans",
      previews: true,
      updatedAt: 1_800_000_000_000,
    } as const;
    expect(store.savePushRegistration(phone)).toBe(false);
    expect(store.readPushRegistrations()).toEqual([]);

    for (const id of ["grant-phone", "grant-tablet", "grant-again"]) {
      store.addGrant({
        id,
        clientName: id,
        tokenSha256: "a".repeat(64),
        relayTokenSha256: "b".repeat(64),
        mode: "direct",
        createdAt: Date.now(),
        lastSeenAt: null,
      });
    }
    const tablet = { ...phone, grantId: "grant-tablet", token: "cd".repeat(32) };
    expect(store.savePushRegistration(phone)).toBe(true);
    expect(store.savePushRegistration(tablet)).toBe(true);
    const renewed = { ...phone, token: "ef".repeat(32) };
    expect(store.savePushRegistration(renewed)).toBe(true);
    expect(store.readPushRegistrations()).toEqual([tablet, renewed]);

    // A push sent to the token the phone held before says nothing of the one it holds now.
    expect(store.removePushRegistration("grant-phone", phone.token)).toBe(false);
    expect(store.removePushRegistration("grant-tablet", tablet.token)).toBe(true);
    expect(store.readPushRegistrations()).toEqual([renewed]);

    expect(store.removeGrant("grant-phone")).toBe(true);
    expect(store.readPushRegistrations()).toEqual([]);

    // The tablet paired again: its new grant takes the token the old one still holds.
    expect(store.savePushRegistration(tablet)).toBe(true);
    const again = { ...tablet, grantId: "grant-again" };
    expect(store.savePushRegistration(again)).toBe(true);
    expect(store.readPushRegistrations()).toEqual([again]);
  });
});
