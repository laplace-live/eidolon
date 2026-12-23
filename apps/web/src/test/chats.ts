// A chat's log, event by event. `mio` is the persona, `t1` her turn and `c<seq>` a call's id, unless
// `extra` says otherwise.
import type { Attachment, ChatEvent, ChatEventOf, ParticipantId } from "@eidolon/chat";
import type { ChatContents } from "@/lib/chats";

type Extra<T extends ChatEvent["type"]> = Partial<ChatEventOf<T>>;

const HERS = { persona: "mio", turn: "t1" } as const;

/** What the viewer (`user`) or a persona, by her id, said. */
export const line = (
  seq: number,
  who: "user" | ParticipantId,
  text: string,
  extra: Extra<"message"> = {},
): ChatEventOf<"message"> => ({
  type: "message",
  seq,
  at: seq,
  id: `m${seq}`,
  speaker: who === "user" ? { kind: "user" } : { kind: "persona", id: who },
  text,
  ...extra,
});
export const userLine = (seq: number, text: string, extra?: Extra<"message">) =>
  line(seq, "user", text, extra);
export const herLine = (seq: number, text: string, extra?: Extra<"message">) =>
  line(seq, "mio", text, extra);

/** `personas` were chosen to answer the line at `after`. */
export const decision = (
  seq: number,
  after: number,
  personas: readonly ParticipantId[] = ["mio"],
  extra: Extra<"decision"> = {},
): ChatEventOf<"decision"> => ({
  type: "decision",
  seq,
  at: seq,
  after,
  replies: personas.map((persona) => ({ persona, mode: "text" })),
  source: "single",
  ...extra,
});

export const toolCall = (
  seq: number,
  name: string,
  extra: Extra<"tool-call"> = {},
): ChatEventOf<"tool-call"> => ({
  type: "tool-call",
  seq,
  at: seq,
  ...HERS,
  callId: `c${seq}`,
  name,
  arguments: {},
  ...extra,
});

export const toolResult = (
  seq: number,
  callId: string,
  result: ChatEventOf<"tool-result">["result"] = {},
  extra: Extra<"tool-result"> = {},
): ChatEventOf<"tool-result"> => ({
  type: "tool-result",
  seq,
  at: seq,
  ...HERS,
  callId,
  result,
  ...extra,
});

export const turnFailed = (
  seq: number,
  extra: Extra<"turn-failed"> = {},
): ChatEventOf<"turn-failed"> => ({
  type: "turn-failed",
  seq,
  at: seq,
  ...HERS,
  error: "Timed out",
  ...extra,
});

export const callStarted = (
  seq: number,
  call: string,
  extra: Extra<"call-started"> = {},
): ChatEventOf<"call-started"> => ({
  type: "call-started",
  seq,
  at: seq,
  call,
  persona: "mio",
  ...extra,
});

export const callEnded = (
  seq: number,
  call: string,
  extra: Extra<"call-ended"> = {},
): ChatEventOf<"call-ended"> => ({
  type: "call-ended",
  seq,
  at: seq,
  call,
  reason: "hangup",
  ...extra,
});

/** A stored picture; `digest` is the character its name repeats. */
export const picture = (digest = "a") =>
  ({
    kind: "image",
    name: `${digest.repeat(64)}.png`,
    mime: "image/png",
  }) as const satisfies Attachment;
/** A stored voice message's audio. */
export const recording = (digest = "b") =>
  ({
    kind: "audio",
    name: `${digest.repeat(64)}.mp3`,
    mime: "audio/mpeg",
  }) as const satisfies Attachment;

/** What GET chats/:id answers for a chat with `mio` that holds `events`. */
export function chatContents(
  events: readonly ChatEvent[],
  extra: Partial<ChatContents> = {},
): ChatContents {
  return {
    header: {
      format: 1,
      id: "01900000-0000-7000-8000-000000000000",
      createdAt: 0,
      participants: ["mio"],
    },
    events,
    lateTools: [],
    hearingRefusal: null,
    missingCallKeys: [],
    call: null,
    groupCall: false,
    defaultDisplay: "normal",
    defaultPermissions: "ask",
    ...extra,
  };
}
