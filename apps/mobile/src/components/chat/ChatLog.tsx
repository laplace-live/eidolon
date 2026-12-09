import type { ParticipantId } from "@eidolon/chat";
import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { FlatList, findNodeHandle, Platform, View } from "react-native";
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { type ChatItem, herRuns, itemKey, saidBy } from "@/features/chats/items";
import { toolState } from "@/features/chats/labels";
import type { LiveRow } from "@/features/chats/stream";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Icon } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { useColors } from "~/hooks/useColors";
import type { Personas } from "~/lib/personas";
import { clock } from "~/lib/time";
import { hideScrollEdgeEffects } from "../../../modules/eidolon-ui";
import { FileChip, Photos } from "./Attachment";
import { Bubble, bubbleShape, type Place } from "./Bubble";
import { herText } from "./HerText";
import { TaskCard } from "./TaskCard";
import { VoiceBubble } from "./VoiceBubble";

type Row =
  | {
      readonly key: string;
      readonly item: ChatItem;
      readonly place: Place;
      /** Shown above the line, where enough time passed since the one before. */
      readonly stamp: string | null;
    }
  | { readonly key: string; readonly live: LiveRow };

export interface ChatLogProps {
  chat: string;
  items: readonly ChatItem[];
  live: readonly LiveRow[];
  /** When each stored line was written, by its seq. */
  times: ReadonlyMap<number, number>;
  /** Who is writing, or next to: names the thinking and streaming rows in a group. */
  writer: ParticipantId | null;
  group: boolean;
  personas: Personas;
  /** Room for a bar drawn over the log's top. */
  topInset: number;
  /** The height of the message box drawn over the log's bottom, which the last line clears. */
  bottomInset: number;
  /** The seq of her voice message to play now on its own; null for none. */
  autoPlay: number | null;
  onAutoPlayEnded(next: boolean): void;
  onOpenPhoto(uri: string): void;
}

/** Lines this far apart get the time between them. */
const STAMP_GAP_MS = 15 * 60_000;
/** In a group, her lines stand clear of the edge by her picture's width. */
const AVATAR = 28;

/** A line of the log that isn't anyone's words: a call's start, a failure, the time. */
function Note({ children }: { children: ReactNode }) {
  return (
    <View className="my-2 flex-row items-center justify-center gap-1.5 self-center rounded-full bg-surface-container px-3 py-1">
      {children}
    </View>
  );
}

