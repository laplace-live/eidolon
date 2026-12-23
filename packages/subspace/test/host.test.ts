import { describe, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { hostTransportNeeds } from "../src/host.ts";
import {
  DIRECT_WS_PATH,
  deriveRelayDeviceToken,
  deriveRelayInviteToken,
  performPairingHandshake,
  RELAY_CLOSE_CODE,
  SubspaceClient,
  type SubspaceGrantRecord,
  type SubspaceHost,
  SubspaceStore,
  sha256Hex,
  startClientHandshake,
  utf8Encode,
} from "../src/index.ts";
import { createWsFramePump } from "../src/ws.ts";
import {
  cutWaits,
  directHost,
  freePort,
  hold,
  newHost,
  pairedServer,
  relayHost,
  serveSockets,
  signedIn,
  soon,
  startRelay,
  stopLater,
  tempDir,
} from "./harness.ts";

const grant = (id: string): SubspaceGrantRecord => ({
  id,
  clientName: `Device-${id}`,
  tokenSha256: "a".repeat(64),
  relayTokenSha256: "b".repeat(64),
  mode: "relay",
  createdAt: 1_760_000_000_000,
  lastSeenAt: null,
});

/** Fails for `code` well before the 10 s an offer waits for the Relay are over. */
async function refusesOffers(host: SubspaceHost, code: string): Promise<void> {
  const started = performance.now();
  await expect(host.createPairingOffer({ mode: "relay" })).rejects.toMatchObject({ code });
  expect(performance.now() - started).toBeLessThan(5_000);
}

/** The hash the Relay gets of a pairing ticket. */
const ticketHash = async (offer: { readonly ticket: string }) =>
  await sha256Hex(utf8Encode(await deriveRelayInviteToken(offer.ticket)));

test("hostTransportNeeds separates Relay-only from Direct/hybrid grants", () => {
  expect(hostTransportNeeds("off", [{ mode: "relay", relayTokenSha256: "a".repeat(64) }])).toEqual({
    needsDirect: false,
    needsRelay: true,
  });
  expect(
    hostTransportNeeds("off", [
      { mode: "relay", relayTokenSha256: "a".repeat(64), supportsDirect: true },
    ]),
  ).toEqual({ needsDirect: true, needsRelay: true });
  expect(hostTransportNeeds("relay", [{ mode: "direct" }])).toEqual({
    needsDirect: true,
    needsRelay: true,
  });
});

test("serializes concurrent startDirect calls without leaking listeners", async () => {
  const host = newHost();
  const [first, second] = await Promise.all([host.startDirect(0), host.startDirect(0)]);
  expect(first).toBe(second);
  expect(host.listening).toBe(true);
  await host.stopDirect();
  expect(host.listening).toBe(false);
});

test("the pre-attach frame pump gives up once its buffered bytes exceed maxBytes", async () => {
  const port = await serveSockets("/", (ws) => {
    ws.send(Buffer.alloc(300));
    ws.send(Buffer.alloc(300));
  });
  const overflowed = Promise.withResolvers<void>();
  createWsFramePump(new WebSocket(`ws://127.0.0.1:${port}`), {
    maxFrames: 16,
    maxBytes: 512,
    onOverflow: () => overflowed.resolve(),
  });
  await overflowed.promise;
});

describe("a pairing offer through the Relay", () => {
  test("leaves no orphan invite when the Relay can't be reached", async () => {
    cutWaits({ 10000: 50 });
    const { host } = relayHost({ url: "http://127.0.0.1:1" });
    await expect(host.createPairingOffer({ mode: "relay" })).rejects.toThrow();
    expect(host.activeOffer("relay")).toBeNull();
  });

  test("sends invite_create once on a fresh connection", async () => {
    const relay = await startRelay();
    const { host } = relayHost(relay);
    await host.createPairingOffer({ mode: "relay" });
    // Whatever the host sent before this revoke has come by the time the revoke has.
    host.clearInvites();
    await soon(() => expect(relay.sent("invite_revoke")).toHaveLength(1));
    expect(relay.sent("invite_create")).toHaveLength(1);
  });

  test("waits for the Relay to accept the host, not only for its socket to open", async () => {
    const ack = hold();
    const relay = await startRelay({
      onMessage: ({ type }) => {
        if (type === "host_challenge_ack") return ack.wait();
      },
    });
    const { host } = relayHost(relay);
    host.startRelay();
    await ack.reached;
    const waiting = vi.spyOn(globalThis, "setTimeout");
    const offering = host.createPairingOffer({ mode: "relay" });
    await soon(() => expect(waiting).toHaveBeenCalledWith(expect.any(Function), 10_000));
    waiting.mockRestore();
    expect(relay.sent("invite_create")).toEqual([]);
    ack.release();
    await offering;
    expect(relay.sent("invite_create")).toHaveLength(1);
  });

  test("is handed out although the Relay never confirms its invite", async () => {
    cutWaits({ 3000: 20 });
    const relay = await startRelay({ onMessage: ({ type }) => type !== "invite_create" });
    const { host } = relayHost(relay);
    const offer = await host.createPairingOffer({ mode: "relay" });
    expect(offer.relay?.url).toBe(relay.url);
    expect(host.activeOffer("relay")).toBe(offer);
  });

  test("fails as relay-unreachable, naming the Relay, when nothing answers there", async () => {
    cutWaits({ 1000: 20 });
    const { url: authUrl } = await startRelay();
    const relayUrl = "http://127.0.0.1:1";
    const { store, host } = relayHost({ url: relayUrl });
    store.saveRelayAuth({ ...signedIn(relayUrl), authUrl });
    await refusesOffers(host, "relay-unreachable");
    expect(host.relayError).toContain(relayUrl);
  });

  test("fails as relay-auth-rejected, not as signed out, when the Relay refuses a fresh JWT", async () => {
    const relay = await startRelay({
      onControl: ({ ws }) => {
        ws.close(RELAY_CLOSE_CODE.UNAUTHORIZED, "Unauthorized");
        return false;
      },
    });
    const { host } = relayHost(relay);
    await refusesOffers(host, "relay-auth-rejected");
    expect(host.relayError).toContain("Relay rejected authentication");
    expect(host.relayError).toContain("Unauthorized");
  });

  test("fails as relay-auth-expired when the auth server answers 401, even before the offer waits", async () => {
    const relay = await startRelay();
    relay.tokenStatus = 401;
    const { store, host } = relayHost(relay);
    const load = store.loadOrCreateIdentity.bind(store);
    vi.spyOn(store, "loadOrCreateIdentity").mockImplementation(async () => {
      await soon(() => expect(host.relayError).not.toBeNull());
      return await load();
    });
    await refusesOffers(host, "relay-auth-expired");
  });

  test("mints a new JWT once when the Relay refuses the cached one", async () => {
    const relay = await startRelay({
      onControl: ({ ws, authorization }, nth) => {
        if (nth === 1 || authorization !== relay.lines[0]!.authorization) return;
        ws.close(RELAY_CLOSE_CODE.UNAUTHORIZED, "Stale JWT");
        return false;
      },
    });
    const { host } = relayHost(relay);
    await host.createPairingOffer({ mode: "relay" });
    relay.lines[0]!.ws.close(1012, "Restart");
    await soon(() => expect(host.relayConnected).toBe(false));

    const offer = await host.createPairingOffer({ mode: "relay", rotate: true });
    expect(offer.mode).toBe("relay");
    expect(relay.tokenCalls).toBe(2);
    expect(relay.lines).toHaveLength(3);
  });

  test("waits through a redial after 4503 AUTH_UNAVAILABLE", async () => {
    cutWaits({ 1000: 20 });
    const relay = await startRelay({
      token: "h.p.s",
      onControl: ({ ws }, nth) => {
        if (nth > 1) return;
        // Once the offer waits, which it does for 10 s at most.
        void soon(() => expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 10_000)).then(
          () =>
            ws.close(
              RELAY_CLOSE_CODE.AUTH_UNAVAILABLE,
              "Authentication service temporarily unavailable",
            ),
        );
        return false;
      },
    });
    const url = relay.url.replace("http", "ws");
    const { host } = relayHost({ url });
    const offer = await host.createPairingOffer({ mode: "relay" });
    expect(relay.lines.length).toBeGreaterThanOrEqual(2);
    expect(host.relayConnected).toBe(true);
    expect(offer.relay?.url).toBe(url);
  });

  test("goes to the Relay after the invites a reconnect restores", async () => {
    const relay = await startRelay();
    const { host } = relayHost(relay);
    const first = await host.createPairingOffer({ mode: "relay" });
    const hashes = (nth: number) =>
      relay.sent("invite_create", [relay.lines[nth]!]).map((invite) => invite.ticketHash);
    expect(hashes(0)).toEqual([await ticketHash(first)]);

    // Asked for while the control connection is down.
    relay.lines[0]!.ws.close(1012, "restart");
    await soon(() => expect(host.relayConnected).toBe(false));
    const second = await host.createPairingOffer({ mode: "relay" });
    expect(second.ticket).not.toBe(first.ticket);
    expect(hashes(1)).toEqual([await ticketHash(first), await ticketHash(second)]);
  });

  test("tells a reconnected Relay once of an invite revoked meanwhile, confirmed or not", async () => {
    const relay = await startRelay({ onMessage: ({ type }) => type !== "invite_revoke" });
    const { host } = relayHost(relay);
    await host.createPairingOffer({ mode: "relay" });
    relay.lines[0]!.ws.close(1012, "restart");
    await soon(() => expect(host.relayConnected).toBe(false));
    host.clearInvites();
    await host.createPairingOffer({ mode: "relay" });
    expect(relay.sent("invite_revoke")).toHaveLength(1);
  });

  test("cancels cleanly when share state changes while it waits for the Relay", async () => {
    const ack = hold();
    const invite = hold();
    const relay = await startRelay({
      onMessage: ({ type }) => {
        if (type === "host_challenge_ack") return ack.wait();
        if (type === "invite_create") return invite.wait();
      },
    });
    const { store, host } = relayHost(relay);

    const connecting = host.createPairingOffer({ mode: "relay" });
    await ack.reached;
    host.clearInvites();
    ack.release();
    await expect(connecting).rejects.toMatchObject({ code: "pairing-failed" });
    expect(relay.sent("invite_create")).toEqual([]);
    expect(host.activeOffer()).toBeNull();
    expect((await store.loadOrCreateIdentity()).shareMode).toBe("off");

    const confirming = host.createPairingOffer({ mode: "relay" });
    await invite.reached;
    host.clearInvites();
    invite.release();
    await expect(confirming).rejects.toMatchObject({ code: "pairing-failed" });
    expect(host.activeOffer()).toBeNull();
  });

  test("startRelay clears a stale sign-in error before the new connection is up", async () => {
    const relay = await startRelay();
    relay.tokenStatus = 401;
    const { store, host } = relayHost(relay);
    const direct = { mode: "auto", address: "127.0.0.1" } as const;
    const expired = await host.createPairingOffer({ ...direct, port: await freePort() });
    expect(expired.relay).toBeUndefined();
    expect(host.relayError).toContain("expired");

    relay.tokenStatus = 200;
    store.saveRelayAuth(signedIn(relay.url, "sess-fresh"));
    host.startRelay();
    expect(host.relayError).toBeNull();
    expect(host.relayConnected).toBe(false);
    const offer = await host.createPairingOffer(direct);
    expect(offer.relay?.url).toBe(relay.url);
    expect(offer.ticket).not.toBe(expired.ticket);
    expect(host.relayConnected).toBe(true);
  });
});

