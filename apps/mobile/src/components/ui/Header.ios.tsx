import { useLingui } from "@lingui/react/macro";
import { Stack, useIsPreview } from "expo-router";
import { ICONS } from "~/const/icons";
import { useColors } from "~/hooks/useColors";
import type { HeaderProps } from "./Header.types";

export type { HeaderAction, HeaderItem, HeaderProps } from "./Header.types";

/**
 * UIKit's navigation bar, through the native stack: the screen's content scrolls beneath it, so
 * scroll views take `contentInsetAdjustmentBehavior="automatic"`. Its buttons and menus are the
 * system's own bar items, which iOS 26 draws on Liquid Glass and groups by itself.
 */
export function Header({
  title,
  titleView,
  large,
  back,
  dismiss,
  sheet,
  items,
  search,
  grouped,
}: HeaderProps) {
  const { t } = useLingui();
  const colors = useColors();
  // A long press on a link shows its page as a preview, which has no bar to set.
  if (useIsPreview()) return null;
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: title ?? "",
          headerTitle: titleView ? () => titleView : undefined,
          headerLargeTitleEnabled: !!large,
          headerTransparent: true,
          headerShadowVisible: false,
          headerLargeTitleShadowVisible: false,
          headerBackVisible: back !== false,
          // The page before may be a group of routes, whose name is no title.
          headerBackButtonDisplayMode: "minimal",
          headerTintColor: colors.primary,
          headerTitleStyle: { color: colors.onSurface },
          headerLargeTitleStyle: { color: colors.onSurface },
          // The page's color (Screen.tsx leaves its own view unpainted).
          contentStyle: {
            backgroundColor: sheet
              ? "transparent"
              : grouped
                ? colors.surfaceContainer
                : colors.surface,
          },
        }}
      />
      {search ? (
        <Stack.SearchBar
          placeholder={search.placeholder}
          onChangeText={(event) => search.onChangeText(event.nativeEvent.text)}
          onCancelButtonPress={() => search.onChangeText("")}
        />
      ) : null}
      {dismiss ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={ICONS.close.ios}
            accessibilityLabel={t`Close`}
            onPress={dismiss}
          />
        </Stack.Toolbar>
      ) : null}
      {items && items.length > 0 ? (
        <Stack.Toolbar placement="right">
          {items.map((item) =>
            item.menu ? (
              <Stack.Toolbar.Menu
                key={item.label}
                icon={ICONS[item.icon].ios}
                accessibilityLabel={item.label}
                disabled={item.disabled}
              >
                {item.menu.map((action) => (
                  <Stack.Toolbar.MenuAction
                    key={action.label}
                    icon={ICONS[action.icon].ios}
                    destructive={action.destructive}
                    disabled={action.disabled}
                    onPress={action.onPress}
                  >
                    {action.label}
                  </Stack.Toolbar.MenuAction>
                ))}
              </Stack.Toolbar.Menu>
            ) : (
              <Stack.Toolbar.Button
                key={item.label}
                icon={ICONS[item.icon].ios}
                accessibilityLabel={item.label}
                disabled={item.disabled}
                variant={item.prominent ? "prominent" : undefined}
                // Filled, under a white glyph: the dark theme's primary is too pale for that.
                tintColor={item.prominent ? colors.bubble : undefined}
                onPress={item.onPress}
              />
            ),
          )}
        </Stack.Toolbar>
      ) : null}
    </>
  );
}
