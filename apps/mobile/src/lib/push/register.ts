// Tells each paired computer where and how to notify this phone: the push service's token for this
// app, and a key only the two of them hold, which the computer seals every notice with. A computer
// learns it the next time it is the one in use and reachable.
import { bytesToBase64, randomBytes } from "@eidolon/subspace/protocol";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import { ApiError, call } from "@/lib/api";
import { i18n } from "~/lib/i18n";
import { prefsStore, setPrefs } from "~/lib/prefs";
import { readKeys, writeKeys } from "~/lib/push/keys";
import { ensureChannel } from "~/lib/push/task";
import { createStore, memoryStorage } from "~/lib/store";
import { activeHostId, hostsStore, linkStore } from "~/lib/subspace/hosts";
import { withSystemScreen } from "~/lib/system-screen";

/**
 * Why notifications asked for aren't coming: the system's permission is off, the push service
 * gave no token, the computer's Eidolon predates them, or it has no Relay account to send through.
 */
export type PushProblem = "permission" | "token" | "host" | "relay";

export const pushStore = createStore<{ problem: PushProblem | null }>(
  "push",
  { problem: null },
  memoryStorage,
);

/** The computers that hold a registration of this phone's, so turning notifications off can take it back. */
const registeredStore = createStore<{ hosts: Record<string, true> }>("push-registered", {
  hosts: {},
});

/** What each computer was last told, this run of the app. */
const told = new Map<string, string>();
/** The push service's token as last read. */
let lastToken: string | null = null;
/** A token that never comes is a build without push, or a phone with no route to its push service. */
const TOKEN_WAIT_MS = 10_000;

const problem = (next: PushProblem | null) => pushStore.set({ problem: next });

async function deviceToken(): Promise<string | null> {
  try {
    const token = await Promise.race([
      Notifications.getDevicePushTokenAsync(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), TOKEN_WAIT_MS)),
    ]);
    lastToken = typeof token?.data === "string" && token.data !== "" ? token.data : null;
    return lastToken;
  } catch {
    return null;
  }
}

/** APNs has two services, and a token from one is unknown to the other. */
async function apnsEnvironment(): Promise<"sandbox" | "production"> {
  const environment = await Application.getIosPushNotificationServiceEnvironmentAsync().catch(
    () => null,
  );
  // It is read from the build's provisioning profile, which TestFlight and the App Store strip: a
  // phone with none runs a store build, and the simulator has none either.
  if (environment === null) return Device.isDevice ? "production" : "sandbox";
  return environment === "production" ? "production" : "sandbox";
}

function setRegistered(host: string, registered: boolean): void {
  registeredStore.set((state) => {
    if ((state.hosts[host] === true) === registered) return state;
    const { [host]: _, ...rest } = state.hosts;
    return { hosts: registered ? { ...rest, [host]: true } : rest };
  });
}

/** Drops what this phone keeps of a computer's registration: that it holds one, and its key. */
async function forgetLocally(host: string): Promise<void> {
  setRegistered(host, false);
  told.delete(host);
  const { [host]: _, ...keys } = await readKeys();
  await writeKeys(keys);
}

async function unregister(host: string): Promise<void> {
  if (registeredStore.get().hosts[host]) await call("DELETE /api/local/push");
  await forgetLocally(host);
}

async function run(): Promise<void> {
  const host = activeHostId();
  const connected = host !== null && linkStore.get().status === "connected";
  const prefs = prefsStore.get();
  if (!prefs.notifications) {
    problem(null);
    // A computer hears it only while it is the one in use: until then, without its key here, what
    // it still sends opens to nothing.
    if (Object.keys(await readKeys()).length > 0) await writeKeys({});
    if (connected && activeHostId() === host) await unregister(host);
    return;
  }
  if (!connected) return;
  if (!(await Notifications.getPermissionsAsync()).granted) return problem("permission");
  const token = await deviceToken();
  if (token === null) return problem("token");
  const keys = await readKeys();
  const keyB64 = keys[host] ?? bytesToBase64(randomBytes(32));
  if (keys[host] === undefined) await writeKeys({ ...keys, [host]: keyB64 });
  const body = {
    platform: Platform.OS === "ios" ? ("ios" as const) : ("android" as const),
    token,
    ...(Platform.OS === "ios" ? { environment: await apnsEnvironment() } : {}),
    keyB64,
    locale: i18n.locale,
    previews: prefs.notificationPreviews,
  };
  // The grant too: paired again after a revoke, the computer holds no registration for the new one.
  const grant = hostsStore.get().hosts.find((item) => item.id === host)?.server.grantId;
  const print = JSON.stringify([grant, body]);
  if (told.get(host) === print) return;
  // The request goes to the computer in use now: after a switch, the run its connection starts
  // tells that one.
  if (activeHostId() !== host) return;
  try {
    const answer = await call("PUT /api/local/push", { body });
    told.set(host, print);
    setRegistered(host, true);
    problem(answer.relay ? null : "relay");
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) problem("host");
    else throw error;
  }
}

let queue: Promise<void> = Promise.resolve();

/** Brings the computer in use in line with what the owner chose; one run at a time. */
export function syncPush(): Promise<void> {
  queue = queue.then(run).catch((error: unknown) => {
    if (__DEV__) console.log(`[push] ${String(error)}`);
  });
  return queue;
}

/** Turns notifications on: asks the system for its permission, which it asks once. */
export async function enablePush(): Promise<void> {
  await ensureChannel();
  const permission = await withSystemScreen(() =>
    Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true, allowBadge: false },
    }),
  );
  setPrefs({ notifications: true });
  if (!permission.granted) problem("permission");
}

/** Takes this phone's registration back from a computer about to be forgotten, where it can be reached. */
export async function forgetPush(host: string): Promise<void> {
  await queue;
  try {
    if (
      registeredStore.get().hosts[host] &&
      activeHostId() === host &&
      linkStore.get().status === "connected"
    ) {
      await call("DELETE /api/local/push");
    }
  } catch {
    // Unreachable: the computer drops it once the push service says the key is gone.
  }
  await forgetLocally(host);
}

/** Runs `syncPush` whenever what it reads may have changed. */
export function watchPush(): () => void {
  let status = linkStore.get().status;
  const link = linkStore.subscribe(() => {
    const next = linkStore.get().status;
    if (next === "connected" && status !== "connected") void syncPush();
    status = next;
  });
  const prefs = prefsStore.subscribe(() => void syncPush());
  // Asking for the token announces it to this listener too: only a new one is news.
  const token = Notifications.addPushTokenListener((next) => {
    if (next.data !== lastToken) void syncPush();
  });
  // Back from Settings, where the permission may have changed.
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") void syncPush();
  });
  void syncPush();
  return () => {
    link();
    prefs();
    token.remove();
    app.remove();
  };
}
