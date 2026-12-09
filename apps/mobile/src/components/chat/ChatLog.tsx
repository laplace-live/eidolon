import type { ParticipantId } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { FlatList, View } from "react-native";
import { type ChatItem, herRuns, itemKey, startsRun } from "@/features/chats/items";
import { toolState } from "@/features/chats/labels";
import type { LiveRow } from "@/features/chats/stream";
import { PersonaAvatar } from "~/components/PersonaAvatar";
import { Icon } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { useColors } from "~/hooks/useColors";
import type { Personas } from "~/lib/personas";
import { clock } from "~/lib/time";
import { FileChip, Photos } from "./Attachment";
import { herText } from "./HerText";
import { TaskCard } from "./TaskCard";
import { VoiceBubble } from "./VoiceBubble";

type Row =
  | { readonly key: string; readonly item: ChatItem; readonly first: boolean }
  | { readonly key: string; readonly live: LiveRow };

export interface ChatLogProps {
  chat: string;
  items: readonly ChatItem[];
  live: readonly LiveRow[];
  /** Who is writing, or next to: names the thinking and streaming rows in a group. */
  writer: ParticipantId | null;
  group: boolean;
  personas: Personas;
  /** Room for a bar drawn over the log's top. */
  topInset: number;
  /** The seq of her voice message to play now on its own; null for none. */
  autoPlay: number | null;
  onAutoPlayEnded(next: boolean): void;
  onOpenPhoto(uri: string): void;
}

function Mine({ children }: { children: React.ReactNode }) {
  return (
    <View className="max-w-[82%] self-end rounded-3xl rounded-br-lg bg-primary px-4 py-2.5">
      {children}
    </View>
  );
}

