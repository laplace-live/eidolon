import { Storage } from "expo-sqlite/kv-store";
import { useStore as useZustandStore } from "zustand";
import { type PersistStorage, persist } from "zustand/middleware";
import { createStore as createVanillaStore, type StoreApi } from "zustand/vanilla";

interface Backend {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

/** Synchronous SQLite key-value storage (`expo-sqlite/kv-store`): a store holds its row from creation. */
const sqliteStorage: Backend = {
  read: (key) => Storage.getItemSync(key),
  write: (key, value) => Storage.setItemSync(key, value),
};

/** Session-only: nothing survives a relaunch. */
export const memoryStorage: Backend = { read: () => null, write: () => {} };

export interface Store<T> {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: () => void): () => void;
}

type ReadonlyStoreApi<T> = Pick<StoreApi<T>, "getState" | "getInitialState" | "subscribe">;

const storeApis = new WeakMap<object, ReadonlyStoreApi<unknown>>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function wrapStore<T extends object>(api: StoreApi<T>): Store<T> {
  const store: Store<T> = {
    get: () => api.getState(),
    set(next) {
      const prev = api.getState();
      const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
      if (Object.is(resolved, prev)) return;
      api.setState(resolved, true);
    },
    subscribe: (listener) => api.subscribe(() => listener()),
  };
  storeApis.set(store, api);
  return store;
}

/** A Zustand-backed JSON store; unknown or missing keys fall back to `initial`. */
export function createStore<T extends object>(
  key: string,
  initial: T,
  backend: Backend = sqliteStorage,
): Store<T> {
  if (backend === memoryStorage) return wrapStore(createVanillaStore<T>(() => initial));

  const storage: PersistStorage<T> = {
    getItem(name) {
      const raw = backend.read(name);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      return isRecord(parsed) ? { state: parsed as T } : null;
    },
    setItem(name, value) {
      try {
        backend.write(name, JSON.stringify(value.state));
      } catch (error) {
        console.warn(`[store] ${name} not saved`, error);
      }
    },
    removeItem: () => {},
  };

  return wrapStore(
    createVanillaStore<T>()(
      persist(() => initial, {
        name: key,
        storage,
        merge: (persisted, current) =>
          isRecord(persisted) ? { ...initial, ...(persisted as Partial<T>) } : current,
        onRehydrateStorage: () => (_state, error) => {
          if (error) console.warn(`[store] ${key} not read`, error);
        },
      }),
    ),
  );
}

/** Subscribes to a slice of a store; the selector returns a primitive or a stable reference. */
export function useStore<T, S>(store: Store<T>, selector: (state: T) => S): S {
  const api = storeApis.get(store) as ReadonlyStoreApi<T> | undefined;
  if (!api) throw new Error("[store] unknown store instance");
  return useZustandStore(api, selector);
}
