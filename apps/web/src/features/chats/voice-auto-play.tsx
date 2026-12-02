// Plays her voice messages that asked to as they arrive (autoPlay) and no open chat's bubble took:
// at main's play-voice in the desktop app, from the chat list while a browser tab shows.
import type { ChatEventOf } from "@eidolon/chat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useCallPresence } from "@/features/call/call-context";
import { tellCompanion } from "@/features/companion/chat-facts";
import { chatFilePath, readChat } from "@/lib/chats";
import { desktop, subscribePlayVoice } from "@/lib/desktop";
import { chatsQuery } from "./queries";
import {
  askedToPlay,
  claimPlayback,
  playsNextAfter,
  releasePlayback,
  takeAskedPlay,
} from "./voice";

type Message = ChatEventOf<"message">;

/** Each one after the one before it has stopped. */
let queue: Promise<void> = Promise.resolve();
/**
 * Moves on when one is paused short of its end, by the owner's bubble or a call: those queued
 * before then don't play.
 */
let round = 0;

/** Plays `message`'s audio, which the companion's mouth follows; resolves once it stops. */
function playOne(chat: string, message: Message): Promise<void> {
  const file = message.attachments?.find((each) => each.kind === "audio");
  if (file === undefined || message.speaker.kind !== "persona") return Promise.resolve();
  const audio = new Audio(chatFilePath(chat, file.name));
  const fact = {
    persona: message.speaker.id,
    chat,
    seq: message.seq,
    text: message.text,
    file: file.name,
  };
  return new Promise<void>((resolve) => {
    let stopped = false;
    const stop = (next: boolean | null) => {
      if (stopped || next === null) return;
      stopped = true;
      tellCompanion({ type: "voice", ...fact, state: "ended", position: audio.currentTime });
      releasePlayback(audio);
      if (!next) round += 1;
      resolve();
    };
    audio.addEventListener("playing", () => {
      tellCompanion({ type: "voice", ...fact, state: "playing", position: audio.currentTime });
    });
    for (const type of ["pause", "ended", "error"]) {
      audio.addEventListener(type, () => stop(playsNextAfter(type, audio.ended)));
    }
    claimPlayback(audio);
    audio.play().catch(() => stop(true));
  });
}

/** Queues each of chat `chat`'s `asked` that no player has taken. */
function play(chat: string, asked: readonly Message[]): void {
  for (const message of asked) {
    if (!takeAskedPlay(chat, message.seq)) continue;
    const queued = round;
    queue = queue.then(() => (queued === round ? playOne(chat, message) : undefined));
  }
}

/** Mounted once, in the shell, inside the call's provider. */
export function VoiceAutoPlay() {
  const { up } = useCallPresence();
  const quiet = useRef(up);
  useEffect(() => {
    quiet.current = up;
  }, [up]);
  const inDesktop = desktop() !== null;

  const queryClient = useQueryClient();
  useEffect(
    () =>
      subscribePlayVoice((chat, seq) => {
        // The page reads its chats slowly while none runs: show what main saw land with it.
        void queryClient.invalidateQueries({ queryKey: chatsQuery.queryKey, exact: true });
        if (quiet.current) return;
        readChat(chat, undefined, seq - 1).then(
          ({ events }) => {
            const asked = askedToPlay(events).filter((message) => message.seq === seq);
            if (!quiet.current) play(chat, asked);
          },
          () => {},
        );
      }),
    [queryClient],
  );

  const { data: chats } = useQuery({ ...chatsQuery, enabled: !inDesktop });
  const seen = useRef<ReadonlyMap<string, number> | null>(null);
  // Not one that landed while the tab was hidden, which its return would play late, out of its
  // moment: hidden, the tab keeps no chats to compare, and its first read back in view keeps them.
  useEffect(() => {
    if (inDesktop) return;
    const forget = () => {
      if (document.visibilityState !== "visible") seen.current = null;
    };
    document.addEventListener("visibilitychange", forget);
    return () => document.removeEventListener("visibilitychange", forget);
  }, [inDesktop]);
  useEffect(() => {
    if (inDesktop || chats === undefined || document.visibilityState !== "visible") return;
    const before = seen.current;
    seen.current = new Map(chats.map((chat) => [chat.id, chat.lastSeq]));
    if (before === null || quiet.current) return;
    for (const chat of chats) {
      const after = before.get(chat.id);
      if (after === undefined || chat.lastSeq <= after) continue;
      readChat(chat.id, undefined, after).then(
        ({ events }) => {
          if (!quiet.current) play(chat.id, askedToPlay(events));
        },
        () => {},
      );
    }
  }, [chats, inDesktop]);

  return null;
}
