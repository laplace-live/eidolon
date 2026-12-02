// Plays her voice messages that asked to as they arrive (autoPlay) and no open chat's bubble took:
// at main's play-voice in the desktop app, from the chat list while a browser tab shows.
import type { ChatEventOf } from "@eidolon/chat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useCallPresence } from "@/features/call/call-context";
import { tellCompanion } from "@/features/companion/chat-facts";
import { chatFilePath, type LocalChatSummary, readChat } from "@/lib/chats";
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
 * Moves on when one is paused short of its end, by the owner's bubble or a call, and when the page
 * leaves a host: those queued before then don't play.
 */
let round = 0;
/** The one playing, which leaving the host stops. */
let current: HTMLAudioElement | null = null;

/** Plays `message`'s audio, which the companion's mouth follows; resolves once it stops. */
function playOne(chat: string, message: Message): Promise<void> {
  const file = message.attachments?.find((each) => each.kind === "audio");
  if (file === undefined || message.speaker.kind !== "persona") return Promise.resolve();
  const audio = new Audio(chatFilePath(chat, file.name));
  current = audio;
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
      if (current === audio) current = null;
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

/** Queues each of chat `chat`'s `asked` that no player has taken, to start if `may` still holds. */
function play(chat: string, asked: readonly Message[], may: () => boolean): void {
  for (const message of asked) {
    if (!takeAskedPlay(chat, message.seq)) continue;
    const queued = round;
    queue = queue.then(() => (queued === round && may() ? playOne(chat, message) : undefined));
  }
}

const lastSeqs = (chats: readonly LocalChatSummary[]): ReadonlyMap<string, number> =>
  new Map(chats.map((chat) => [chat.id, chat.lastSeq]));

/** Mounted in the shell, inside the call's provider, anew for each host the page shows. */
export function VoiceAutoPlay() {
  const { up } = useCallPresence();
  const quiet = useRef(up);
  useEffect(() => {
    quiet.current = up;
  }, [up]);
  const inDesktop = desktop() !== null;
  const queryClient = useQueryClient();
  /** False once it unmounts, leaving its host: a read it started then plays nothing. */
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      round += 1;
      current?.pause();
    };
  }, []);

  useEffect(
    () =>
      subscribePlayVoice((chat, seq) => {
        // The page reads its chats slowly while none runs: show what main saw land with it.
        void queryClient.invalidateQueries({ queryKey: chatsQuery.queryKey, exact: true });
        if (quiet.current) return;
        readChat(chat, undefined, seq - 1).then(
          ({ events }) => {
            const asked = askedToPlay(events).filter((message) => message.seq === seq);
            play(chat, asked, () => live.current && !quiet.current);
          },
          () => {},
        );
      }),
    [queryClient],
  );

  // A browser tab compares each chat list it reads while it shows with the one before. Hidden, it
  // keeps none, and back in view it reads one at once to start from: what landed meanwhile never
  // plays late, and what lands next does.
  const [mountedAt] = useState(Date.now);
  const { data: chats, dataUpdatedAt } = useQuery({ ...chatsQuery, enabled: !inDesktop });
  const seen = useRef<ReadonlyMap<string, number> | null>(null);
  useEffect(() => {
    if (inDesktop) return;
    const restart = () => {
      seen.current = null;
      if (document.visibilityState !== "visible") return;
      queryClient.fetchQuery({ ...chatsQuery, staleTime: 0 }).then(
        (list) => {
          if (seen.current === null && document.visibilityState === "visible") {
            seen.current = lastSeqs(list);
          }
        },
        () => {},
      );
    };
    document.addEventListener("visibilitychange", restart);
    return () => document.removeEventListener("visibilitychange", restart);
  }, [inDesktop, queryClient]);
  useEffect(() => {
    // A list read before this mount is the last host's, which a switch leaves until it reads anew.
    if (inDesktop || chats === undefined || dataUpdatedAt < mountedAt) return;
    if (document.visibilityState !== "visible") return;
    const before = seen.current;
    seen.current = lastSeqs(chats);
    if (before === null || quiet.current) return;
    const may = () => live.current && !quiet.current && document.visibilityState === "visible";
    for (const chat of chats) {
      // A chat made since, by a mod's page say, is read from its start.
      const after = before.get(chat.id) ?? 0;
      if (chat.lastSeq <= after) continue;
      readChat(chat.id, undefined, after).then(
        ({ events }) => play(chat.id, askedToPlay(events), may),
        () => {},
      );
    }
  }, [chats, dataUpdatedAt, mountedAt, inDesktop]);

  return null;
}
