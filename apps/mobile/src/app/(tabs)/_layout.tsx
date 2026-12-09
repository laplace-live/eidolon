import { useLingui } from "@lingui/react/macro";
import { NativeTabs } from "expo-router/native-tabs";
import { alpha } from "~/const/colors";
import { ICONS } from "~/const/icons";
import { useColors } from "~/hooks/useColors";

/** The system's tab bar on iOS, Material 3's navigation bar on Android. */
export default function TabsLayout() {
  const { t } = useLingui();
  const colors = useColors();
  return (
    <NativeTabs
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
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="tasks">
        <NativeTabs.Trigger.Label>{t`Tasks`}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={ICONS.tasks.ios} md={ICONS.tasks.android} />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Label>{t`Settings`}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={ICONS.settings.ios} md={ICONS.settings.android} />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
