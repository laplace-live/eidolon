// The mods' stores as this page follows them: each one's value, as GET mods/live streams it while
// some mod in the page listens and the page shows, which app.store and app.useStore read. Under
// Subspace they are the stores on the server the app talks to.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { call, type ModStoreLine } from "@/lib/api";
import { followLines } from "@/lib/ui-live";

/** Each mod's value as this page last heard it; a mod missing from it hasn't been heard yet. */
const values = new Map<string, unknown>();
const listeners = new Map<string, Set<(value: unknown) => void>>();
let following: AbortController | null = null;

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
    void followLines<ModStoreLine>("GET /api/local/mods/live", controller.signal, (line) =>
      heard(line.name, line.value),
    );
  } else if (!wanted && following !== null) {
    following.abort();
    following = null;
  }
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync);

/** Takes `value` as `name`'s store: none is undefined, as a mod reads it. */
function heard(name: string, value: unknown): void {
  const next = value === null ? undefined : value;
  if (values.has(name) && JSON.stringify(values.get(name)) === JSON.stringify(next)) return;
  values.set(name, next);
  for (const listener of [...(listeners.get(name) ?? [])]) {
    try {
      listener(next);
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
  const { value } = await call("GET /api/local/mods/:name/store", { params: { name } });
  heard(name, value);
  return modStore(name);
}

export async function setModStore(name: string, value: unknown): Promise<void> {
  const answer = await call("PUT /api/local/mods/:name/store", {
    params: { name },
    body: { value: value === undefined ? null : value },
  });
  heard(name, answer.value);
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
  following?.abort();
  following = null;
  values.clear();
  listeners.clear();
}
