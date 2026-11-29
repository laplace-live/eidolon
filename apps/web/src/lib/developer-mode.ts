// Developer Mode, kept in localStorage as the theme and the language are: while it is on, her
// replies show her directions, such as `[懒洋洋的，带点笑意]`, which otherwise stay out of view.
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "eidolon.developerMode";

const listeners = new Set<() => void>();
let on: boolean | undefined;
/** The storage refused the last switch: what this tab holds is the choice, not what it reads. */
let unsaved = false;

/** The choice this browser keeps; undefined when its storage can't be read. */
function stored(): boolean | undefined {
  try {
    return localStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    // Storage can be off (private windows, blocked site data); Developer Mode stays off.
    return undefined;
  }
}

/** Whether Developer Mode is on. */
export function developerMode(): boolean {
  on ??= stored() ?? false;
  return on;
}

function apply(next: boolean): void {
  if (next === on) return;
  on = next;
  for (const listener of listeners) listener();
}

export function setDeveloperMode(next: boolean): void {
  try {
    if (next) localStorage.setItem(STORAGE_KEY, "on");
    else localStorage.removeItem(STORAGE_KEY);
    unsaved = false;
  } catch {
    // Not kept; it still applies to this tab.
    unsaved = true;
  }
  apply(next);
}

/** Another tab switched it, or cleared the site's storage. */
function onStorage(event: StorageEvent): void {
  if (event.key === STORAGE_KEY || event.key === null) apply(event.newValue === "on");
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("storage", onStorage);
    // Another tab may have switched it while no view here listened.
    if (!unsaved) on = stored() ?? on;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/**
 * Whether Developer Mode is on; a component that calls it renders again as it switches, here or in
 * another tab.
 */
export function useDeveloperMode(): boolean {
  // Nothing renders this app on a server; tests render it to markup, with the choice as it stands.
  return useSyncExternalStore(subscribe, developerMode, developerMode);
}
