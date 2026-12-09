import { useLingui } from "@lingui/react/macro";
import * as Application from "expo-application";
import { useRouter } from "expo-router";
import { Linking, Platform, ScrollView } from "react-native";
import { canLock } from "~/components/LockGate";
import { ChoiceItem, ListGroup, ListItem, SwitchItem } from "~/components/ui/List";
import { Screen } from "~/components/ui/Screen";
import { LOCALES, type Locale } from "~/lib/i18n";
import { prefsStore, setPrefs, type ThemePref } from "~/lib/prefs";
import { enablePush, type PushProblem, pushStore } from "~/lib/push/register";
import { useStore } from "~/lib/store";
import { hostsStore, type Link, linkStore } from "~/lib/subspace/hosts";
import { toast } from "~/lib/toast";

const LOCALE_NAMES: Record<Locale, string> = { en: "English", "zh-Hans": "简体中文" };
const THEMES: readonly ThemePref[] = ["system", "light", "dark"];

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

  return (
    <Screen title={t`Settings`} large grouped back={false}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="pb-10">
        <ListGroup title={t`Computers`}>
          {hosts.map((host) => (
            <ListItem
              key={host.id}
              testID={`host-${host.name}`}
              headline={host.name}
              supporting={host.id === activeId ? linkText(link) : t`Not in use`}
              leading="computer"
              chevron
              onPress={() =>
                router.push({ pathname: "/settings/host/[id]", params: { id: host.id } })
              }
            />
          ))}
          <ListItem
            testID="pair-another"
            headline={t`Pair a Computer`}
            leading="qr"
            onPress={() => router.push("/scan")}
          />
        </ListGroup>

        <ListGroup title={t`Theme`}>
          {THEMES.map((theme) => (
            <ChoiceItem
              key={theme}
              headline={themeName(theme)}
              selected={prefs.theme === theme}
              onSelect={() => setPrefs({ theme })}
            />
          ))}
        </ListGroup>

        <ListGroup title={t`Language`}>
          <ChoiceItem
            headline={t`System`}
            selected={prefs.locale === null}
            onSelect={() => setPrefs({ locale: null })}
          />
          {LOCALES.map((locale) => (
            <ChoiceItem
              key={locale}
              headline={LOCALE_NAMES[locale]}
              selected={prefs.locale === locale}
              onSelect={() => setPrefs({ locale })}
            />
          ))}
        </ListGroup>

        <ListGroup
          title={t`Notifications`}
          footer={t`Her messages and tasks that need you, sent sealed through the Relay: only this phone can read them. With previews off, a notification says only that she wrote, never what.`}
        >
          <SwitchItem
            testID="notifications"
            headline={t`Notifications`}
            supporting={pushText(pushProblem)}
            leading="bell"
            value={prefs.notifications}
            onValueChange={(on) => {
              if (!on) setPrefs({ notifications: false });
              else if (pushProblem === "permission") void Linking.openSettings();
              else void enablePush();
            }}
          />
          <SwitchItem
            testID="notification-previews"
            headline={t`Show Previews`}
            disabled={!prefs.notifications}
            value={prefs.notificationPreviews}
            onValueChange={(notificationPreviews) => setPrefs({ notificationPreviews })}
          />
        </ListGroup>

        <ListGroup title={t`Privacy`}>
          <SwitchItem
            testID="app-lock"
            headline={t`App Lock`}
            supporting={
              Platform.OS === "ios"
                ? t`Asks for Face ID, Touch ID or your passcode to open.`
                : t`Asks for your fingerprint or screen lock to open.`
            }
            leading="lock"
            value={prefs.appLock}
            onValueChange={(appLock) => {
              if (!appLock) setPrefs({ appLock });
              else {
                void canLock().then((can) =>
                  can
                    ? setPrefs({ appLock })
                    : toast(t`Set a passcode or screen lock on this phone first.`),
                );
              }
            }}
          />
        </ListGroup>

        <ListGroup title={t`About`}>
          <ListItem
            headline={t`Version`}
            trailing={Application.nativeApplicationVersion ?? ""}
            leading="info"
          />
        </ListGroup>
      </ScrollView>
    </Screen>
  );
}
