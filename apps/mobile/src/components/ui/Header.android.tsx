import {
  TopAppBar as ComposeTopAppBar,
  FilledTonalIconButton,
  Host,
  RNHostView,
} from "@expo/ui/jetpack-compose";
import { padding, semantics, size as sizeModifier } from "@expo/ui/jetpack-compose/modifiers";
import { useLingui } from "@lingui/react/macro";
import { Stack, useCanGoBack, useRouter } from "expo-router";
import { View } from "react-native";
import { useColorScheme, useColors } from "~/hooks/useColors";
import type { HeaderProps } from "./Header.types";
import { Icon } from "./Icon";
import { Text } from "./Text";

export type { HeaderProps };

/** Compose's Material 3 top app bar, drawn in the screen above its content. */
export function Header({ title, back, actions, grouped }: HeaderProps) {
  const { t } = useLingui();
  const router = useRouter();
  const scheme = useColorScheme();
  const colors = useColors();
  const canGoBack = useCanGoBack();
  const goBack =
    typeof back === "function" ? back : (back ?? canGoBack) ? () => router.back() : undefined;
  const container = grouped && scheme === "light" ? colors.surfaceContainer : colors.surface;
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <Host
        colorScheme={scheme}
        matchContents={{ vertical: true }}
        style={{ alignSelf: "stretch" }}
      >
        <ComposeTopAppBar
          colors={{
            containerColor: container,
            titleContentColor: colors.onSurface,
            navigationIconContentColor: colors.onSurface,
            actionIconContentColor: colors.onSurfaceVariant,
          }}
        >
          {goBack ? (
            <ComposeTopAppBar.NavigationIcon>
              <FilledTonalIconButton
                onClick={goBack}
                colors={{
                  containerColor: colors.surfaceContainerHighest,
                  contentColor: colors.onSurface,
                }}
                modifiers={[
                  padding(4, 0, 4, 0),
                  sizeModifier(40, 40),
                  semantics({ contentDescription: t`Back` }),
                ]}
              >
                <RNHostView matchContents>
                  <Icon name="back" size={24} color={colors.onSurface} />
                </RNHostView>
              </FilledTonalIconButton>
            </ComposeTopAppBar.NavigationIcon>
          ) : null}
          <ComposeTopAppBar.Title>
            {title ? (
              <RNHostView matchContents={{ vertical: true }}>
                <Text variant="title" accessibilityRole="header" numberOfLines={1}>
                  {title}
                </Text>
              </RNHostView>
            ) : null}
          </ComposeTopAppBar.Title>
          {actions ? (
            <ComposeTopAppBar.Actions>
              <RNHostView matchContents>
                <View className="flex-row items-center">{actions}</View>
              </RNHostView>
            </ComposeTopAppBar.Actions>
          ) : null}
        </ComposeTopAppBar>
      </Host>
    </>
  );
}
