import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Alert, FlatList, View } from "react-native";
import { previewText } from "@/features/chats/items";
import { chatsQuery, useDeleteChat } from "@/features/chats/queries";
import type { LocalChatSummary } from "@/lib/chats";
import { LinkBanner } from "~/components/LinkBanner";
import { ChatAvatar } from "~/components/PersonaAvatar";
import { IconButton } from "~/components/ui/Button";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { type Personas, usePersonas } from "~/lib/personas";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";
import { listTime } from "~/lib/time";

/** A chat's title: its own, else her name, else the group's names. */
export function chatTitle(
  chat: Pick<LocalChatSummary, "title" | "participants">,
  personas: Personas,
): string {
  return chat.title ?? chat.participants.map((id) => personas.name(id)).join(", ");
}

function ChatRow({ chat, personas }: { chat: LocalChatSummary; personas: Personas }) {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const remove = useDeleteChat(() => {});
  const title = chatTitle(chat, personas);
  const preview = chat.active && !chat.lastText ? t`Writing…` : previewText(chat.lastText ?? "");
  return (
    <Touchable
      testID={`chat-${chat.id}`}
      onPress={() => router.push({ pathname: "/chat/[id]", params: { id: chat.id } })}
      onLongPress={() =>
        Alert.alert(title, undefined, [
          { text: t`Cancel`, style: "cancel" },
          { text: t`Delete Chat`, style: "destructive", onPress: () => remove.mutate(chat.id) },
        ])
      }
      accessibilityRole="button"
      className="flex-row items-center gap-3 px-edge py-2.5"
    >
      <ChatAvatar participants={chat.participants} size={52} />
      <View className="flex-1 gap-0.5">
        <View className="flex-row items-baseline gap-2">
          <Text variant="headline" numberOfLines={1} className="flex-1">
            {title}
          </Text>
          <Text variant="footnote" tone={chat.unread > 0 ? "primary" : "muted"}>
            {listTime(chat.updatedAt, i18n)}
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Text variant="subhead" tone="muted" numberOfLines={2} className="flex-1">
            {preview}
          </Text>
          {chat.unread > 0 ? (
            <View className="min-w-5 items-center rounded-full bg-primary px-1.5">
              <Text variant="caption" className="font-semibold text-on-primary">
                {chat.unread > 99 ? "99+" : chat.unread}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </Touchable>
  );
}

export default function Chats() {
  const { t } = useLingui();
  const router = useRouter();
  const connected = useStore(linkStore, (link) => link.status === "connected");
  const chats = useQuery({ ...chatsQuery, enabled: connected });
  const personas = usePersonas();
  return (
    <Screen
      title={t`Chats`}
      large
      back={false}
      actions={
        <IconButton
          testID="new-chat"
          icon="compose"
          label={t`New Chat`}
          onPress={() => router.push("/chat/new")}
        />
      }
    >
      <FlatList
        testID="chat-list"
        data={chats.data ?? []}
        keyExtractor={(chat) => chat.id}
        renderItem={({ item }) => <ChatRow chat={item} personas={personas} />}
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={<LinkBanner />}
        ListEmptyComponent={
          chats.data === undefined ? (
            connected ? (
              <LoadingState />
            ) : undefined
          ) : (
            <EmptyState
              icon="chats"
              title={t`No Chats Yet`}
              body={t`Start one, and she'll say hello.`}
            />
          )
        }
        contentContainerClassName="pb-8"
      />
    </Screen>
  );
}
