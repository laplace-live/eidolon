import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { encodePairingUrl, parsePairingInput, type SubspaceManager } from "../src/index.ts";
import {
  cutWaits,
  directHost,
  freePort,
  newManager,
  REDIALS,
  signedIn,
  soon,
  startRelay,
} from "./harness.ts";

// A Relay the developer's own environment names would win over the one a test signs in to.
beforeEach(() => {
  vi.stubEnv("EIDOLON_SUBSPACE_RELAY_URL", "");
  vi.stubEnv("EIDOLON_SUBSPACE_AUTH_URL", "");
});
afterEach(() => vi.unstubAllEnvs());

const get = (manager: SubspaceManager, path: string) =>
  manager.proxyToActive(new Request(`http://127.0.0.1${path}`), path);

function writeStored(manager: SubspaceManager, file: string, text: string): void {
  mkdirSync(manager.store.dir, { recursive: true });
  writeFileSync(join(manager.store.dir, file), text);
}

test("setActiveHostId rejects unknown servers with unknown-subspace-server without stopping the active client", async () => {
  const { offer } = await directHost();
  const manager = newManager();
  const code = encodePairingUrl(await offer());
  const paired = await manager.pairServer({ code, activate: false });
  expect(paired.activeHostId).toBeNull();
  const { activeHostId, servers } = await manager.setActiveHostId(paired.pairedServerId);
  expect(activeHostId).toBe(paired.pairedServerId);
  expect(servers[0]?.connectionState).toBe("connected");

  await expect(manager.setActiveHostId("srv_does_not_exist")).rejects.toMatchObject({
    code: "unknown-subspace-server",
  });
  const after = await manager.getState();
  expect(after.activeHostId).toBe(activeHostId);
  expect(after.servers[0]?.connectionState).toBe("connected");
  const proxied = await get(manager, "/api/local/status");
  expect(proxied.status).toBe(200);
  expect(await proxied.json()).toEqual({ ok: true });
});

describe("sharing", () => {
  test("createShareOffer reuses the Direct offer when no address is given, and sharing off hides it", async () => {
    const manager = newManager();
    const first = await manager.createShareOffer({ mode: "direct", address: "127.0.0.1", port: 0 });
    const reused = await manager.createShareOffer({ mode: "direct" });
    expect(reused.pairingCode).toBe(first.pairingCode);

    const { share } = await manager.updateShareSettings({ shareMode: "off" });
    expect(share.shareMode).toBe("off");
    expect(share.activeOffer).toBeNull();
  });

  test("off refuses the open pairing link, and keeps listening for a paired device", async () => {
    const host = newManager();
    const device = newManager();
    const direct = { mode: "direct", address: "127.0.0.1", port: await freePort() } as const;
    const used = await host.createShareOffer(direct);
    await device.pairServer({ code: used.pairingUrl, activate: true });

    const open = await host.createShareOffer({ mode: "direct", rotate: true });
    const { share } = await host.updateShareSettings({ shareMode: "off" });
    expect(share.listening).toBe(true);
    expect(share.activeOffer).toBeNull();
    expect(host.host.activeOffer("direct")).toBeNull();
    await expect(device.pairServer({ code: open.pairingUrl })).rejects.toMatchObject({
      code: "pairing-failed",
    });
  });

  test("over the Relay instead stops listening when no paired device needs Direct", async () => {
    const manager = newManager();
    manager.store.saveRelayAuth(signedIn("http://127.0.0.1:1"));
    await manager.updateShareSettings({ shareMode: "direct", directPort: 0 });
    expect(manager.host.listening).toBe(true);
    await manager.updateShareSettings({ shareMode: "relay" });
    expect(manager.host.listening).toBe(false);
  });

  test("off still moves to a new Direct port while a paired device needs it", async () => {
    const manager = newManager();
    manager.store.addGrant({
      id: "g_direct_1",
      clientName: "Direct Peer",
      tokenSha256: "b".repeat(64),
      mode: "direct",
      createdAt: 1,
      lastSeenAt: null,
    });
    await manager.updateShareSettings({ shareMode: "direct", directPort: 0 });
    const first = manager.host.directPort;
    expect(first).toBeNumber();
    await manager.updateShareSettings({ shareMode: "off" });
    expect(manager.host.directPort).toBe(first);

    const port = await freePort();
    const { share } = await manager.updateShareSettings({ directPort: port });
    expect(share.listeningPort).toBe(port);
    expect(manager.host.directPort).toBe(port);
  });
});

