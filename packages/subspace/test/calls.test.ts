// A call outlives its tunnel and its UDP bridge, so the host is asked before anything that would end it.
import { expect, test } from "vitest";
import { encodePairingUrl, type SubspaceManager, SubspaceStore } from "../src/index.ts";
import {
  answerSdp,
  cutWaits,
  directHost,
  hold,
  newHost,
  newManager,
  REDIALS,
  signedIn,
  soon,
  startRelay,
  tempDir,
} from "./harness.ts";

const callActive = { code: "call-active" };
/** Milliseconds, less than the 5 s after which a timer has the host asked anyway. */
const beforeTimer = 4_000;

const get = (manager: SubspaceManager, path: string) =>
  manager.proxyToActive(new Request(`http://127.0.0.1${path}`), path);

/** A manager with a call open on its active server. */
async function onCall(
  options: { readonly callBridgeIdleMs?: number; readonly relay?: { readonly url: string } } = {},
) {
  const { callBridgeIdleMs = 30_000, relay } = options;
  const call = {
    /** What the host answers when asked whether the call is still there. */
    status: 200,
    asked: [] as unknown[],
    beforeAnswer: async () => {},
  };
  const dispatch = async (request: Request) => {
    if (new URL(request.url).pathname !== "/api/offer") return Response.json({ host: "first" });
    if (request.method === "POST") return Response.json({ pc_id: "pc-1", sdp: answerSdp(45_678) });
    call.asked.push(await request.json());
    await call.beforeAnswer();
    return Response.json({}, { status: call.status });
  };
  const store = new SubspaceStore(tempDir());
  if (relay !== undefined) store.saveRelayAuth(signedIn(relay.url));
  const deps = { store, dispatch, relayUrl: () => relay?.url ?? "" };
  const { host, port, offer } = await directHost(deps);

  const manager = newManager({ callBridgeIdleMs });
  const code = encodePairingUrl(await offer(relay === undefined ? {} : { mode: "auto" }));
  const { activeHostId, pairedServerId: id } = await manager.pairServer({ code, activate: true });
  expect(activeHostId).toBe(id);
  const server = async () => (await manager.getState()).servers.find((each) => each.id === id)!;
  const opened = await manager.proxyToActive(
    new Request("http://127.0.0.1/api/offer", { method: "POST", body: "{}" }),
    "/api/offer",
  );
  expect(opened.status).toBe(200);
  expect(manager.activeCallCount).toBe(1);
  return { call, deps, host, port, offer, manager, id, server };
}

async function pairAnother(manager: SubspaceManager, activate = false) {
  const { offer } = await directHost();
  return await manager.pairServer({ code: encodePairingUrl(await offer()), activate });
}

test("a call keeps its server: no switching, no removing, and one paired meanwhile isn't activated", async () => {
  const { manager, id } = await onCall();
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);
  await expect(manager.removeServer(id)).rejects.toMatchObject(callActive);
  const another = await pairAnother(manager, true);
  expect(another.pairedServerId).not.toBe(id);
  expect(another.activeHostId).toBe(id);
});

test("a server disconnected by hand isn't dialed for a request until it is connected again", async () => {
  const { manager, id } = await onCall();
  const { pairedServerId: other } = await pairAnother(manager);
  await manager.disconnectServer(id);
  await expect(get(manager, "/api/local/status")).rejects.toMatchObject({
    code: "subspace-unreachable",
    message: "Disconnected from remote server",
  });
  await manager.connectServer(id);
  expect((await get(manager, "/api/local/status")).status).toBe(200);
  // Connecting saves when it was, in the file that holds the other server too.
  expect(manager.store.readServers().servers).toMatchObject([{ id }, { id: other }]);
});

test("a server on a call can be renamed, not paired again or moved, and its tunnel stays up", async () => {
  const { manager, id, port, offer, server } = await onCall();
  const { deviceToken } = manager.store.readServers().servers[0]!;
  const code = encodePairingUrl(await offer({ rotate: true }));
  await expect(manager.pairServer({ code, activate: false })).rejects.toMatchObject(callActive);
  await expect(manager.updateServer(id, { port: 65_000 })).rejects.toMatchObject(callActive);
  await expect(manager.updateServer(id, { host: "127.0.0.2" })).rejects.toMatchObject(callActive);

  await manager.updateServer(id, { name: "Renamed During Call" });
  expect(await server()).toMatchObject({
    name: "Renamed During Call",
    endpoint: { port },
    connectionState: "connected",
  });
  expect(manager.activeCallCount).toBe(1);
  expect(manager.store.readServers().servers[0]!.deviceToken).toBe(deviceToken);
});