describe("the grants a Relay is told of", () => {
  test("include one paired mid-restore, and a socket that closes mid-restore never reads as connected", async () => {
    cutWaits({ 1000: 20, 1800: 20 });
    const store = new SubspaceStore(tempDir());
    store.addGrant(grant("g_initial"));
    const relay = await startRelay({
      onMessage: ({ type }, line) => {
        if (type !== "host_challenge_ack") return;
        if (line === relay.lines[0]) {
          const read = store.readGrants.bind(store);
          vi.spyOn(store, "readGrants").mockImplementationOnce(() => {
            queueMicrotask(() => store.addGrant(grant("g_concurrent")));
            return read();
          });
        }
        if (line === relay.lines[1]) {
          // One write for the ack and the close, or the restore can finish between the two.
          line.socket.cork();
          line.send({
            type: "host_hello_ack",
            relayHostId: line.hello!.relayHostId,
            userId: "alice",
          });
          line.ws.close(1012, "closing mid-restore");
          line.socket.uncork();
          return false;
        }
      },
    });
    store.saveRelayAuth(signedIn(relay.url));
    const connected: boolean[] = [];
    const host = newHost({
      store,
      relayUrl: () => relay.url,
      onEvent: (event) => {
        if (event.type === "relay-state") connected.push(event.connected);
      },
    });

    host.startRelay();
    await soon(() => expect(host.relayConnected).toBe(true));
    await soon(() =>
      expect(
        relay.sent("device_install", [relay.lines[0]!]).map((install) => install.grantId),
      ).toEqual(["g_initial", "g_concurrent"]),
    );

    connected.length = 0;
    relay.lines[0]!.ws.close(1012, "cycle");
    await soon(() => {
      expect(relay.lines.length).toBeGreaterThanOrEqual(3);
      expect(host.relayConnected).toBe(true);
    });
    expect(connected.filter(Boolean)).toHaveLength(1);
  });

  test("overflow host_hello past 48 KiB into device_install, then host_sync_ready", async () => {
    let helloBytes = 0;
    const relay = await startRelay({
      token: "jwt-cap",
      onMessage: ({ type }, _line, text) => {
        if (type === "host_hello") helloBytes = Buffer.byteLength(text, "utf8");
      },
    });
    const { store, host } = relayHost(relay);
    const ids = Array.from({ length: 350 }, (_, i) => `grant-${String(i).padStart(3, "0")}`);
    store.saveGrants(
      ids.map((id) => ({ ...grant(id), clientName: "x".repeat(100), mode: "direct" })),
    );

    host.startRelay();
    await soon(() => expect(relay.sent("host_sync_ready")).toHaveLength(1));
    await soon(() => expect(host.relayConnected).toBe(true));
    expect(helloBytes).toBeGreaterThan(0);
    expect(helloBytes).toBeLessThanOrEqual(48 * 1024);
    const [hello] = relay.sent("host_hello");
    expect(hello?.hasMoreDevices).toBe(true);
    expect(hello?.devices?.length).toBeLessThan(350);
    const told = [...(hello?.devices ?? []), ...relay.sent("device_install")];
    expect(new Set(told.map((device) => device.grantId))).toEqual(new Set(ids));
  });

  test("include a legacy Direct grant once its device reconnects, which starts the Relay with sharing off", async () => {
    const relay = await startRelay();
    const store = new SubspaceStore(tempDir());
    const { host, offer } = await directHost({ store });
    const link = await offer();
    const paired = await performPairingHandshake(link);
    paired.tunnel.close();
    store.saveGrants(store.readGrants().map(({ relayTokenSha256: _, ...rest }) => rest));
    store.saveIdentity({ ...(await store.loadOrCreateIdentity()), shareMode: "off" });
    store.saveRelayAuth(signedIn(relay.url));
    await host.stop();

    const rebooted = newHost({ store, relayUrl: () => relay.url });
    await rebooted.ensureStartedFromDisk();
    expect(rebooted.relayConnected).toBe(false);

    const client = stopLater(
      new SubspaceClient(
        pairedServer(link, paired, { endpoint: { host: "127.0.0.1", port: rebooted.directPort! } }),
      ),
    );
    expect((await client.connect()).transport).toBe("direct");
    await soon(() => expect(rebooted.relayConnected).toBe(true));
    expect(store.readGrants()[0]?.relayTokenSha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

test("Relay credentials are domain-separated from E2EE secrets and cannot be replayed in e2ee_auth", async () => {
  const relay = await startRelay();
  const { host } = relayHost(relay);

  const offer = await host.createPairingOffer({ mode: "relay" });
  const relayTicket = await deriveRelayInviteToken(offer.ticket);
  expect(relayTicket).not.toBe(offer.ticket);
  expect(relay.sent("invite_create")[0]?.ticketHash).toBe(await sha256Hex(utf8Encode(relayTicket)));

  // Relay sees only derived relayTicket, never raw offer.ticket.
  const paired = await performPairingHandshake(offer, { clientName: "Relay Phone" });
  expect(relay.credentials[0]).toEqual({ kind: "invite", relayTicket });
  paired.tunnel.close();

  // Relay sees only derived relayToken and its hash, never raw deviceToken.
  await soon(() => expect(relay.sent("device_install")).toHaveLength(1));
  const relayToken = await deriveRelayDeviceToken(paired.deviceToken);
  expect(relayToken).not.toBe(paired.deviceToken);
  expect(relay.sent("device_install")[0]?.tokenHash).toBe(await sha256Hex(utf8Encode(relayToken)));

  const { grantId } = paired;
  const client = stopLater(new SubspaceClient(pairedServer(offer, paired, { mode: "relay" })));
  await client.connect();
  expect(relay.credentials[1]).toEqual({ kind: "device", grantId, relayToken });
  client.stop();

  // A rogue Relay cannot replay `relayToken` inside an encrypted `e2ee_auth` handshake.
  const directPort = await host.startDirect(await freePort());
  const replayWs = new WebSocket(`ws://127.0.0.1:${directPort}${DIRECT_WS_PATH}`);
  await new Promise<void>((resolve) => replayWs.once("open", () => resolve()));
  const hs = await startClientHandshake(offer.hostPublicKeyB64);
  replayWs.send(hs.helloRaw);
  const readyRaw = await new Promise<string>((resolve) =>
    replayWs.once("message", (d) => resolve(String(d))),
  );
  const session = await hs.finish(readyRaw);
  await session.sendJson(
    {
      type: "e2ee_auth",
      kind: "token",
      grantId,
      deviceToken: relayToken,
      authBinding: session.authBinding,
    },
    (sealed) => replayWs.send(sealed),
  );
  const authResRaw = await new Promise<Uint8Array>((resolve) =>
    replayWs.once("message", (d) => resolve(new Uint8Array(d as Buffer))),
  );
  const authRes = await session.openJson<{ ok: boolean; code?: string }>(authResRaw);
  expect(authRes).toMatchObject({ ok: false, code: "invalid-token" });
  replayWs.close();
});