function Hers({ children }: { children: React.ReactNode }) {
  return (
    <View className="max-w-[86%] self-start rounded-3xl rounded-bl-lg bg-surface-container px-4 py-2.5">
      {children}
    </View>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return (
    <View className="my-1 flex-row items-center justify-center gap-1.5 px-edge">{children}</View>
  );
}

function ItemRow({
  chat,
  item,
  first,
  group,
  personas,
  autoPlay,
  onAutoPlayEnded,
  onOpenPhoto,
}: {
  chat: string;
  item: ChatItem;
  first: boolean;
  group: boolean;
  personas: Personas;
  autoPlay: boolean;
  onAutoPlayEnded(next: boolean): void;
  onOpenPhoto(uri: string): void;
}) {
  const { t } = useLingui();
  const colors = useColors();
  switch (item.kind) {
    case "user":
      return (
        <View className="gap-1 px-edge py-0.5">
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
          {item.voice ? <VoiceBubble chat={chat} voice={item.voice} mine /> : null}
          {item.voice && item.text !== "" ? (
            <Text variant="footnote" tone="muted" className="max-w-[82%] self-end text-right">
              {item.text}
            </Text>
          ) : null}
          {item.voice ? null : item.text !== "" ? (
            <Mine>
              <Text selectable className="text-on-primary">
                {item.text}
              </Text>
            </Mine>
          ) : null}
        </View>
      );
    case "persona": {
      const runs = herRuns(item.text, "drop");
      return (
        <View className="gap-1 px-edge py-0.5">
          {group && first ? (
            <View className="mt-2 flex-row items-center gap-2">
              <PersonaAvatar id={item.persona} size={22} />
              <Text variant="footnote" tone="muted" className="font-medium">
                {personas.name(item.persona)}
              </Text>
            </View>
          ) : null}
          {item.images.length > 0 ? (
            <Photos chat={chat} files={item.images} onOpen={onOpenPhoto} />
          ) : null}
          {item.voice ? (
            <VoiceBubble
              chat={chat}
              voice={item.voice}
              mine={false}
              autoPlay={autoPlay}
              onAutoPlayEnded={onAutoPlayEnded}
            />
          ) : null}
          {runs ? (
            item.voice ? (
              <Text variant="footnote" tone="muted" className="ml-2 max-w-[86%]">
                {herText(runs)}
              </Text>
            ) : (
              <Hers>
                <Text selectable testID="her-line">
                  {herText(runs)}
                </Text>
              </Hers>
            )
          ) : null}
          {item.interrupted ? (
            <Text variant="caption" tone="muted" className="ml-2">{t`Interrupted`}</Text>
          ) : null}
          {item.cutOff ? (
            <Text variant="caption" tone="muted" className="ml-2">
              {item.cutOff === "refusal"
                ? t`Her model refused to go on.`
                : t`Her reply was cut off at its length limit.`}
            </Text>
          ) : null}
          {item.sentAsText ? (
            <Text
              variant="caption"
              tone="muted"
              className="ml-2"
            >{t`Her voice couldn't be made, so this stayed text.`}</Text>
          ) : null}
        </View>
      );
    }
    case "failed":
      return (
        <Quiet>
          <Icon name="error" size={14} color={colors.error} />
          <Text variant="footnote" tone="error" className="shrink">
            {t`${personas.name(item.persona)} couldn't answer.`}
          </Text>
        </Quiet>
      );
    case "call":
      return (
        <Quiet>
          <Icon name="call" size={13} color={colors.onSurfaceVariant} />
          <Text variant="footnote" tone="muted">
            {item.edge === "started"
              ? t`Call started`
              : item.durationMs === null
                ? t`Call ended`
                : t`Call ended · ${clock(item.durationMs)}`}
          </Text>
        </Quiet>
      );
    case "task":
      return <TaskCard chat={chat} id={item.task} />;
  }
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
  const colors = useColors();
  const label =
    group && writer ? (
      <Text variant="footnote" tone="muted" className="mt-2 font-medium">
        {personas.name(writer)}
      </Text>
    ) : null;
  switch (row.kind) {
    case "streamed": {
      const runs = herRuns(row.text, "drop");
      return (
        <View className="gap-1 px-edge py-0.5">
          {label}
          <Hers>
            <Text testID="her-streaming">{runs ? herText(runs) : null}</Text>
          </Hers>
        </View>
      );
    }
    case "tool":
      return (
        <View className="flex-row items-center gap-2 px-edge py-1.5">
          <Spinner size="small" />
          <Text variant="subhead" tone="muted">
            {i18n._(toolState(row.tool))}
          </Text>
        </View>
      );
    case "pending":
      return (
        <View className="gap-1 px-edge py-0.5">
          <View
            className={`max-w-[82%] self-end rounded-3xl rounded-br-lg px-4 py-2.5 ${row.line.failed ? "bg-error-container" : "bg-primary/60"}`}
          >
            <Text className={row.line.failed ? "text-on-error-container" : "text-on-primary"}>
              {row.line.voice ? t`Voice message` : row.line.text}
            </Text>
          </View>
          {row.line.failed ? (
            <Text variant="caption" tone="error" className="self-end">{t`Not sent`}</Text>
          ) : null}
        </View>
      );
    case "thinking":
      return (
        <View className="gap-1 px-edge py-0.5">
          {label}
          <View
            testID="thinking"
            className="self-start rounded-3xl rounded-bl-lg bg-surface-container px-4 py-3"
          >
            <View className="flex-row gap-1">
              {[0, 1, 2].map((dot) => (
                <View
                  key={dot}
                  className="size-2 rounded-full"
                  style={{ backgroundColor: colors.outline }}
                />
              ))}
            </View>
          </View>
        </View>
      );
  }
}

/** The chat's lines, newest at the bottom, with whatever is on its way below them. */
export function ChatLog({
  chat,
  items,
  live,
  writer,
  group,
  personas,
  topInset,
  autoPlay,
  onAutoPlayEnded,
  onOpenPhoto,
}: ChatLogProps) {
  // The list is inverted, so it stays at the newest line as lines arrive and the keyboard opens.
  const rows = useMemo<Row[]>(() => {
    const stored: Row[] = items.map((item, index) => ({
      key: itemKey(item),
      item,
      first: startsRun(items, index),
    }));
    const coming: Row[] = live.map((row, index) => ({
      key: `live-${row.kind}-${row.kind === "pending" ? row.line.key : index}`,
      live: row,
    }));
    return [...stored, ...coming].reverse();
  }, [items, live]);
  return (
    <FlatList
      testID="chat-log"
      inverted
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={({ item: row }) =>
        "live" in row ? (
          <LiveItem row={row.live} writer={writer} group={group} personas={personas} />
        ) : (
          <ItemRow
            chat={chat}
            item={row.item}
            first={row.first}
            group={group}
            personas={personas}
            autoPlay={autoPlay !== null && row.item.seq === autoPlay}
            onAutoPlayEnded={onAutoPlayEnded}
            onOpenPhoto={onOpenPhoto}
          />
        )
      }
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: topInset + 8 }}
      className="flex-1"
    />
  );
}
