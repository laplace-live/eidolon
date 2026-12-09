// What a push notice says, in the phone's language: her name or the group's title over her reply's
// preview, a task's goal, or a fixed phrase. The preview's twin is
// apps/desktop/src/main/chat-notices.ts, which shares no code with the server.
import type { ChatEvent, ChatSummary } from "@eidolon/chat";
import type { PushNotice, TaskSnapshot } from "../api.ts";

export type PushLocale = "en" | "zh-Hans";

/** Whom a notice is written for. */
export interface PushReader {
  readonly locale: PushLocale;
  readonly previews: boolean;
}

export type PersonaNames = (id: string) => { readonly name: string; readonly shortName: string };

type Message = Extract<ChatEvent, { type: "message" }>;

/** A message of hers. */
export type PushMessage = Message & { readonly speaker: { readonly kind: "persona" } };

interface Strings {
  readonly message: string;
  readonly taskWaiting: string;
  readonly taskEnded: string;
  readonly voice: string;
  readonly photo: string;
  readonly photos: (count: number) => string;
  readonly listSeparator: string;
}

const STRINGS: Readonly<Record<PushLocale, Strings>> = {
  en: {
    message: "New message",
    taskWaiting: "A task needs you",
    taskEnded: "A task finished",
    voice: "[Voice message]",
    photo: "[Photo]",
    photos: (count) => `[${count} photos]`,
    listSeparator: ", ",
  },
  "zh-Hans": {
    message: "新消息",
    taskWaiting: "有任务在等你",
    taskEnded: "任务结束了",
    voice: "[语音消息]",
    photo: "[照片]",
    photos: (count) => `[${count} 张照片]`,
    listSeparator: "、",
  },
};

const APP_NAME = "LAPLACE Eidolon";
const BODY_CHARS = 120;
const TITLE_CHARS = 80;
const GOAL_CHARS = 80;

