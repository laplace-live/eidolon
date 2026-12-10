import "~/global.css";
import "~/lib/push/respond";

import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { loadAsync } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { type ReactNode, useEffect, useState } from "react";
import { Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { Uniwind } from "uniwind";
import { LockGate } from "~/components/LockGate";
import { ICON_FONT } from "~/components/ui/Icon";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { DialogHost } from "~/lib/confirm";
import { activateLocale, i18n, systemLocale } from "~/lib/i18n";
import { prefsStore } from "~/lib/prefs";
import { watchPush } from "~/lib/push/register";
import { usePushTaps } from "~/lib/push/respond";
import { queryClient } from "~/lib/query";
import { useStore } from "~/lib/store";
import { connectActive, watchReachability } from "~/lib/subspace/hosts";
import { useWallpaperColors } from "~/lib/theme";
import { ToastHost } from "~/lib/toast";

SplashScreen.preventAutoHideAsync();

// A link that starts the app (eidolon://pair) opens over the gate, so Close has a page to go to.
export const unstable_settings = { anchor: "index" };

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  const theme = useStore(prefsStore, (prefs) => prefs.theme);
  const locale = useStore(prefsStore, (prefs) => prefs.locale);
  useWallpaperColors(useStore(prefsStore, (prefs) => prefs.wallpaperColors));

  useEffect(() => {
    // iOS draws SF Symbols; Android's Material Symbols are a font.
    const icons =
      Platform.OS === "android"
        ? loadAsync({ [ICON_FONT.name]: ICON_FONT.font }).catch(() => {})
        : null;
    void Promise.resolve(icons).then(() => {
      void connectActive();
      setReady(true);
      SplashScreen.hideAsync().catch(() => {});
    });
    return watchReachability();
  }, []);

  useEffect(() => {
    if (ready) return watchPush();
  }, [ready]);
  usePushTaps(ready);

  useEffect(() => {
    Uniwind.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    activateLocale(locale ?? systemLocale());
  }, [locale]);

  if (!ready) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <I18nProvider i18n={i18n}>
          <QueryClientProvider client={queryClient}>
            <NavigationTheme>
              <LockGate>
                <RootStack />
                <DialogHost />
              </LockGate>
              <ToastHost />
            </NavigationTheme>
          </QueryClientProvider>
        </I18nProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

function NavigationTheme({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  const colors = useColors();
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.surface).catch(() => {});
  }, [colors.surface]);
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: {
      ...base.colors,
      primary: colors.primary,
      background: colors.surface,
      card: colors.surface,
      text: colors.onSurface,
      border: colors.outlineVariant,
      notification: colors.error,
    },
  };
  return (
    <ThemeProvider value={theme}>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      {children}
    </ThemeProvider>
  );
}

function RootStack() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface } }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="welcome" options={{ animation: "fade" }} />
      <Stack.Screen name="(tabs)" options={{ animation: "fade" }} />
      {/* A modal that turns its bar on after mounting is mounted twice, losing what was typed. */}
      <Stack.Screen
        name="pair"
        options={{ presentation: "modal", headerShown: Platform.OS === "ios" }}
      />
      <Stack.Screen name="scan" options={{ presentation: "fullScreenModal" }} />
      <Stack.Screen name="chat/[id]" />
      <Stack.Screen
        name="chat/new"
        options={
          Platform.OS === "ios"
            ? {
                presentation: "formSheet",
                headerShown: true,
                sheetAllowedDetents: [0.6, 1],
                sheetGrabberVisible: true,
              }
            : { presentation: "modal" }
        }
      />
      <Stack.Screen name="chat/settings" />
      <Stack.Screen
        name="viewer"
        options={{ presentation: "fullScreenModal", animation: "fade" }}
      />
    </Stack>
  );
}
