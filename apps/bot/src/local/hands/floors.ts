// What Skydive never does here, whoever asked and however sure it is: type a command that wipes a
// disk, runs as root or pipes a download into a shell, or press a chord that force-quits apps,
// locks the screen or logs the owner out. Each refusal ends the request it came in.
import type { HandsAction } from "./commands.ts";
import { keyOf } from "./keys.ts";

const REFUSED_TEXT: readonly RegExp[] = [
  /\brm(?:\s+-[\w-]*)*\s+(?:-[a-z]*[rf]|--(?:recursive|force)\b)/i,
  /\bsudo\b/,
  /\bmkfs\b/,
  /\bdiskutil\s+(erase|zero|secureerase|partition)/i,
  /\bcsrutil\s+disable\b/,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
];
/**
 * Refused where one line has the first and, after it, the second: two searches stay linear in a line
 * of any length, where one pattern with `.*` between them wouldn't.
 */
const REFUSED_PAIRS: readonly (readonly [RegExp, RegExp])[] = [
  [/\bdd\s/, /\bif=/],
  [/\b(?:curl|wget)\b/, /\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/],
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

/**
 * What stands typed once `action` runs, after `typed`: Skydive can spread one command over texts,
 * single keys and lines. Whatever else it does (a click, an arrow key, a shortcut) may have taken it
 * elsewhere, so what it types next starts a new line.
 */
export function typedAfter(action: HandsAction, held: readonly string[], typed: string): string {
  switch (action.kind) {
    case "text":
      return typed + action.text;
    case "press": {
      if (held.some((name) => name !== "shift")) return `${typed}\n`;
      const key = action.key.toLowerCase();
      // Only what was typed since: elsewhere, there is none of the rest to take back.
      if (key === "backspace") return typed.endsWith("\n") ? typed : typed.slice(0, -1);
      if (key === "space") return `${typed} `;
      return typed + ([...action.key].length === 1 ? action.key : "\n");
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
  // A text on its own as well: what came before it, typed or only tried, can't hide it.
  if (action.kind === "text" && refusedText(action.text)) return "denied";
  if (action.kind === "text" || action.kind === "press") {
    if (refusedText(typedAfter(action, held, typed))) return "denied";
  }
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
