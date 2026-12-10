import { displayOf, waitWhileTypingOf } from "@eidolon/chat";
import { useLingui } from "@lingui/react/macro";
import { useIsFocused, useIsPreview, useLocalSearchParams, useRouter } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { findNodeHandle, Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { nextUp } from "@/features/chats/group";
import { chatItems, displayedItems } from "@/features/chats/items";
import { useMarkRead } from "@/features/chats/queries";
import { callOn, liveRows } from "@/features/chats/stream";
import { useChat } from "@/features/chats/use-chat";
import { useChatTasks } from "@/features/tasks/use-chat-tasks";
import { ApiError } from "@/lib/api";
import { signalTyping } from "@/lib/chats";
import { ChatLog, type ChatLogRef } from "~/components/chat/ChatLog";
import { Composer } from "~/components/chat/Composer";
import { LinkBanner } from "~/components/LinkBanner";
import { useLocked } from "~/components/LockGate";
import { ChatAvatar } from "~/components/PersonaAvatar";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { useAppActive } from "~/hooks/useAppActive";
import { useAskToDeleteChat } from "~/hooks/useAskToDeleteChat";
import { useChatSummary } from "~/hooks/useChatSummary";
import { callStore, startCall } from "~/lib/call/call";
import { inform } from "~/lib/confirm";
import { chatTitle, usePersonas } from "~/lib/personas";
import { dismissFor, setSeeing } from "~/lib/push/respond";
import { useStore } from "~/lib/store";
import { activeHostId } from "~/lib/subspace/hosts";
import { attachScrollEdgeElements } from "../../../modules/eidolon-ui";

const NO_TASKS: ReadonlySet<string> = new Set();

export default function Chat() {
  const { t } = useLingui();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const personas = usePersonas();
  // The message box floats over the log, which keeps this much room under its last line.
  const [boxHeight, setBoxHeight] = useState(0);
  const log = useRef<ChatLogRef>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  // What the owner is reading needs no notification, and clears the ones it already has.
  const focused = useIsFocused();
  // A long press on the chat list shows this page as a preview: a look, not a visit. Nor is a
  // page under App Lock's cover seen.
  const preview = useIsPreview();
  const locked = useLocked();
  const watching = useAppActive() && focused && !preview && !locked;
  useEffect(() => {
    if (!watching) return;
    setSeeing(id);
    void dismissFor(activeHostId(), id);
    return () => setSeeing(null);
  }, [watching, id]);
  // UIKit's bar is drawn over the page: 44 points under the status bar.
  const headerHeight = useSafeAreaInsets().top + 44;
  const { chat, listed, events, summary, participants } = useChatSummary(id);
  const serverCall = chat.data === undefined ? null : callOn(chat.data);
  const inCall = serverCall !== null;
  // This phone's own call, in this chat or another: one call at a time.
  const onCall = useStore(
    callStore,
    (state) => state.phase.name !== "idle" && state.phase.name !== "ended",
  );
  const mine = useStore(callStore, (state) => state.target?.chat === id) && onCall;
  // Only what the owner saw is read: the app keeps running behind others, where her next line
  // must still count as unread, or the computer sends no notification for it.
  useMarkRead(id, events, watching && !chat.isFetching && !chat.isError, listed?.unread ?? 0);
  const tasks = useChatTasks(id, events);
  // Her voice messages keep quiet during a call, this phone's in any chat or one in this chat, and
  // under App Lock's cover.
  const turns = useChat(
    id,
    inCall,
    tasks.awaitingReport,
    inCall || onCall || locked,
    listed?.active ?? false,
    listed?.lastSeq ?? 0,
  );
  const display = chat.data === undefined ? null : (displayOf(events) ?? chat.data.defaultDisplay);
  // Focus hides her task cards but the one waiting on the owner, which a notification leads here.
  const waiting = tasks.bar === null ? NO_TASKS : new Set([tasks.bar.task.id]);
  const items = displayedItems(chatItems(events), display, waiting, "drop");
  const times = new Map(events.map((event) => [event.seq, event.at]));
  const rows = liveRows(turns.live, inCall, "drop");
  const writer = turns.live.turn?.persona ?? nextUp(events);
  const typing = () => {
    // A lost signal only lets the answer start sooner.
    signalTyping(id).catch(() => {});
  };

  const group = participants.length > 1;
  const [only] = participants;
  // A group call's host, who hears the owner: the first whose calls are on, as the server asks.
  const host =
    participants.find((persona) => !chat.data?.disabledCallPersonas?.includes(persona)) ?? only;
  const title = chatTitle(
    { title: summary?.title ?? listed?.title ?? null, participants },
    personas,
  );
  const missing = chat.error instanceof ApiError && chat.error.status === 404;
  const openSettings = () => router.push({ pathname: "/chat/settings", params: { id } });
  const openPhoto = (uri: string) => router.push({ pathname: "/viewer", params: { uri } });
  const askToDelete = useAskToDeleteChat(() => router.back());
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
    // This phone calls a group all at once, which the server refuses for these.
    if (group && !chat.data.groupCall) {
      return t`Someone here talks through a realtime model or has speech turned off, so they can't all join one call.`;
    }
    return null;
  };

  return (
    <Screen
      title={title}
      back
      titleView={
        <Touchable
          testID="chat-title"
          accessibilityRole="button"
          accessibilityLabel={t`Chat Settings`}
          onPress={openSettings}
          className="flex-row items-center gap-2"
        >
          <ChatAvatar participants={participants} size={30} />
          <Text variant="headline" numberOfLines={1} className="max-w-48">
            {title}
          </Text>
        </Touchable>
      }
      items={[
        {
          icon: "call",
          label: mine ? t`Return to Call` : t`Call`,
          disabled: chat.data === undefined || ((onCall || inCall) && !mine),
          onPress: () => {
            if (mine) {
              router.push("/call");
              return;
            }
            const blocked = callBlock();
            if (blocked !== null) {
              void inform(t`Can't Call Yet`, blocked);
              return;
            }
            if (host === undefined) return;
            void startCall({ chat: id, persona: host, group, title });
            router.push("/call");
          },
        },
        {
          icon: "more",
          label: t`More`,
          menu: [
            { icon: "settings", label: t`Chat Settings`, onPress: openSettings },
            {
              icon: "trash",
              label: t`Delete Chat`,
              destructive: true,
              onPress: () => askToDelete(id, title),
            },
          ],
        },
      ]}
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
          // The keyboard's room is this page's padding, which an overlay ignores: the box is laid
          // out against a view inside it.
          <View className="flex-1">
            <ChatLog
              chat={id}
              items={items}
              live={rows}
              writer={writer}
              group={group}
              personas={personas}
              times={times}
              ref={log}
              topInset={Platform.OS === "ios" ? headerHeight : 0}
              bottomInset={boxHeight}
              autoPlay={turns.autoPlay}
              onAutoPlayEnded={turns.autoPlayEnded}
              onOpenPhoto={openPhoto}
            />
            {/* Over the log, which scrolls beneath it; a preview is only for reading. */}
            {preview ? null : (
              <View
                ref={box}
                // A real view, for iOS to know it as the bar over the log's bottom edge.
                collapsable={false}
                className="absolute inset-x-0 bottom-0"
                onLayout={(event) => {
                  setBoxHeight(event.nativeEvent.layout.height);
                  const boxTag = findNodeHandle(box.current);
                  const logTag = findNodeHandle(log.current?.getNativeScrollRef() ?? null);
                  if (boxTag != null && logTag != null) {
                    attachScrollEdgeElements(boxTag, logTag, "bottom");
                  }
                }}
              >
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
                  onTyping={group && waitWhileTypingOf(events) ? typing : undefined}
                />
              </View>
            )}
          </View>
        )}
      </KeyboardAvoidingView>
    </Screen>
  );
}
