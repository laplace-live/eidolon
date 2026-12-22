// What was said in a chat just before her call to a task: the owner's own words, which Approve for
// Me goes by, beside hers, which a "好" answers. A line of the excerpt starts with who said it, and
// what they said can't start another: the owner's further lines are indented, and hers are one.
import type { ChatEvent } from "@eidolon/chat";
import { clip, cut } from "./status.ts";

/** The most lines before a start: enough for a task talked over in a few exchanges. */
const LINES_MAX = 8;
/** The most characters of an excerpt, its latest lines kept. */
const CHARS_MAX = 4000;
const OWNER_CHARS = 3000;
const HERS_CHARS = 300;

interface Line {
  readonly owner: boolean;
  readonly text: string;
}

function lineOf({ owner, text }: Line): string {
  return owner
    ? `Owner: ${cut(text, OWNER_CHARS).replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "\n  ")}`
    : `Assistant: ${clip(text, HERS_CHARS)}`;
}

function linesOf(events: readonly ChatEvent[]): Line[] {
  return events.flatMap((event) => {
    if (event.type !== "message") return [];
    const text = event.text.trim();
    return text === "" ? [] : [{ owner: event.speaker.kind === "user", text }];
  });
}

/** `lines` as an excerpt, the latest that fit; undefined without a line of the owner's. */
function excerpt(lines: readonly Line[]): string | undefined {
  const kept: string[] = [];
  let chars = 0;
  let owner = false;
  for (const line of lines.toReversed()) {
    const text = lineOf(line);
    chars += text.length;
    if (kept.length > 0 && chars > CHARS_MAX) break;
    kept.unshift(text);
    owner ||= line.owner;
  }
  return owner ? kept.join("\n") : undefined;
}

/** What was said before she starts a task: the chat's last lines. */
export function saidBeforeStart(events: readonly ChatEvent[]): string | undefined {
  return excerpt(linesOf(events).slice(-LINES_MAX));
}

/** What was said before she writes to a task: the owner's latest lines, and hers they answer. */
export function saidBeforeMessage(events: readonly ChatEvent[]): string | undefined {
  const lines = linesOf(events);
  const last = lines.findLastIndex((line) => line.owner);
  const hers = lines.slice(0, Math.max(last, 0)).findLastIndex((line) => !line.owner);
  return excerpt(lines.slice(Math.max(hers, 0), last + 1));
}
