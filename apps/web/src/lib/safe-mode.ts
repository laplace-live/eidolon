// Safe mode: a tab that runs no mods, for when one breaks the app. `?safe` in its address turns it
// on (View → Reload Without Mods in the desktop app loads it so), and it lasts as long as the tab,
// through reloads, until Turn Mods Back On.
const STORAGE_KEY = "eidolon.safeMode";

let safe = false;

/**
 * Takes `?safe` out of the address, before the router reads it, and whether this tab is in safe
 * mode: asked for now, or earlier in this tab.
 */
export function takeSafeMode(
  location: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState" | "state">,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): boolean {
  const search = new URLSearchParams(location.search);
  if (search.has("safe")) {
    search.delete("safe");
    const rest = search.toString();
    history.replaceState(
      history.state,
      "",
      `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`,
    );
    safe = true;
    try {
      storage?.setItem(STORAGE_KEY, "1");
    } catch {
      // Storage can be off: this load is safe still, a reload not.
    }
    return safe;
  }
  try {
    safe = storage?.getItem(STORAGE_KEY) === "1";
  } catch {
    safe = false;
  }
  return safe;
}

/** Whether this tab runs no mods. */
export function safeMode(): boolean {
  return safe;
}

/** Ends safe mode for this tab and loads it again, mods and all. */
export function leaveSafeMode(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be off: the reload has no ?safe, so it runs mods.
  }
  window.location.reload();
}

/**
 * This tab again in safe mode: the address it has, with ?safe, in place of this one in its history,
 * since the load takes ?safe out again and Back would come to the same page.
 */
export function reloadInSafeMode(): void {
  const url = new URL(window.location.href);
  url.searchParams.set("safe", "");
  window.location.replace(url.toString());
}
