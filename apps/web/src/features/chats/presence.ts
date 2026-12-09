// Whether the owner is at this page, which decides if her voice messages play on their own. The
// phone app bundles the chat's hooks with its own module in this one's place.
import { desktop } from "@/lib/desktop";

/** The tab has the focus. */
export function focused(): boolean {
  return document.hasFocus();
}

/** The page may still start playing: the desktop app's, its window hidden too, or a tab that shows. */
export function shown(): boolean {
  return desktop() !== null || document.visibilityState === "visible";
}
