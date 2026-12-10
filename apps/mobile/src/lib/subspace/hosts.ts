// The computers this phone is paired with, and the tunnel to the active one.
import type { SubspacePairingOffer } from "@eidolon/subspace/protocol";
import {
  pairDevice,
  TunnelClient,
  type TunnelClientState,
  type TunnelServer,
  type TunnelSocket,
} from "@eidolon/subspace/tunnel";
import * as Device from "expo-device";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";
import { createStore, memoryStorage } from "~/lib/store";

/** A paired computer, without its device token: that stays in the keychain. */
export interface Host {
  readonly id: string;
  readonly name: string;
  readonly server: Omit<TunnelServer, "deviceToken">;
  readonly addedAt: number;
  readonly lastVersion: string | null;
}

export const hostsStore = createStore<{ hosts: Host[]; activeId: string | null }>("hosts", {
  hosts: [],
  activeId: null,
});

export interface Link extends TunnelClientState {
  readonly hostId: string | null;
}

const IDLE: Link = {
  hostId: null,
  status: "stopped",
  transport: null,
  revoked: false,
  error: null,
  errorCode: null,
  latencyMs: null,
  serverVersion: null,
};

/** The active host's tunnel as the UI reads it. */
export const linkStore = createStore<Link>("link", IDLE, memoryStorage);

const TOKEN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const tokenKey = (hostId: string) => `eidolon.host-token.${hostId}`;
/** How soon a token whose read failed is asked for again. */
const TOKEN_RETRY_MS = 5_000;

const createSocket = (url: string): TunnelSocket => new WebSocket(url);
// React Native's socket errors are plain events: console.log prints them whole, String() as
// [object Object].
const log = (message: string, error?: unknown) => {
  if (__DEV__) console.log(message, ...(error === undefined ? [] : [error]));
};

let client: TunnelClient | null = null;
let clientHostId: string | null = null;

function newId(): string {
  return globalThis.crypto.randomUUID();
}

function deviceName(): string {
  return Device.deviceName ?? Device.modelName ?? "Phone";
}

function patchHost(id: string, patch: Partial<Host>): void {
  hostsStore.set((state) => ({
    ...state,
    hosts: state.hosts.map((host) => (host.id === id ? { ...host, ...patch } : host)),
  }));
}

function makeClient(host: Host, deviceToken: string): TunnelClient {
  return new TunnelClient(
    { ...host.server, deviceToken },
    {
      createSocket,
      log,
      onState: (state) => {
        if (clientHostId !== host.id) return;
        linkStore.set({ ...state, hostId: host.id });
        // Each keepalive's latency comes as a state too.
        const known = hostsStore.get().hosts.find((item) => item.id === host.id);
        if (state.status === "connected" && known?.lastVersion !== state.serverVersion) {
          patchHost(host.id, { lastVersion: state.serverVersion });
        }
      },
      onRelay: (relay) => {
        const current = hostsStore.get().hosts.find((item) => item.id === host.id);
        if (!current) return;
        patchHost(host.id, { server: { ...current.server, relay } });
        client?.updateServer({ ...current.server, relay, deviceToken });
      },
    },
  );
}

function drop(): void {
  client?.stop();
  client = null;
  clientHostId = null;
  linkStore.set(IDLE);
}

/** Opens the tunnel to the active host, replacing the one to any other. */
export async function connectActive(): Promise<void> {
  const { hosts, activeId } = hostsStore.get();
  const host = hosts.find((item) => item.id === activeId);
  if (!host) {
    drop();
    return;
  }
  if (clientHostId === host.id && client !== null) {
    client.start();
    return;
  }
  drop();
  let deviceToken: string | null;
  try {
    deviceToken = await SecureStore.getItemAsync(tokenKey(host.id), TOKEN_OPTIONS);
  } catch {
    // A Keystore or keychain read can fail: the link waits and asks again, as for a computer away.
    if (hostsStore.get().activeId !== host.id || client !== null) return;
    linkStore.set({ ...IDLE, hostId: host.id, status: "waiting" });
    setTimeout(() => void connectActive(), TOKEN_RETRY_MS);
    return;
  }
  // Pairing again, or that retry, may have opened the tunnel while this one read the token.
  if (hostsStore.get().activeId !== host.id || client !== null) return;
  if (deviceToken === null) {
    // The keychain lost it (a restore to another phone leaves it behind): only pairing again helps.
    linkStore.set({ ...IDLE, hostId: host.id, revoked: true });
    return;
  }
  clientHostId = host.id;
  client = makeClient(host, deviceToken);
  linkStore.set({ ...client.state, hostId: host.id });
  client.start();
}

/** Redeems a pairing offer, keeps the grant, and makes the computer the active host. */
export async function pairHost(offer: SubspacePairingOffer): Promise<Host> {
  const paired = await pairDevice(offer, { createSocket, log, clientName: deviceName() });
  const { deviceToken, ...server } = paired.server;
  const known = hostsStore
    .get()
    .hosts.find((host) => host.server.hostPublicKeyB64 === server.hostPublicKeyB64);
  const host: Host = {
    id: known?.id ?? newId(),
    name: paired.hostName,
    server,
    addedAt: known?.addedAt ?? Date.now(),
    lastVersion: paired.serverVersion,
  };
  try {
    await SecureStore.setItemAsync(tokenKey(host.id), deviceToken, TOKEN_OPTIONS);
  } catch (error) {
    paired.tunnel.close();
    throw error;
  }
  hostsStore.set((state) => ({
    hosts: [...state.hosts.filter((item) => item.id !== host.id), host],
    activeId: host.id,
  }));
  drop();
  clientHostId = host.id;
  client = makeClient(host, deviceToken);
  client.adopt(paired.tunnel, paired.serverVersion);
  linkStore.set({ ...client.state, hostId: host.id });
  return host;
}

export async function switchHost(id: string): Promise<void> {
  if (!hostsStore.get().hosts.some((host) => host.id === id)) return;
  hostsStore.set((state) => ({ ...state, activeId: id }));
  await connectActive();
}

/** Forgets a computer on this phone. Its grant stays on the computer until the owner revokes it there. */
export async function forgetHost(id: string): Promise<void> {
  if (clientHostId === id) drop();
  hostsStore.set((state) => {
    const hosts = state.hosts.filter((host) => host.id !== id);
    return { hosts, activeId: state.activeId === id ? (hosts[0]?.id ?? null) : state.activeId };
  });
  await SecureStore.deleteItemAsync(tokenKey(id), TOKEN_OPTIONS).catch(() => {});
  await connectActive();
}

/** The active host's tunnel; throws when no computer is paired. */
export function tunnel(): TunnelClient {
  if (client === null) throw new Error("No computer is paired");
  return client;
}

export function activeHostId(): string | null {
  return clientHostId;
}

/** Checks the tunnel whenever the app comes forward or the network changes. */
export function watchReachability(): () => void {
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") void client?.check();
  });
  const network = Network.addNetworkStateListener(() => {
    void client?.check();
  });
  return () => {
    app.remove();
    network.remove();
  };
}
