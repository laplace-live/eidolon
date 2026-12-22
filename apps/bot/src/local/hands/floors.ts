// What Skydive never does here, whoever asked and however sure it is: type a command that wipes a
// disk, runs as root or pipes a download into a shell, or press a chord that force-quits apps,
// locks the screen or logs the owner out. Each refusal ends the request it came in.
import type { HandsAction } from "./commands.ts";
import { keyOf, shifted } from "./keys.ts";

/** In any case: a Mac's file system finds `SUDO` as well. */
const REFUSED_TEXT: readonly RegExp[] = [
  /\brm(?:\s+-[\w-]*)*\s+(?:-[a-z]*[rf]|--(?:recursive|force)\b)/i,
  /\bsudo\b/i,
  /\bmkfs\b/i,
  /\bdiskutil\s+(erase|zero|secureerase|partition)/i,
  /\bcsrutil\s+disable\b/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
];
/**
 * Refused where one line has the first and, after it, the second: two searches stay linear in a line
 * of any length, where one pattern with `.*` between them wouldn't.
 */
const REFUSED_PAIRS: readonly (readonly [RegExp, RegExp])[] = [
  [/\bdd\s/i, /\bif=/i],
  [/\b(?:curl|wget)\b/i, /\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i],
];

function refusedText(text: string): boolean {
  if (REFUSED_TEXT.some((pattern) => pattern.test(text))) return true;
  // A shell reads on past the line breaks after a pipe or a backslash.
  const lines = text.replace(/([|\\])\s*\n/g, "$1 ").split("\n");
  return lines.some((line) =>
    REFUSED_PAIRS.some(([first, then]) => {
      const at = line.search(first);
      return at >= 0 && then.test(line.slice(at));
    }),
  );
}

/** Each chord's modifiers and key, whatever else is held with them. */
const REFUSED_CHORDS: readonly (readonly [readonly string[], string])[] = [
  // Force Quit Applications; with shift, the app in front without asking.
  [["cmd", "option"], "escape"],
  // Lock Screen.
  [["cmd", "ctrl"], "q"],
  // Log Out; with option, without asking.
  [["cmd", "shift"], "q"],
];

function isModifier(name: string): boolean {
  return (keyOf(name)?.flag ?? 0) !== 0;
}

/**
 * What stands typed once `action` has run, after `typed`: Skydive can spread one command over texts,
 * single keys and lines. Whatever else it does (a click, an arrow key, a shortcut) may have taken it
 * elsewhere, so what it types next starts a new line.
 */
export function typedAfter(action: HandsAction, held: readonly string[], typed: string): string {
  switch (action.kind) {
    case "text":
      return typed + action.text;
    case "press":
    case "hold": {
      // A button goes down at a place, as a click's does.
      if (action.key === null) return `${typed}\n`;
      const key = action.key.toLowerCase();
      // A modifier types nothing by itself, nor does a key that is held again.
      if (isModifier(key) || (action.kind === "hold" && held.includes(key))) return typed;
      if (held.some((name) => name !== "shift" && isModifier(name))) return `${typed}\n`;
      // Only what was typed since: elsewhere, there is none of the rest to take back.
      if (key === "backspace") return typed.replace(/[^\n]$/u, "");
      if (key === "space") return `${typed} `;
      if ([...action.key].length !== 1) return `${typed}\n`;
      return typed + (held.includes("shift") ? shifted(action.key) : action.key);
    }
    case "click":
    case "hotkey":
      return `${typed}\n`;
    default:
      return typed;
  }
}

/** Why `action` is refused with `held` down after `typed`; null when it may run. */
export function refusal(action: HandsAction, held: readonly string[], typed = ""): string | null {
  // A text on its own as well: the owner may have gone elsewhere since the last, which can't hide it.
  if (action.kind === "text" && refusedText(action.text)) return "denied";
  if (refusedText(typedAfter(action, held, typed))) return "denied";
  // A held key goes down as a press does, and makes the same chord.
  if ((action.kind === "press" || action.kind === "hold") && action.key !== null) {
    const down = new Set(held);
    // A press of `Q` is shift and `q`; a hold takes the key alone.
    if (action.kind === "press" && keyOf(action.key)?.shift) down.add("shift");
    const key = action.key.toLowerCase();
    const made = REFUSED_CHORDS.some(
      ([mods, at]) => at === key && mods.every((mod) => down.has(mod)),
    );
    return made ? "denied" : null;
  }
  return null;
}
