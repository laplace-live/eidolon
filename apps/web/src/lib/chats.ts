// The chats API at /api/local/chats, whose wire types carry @eidolon/chat's format.
import type {
  Attachment,
  ChatDisplay,
  ChatStreamLine,
  ParticipantId,
  PermissionLevel,
  ReplyMode,
} from "@eidolon/chat";
import {
  ApiError,
  type ChatContents,
  type ChatFollowUps,
  call,
  type LocalChatSummary,
  send,
  stream,
  url,
} from "./api";
import { readNdjson } from "./ndjson";

export type { ChatContents, ChatFollowUps, LocalChatSummary };

async function* lines(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<ChatStreamLine> {
  for await (const { value } of readNdjson<ChatStreamLine>(body, 0, signal)) yield value;
}

export function listChats(signal?: AbortSignal): Promise<readonly LocalChatSummary[]> {
  return call("GET /api/local/chats", { signal });
}

/**
 * A new chat with `participants`, 1 to 6 personas. With one, her greeting starts at once and GET
 * live streams it; a group waits for the viewer's first line.
 */
export function createChat(
  participants: readonly ParticipantId[],
): Promise<{ readonly id: string }> {
  return call("POST /api/local/chats", { body: { participants } });
}

/** Chat `id`, its events after `afterSeq` alone when given. */
export function readChat(
  id: string,
  signal?: AbortSignal,
  afterSeq?: number,
): Promise<ChatContents> {
  return call("GET /api/local/chats/:id", {
    params: { id },
    ...(afterSeq === undefined ? {} : { query: { afterSeq } }),
    signal,
  });
}

/**
 * Keeps a file the viewer will send with a line in the chat: an image, or a text file named
 * `filename`. The line names what it answers.
 */
export function uploadChatFile(id: string, file: Blob, filename?: string): Promise<Attachment> {
  return call("POST /api/local/chats/:id/files", {
    params: { id },
    ...(filename === undefined ? {} : { query: { filename } }),
    body: file,
  });
}

/**
 * Sends the viewer's line, with `files` already kept in the chat, stopping any reply still running,
 * and yields the new reply's lines. Aborting `signal` only stops the reading: the reply runs on, and
 * GET live replays it.
 */
export async function* sendMessage(
  id: string,
  text: string,
  files: readonly Attachment[],
  signal: AbortSignal,
): AsyncGenerator<ChatStreamLine> {
  const attachments = files.map((file) =>
    file.kind === "file" && file.filename !== undefined
      ? { name: file.name, filename: file.filename }
      : { name: file.name },
  );
  const body = attachments.length > 0 ? { text, attachments } : { text };
  // Never pass `signal` to fetch(): navigating away before headers must let the POST land.
  yield* lines(
    await stream("POST /api/local/chats/:id/messages", { params: { id }, body }),
    signal,
  );
}

/**
 * Sends a recorded voice message, `durationMs` long by the recorder's clock, as sendMessage sends a
 * line: its first `events` line holds the stored message with its transcript, then the reply
 * follows.
 */
export async function* sendVoice(
  id: string,
  audio: Blob,
  durationMs: number,
  signal: AbortSignal,
): AsyncGenerator<ChatStreamLine> {
  yield* lines(
    await stream("POST /api/local/chats/:id/voice", {
      params: { id },
      query: { durationMs: Math.max(1, Math.round(durationMs)) },
      body: audio,
    }),
    signal,
  );
}

/** The running turn's lines from its start; none when the chat is idle, which answers 204. */
export async function* followLive(id: string, signal: AbortSignal): AsyncGenerator<ChatStreamLine> {
  const response = await send("GET /api/local/chats/:id/live", { params: { id }, signal });
  if (response.status === 204) return;
  if (!response.body) throw new ApiError(response.status, "bad-response", "no body");
  yield* lines(response.body, signal);
}

/** Marks events through `seq` as read without modifying the chat log. */
export async function markChatRead(id: string, seq: number): Promise<void> {
  await call("POST /api/local/chats/:id/read", { params: { id }, body: { seq } });
}

/** Resolves once the stopped reply's words are stored. */
export async function stopChat(id: string): Promise<void> {
  await send("POST /api/local/chats/:id/stop", { params: { id } });
}

/** A frame of the screen the viewer shares on chat `id`'s call, which she sees as she answers. */
export async function shareCallScreen(id: string, frame: Blob): Promise<void> {
  await send("PUT /api/local/chats/:id/call/screen", { params: { id }, body: frame });
}

/** The viewer stopped sharing their screen on chat `id`'s call. */
export async function stopCallScreen(id: string): Promise<void> {
  await send("DELETE /api/local/chats/:id/call/screen", { params: { id } });
}

/** The viewer is typing: a group's answer waiting for them to be quiet waits on. */
export async function signalTyping(id: string): Promise<void> {
  await send("POST /api/local/chats/:id/typing", { params: { id } });
}

export async function renameChat(id: string, title: string): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { title } });
}

/** How many times personas may answer each other after each of the viewer's lines, 0 to 100. */
export async function setChainLimit(id: string, chainLimit: number): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { chainLimit } });
}

/** How every persona in the chat answers from the next line on, over each one's own setting. */
export async function setReplyMode(id: string, replyMode: ReplyMode): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { replyMode } });
}

/** How much of her tasks the chat shows from now on, over the app's chats.display. */
export async function setDisplay(id: string, display: ChatDisplay): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { display } });
}

/** What her tasks in the chat may do unasked from their next question on, over the app's level. */
export async function setPermissions(id: string, permissions: PermissionLevel): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { permissions } });
}

/** Whether a group's answer waits until the viewer stops typing, from their next line on. */
export async function setWaitWhileTyping(id: string, waitWhileTyping: boolean): Promise<void> {
  await call("PATCH /api/local/chats/:id", { params: { id }, body: { waitWhileTyping } });
}

/** Adds personas to the chat and removes others, leaving it 1 to 6. */
export async function changeParticipants(
  id: string,
  change: { readonly add?: readonly ParticipantId[]; readonly remove?: readonly ParticipantId[] },
): Promise<void> {
  await call("POST /api/local/chats/:id/participants", { params: { id }, body: change });
}

export async function deleteChat(id: string): Promise<void> {
  await call("DELETE /api/local/chats/:id", { params: { id } });
}

/** An attachment's path, which an <img> or <audio> loads with the session cookie alone. */
export function chatFilePath(id: string, name: string): string {
  return url("GET /api/local/chats/:id/files/:name", { params: { id, name } });
}

/** The follow-ups the personas planned in the chat, still to come, soonest first. */
export function listFollowUps(id: string, signal?: AbortSignal): Promise<ChatFollowUps> {
  return call("GET /api/local/chats/:id/follow-ups", { params: { id }, signal });
}

/** Cancels follow-up `followUp`, answering with the rest. */
export function cancelFollowUp(id: string, followUp: string): Promise<ChatFollowUps> {
  return call("DELETE /api/local/chats/:id/follow-ups/:followUp", { params: { id, followUp } });
}