/** A day and time as a chat's log names them: the time today, the weekday this week, else the date. */
export function stampText(at: number, i18n: I18n, now = Date.now()): string {
  const date = new Date(at);
  const time = i18n.date(date, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  const day =
    now - at < 6 * 86_400_000
      ? i18n.date(date, { weekday: "long" })
      : i18n.date(date, { month: "short", day: "numeric" });
  return `${day} ${time}`;
}

function placeOf(items: readonly ChatItem[], index: number, breakBefore: boolean): Place {
  const who = saidBy(items[index]);
  const joinsBefore =
    !breakBefore && index > 0 && who !== undefined && saidBy(items[index - 1]) === who;
  const joinsAfter = who !== undefined && saidBy(items[index + 1]) === who;
  if (joinsBefore) return joinsAfter ? "middle" : "last";
  return joinsAfter ? "first" : "single";
}

function ItemRow({
  chat,
  item,
  place,
  group,
  personas,
  autoPlay,
  onAutoPlayEnded,
  onOpenPhoto,
}: {
  chat: string;
  item: ChatItem;
  place: Place;
  group: boolean;
  personas: Personas;
  autoPlay: boolean;
  onAutoPlayEnded(next: boolean): void;
  onOpenPhoto(uri: string): void;
}) {
  const { t } = useLingui();
  const colors = useColors();
  // A run's lines sit close; the next speaker's stand apart.
  const gap = place === "single" || place === "first" ? "mt-2.5" : "mt-0.5";
  switch (item.kind) {
    case "user":
      return (
        <View className={`gap-1 px-edge ${gap}`}>
          {item.files?.some((file) => file.kind === "image") ? (
            <View className="items-end">
              <Photos
                chat={chat}
                files={item.files.filter((file) => file.kind === "image")}
                onOpen={onOpenPhoto}
              />
            </View>
          ) : null}
          {item.files
            ?.filter((file) => file.kind === "file")
            .map((file) => (
              <FileChip key={file.name} file={file} />
            ))}
          {item.voice ? <VoiceBubble chat={chat} voice={item.voice} mine place={place} /> : null}
          {item.voice && item.text !== "" ? (
            <Text variant="footnote" tone="muted" className="max-w-[78%] self-end text-right">
              {item.text}
            </Text>
          ) : null}
          {item.voice ? null : item.text !== "" ? (
            <Bubble mine place={place}>
              <Text selectable tone="onBubble" testID="my-line">
                {item.text}
              </Text>
            </Bubble>
          ) : null}
        </View>
      );
    case "persona": {
      const runs = herRuns(item.text, "drop");
      const named = group && (place === "single" || place === "first");
      const pictured = group && (place === "single" || place === "last");
      return (
        <View className={`flex-row items-end gap-2 px-edge ${gap}`}>
          {group ? (
            <View style={{ width: AVATAR }}>
              {pictured ? <PersonaAvatar id={item.persona} size={AVATAR} /> : null}
            </View>
          ) : null}
          <View className="flex-1 gap-1">
            {named ? (
              <Text variant="footnote" tone="muted" className="ml-3.5 font-medium">
                {personas.name(item.persona)}
              </Text>
            ) : null}
            {item.images.length > 0 ? (
              <Photos chat={chat} files={item.images} onOpen={onOpenPhoto} />
            ) : null}
            {item.voice ? (
              <VoiceBubble
                chat={chat}
                voice={item.voice}
                mine={false}
                place={place}
                autoPlay={autoPlay}
                onAutoPlayEnded={onAutoPlayEnded}
              />
            ) : null}
            {runs ? (
              item.voice ? (
                <Text variant="footnote" tone="muted" className="ml-3.5 max-w-[78%]">
                  {herText(runs)}
                </Text>
              ) : (
                <Bubble mine={false} place={place}>
                  <Text selectable testID="her-line">
                    {herText(runs)}
                  </Text>
                </Bubble>
              )
            ) : null}
            {item.interrupted ? (
              <Text variant="caption" tone="muted" className="ml-3.5">{t`Interrupted`}</Text>
            ) : null}
            {item.cutOff ? (
              <Text variant="caption" tone="muted" className="ml-3.5">
                {item.cutOff === "refusal"
                  ? t`Her model refused to go on.`
                  : t`Her reply was cut off at its length limit.`}
              </Text>
            ) : null}
            {item.sentAsText ? (
              <Text
                variant="caption"
                tone="muted"
                className="ml-3.5"
              >{t`Her voice couldn't be made, so this stayed text.`}</Text>
            ) : null}
          </View>
        </View>
      );
    }
    case "failed":
      return (
        <Note>
          <Icon name="error" size={14} color={colors.error} />
          <Text variant="footnote" tone="error" className="shrink">
            {t`${personas.name(item.persona)} couldn't answer.`}
          </Text>
        </Note>
      );
    case "call":
      return (
        <Note>
          <Icon name="call" size={12} color={colors.onSurfaceVariant} />
          <Text variant="footnote" tone="muted">
            {item.edge === "started"
              ? t`Call started`
              : item.durationMs === null
                ? t`Call ended`
                : t`Call ended · ${clock(item.durationMs)}`}
          </Text>
        </Note>
      );
    case "task":
      return <TaskCard chat={chat} id={item.task} />;
  }
}

const DOT_MS = 380;

function Dot({ index, color }: { index: number; color: string }) {
  const lift = useSharedValue(0);
  useEffect(() => {
    lift.set(
      withDelay(
        index * 140,
        withRepeat(
          withSequence(
            withTiming(1, { duration: DOT_MS, easing: Easing.out(Easing.quad) }),
            withTiming(0, { duration: DOT_MS, easing: Easing.in(Easing.quad) }),
            withTiming(0, { duration: DOT_MS }),
          ),
          -1,
        ),
      ),
    );
  }, [index, lift]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.35 + lift.get() * 0.65,
    transform: [{ translateY: -3 * lift.get() }],
  }));
  return (
    <Animated.View
      style={[{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color }, style]}
    />
  );
}

/** She is thinking: three dots that rise in turn. */
function Thinking() {
  const colors = useColors();
  return (
    <View
      testID="thinking"
      className="self-start bg-surface-container-high px-4"
      style={[bubbleShape(false, "single"), { paddingVertical: Platform.OS === "ios" ? 13 : 14 }]}
    >
      <View className="flex-row items-center gap-1">
        {[0, 1, 2].map((dot) => (
          <Dot key={dot} index={dot} color={colors.onSurfaceVariant} />
        ))}
      </View>
    </View>
  );
}

