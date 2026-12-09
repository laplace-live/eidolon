import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { NativeTabs } from "expo-router/native-tabs";
import { Platform } from "react-native";
import { chatsQuery } from "@/features/chats/queries";
import { tasksQuery } from "@/features/tasks/queries";
import { waitingFor } from "@/features/tasks/state";
import { alpha } from "~/const/colors";
import { ICONS } from "~/const/icons";
import { useColors } from "~/hooks/useColors";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";

/** The system's tab bar on iOS, Material 3's navigation bar on Android. */
export default function TabsLayout() {
  const { t } = useLingui();
  const colors = useColors();
  const connected = useStore(linkStore, (link) => link.status === "connected");
  // What waits on the owner, on each tab's badge: chats with something unread, tasks with a question.
  const chats = useQuery({ ...chatsQuery, enabled: connected });
  const tasks = useQuery({ ...tasksQuery, enabled: connected });
  const unread = (chats.data ?? []).filter((chat) => chat.unread > 0).length;
  const asking = (tasks.data?.tasks ?? []).filter((task) => waitingFor(task) !== null).length;
  return (
    <NativeTabs
      // iOS 26 folds the bar away while a list scrolls down, and back on the way up.
      minimizeBehavior="onScrollDown"
      // iOS's own red badge stays; Material's takes the error pair.
      badgeBackgroundColor={Platform.OS === "android" ? colors.error : undefined}
      badgeTextColor={Platform.OS === "android" ? colors.onError : undefined}
      tintColor={colors.primary}
      iconColor={{ default: colors.onSurfaceVariant, selected: colors.primary }}
      labelStyle={{
        default: { color: colors.onSurfaceVariant },
        selected: { color: colors.onSurface },
      }}
      backgroundColor={colors.surfaceContainer}
      indicatorColor={colors.secondaryContainer}
      rippleColor={alpha(colors.onSurface, 0.1)}
      labelVisibilityMode="labeled"
    >
      <NativeTabs.Trigger name="chats">
        <NativeTabs.Trigger.Label>{t`Chats`}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={ICONS.chats.ios} md={ICONS.chats.android} />
        {unread > 0 ? <NativeTabs.Trigger.Badge>{String(unread)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="tasks">
        <NativeTabs.Trigger.Label>{t`Tasks`}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={ICONS.tasks.ios} md={ICONS.tasks.android} />
        {asking > 0 ? <NativeTabs.Trigger.Badge>{String(asking)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Label>{t`Settings`}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={ICONS.settings.ios} md={ICONS.settings.android} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