test("a Direct call counts after its unused UDP bridge has expired, until the host says it's gone", async () => {
  const { call, manager, id } = await onCall({ callBridgeIdleMs: 25 });
  await soon(() => expect(call.asked.length).toBeGreaterThan(0), beforeTimer);
  expect(call.asked[0]).toEqual({ pc_id: "pc-1", candidates: [] });
  expect(manager.activeCallCount).toBe(1);
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);
  await expect(manager.removeServer(id)).rejects.toMatchObject(callActive);
  await expect(manager.updateServer(id, { port: 65_001 })).rejects.toMatchObject(callActive);

  call.status = 404;
  expect((await manager.setActiveHostId(null)).activeHostId).toBeNull();
  expect(manager.activeCallCount).toBe(0);
});

test("a Direct call counts while its tunnel is down and once it's back, until the host says it's gone", async () => {
  cutWaits(REDIALS);
  const { call, deps, host, port, manager, id, server } = await onCall();
  await host.stop();
  await soon(async () => expect((await server()).connectionState).not.toBe("connected"));
  expect(manager.activeCallCount).toBe(1);
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);
  await expect(manager.updateServer(id, { port: 65_001 })).rejects.toMatchObject(callActive);
  expect(call.asked).toEqual([]);

  await newHost(deps).startDirect(port);
  await soon(async () => {
    expect((await server()).connectionState).toBe("connected");
    expect(call.asked.length).toBeGreaterThan(0);
  }, beforeTimer);
  expect(manager.activeCallCount).toBe(1);
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);

  call.status = 404;
  expect((await manager.setActiveHostId(null)).activeHostId).toBeNull();
  expect(manager.activeCallCount).toBe(0);
});

test("a Direct call goes on as its tunnel moves to the Relay, until the host says it's gone", async () => {
  cutWaits(REDIALS);
  const { call, host, manager, server } = await onCall({ relay: await startRelay() });
  expect((await server()).activeTransport).toBe("direct");
  await host.stopDirect();
  await soon(async () => expect((await server()).activeTransport).toBe("relay"));
  expect(manager.activeCallCount).toBe(1);
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);
  expect(call.asked.length).toBeGreaterThan(0);

  call.status = 410;
  await manager.setActiveHostId(null);
  expect(manager.activeCallCount).toBe(0);
});

test("a call on a host that has gone holds its server only until that is disconnected by hand", async () => {
  const { host, manager, id, server } = await onCall();
  await host.stop();
  await soon(async () => expect((await server()).connectionState).toBe("error"));
  await expect(manager.setActiveHostId(null)).rejects.toMatchObject(callActive);

  expect((await manager.disconnectServer(id)).servers[0]?.connectionState).toBe("disconnected");
  expect(manager.activeCallCount).toBe(0);
  expect((await manager.setActiveHostId(null)).activeHostId).toBeNull();
  await manager.updateServer(id, { port: 65_002 });
  expect((await server()).endpoint?.port).toBe(65_002);
});

test("updateServer keeps what changes while the host is asked about the call", async () => {
  const { call, manager, id } = await onCall();
  const { pairedServerId: other } = await pairAnother(manager);
  const answer = hold();
  call.status = 404;
  call.beforeAnswer = answer.wait;

  const updating = manager.updateServer(id, { name: "Renamed Direct", port: 65_123 });
  await answer.reached;
  await manager.updateServer(other, { name: "Host 2 Updated" });
  answer.release();
  expect((await updating).servers).toMatchObject([
    { id, name: "Renamed Direct", endpoint: { port: 65_123 } },
    { id: other, name: "Host 2 Updated" },
  ]);
});

test("setActiveHostId keeps the active server when the other is removed while the host is asked", async () => {
  const { call, manager, id, server } = await onCall();
  const { pairedServerId: other } = await pairAnother(manager);
  const answer = hold();
  call.status = 404;
  call.beforeAnswer = answer.wait;

  const switching = manager.setActiveHostId(other);
  await answer.reached;
  await manager.removeServer(other);
  answer.release();
  await expect(switching).rejects.toMatchObject({ code: "unknown-subspace-server" });
  expect(manager.activeHostId).toBe(id);
  expect((await server()).connectionState).toBe("connected");
  const response = await get(manager, "/api/ping");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ host: "first" });
});