function LiveItem({
  row,
  writer,
  group,
  personas,
}: {
  row: LiveRow;
  writer: ParticipantId | null;
  group: boolean;
  personas: Personas;
}) {
  const { t, i18n } = useLingui();
  /** Her line on its way, beside her picture and under her name in a group. */
  const hers = (bubble: ReactNode) => (
    <View className="mt-2.5 flex-row items-end gap-2 px-edge">
      {group ? (
        <View style={{ width: AVATAR }}>
          {writer ? <PersonaAvatar id={writer} size={AVATAR} /> : null}
        </View>
      ) : null}
      <View className="flex-1 gap-1">
        {group && writer ? (
          <Text variant="footnote" tone="muted" className="ml-3.5 font-medium">
            {personas.name(writer)}
          </Text>
        ) : null}
        {bubble}
      </View>
    </View>
  );
  switch (row.kind) {
    case "streamed": {
      const runs = herRuns(row.text, "drop");
      return hers(
        <Bubble mine={false} place="single">
          <Text testID="her-streaming">{runs ? herText(runs) : null}</Text>
        </Bubble>,
      );
    }
    case "tool":
      return (
        <View className="mt-2 flex-row items-center gap-2 px-edge py-1">
          <Spinner size="small" />
          <Text variant="subhead" tone="muted">
            {i18n._(toolState(row.tool))}
          </Text>
        </View>
      );
    case "pending":
      return (
        <Animated.View entering={FadeInDown.duration(180)} className="mt-2.5 gap-1 px-edge">
          {row.line.failed ? (
            <View
              className="max-w-[78%] self-end bg-error-container px-3.5 py-2"
              style={bubbleShape(true, "single")}
            >
              <Text tone="onErrorContainer">
                {row.line.voice ? t`Voice message` : row.line.text}
              </Text>
            </View>
          ) : (
            <Bubble mine place="single" faded>
              <Text tone="onBubble">{row.line.voice ? t`Voice message` : row.line.text}</Text>
            </Bubble>
          )}
          {row.line.failed ? (
            <Text variant="caption" tone="error" className="self-end">{t`Not sent`}</Text>
          ) : null}
        </Animated.View>
      );
    case "thinking":
      return hers(<Thinking />);
  }
}

/** The chat's lines, newest at the bottom, with whatever is on its way below them. */
export function ChatLog({
  chat,
  items,
  live,
  times,
  writer,
  group,
  personas,
  topInset,
  bottomInset,
  autoPlay,
  onAutoPlayEnded,
  onOpenPhoto,
}: ChatLogProps) {
  const { i18n } = useLingui();
  // The list is inverted, so it stays at the newest line as lines arrive and the keyboard opens.
  const rows = useMemo<Row[]>(() => {
    let last: number | null = null;
    const stored: Row[] = items.map((item, index) => {
      const at = times.get(item.seq);
      const stamped =
        at !== undefined &&
        (last === null ||
          at - last > STAMP_GAP_MS ||
          new Date(at).toDateString() !== new Date(last).toDateString());
      if (at !== undefined) last = at;
      return {
        key: itemKey(item),
        item,
        place: placeOf(items, index, stamped),
        stamp: stamped && at !== undefined ? stampText(at, i18n) : null,
      };
    });
    const coming: Row[] = live.map((row, index) => ({
      key: `live-${row.kind}-${row.kind === "pending" ? row.line.key : index}`,
      live: row,
    }));
    return [...stored, ...coming].reverse();
  }, [items, live, times, i18n]);
  const list = useRef<FlatList<Row>>(null);
  useEffect(() => {
    const tag = findNodeHandle(list.current);
    if (tag != null) hideScrollEdgeEffects(tag);
  }, []);
  return (
    <FlatList
      ref={list}
      testID="chat-log"
      inverted
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={({ item: row }) =>
        "live" in row ? (
          <LiveItem row={row.live} writer={writer} group={group} personas={personas} />
        ) : (
          <View>
            {row.stamp ? (
              <Text variant="caption" tone="muted" className="mt-4 mb-1 text-center font-medium">
                {row.stamp}
              </Text>
            ) : null}
            <ItemRow
              chat={chat}
              item={row.item}
              place={row.place}
              group={group}
              personas={personas}
              autoPlay={autoPlay !== null && row.item.seq === autoPlay}
              onAutoPlayEnded={onAutoPlayEnded}
              onOpenPhoto={onOpenPhoto}
            />
          </View>
        )
      }
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      // Inverted: the list's top padding is the room under its newest line.
      contentContainerStyle={{ paddingTop: bottomInset + 8, paddingBottom: topInset + 8 }}
      className="flex-1"
    />
  );
}