test("boot goes on past files it can't parse", async () => {
  const manager = newManager();
  for (const file of ["host.json", "servers.json", "relay-auth.json"]) {
    writeStored(manager, file, "{corrupt");
  }
  await expect(manager.boot()).resolves.toBeUndefined();
});

describe("a corrupt relay-auth.json", () => {
  test("still gives its custom relayUrl when that much is valid", async () => {
    const manager = newManager();
    const saved = { relayUrl: "https://custom.relay.example/", token: "" };
    writeStored(manager, "relay-auth.json", JSON.stringify(saved));
    expect(manager.store.readSavedRelayUrl()).toBe("https://custom.relay.example");
    const { relayAuth } = await manager.getState();
    expect(relayAuth.relayUrl).toBe("https://custom.relay.example");
    expect(relayAuth.status).toBe("signed-out");
  });

  test("fails what needs the Relay with bad-request, not going to the default one, and nothing else", async () => {
    const manager = newManager();
    await manager.createShareOffer({ mode: "direct", address: "127.0.0.1", port: 0 });
    // A device that needs the Relay has each edit below start it.
    manager.store.addGrant({
      id: "g-relay-1",
      clientName: "Phone",
      tokenSha256: "a".repeat(64),
      mode: "relay",
      createdAt: Date.now(),
      lastSeenAt: null,
    });
    writeStored(manager, "relay-auth.json", "{not-json");
    expect(() => manager.store.readSavedRelayUrl()).toThrow(/corrupted/i);
    const badRequest = { code: "bad-request" };
    await expect(manager.startRelayAuth()).rejects.toMatchObject(badRequest);
    await expect(manager.createShareOffer({ mode: "relay" })).rejects.toMatchObject(badRequest);
    await expect(manager.updateShareSettings({ shareMode: "relay" })).rejects.toMatchObject(
      badRequest,
    );

    for (const change of [{ hostName: "Renamed Direct" }, { directAddress: "192.168.1.50" }]) {
      expect((await manager.updateShareSettings(change)).share).toMatchObject(change);
    }
    const off = await manager.updateShareSettings({ shareMode: "off" });
    expect(off.share.shareMode).toBe("off");
    expect(off.share.activeOffer).toBeNull();
    expect((await manager.getState()).relayAuth.status).toBe("signed-out");
  });

  test("is cleared by logging out", async () => {
    const manager = newManager();
    writeStored(manager, "relay-auth.json", "{corrupt-auth");
    const { relayAuth } = await manager.logoutRelayAuth();
    expect(relayAuth.status).toBe("signed-out");
    expect(manager.store.readRelayAuth()).toBeNull();
  });
});

test("signing in fails as upstream-failed when the auth server can't be reached", async () => {
  const nowhere = () => "http://127.0.0.1:1";
  const manager = newManager({ relayUrl: nowhere, authUrl: nowhere });
  await expect(manager.startRelayAuth()).rejects.toMatchObject({ code: "upstream-failed" });
});

test("an invalid EIDOLON_SUBSPACE_RELAY_URL leaves Direct working and shows in relayError", async () => {
  vi.stubEnv("EIDOLON_SUBSPACE_RELAY_URL", "http://evil.example.com");
  // A regression must not reach the network from here.
  const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  onTestFinished(() => fetched.mockRestore());

  const manager = newManager();
  expect((await manager.getState()).share.relayError).toBeNull();
  const { state } = await manager.createShareOffer({
    mode: "direct",
    address: "127.0.0.1",
    port: 0,
  });
  expect(state.share.activeOffer?.mode).toBe("direct");
  await expect(manager.startRelayAuth()).rejects.toMatchObject({ code: "bad-request" });

  manager.store.saveRelayAuth({
    ...signedIn("http://evil.example.com"),
    authUrl: "https://id.laplace.live",
  });
  manager.host.startRelay();
  await soon(() => expect(manager.host.relayError).toContain("https/wss or loopback"));
  expect(fetched).not.toHaveBeenCalled();
});

