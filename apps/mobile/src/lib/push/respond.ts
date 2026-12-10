// What the app does with a notification already on screen: whether one arriving with the app in
// front shows at all, and where a tap on one leads.
import * as Notifications from "expo-notifications";
import { usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { type PushTarget, targetFrom } from "~/lib/push/notice";
import { activeHostId, hostsStore, switchHost } from "~/lib/subspace/hosts";

/** The chat on screen, which needs no notice of what the owner is reading. */
let seeing: string | null = null;

export function setSeeing(chat: string | null): void {
  seeing = chat;
}

/**
 * A notification's target. iOS keeps a remote notification's own fields, the ones the extension
 * wrote among them, on its trigger; a local one's (Android's) are its data.
 */
function targetIn(notification: Notifications.Notification): PushTarget | null {
  const { content, trigger } = notification.request;
  const payload = trigger !== null && "payload" in trigger ? trigger.payload : null;
  return targetFrom(content.data) ?? targetFrom(payload);
}

const SHOWN = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};
const QUIET = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const target = targetIn(notification);
    // Android's sealed message itself, which has no words: the task shows what it holds.
    if (target === null) return Platform.OS === "android" ? QUIET : SHOWN;
    const reading =
      target.kind === "message" &&
      target.host === activeHostId() &&
      target.chat === seeing &&
      AppState.currentState === "active";
    return reading ? QUIET : SHOWN;
  },
});

/** Clears the notifications of a chat the owner has opened. */
export async function dismissFor(host: string | null, chat: string): Promise<void> {
  const shown = await Notifications.getPresentedNotificationsAsync().catch(() => []);
  for (const notification of shown) {
    const target = targetIn(notification);
    if (target?.kind === "message" && target.host === host && target.chat === chat) {
      await Notifications.dismissNotificationAsync(notification.request.identifier).catch(() => {});
    }
  }
}

async function open(target: PushTarget, router: ReturnType<typeof useRouter>): Promise<void> {
  if (!hostsStore.get().hosts.some((host) => host.id === target.host)) return;
  if (hostsStore.get().activeId !== target.host) await switchHost(target.host);
  if (router.canDismiss()) router.dismissAll();
  if (target.chat === null) {
    router.navigate("/(tabs)/tasks");
    return;
  }
  router.push({ pathname: "/chat/[id]", params: { id: target.chat } });
}

/** Follows a tapped notification, the one that started the app included; for the root layout. */
export function usePushTaps(ready: boolean): void {
  const router = useRouter();
  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);
  // The first screen only decides where to go and replaces itself: a chat opened over it, as a
  // tap that starts the app would, is replaced with it.
  const pathname = usePathname();
  const settled = ready && pathname !== "/";
  useEffect(() => {
    if (!settled || !response) return;
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    // Android posts each chat's notices under one identifier, and the hook keeps the last response
    // while a new one's identifier matches it: cleared, the next tap on that chat comes through.
    const id = `${response.notification.request.identifier}@${response.notification.date}`;
    if (handled.current === id) return;
    handled.current = id;
    Notifications.clearLastNotificationResponse();
    const target = targetIn(response.notification);
    if (target !== null) void open(target, router);
  }, [settled, response, router]);
}
