import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, Platform, RefreshControl, View } from "react-native";
import { previewText } from "@/features/chats/items";
import { chatsQuery } from "@/features/chats/queries";
import type { LocalChatSummary } from "@/lib/chats";
import { ChatRowLink } from "~/components/chat/ChatRowLink";
import { LinkBanner } from "~/components/LinkBanner";
import { ChatAvatar } from "~/components/PersonaAvatar";
import { Fab } from "~/components/ui/Fab";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { Text } from "~/components/ui/Text";
import { useAskToDeleteChat } from "~/hooks/useAskToDeleteChat";
import { useColors } from "~/hooks/useColors";
import { errorText } from "~/lib/errors";
import { chatTitle, type Personas, usePersonas } from "~/lib/personas";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";
import { listTime } from "~/lib/time";

const AVATAR = 52;
/** The row's left edge to its text: where the line between rows starts. */
const TEXT_INSET = 16 + 12 + AVATAR + 12;

function ChatRow({ chat, personas }: { chat: LocalChatSummary; personas: Personas }) {
  const { t, i18n } = useLingui();
  const askToDelete = useAskToDeleteChat(() => {});
  const title = chatTitle(chat, personas);
  const writing = chat.active && !chat.lastText;
  const unread = chat.unread > 0;
  return (
    <ChatRowLink
      testID={`chat-${chat.id}`}
      chat={chat.id}
      onDelete={() => askToDelete(chat.id, title)}
    >
      <View className="flex-row items-center py-2 pr-edge">
        {/* The mark of something unread stands before her picture, as the system's lists have it. */}
        <View className="w-7 items-center">
          {unread ? (
            <View testID="chat-unread" className="size-2.5 rounded-full bg-primary" />
          ) : null}
        </View>
        <ChatAvatar participants={chat.participants} size={AVATAR} />
        <View className="ml-3 min-h-[60px] flex-1 justify-center gap-0.5">
          <View className="flex-row items-baseline gap-2">
            <Text variant="headline" numberOfLines={1} className="flex-1">
              {title}
            </Text>
            <Text variant="subhead" tone={unread ? "primary" : "muted"}>
              {listTime(chat.updatedAt, i18n)}
            </Text>
          </View>
          <Text
            variant="subhead"
            tone={writing ? "primary" : unread ? "default" : "muted"}
            numberOfLines={2}
          >
            {writing ? t`Writing…` : previewText(chat.lastText ?? "")}
          </Text>
        </View>
      </View>
    </ChatRowLink>
  );
}

export default function Chats() {
  const { t } = useLingui();
  const router = useRouter();
  const colors = useColors();
  const connected = useStore(linkStore, (link) => link.status === "connected");
  const chats = useQuery(chatsQuery);
  const personas = usePersonas();
  const [sought, setSought] = useState("");
  const [pulled, setPulled] = useState(false);
  // Android's New Chat button shortens to its icon once the list has moved.
  const [atTop, setAtTop] = useState(true);
  const compose = () => router.push("/chat/new");
  const words = sought.trim().toLowerCase();
  const all = chats.data ?? [];
  const shown =
    words === ""
      ? all
      : all.filter(
          (chat) =>
            chatTitle(chat, personas).toLowerCase().includes(words) ||
            (chat.lastText ?? "").toLowerCase().includes(words),
        );
  return (
    <Screen
      title={t`Chats`}
      large
      back={false}
      search={{ placeholder: t`Search`, onChangeText: setSought }}
      // Android starts a chat from the floating button below.
      items={
        Platform.OS === "ios"
          ? [{ icon: "compose", label: t`New Chat`, onPress: compose }]
          : undefined
      }
    >
      <FlatList
        testID="chat-list"
        data={shown}
        keyExtractor={(chat) => chat.id}
        renderItem={({ item }) => <ChatRow chat={item} personas={personas} />}
        ItemSeparatorComponent={Separator}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        onScroll={
          Platform.OS === "android"
            ? (event) => setAtTop(event.nativeEvent.contentOffset.y < 8)
            : undefined
        }
        refreshControl={
          <RefreshControl
            refreshing={pulled}
            tintColor={colors.outline}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surfaceContainerHigh}
            onRefresh={() => {
              // A fetch waits for the link, which the banner above already retries.
              if (!connected) return;
              setPulled(true);
              void chats.refetch().finally(() => setPulled(false));
            }}
          />
        }
        ListHeaderComponent={<LinkBanner />}
        ListEmptyComponent={
          chats.data === undefined ? (
            !connected ? undefined : chats.error ? (
              // Pulling the list down asks again.
              <EmptyState icon="error" title={t(errorText(chats.error))} />
            ) : (
              <LoadingState />
            )
          ) : sought.trim() !== "" ? (
            <EmptyState
              icon="search"
              title={t`No Results`}
              body={t`No chat matches "${sought.trim()}".`}
            />
          ) : (
            <EmptyState
              icon="chats"
              title={t`No Chats Yet`}
              body={t`Start one, and she'll say hello.`}
            />
          )
        }
        contentContainerClassName={Platform.OS === "android" ? "pb-24" : "pb-8"}
      />
      <Fab
        testID="new-chat"
        icon="compose"
        label={t`New Chat`}
        extended={atTop}
        onPress={compose}
      />
    </Screen>
  );
}

function Separator() {
  return <View className="h-px bg-outline-variant" style={{ marginLeft: TEXT_INSET }} />;
}