test("the host moves to the Relay last signed in to, with its invites and data channels", async () => {
  const [relayA, relayB, relayC] = [await startRelay(), await startRelay(), await startRelay()];
  const manager = newManager();
  const share = async () => {
    const { pairingUrl, state } = await manager.createShareOffer({ mode: "relay" });
    const parsed = parsePairingInput(pairingUrl);
    return { url: parsed.ok && parsed.offer.relay?.url, state };
  };
  const invites = () => [relayA, relayB, relayC].map((relay) => relay.sent("invite_create").length);

  manager.store.saveRelayAuth(signedIn(relayA.url, "sess-a"));
  expect((await manager.getState()).relayAuth.relayUrl).toBe(relayA.url);
  expect((await share()).url).toBe(relayA.url);
  expect(invites()).toEqual([1, 0, 0]);

  // `eidolon subspace login --relay-url` saves the sign-in, then has the settings applied.
  manager.store.saveRelayAuth(signedIn(relayB.url, "sess-b"));
  expect((await manager.updateShareSettings({})).relayAuth.relayUrl).toBe(relayB.url);
  await soon(() => {
    expect(manager.host.activeRelayUrl).toBe(relayB.url);
    expect(manager.host.relayConnected).toBe(true);
    expect(relayA.lines[0]!.state).toBe("closed");
  });
  expect((await share()).url).toBe(relayB.url);
  expect(invites()).toEqual([1, 1, 0]);

  // An offer asked for at once moves first, or its own move would cancel it.
  manager.store.saveRelayAuth(signedIn(relayC.url, "sess-c"));
  const last = await share();
  expect(last.url).toBe(relayC.url);
  expect(last.state.relayAuth.relayUrl).toBe(relayC.url);
  expect(manager.host.activeRelayUrl).toBe(relayC.url);
  expect(manager.host.relayConnected).toBe(true);
  await soon(() => expect(relayB.lines[0]!.state).toBe("closed"));
  expect(invites()).toEqual([1, 1, 1]);

  relayC.lines.at(-1)!.send({ type: "connection_open", sessionId: "sess-on-c", grantId: null });
  await soon(() => expect(relayC.dataSessions).toContain("sess-on-c"));
  expect([...relayA.dataSessions, ...relayB.dataSessions]).toEqual([]);
});

describe("a device paired over Direct while its host is signed out", () => {
  async function pairOverDirect(mode: "auto" | "direct") {
    const relay = await startRelay();
    const host = newManager({
      relayUrl: () => relay.url,
      dispatchLocal: async (request) => Response.json({ path: new URL(request.url).pathname }),
    });
    const port = await freePort();
    const offer = await host.createShareOffer({ mode, address: "127.0.0.1", port });
    expect(offer.hasRelayFallback).toBe(false);
    const device = newManager();
    const paired = await device.pairServer({ code: offer.pairingUrl, activate: true });
    expect(paired.servers[0]?.relay).toBeNull();
    const signIn = async () => {
      host.store.saveRelayAuth(signedIn(relay.url));
      await host.updateShareSettings({});
      await soon(() => expect(host.host.relayConnected).toBe(true));
    };
    const server = async () => (await device.getState()).servers[0]!;
    return { relay, host, device, id: paired.pairedServerId, signIn, server };
  }

  test("learns the Relay as it reconnects after the host signs in", async () => {
    const { relay, device, id, signIn, server } = await pairOverDirect("auto");
    await device.disconnectServer(id);
    await signIn();
    await device.connectServer(id);
    expect(await server()).toMatchObject({
      activeTransport: "direct",
      relay: { url: relay.url },
    });
  });

  test("is told of the Relay while connected, and roams there when Direct stops", async () => {
    cutWaits(REDIALS);
    const { relay, host, device, signIn, server } = await pairOverDirect("auto");
    await signIn();
    await soon(async () =>
      expect(await server()).toMatchObject({
        activeTransport: "direct",
        relay: { url: relay.url },
      }),
    );

    await host.host.stopDirect();
    await soon(async () => expect((await server()).activeTransport).toBe("relay"));
    const response = await get(device, "/after-push");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ path: "/after-push" });
  });

  test("works over the Relay with a grant older than Relay tokens, and goes back to Direct at a new address", async () => {
    const { host, device, id, signIn, server } = await pairOverDirect("direct");
    const legacy = host.store.readGrants().map(({ relayTokenSha256: _, ...grant }) => grant);
    host.store.saveGrants(legacy);
    await signIn();
    await device.disconnectServer(id);
    await device.connectServer(id);
    expect(host.store.readGrants()[0]?.relayTokenSha256).toMatch(/^[0-9a-f]{64}$/);

    await host.host.stopDirect();
    await device.disconnectServer(id);
    await device.connectServer(id);
    expect((await server()).activeTransport).toBe("relay");
    const response = await get(device, "/ping");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ path: "/ping" });

    const port = await host.host.startDirect(await freePort());
    await device.updateServer(id, { host: "127.0.0.1", port });
    await soon(async () => expect((await server()).activeTransport).toBe("direct"));
  });
});
