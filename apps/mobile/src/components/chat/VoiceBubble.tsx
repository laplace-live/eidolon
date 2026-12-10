import { useLingui } from "@lingui/react/macro";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import type { AudioAttachment } from "@/features/chats/items";
import { claimPlayback, releasePlayback } from "@/features/chats/voice";
import { formatDuration } from "@/lib/format";
import { useLocked } from "~/components/LockGate";
import { Icon } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import { useChatFile } from "./Attachment";
import { bubbleShape, type Place } from "./Bubble";

export interface VoiceBubbleProps {
  chat: string;
  voice: AudioAttachment;
  mine: boolean;
  /** Where it stands in a run of one speaker's lines (ChatLog). */
  place: Place;
  /** Plays on its own once its file is here, as her reply to a line sent from this phone does. */
  autoPlay?: boolean;
  /** It stopped: `next` says whether the next one waiting may play. */
  onAutoPlayEnded?(next: boolean): void;
}

/** A voice message: play and pause, how far it is, how long it runs. One plays at a time. */
export function VoiceBubble({
  chat,
  voice,
  mine,
  place,
  autoPlay,
  onAutoPlayEnded,
}: VoiceBubbleProps) {
  const { t } = useLingui();
  const colors = useColors();
  const file = useChatFile(chat, voice.name);
  const player = useAudioPlayer(file.data ?? null);
  const status = useAudioPlayerStatus(player);
  const locked = useLocked();
  const handle = useRef({ pause: () => player.pause() });
  const auto = useRef({ started: false, told: false });
  /** Tells the chat once that the message it played on its own is done. */
  const tellEnded = useCallback(
    (next: boolean) => {
      if (!auto.current.started || auto.current.told) return;
      auto.current.told = true;
      onAutoPlayEnded?.(next);
    },
    [onAutoPlayEnded],
  );
  // The source's arrival makes a new player, which a pause from another message must reach. Such a
  // pause ends what played on its own as a pause by hand does, or the chat would wait on it.
  useEffect(() => {
    handle.current.pause = () => {
      player.pause();
      tellEnded(false);
    };
  }, [player, tellEnded]);

  const play = () => {
    if (status.didJustFinish || (status.duration > 0 && status.currentTime >= status.duration)) {
      void player.seekTo(0);
    }
    claimPlayback(handle.current);
    player.play();
  };

  useEffect(() => {
    if (!autoPlay || auto.current.started || !file.data || !status.isLoaded) return;
    auto.current.started = true;
    claimPlayback(handle.current);
    player.play();
  }, [autoPlay, file.data, status.isLoaded, player]);

  // A file the computer can't give or a clip that can't play is passed over, as one played through.
  useEffect(() => {
    if (!autoPlay || (!file.isError && !status.error)) return;
    auto.current.started = true;
    tellEnded(true);
  }, [autoPlay, file.isError, status.error, tellEnded]);

  // The system resumes on return what it paused when the app went behind: under App Lock's cover,
  // her voice waits.
  useEffect(() => {
    if (locked && status.playing) player.pause();
  }, [locked, status.playing, player]);

  useEffect(() => {
    if (!status.didJustFinish) return;
    releasePlayback(handle.current);
    tellEnded(true);
  }, [status.didJustFinish, tellEnded]);

  useEffect(() => {
    const held = handle.current;
    return () => releasePlayback(held);
  }, []);

  const ink = mine ? colors.onBubble : colors.onSurface;
  const total = (voice.durationMs ?? status.duration * 1000) || 0;
  const shown = status.playing || status.currentTime > 0 ? status.currentTime * 1000 : total;
  return (
    <Touchable
      testID="voice-bubble"
      accessibilityRole="button"
      accessibilityLabel={status.playing ? t`Pause` : t`Play Voice Message`}
      disabled={!file.data}
      onPress={() => {
        if (status.playing) {
          player.pause();
          // A pause by hand keeps the ones waiting from starting after it.
          tellEnded(false);
        } else play();
      }}
      className={`flex-row items-center gap-2.5 py-2 pr-4 pl-2 ${mine ? "self-end bg-bubble" : "self-start bg-surface-container-high"}`}
      style={bubbleShape(mine, place)}
    >
      <View
        className="size-8 items-center justify-center rounded-full"
        style={{
          backgroundColor: mine ? alpha(colors.onBubble, 0.2) : colors.surfaceContainerHighest,
        }}
      >
        {file.data ? (
          <Icon name={status.playing ? "pause" : "play"} size={15} color={ink} />
        ) : (
          <Spinner size="small" color={ink} />
        )}
      </View>
      <Icon name="waveform" size={18} color={ink} />
      <Text variant="subhead" style={{ color: ink, fontVariant: ["tabular-nums"] }}>
        {formatDuration(shown / 1000)}
      </Text>
    </Touchable>
  );
}