const CUE_EMOJI: ReadonlyMap<string, string> = new Map<string, string>([
  ["chuckling", "😄"],
  ["laughing", "😆"],
  ["sighing", "😮‍💨"],
  ["gasping", "😯"],
  ["panting", "🥵"],
  ["yawning", "🥱"],
  ["groaning", "😩"],
  ["snoring", "😴"],
  ["sobbing", "😭"],
  ["crying loudly", "😭"],
  ["happy", "😊"],
  ["excited", "🤩"],
  ["delighted", "😃"],
  ["satisfied", "😋"],
  ["relaxed", "😎"],
  ["grateful", "🙏"],
  ["proud", "🥹"],
  ["moved", "🥹"],
  ["calm", "😌"],
  ["curious", "🤨"],
  ["empathetic", "🥺"],
  ["sympathetic", "🥺"],
  ["compassionate", "🤗"],
  ["surprised", "😲"],
  ["embarrassed", "😳"],
  ["nostalgic", "🥲"],
  ["lonely", "😔"],
  ["regretful", "😣"],
  ["disappointed", "😞"],
  ["uncertain", "😕"],
  ["confused", "😕"],
  ["doubtful", "🤔"],
  ["worried", "😟"],
  ["hopeful", "🤞"],
  ["optimistic", "🌞"],
  ["sarcastic", "😏"],
  ["confident", "😎"],
  ["determined", "😤"],
  ["indifferent", "😐"],
  ["sad", "😢"],
  ["angry", "😠"],
  ["frustrated", "😖"],
  ["unhappy", "🙁"],
  ["in a hurry tone", "⏱️"],
  ["shouting", "📢"],
  ["screaming", "😱"],
  ["whispering", "🤫"],
  ["soft tone", "🥰"],
]);
const PAUSES = new Set(["break", "long-break"]);
const MARKUP = /\[([^[\]\n]+)\]|<(\/?)([A-Za-z]+)>/g;
const TRAILING_PARTIAL_CUE = /(\[[^[\]\n]*|<\/?[A-Za-z]*)$/;
const CONTROL_OR_FORMAT = /[\p{Cc}\u2028\u2029]|(?!\u200D)\p{Cf}/gu;
const CONTROL_ONLY = /[\p{Cc}\u2028\u2029]/gu;

function spacesAt(text: string, from: number): number {
  let end = from;
  while (end < text.length && " \t\u3000".includes(text[end] ?? "")) end++;
  return end - from;
}

/** Her reply as plain text: a cue she knows as its emoji, any other direction dropped. */
function plainReplyText(text: string): string {
  const source = text.replace(TRAILING_PARTIAL_CUE, "");
  let out = "";
  let cursor = 0;
  for (const match of source.matchAll(MARKUP)) {
    const [whole, cue] = match;
    const index = match.index ?? 0;
    if (index > cursor) out += source.slice(cursor, index);
    cursor = index + whole.length;
    if (cue !== undefined) {
      const inner = cue.trim();
      const name = inner.toLowerCase();
      const emoji = CUE_EMOJI.get(name);
      if (emoji !== undefined) out += emoji;
      else if (inner !== "" && !PAUSES.has(name)) out += " ";
      else cursor += spacesAt(source, cursor);
    }
  }
  if (cursor < source.length) out += source.slice(cursor);
  return out.replace(/\s+/g, " ").trim();
}

/** One line of at most `limit` characters; a format character other than an emoji's joiner goes too. */
function oneLine(raw: string, limit: number, stripFormat = true): string {
  const line = raw
    .replace(stripFormat ? CONTROL_OR_FORMAT : CONTROL_ONLY, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...line];
  return chars.length > limit ? `${chars.slice(0, limit).join("").trimEnd()}…` : line;
}

function imagesIn(message: Message): number {
  return message.attachments?.filter((file) => file.kind === "image").length ?? 0;
}

/** Her words, else what she sent in their place; "" for a message with nothing to show. */
function preview(message: Message, strings: Strings): string {
  const line = oneLine(plainReplyText(message.text), BODY_CHARS);
  if (line !== "") return line;
  if (message.modality === "voice") return strings.voice;
  const images = imagesIn(message);
  if (images === 1) return strings.photo;
  return images > 1 ? strings.photos(images) : "";
}

/** A message of hers a notice can tell of: one outside a call, whole, with something to show. */
export function isPushMessage(event: ChatEvent): event is PushMessage {
  return (
    event.type === "message" &&
    event.speaker.kind === "persona" &&
    event.modality !== "call" &&
    event.interrupted !== true &&
    preview(event, STRINGS.en) !== ""
  );
}

function nameOf(id: string, names: PersonaNames): string {
  const { name, shortName } = names(id);
  return oneLine(name, TITLE_CHARS, false) || oneLine(shortName, TITLE_CHARS, false) || id;
}

function groupTitle(
  chat: Pick<ChatSummary, "title" | "participants">,
  names: PersonaNames,
  strings: Strings,
): string {
  const named = oneLine(chat.title ?? "", TITLE_CHARS);
  if (named !== "") return named;
  const short = chat.participants.map((id) => {
    const { name, shortName } = names(id);
    return shortName.trim() || name.trim() || id;
  });
  return oneLine(short.join(strings.listSeparator), TITLE_CHARS, false);
}

export function messageNotice(
  message: PushMessage,
  chat: Pick<ChatSummary, "id" | "title" | "participants">,
  names: PersonaNames,
  reader: PushReader,
): PushNotice {
  const strings = STRINGS[reader.locale];
  const group = chat.participants.length > 1;
  const speaker = message.speaker.id;
  return {
    kind: "message",
    chat: chat.id,
    seq: message.seq,
    title: group && !reader.previews ? groupTitle(chat, names, strings) : nameOf(speaker, names),
    body: reader.previews ? preview(message, strings) : strings.message,
    persona: speaker,
    ...(group ? { group: chat.participants } : {}),
  };
}

/**
 * Her goal on one line. It can quote what someone typed to her, and a control, format or bidi
 * character would break the notice's lines or reorder its text.
 */
function goalLine(goal: string): string {
  const line = goal
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...line];
  return chars.length > GOAL_CHARS ? `${chars.slice(0, GOAL_CHARS).join("").trimEnd()}…` : line;
}

/** A task's notice: runtime facts, her name, her goal and fixed words, never what a worker wrote. */
export function taskNotice(
  task: Pick<TaskSnapshot, "id" | "chat" | "brief">,
  state: "waiting" | "ended",
  names: PersonaNames,
  reader: PushReader,
): PushNotice {
  const strings = STRINGS[reader.locale];
  const phrase = state === "waiting" ? strings.taskWaiting : strings.taskEnded;
  const goal = reader.previews ? goalLine(task.brief.goal) : "";
  return {
    kind: "task",
    task: task.id,
    ...(task.chat === undefined ? {} : { chat: task.chat.id }),
    title: task.chat === undefined ? APP_NAME : nameOf(task.chat.persona, names),
    body: goal === "" ? phrase : `${phrase}\n${goal}`,
    state,
  };
}
