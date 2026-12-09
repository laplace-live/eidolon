// Android's side of a push. FCM hands the app a sealed notice with no words to show; this task,
// which runs with the app in front, behind or not started, opens it and shows it. On iOS the
// notification service extension does the same before the system shows anything.
import { msg } from "@lingui/core/macro";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { activateLocale, i18n, systemLocale } from "~/lib/i18n";
import { prefsStore } from "~/lib/prefs";
import { readKeys } from "~/lib/push/keys";
import { openPush, targetOf } from "~/lib/push/notice";

const TASK = "eidolon-push";
/** Android drops a notification sent to a channel that isn't there yet. */
export const CHANNEL = "activity";

export async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  // With no screen up, nothing has chosen a language yet.
  if (!i18n.locale) {
    await prefsStore.hydrate();
    activateLocale(prefsStore.get().locale ?? systemLocale());
  }
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: i18n._(msg`Messages and Tasks`),
    importance: Notifications.AndroidImportance.HIGH,
  });
}

function sealedOf(payload: Notifications.NotificationTaskPayload): string | null {
  if ("actionIdentifier" in payload) return null;
  const sealed = payload.data?.e;
  return typeof sealed === "string" && sealed !== "" ? sealed : null;
}

TaskManager.defineTask<Notifications.NotificationTaskPayload>(TASK, async ({ data }) => {
  if (Platform.OS !== "android") return;
  const sealed = sealedOf(data);
  if (sealed === null) return;
  // A notice no key here opens is from a computer this phone forgot: nothing to show.
  const opened = await openPush(sealed, await readKeys());
  if (opened === null) return;
  const target = targetOf(opened);
  await ensureChannel();
  await Notifications.scheduleNotificationAsync({
    // One notification a chat or task: her next line takes the place of the last.
    identifier: `${target.host}:${target.kind === "message" ? target.chat : target.task}`,
    content: {
      title: opened.notice.title,
      body: opened.notice.body,
      data: { eidolon: target },
    },
    trigger: { channelId: CHANNEL },
  });
});

if (Platform.OS === "android") {
  Notifications.registerTaskAsync(TASK).catch(() => {});
}
