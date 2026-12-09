import { type ChatEvent, displayOf, summarize } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Alert, Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { nextUp } from "@/features/chats/group";
import { chatItems, displayedItems } from "@/features/chats/items";
import { chatQuery, chatsQuery, useMarkRead } from "@/features/chats/queries";
import { callOn, liveRows } from "@/features/chats/stream";
import { useChat } from "@/features/chats/use-chat";
import { useChatTasks } from "@/features/tasks/use-chat-tasks";
import { ApiError } from "@/lib/api";
import { signalTyping } from "@/lib/chats";
import { ChatLog } from "~/components/chat/ChatLog";
import { Composer } from "~/components/chat/Composer";
import { LinkBanner } from "~/components/LinkBanner";
import { IconButton } from "~/components/ui/Button";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { useAppActive } from "~/hooks/useAppActive";
import { callStore, startCall } from "~/lib/call/call";
import { usePersonas } from "~/lib/personas";
import { dismissFor, setSeeing } from "~/lib/push/respond";
import { useStore } from "~/lib/store";
import { activeHostId } from "~/lib/subspace/hosts";

const NO_EVENTS: readonly ChatEvent[] = [];
const NO_TASKS: ReadonlySet<string> = new Set();

export default function Chat() {
  const { t } = useLingui();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const personas = usePersonas();
  // What the owner is reading needs no notification, and clears the ones it already has.
  const [onScreen, setOnScreen] = useState(false);
  const watching = useAppActive() && onScreen;
  useFocusEffect(
    useCallback(() => {
      setSeeing(id);
      setOnScreen(true);
      void dismissFor(activeHostId(), id);
      return () => {
        setSeeing(null);
        setOnScreen(false);
      };
    }, [id]),
  );
  // UIKit's bar is drawn over the page: 44 points under the status bar.
  const headerHeight = useSafeAreaInsets().top + 44;
  const chat = useQuery(chatQuery(id));
  const chats = useQuery(chatsQuery);
  const listed = chats.data?.find((entry) => entry.id === id);
  const serverCall = chat.data === undefined ? null : callOn(chat.data);
  const inCall = serverCall !== null;
  const events = chat.data?.events;
  // Only what the owner saw is read: the app keeps running behind others, where her next line
  // must still count as unread, or the computer sends no notification for it.
  useMarkRead(id, events, watching && !chat.isFetching && !chat.isError, listed?.unread ?? 0);
  const tasks = useChatTasks(id, events ?? NO_EVENTS);
  const turns = useChat(
    id,
    inCall,
    tasks.awaitingReport,
    inCall,
    listed?.active ?? false,
    listed?.lastSeq ?? 0,
  );
  const display =
    chat.data === undefined ? null : (displayOf(events ?? NO_EVENTS) ?? chat.data.defaultDisplay);
  const items = useMemo(
    () => displayedItems(chatItems(events ?? NO_EVENTS), display, NO_TASKS, "drop"),
    [events, display],
  );
  const header = chat.data?.header;
  const summary = useMemo(
    () => (header === undefined ? null : summarize(header, events ?? NO_EVENTS)),
    [header, events],
  );
  const rows = useMemo(() => liveRows(turns.live, inCall, "drop"), [turns.live, inCall]);
  const writer = turns.live.turn?.persona ?? nextUp(events ?? NO_EVENTS);
  const typing = useCallback(() => {
    // A lost signal only lets the answer start sooner.
    signalTyping(id).catch(() => {});
  }, [id]);
  // This phone's own call, in this chat or another: one call at a time.
  const onCall = useStore(
    callStore,
    (state) => state.phase.name !== "idle" && state.phase.name !== "ended",
  );
  const mine = useStore(callStore, (state) => state.target?.chat === id) && onCall;

  const participants = summary?.participants ?? listed?.participants ?? [];
  const group = participants.length > 1;
  const [only] = participants;
  const title =
    summary?.title ??
    listed?.title ??
    participants.map((persona) => personas.name(persona)).join(", ");
  const missing = chat.error instanceof ApiError && chat.error.status === 404;
  /** Why a call can't start from this chat, or null when it can. */
  const callBlock = (): string | null => {
    if (chat.data === undefined) return null;
    if (chat.data.callsOff) {
      return group
        ? t`Voice calls are turned off for everyone in this chat.`
        : t`Voice calls are turned off in her settings.`;
    }
    if (chat.data.missingCallKeys.length > 0) {
      return t`A call needs a key for each provider she uses. Add them in Settings on your computer.`;
    }
    return null;
  };

  return (
    <Screen
      title={title}
      back
      actions={
        <>
          <IconButton
            testID="chat-call"
            icon="call"
            label={mine ? t`Return to Call` : t`Call`}
            disabled={chat.data === undefined || (onCall && !mine) || (inCall && !mine)}
            onPress={() => {
              if (mine) {
                router.push("/call");
                return;
              }
              const blocked = callBlock();
              if (blocked !== null) {
                Alert.alert(t`Can't Call Yet`, blocked);
                return;
              }
              const host = only ?? participants[0];
              if (host === undefined) return;
              void startCall({ chat: id, persona: host, group, title });
              router.push("/call");
            }}
          />
          <IconButton
            testID="chat-menu"
            icon="more"
            label={t`Chat Settings`}
            onPress={() => router.push({ pathname: "/chat/settings", params: { id } })}
          />
        </>
      }
    >
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {chat.data === undefined ? (
          <View
            className="flex-1 justify-center"
            style={{ paddingTop: Platform.OS === "ios" ? headerHeight : 0 }}
          >
            <LinkBanner />
            {missing ? (
              <EmptyState
                icon="chats"
                title={t`This Chat Is Gone`}
                body={t`It was deleted on another device.`}
              />
            ) : (
              <LoadingState />
            )}
          </View>
        ) : (
          <>
            <ChatLog
              chat={id}
              items={items}
              live={rows}
              writer={writer}
              group={group}
              personas={personas}
              topInset={Platform.OS === "ios" ? headerHeight : 0}
              autoPlay={turns.autoPlay}
              onAutoPlayEnded={turns.autoPlayEnded}
              onOpenPhoto={(uri) => router.push({ pathname: "/viewer", params: { uri } })}
            />
            <LinkBanner />
            <Composer
              chat={id}
              placeholder={
                group || only === undefined
                  ? t`Message everyone`
                  : t`Message ${personas.name(only)}`
              }
              busy={turns.busy}
              disabled={inCall}
              onSend={turns.send}
              onSendVoice={chat.data.hearingRefusal === null ? turns.sendVoice : undefined}
              onStop={turns.stop}
              onTyping={group ? typing : undefined}
            />
          </>
        )}
      </KeyboardAvoidingView>
    </Screen>
  );
}
