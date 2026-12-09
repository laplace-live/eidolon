import { useLingui } from "@lingui/react/macro";
import * as Application from "expo-application";
import { useRouter } from "expo-router";
import { Linking, Platform } from "react-native";
import { canLock } from "~/components/LockGate";
import { Form, type FormRow, type FormSection } from "~/components/ui/Form";
import { Screen } from "~/components/ui/Screen";
import { LOCALES, type Locale } from "~/lib/i18n";
import { prefsStore, setPrefs, type ThemePref } from "~/lib/prefs";
import { enablePush, type PushProblem, pushStore } from "~/lib/push/register";
import { useStore } from "~/lib/store";
import { hostsStore, type Link, linkStore } from "~/lib/subspace/hosts";
import { wallpaperColorsAvailable } from "~/lib/theme";
import { toast } from "~/lib/toast";

const LOCALE_NAMES: Record<Locale, string> = { en: "English", "zh-Hans": "简体中文" };
const THEMES: readonly ThemePref[] = ["system", "light", "dark"];
/** The language picker's value for following the phone's own. */
const SYSTEM = "system";

export default function Settings() {
  const { t } = useLingui();
  const router = useRouter();
  const hosts = useStore(hostsStore, (state) => state.hosts);
  const activeId = useStore(hostsStore, (state) => state.activeId);
  const link = useStore(linkStore, (state) => state);
  const prefs = useStore(prefsStore, (state) => state);
  const pushProblem = useStore(pushStore, (state) => state.problem);

  const linkText = (state: Link): string => {
    if (state.revoked) return t`Access revoked`;
    if (state.status === "connected") {
      return state.transport === "relay" ? t`Connected through the Relay` : t`Connected directly`;
    }
    return state.status === "connecting" ? t`Connecting…` : t`Not reachable`;
  };
  const pushText = (problem: PushProblem | null): string | undefined => {
    if (!prefs.notifications) return undefined;
    switch (problem) {
      case "permission":
        return t`Allow notifications for LAPLACE Eidolon in Settings. Tap to open it.`;
      case "token":
        return t`This phone couldn't sign up for notifications.`;
      case "host":
        return t`Update Eidolon on this computer to get notifications from it.`;
      case "relay":
        return t`Sign this computer in to the Relay to get notifications from it.`;
      case null:
        return undefined;
    }
  };
  const themeName = (theme: ThemePref) =>
    theme === "system" ? t`System` : theme === "light" ? t`Light` : t`Dark`;

  // Each row's tile color on iOS, as the system's Settings gives every kind of thing its own.
  const sections: FormSection[] = [
    {
      key: "computers",
      title: t`Computers`,
      rows: [
        ...hosts.map(
          (host): FormRow => ({
            kind: "link",
            testID: `host-${host.name}`,
            label: host.name,
            note: host.id === activeId ? linkText(link) : t`Not in use`,
            icon: "computer",
            tint: "#5e5ce6",
            onPress: () =>
              router.push({ pathname: "/settings/host/[id]", params: { id: host.id } }),
          }),
        ),
        {
          kind: "link",
          testID: "pair-another",
          label: t`Pair a Computer`,
          icon: "qr",
          tint: "#34c759",
          onPress: () => router.push("/scan"),
        },
      ],
    },
    {
      key: "look",
      title: t`Appearance`,
      rows: [
        {
          kind: "picker",
          testID: "theme",
          label: t`Theme`,
          icon: "theme",
          tint: "#0a84ff",
          options: THEMES.map((theme) => ({ value: theme, label: themeName(theme) })),
          selected: prefs.theme,
          onSelect: (theme) => setPrefs({ theme: theme as ThemePref }),
        },
        ...(wallpaperColorsAvailable
          ? [
              {
                kind: "switch" as const,
                testID: "wallpaper-colors",
                label: t`Wallpaper Colors`,
                note: t`Takes the app's colors from your wallpaper.`,
                icon: "palette" as const,
                tint: "#af52de",
                value: prefs.wallpaperColors,
                onChange: (wallpaperColors: boolean) => setPrefs({ wallpaperColors }),
              },
            ]
          : []),
        {
          kind: "picker",
          testID: "language",
          label: t`Language`,
          icon: "language",
          tint: "#30b0c7",
          options: [
            { value: SYSTEM, label: t`System` },
            ...LOCALES.map((locale) => ({ value: locale, label: LOCALE_NAMES[locale] })),
          ],
          selected: prefs.locale ?? SYSTEM,
          onSelect: (locale) => setPrefs({ locale: locale === SYSTEM ? null : (locale as Locale) }),
        },
      ],
    },
    {
      key: "notifications",
      title: t`Notifications`,
      footer: t`Her messages and tasks that need you, sent sealed through the Relay: only this phone can read them. With previews off, a notification says only that she wrote, never what.`,
      rows: [
        {
          kind: "switch",
          testID: "notifications",
          label: t`Notifications`,
          note: pushText(pushProblem),
          icon: "bell",
          tint: "#ff3b30",
          value: prefs.notifications,
          onChange: (on) => {
            if (!on) setPrefs({ notifications: false });
            else if (pushProblem === "permission") void Linking.openSettings();
            else void enablePush();
          },
        },
        {
          kind: "switch",
          testID: "notification-previews",
          label: t`Show Previews`,
          icon: "preview",
          tint: "#ff9500",
          disabled: !prefs.notifications,
          value: prefs.notificationPreviews,
          onChange: (notificationPreviews) => setPrefs({ notificationPreviews }),
        },
      ],
    },
    {
      key: "privacy",
      title: t`Privacy`,
      rows: [
        {
          kind: "switch",
          testID: "app-lock",
          label: t`App Lock`,
          note:
            Platform.OS === "ios"
              ? t`Asks for Face ID, Touch ID or your passcode to open.`
              : t`Asks for your fingerprint or screen lock to open.`,
          icon: "lock",
          tint: "#8e8e93",
          value: prefs.appLock,
          onChange: (appLock) => {
            if (!appLock) setPrefs({ appLock });
            else {
              void canLock().then((can) =>
                can
                  ? setPrefs({ appLock })
                  : toast(t`Set a passcode or screen lock on this phone first.`),
              );
            }
          },
        },
      ],
    },
    {
      key: "about",
      title: t`About`,
      rows: [
        {
          kind: "value",
          label: t`Version`,
          value: Application.nativeApplicationVersion ?? "",
          icon: "info",
          tint: "#8e8e93",
        },
      ],
    },
  ];

  // iOS's form brings its own bar and large title; Android's page has the top bar.
  return Platform.OS === "ios" ? (
    <Form title={t`Settings`} sections={sections} />
  ) : (
    <Screen title={t`Settings`} large grouped back={false}>
      <Form sections={sections} />
    </Screen>
  );
}
