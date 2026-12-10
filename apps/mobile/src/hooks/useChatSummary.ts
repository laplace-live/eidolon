import { type ChatEvent, type ParticipantId, summarize } from "@eidolon/chat";
import { useQuery } from "@tanstack/react-query";
import { chatQuery, chatsQuery } from "@/features/chats/queries";

const NO_EVENTS: readonly ChatEvent[] = [];
const NO_PARTICIPANTS: readonly ParticipantId[] = [];

/** A chat as its pages show it: its log, its entry in the chat list, and who is in it. */
export function useChatSummary(id: string) {
  const chat = useQuery(chatQuery(id));
  const { data: listed } = useQuery({
    ...chatsQuery,
    select: (chats) => chats.find((entry) => entry.id === id),
  });
  const events = chat.data?.events ?? NO_EVENTS;
  const header = chat.data?.header;
  const summary = header === undefined ? null : summarize(header, events);
  const participants = summary?.participants ?? listed?.participants ?? NO_PARTICIPANTS;
  return { chat, listed, events, summary, participants };
}
