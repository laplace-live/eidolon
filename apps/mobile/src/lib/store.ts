import * as SecureStore from "expo-secure-store";
import { Storage } from "expo-sqlite/kv-store";
import { useStore as useZustandStore } from "zustand";
import { type PersistStorage, persist, type StorageValue } from "zustand/middleware";
import { createStore as createVanillaStore, type StoreApi } from "zustand/vanilla";

export interface Backend {
  read(key: string): string | null | Promise<string | null>;
  write(key: string, value: string): void | Promise<void>;
}

/** Synchronous SQLite key-value storage (`expo-sqlite/kv-store`). */
export const sqliteStorage: Backend = {
  read: (key) => Storage.getItemSync(key),
  write: (key, value) => Storage.setItemSync(key, value),
};

/** Keychain / Keystore storage, readable only while this device is unlocked and never restored to another. */
export const secureStorage: Backend = {
  read: (key) => SecureStore.getItemAsync(key, SECURE),
  write: (key, value) => SecureStore.setItemAsync(key, value, SECURE),
};

const SECURE: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** Session-only: nothing survives a relaunch. */
export const memoryStorage: Backend = { read: () => null, write: () => {} };

export interface Store<T> {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(listener: () => void): () => void;
  hydrate(): Promise<void>;
}

type ReadonlyStoreApi<T> = Pick<StoreApi<T>, "getState" | "getInitialState" | "subscribe">;

const storeApis = new WeakMap<object, ReadonlyStoreApi<unknown>>();

const isPromiseLike = <V>(value: unknown): value is PromiseLike<V> =>
  typeof value === "object" &&
  value !== null &&
  "then" in value &&
  typeof value.then === "function";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function wrapStore<T extends object>(
  api: StoreApi<T>,
  hydrate: () => Promise<void> = async () => {},
): Store<T> {
  const store: Store<T> = {
    get: () => api.getState(),
    set(next) {
      const prev = api.getState();
      const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
      if (Object.is(resolved, prev)) return;
      api.setState(resolved, true);
    },
    subscribe: (listener) => api.subscribe(() => listener()),
    hydrate,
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

  let hydrating: Promise<void> | null = null;

  const parse = (raw: string | null): StorageValue<T> | null => {
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? { state: parsed as T } : null;
  };

  const storage: PersistStorage<T> = {
    getItem(name) {
      const raw = backend.read(name);
      return isPromiseLike<string | null>(raw) ? Promise.resolve(raw).then(parse) : parse(raw);
    },
    setItem(name, value) {
      try {
        const written = backend.write(name, JSON.stringify(value.state));
        if (isPromiseLike(written)) {
          Promise.resolve(written).catch((error) =>
            console.warn(`[store] ${name} not saved`, error),
          );
        }
      } catch (error) {
        console.warn(`[store] ${name} not saved`, error);
      }
    },
    removeItem: () => {},
  };

  const api = createVanillaStore<T>()(
    persist(() => initial, {
      name: key,
      storage,
      merge: (persisted, current) =>
        isRecord(persisted) ? { ...initial, ...(persisted as Partial<T>) } : current,
      onRehydrateStorage: () => {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => {
          finish = resolve;
        });
        hydrating = done;
        return (_state, error) => {
          if (error) console.warn(`[store] ${key} not read`, error);
          if (hydrating === done) hydrating = null;
          finish();
        };
      },
    }),
  );

  return wrapStore(api, async () => {
    if (hydrating === null) api.persist.rehydrate();
    if (hydrating !== null) await hydrating;
  });
}

/** Subscribes to a slice of a store; the selector returns a primitive or a stable reference. */
export function useStore<T, S>(store: Store<T>, selector: (state: T) => S): S {
  const api = storeApis.get(store) as ReadonlyStoreApi<T> | undefined;
  if (!api) throw new Error("[store] unknown store instance");
  return useZustandStore(api, selector);
}
