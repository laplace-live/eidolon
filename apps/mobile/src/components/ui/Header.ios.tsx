import { Stack } from "expo-router";
import { View } from "react-native";
import { useColors } from "~/hooks/useColors";
import type { HeaderProps } from "./Header.types";

export type { HeaderProps };

/**
 * UIKit's navigation bar, through the native stack: the screen's content scrolls beneath it, so
 * scroll views take `contentInsetAdjustmentBehavior="automatic"`.
 */
export function Header({ title, large, back, actions, grouped }: HeaderProps) {
  const colors = useColors();
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title: title ?? "",
        headerLargeTitle: !!large,
        headerTransparent: true,
        headerShadowVisible: false,
        headerLargeTitleShadowVisible: false,
        headerBackVisible: back !== false,
        // The page before may be a group of routes, whose name is no title.
        headerBackButtonDisplayMode: "minimal",
        headerTintColor: colors.primary,
        headerTitleStyle: { color: colors.onSurface },
        headerLargeTitleStyle: { color: colors.onSurface },
        headerLargeStyle: { backgroundColor: grouped ? colors.surfaceContainer : colors.surface },
        headerRight: actions
          ? () => <View className="flex-row items-center gap-1">{actions}</View>
          : undefined,
      }}
    />
  );
}
