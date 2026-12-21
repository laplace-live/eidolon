// What Skydive never does here, whoever asked and however sure it is: type a command that wipes a
// disk, runs as root or pipes a download into a shell, or press a chord that force-quits apps,
// locks the screen or logs the owner out. Each refusal ends the request it came in.
import type { HandsAction } from "./commands.ts";
import { keyOf } from "./keys.ts";

const REFUSED_TEXT: readonly RegExp[] = [
  /\brm\s+-[a-z]*[rf]/i,
  /\bsudo\b/,
  /\bmkfs\b/,
  /\bdd\s+[^\n]*\bif=/,
  /\bdiskutil\s+(erase|zero|secureerase|partition)/i,
  /\bcsrutil\s+disable\b/,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\b(curl|wget)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/,
];

/** Each chord as its modifiers, sorted, and its key. */
const REFUSED_CHORDS: readonly (readonly [string, string])[] = [
  // Force Quit Applications, and the app in front without asking.
  ["cmd+option", "escape"],
  ["cmd+option+shift", "escape"],
  // Lock Screen.
  ["cmd+ctrl", "q"],
  // Log Out, and Log Out without asking.
  ["cmd+shift", "q"],
  ["cmd+option+shift", "q"],
];

/** Why `action` is refused with `held` down; null when it may run. */
export function refusal(action: HandsAction, held: readonly string[]): string | null {
  if (action.kind === "text") {
    return REFUSED_TEXT.some((pattern) => pattern.test(action.text)) ? "denied" : null;
  }
  // A held key goes down as a press does, and makes the same chord.
  if ((action.kind === "press" || action.kind === "hold") && action.key !== null) {
    const mods = new Set(held);
    // A press of `Q` is shift and `q`; a hold takes the key alone.
    if (action.kind === "press" && keyOf(action.key)?.shift) mods.add("shift");
    const made = [...mods].sort().join("+");
    const key = action.key.toLowerCase();
    return REFUSED_CHORDS.some(([chord, at]) => chord === made && at === key) ? "denied" : null;
  }
  return null;
}
