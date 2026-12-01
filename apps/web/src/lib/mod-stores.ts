// The mods' stores as this page follows them: each one's value, as GET mods/live streams it while
// some mod in the page listens and the page shows, which app.store and app.useStore read. Under
// Subspace they are the stores on the server the app talks to, followed anew at each switch.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { call, type ModStoreLine, subscribeHostMutationEpoch } from "@/lib/api";
import { followLines } from "@/lib/ui-live";

/** Each mod's value as this page last heard it; a mod missing from it hasn't been heard yet. */
const values = new Map<string, unknown>();
const listeners = new Map<string, Set<(value: unknown) => void>>();
let following: AbortController | null = null;
/**
 * What makes a request's answer older than what the page has, and dropped: a host switch, a line
 * the stream sent for that store since it asked, or the answer to a request of that store's made
 * after it, taken already. The stream sends a store's values in the order the server set them.
 */
let hosts = 0;
let requests = 0;
const streamed = new Map<string, number>();
const answered = new Map<string, number>();

interface Asked {
  readonly id: number;
  readonly hosts: number;
  readonly streamed: number;
}

function ask(name: string): Asked {
  return { id: ++requests, hosts, streamed: streamed.get(name) ?? 0 };
}

/** Takes `value`, `asked`'s answer for `name`, unless it is older than what the page has. */
function answer(name: string, asked: Asked, value: unknown): void {
  if (asked.hosts !== hosts || asked.streamed !== (streamed.get(name) ?? 0)) return;
  if ((answered.get(name) ?? 0) > asked.id) return;
  answered.set(name, asked.id);
  heard(name, value);
}

function listening(): boolean {
  for (const set of listeners.values()) if (set.size > 0) return true;
  return false;
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/** Follows the stores while a mod listens and the page shows; a hidden tab lets its stream go. */
function sync(): void {
  const wanted = listening() && visible();
  if (wanted && following === null) {
    const controller = new AbortController();
    following = controller;
    void followLines<ModStoreLine>("GET /api/local/mods/live", controller.signal, (line) => {
      streamed.set(line.name, (streamed.get(line.name) ?? 0) + 1);
      heard(line.name, line.value);
    });
  } else if (!wanted && following !== null) {
    following.abort();
    following = null;
  }
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync);

// Another server's stores: what the page heard goes, and its listeners hear that, then the new
// server's values as its stream sends them.
subscribeHostMutationEpoch(() => {
  hosts++;
  following?.abort();
  following = null;
  const names = [...values.keys()];
  values.clear();
  for (const name of names) tell(name, undefined);
  sync();
});

/** Takes `value` as `name`'s store: none is undefined, as a mod reads it. */
function heard(name: string, value: unknown): void {
  const next = value === null ? undefined : value;
  if (values.has(name) && JSON.stringify(values.get(name)) === JSON.stringify(next)) return;
  values.set(name, next);
  tell(name, next);
}

function tell(name: string, value: unknown): void {
  for (const listener of [...(listeners.get(name) ?? [])]) {
    try {
      listener(value);
    } catch (error) {
      console.error(`A store listener of the mod ${name} failed`, error);
    }
  }
}

/** `name`'s store as this page last heard it: undefined before it has, and for none. */
export function modStore(name: string): unknown {
  return values.get(name);
}

export async function loadModStore(name: string): Promise<unknown> {
  const asked = ask(name);
  const { value } = await call("GET /api/local/mods/:name/store", { params: { name } });
  answer(name, asked, value);
  return modStore(name);
}

export async function setModStore(name: string, value: unknown): Promise<void> {
  const asked = ask(name);
  const set = await call("PUT /api/local/mods/:name/store", {
    params: { name },
    body: { value: value === undefined ? null : value },
  });
  answer(name, asked, set.value);
}

/** Calls `listener` with each value `name`'s store changes to, until what this returns runs. */
export function subscribeModStore(name: string, listener: (value: unknown) => void): () => void {
  let set = listeners.get(name);
  if (set === undefined) {
    set = new Set();
    listeners.set(name, set);
  }
  // The same function twice is two listeners, each taken back once.
  const each = (value: unknown) => listener(value);
  set.add(each);
  sync();
  return () => {
    set.delete(each);
    sync();
  };
}

/** `name`'s store as a React hook, loaded as it first renders. */
export function useModStore(name: string): unknown {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeModStore(name, onChange),
    [name],
  );
  const read = useCallback(() => modStore(name), [name]);
  const value = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (!values.has(name)) void loadModStore(name).catch(() => {});
  }, [name]);
  return value;
}

/** Forgets every store: the page's own, as its mods stop. */
export function forgetModStores(): void {
  hosts++;
  following?.abort();
  following = null;
  values.clear();
  listeners.clear();
}
