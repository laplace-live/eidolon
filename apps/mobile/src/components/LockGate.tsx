import { useLingui } from "@lingui/react/macro";
import * as LocalAuthentication from "expo-local-authentication";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, Platform, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { Button } from "~/components/ui/Button";
import { Icon } from "~/components/ui/Icon";
import { Text } from "~/components/ui/Text";
import { useColors } from "~/hooks/useColors";
import { prefsStore } from "~/lib/prefs";
import { useStore } from "~/lib/store";
import { systemScreenOpen } from "~/lib/system-screen";

const NOTHING_TO_ASK: ReadonlySet<string> = new Set([
  "not_enrolled",
  "passcode_not_set",
  "not_available",
]);

/** Whether this phone has a lock of its own to ask for: the app lock is that one, borrowed. */
export async function canLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(
    () => LocalAuthentication.SecurityLevel.NONE,
  );
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

const Locked = createContext(false);

/** Whether the lock covers the app: nothing under it is seen. */
export function useLocked(): boolean {
  return useContext(Locked);
}

/**
 * Where the owner turned the lock on, covers the app until Face ID, Touch ID or the device's own
 * lock lets them in: at launch, and again each time the app comes back from behind.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const colors = useColors();
  const wanted = useStore(prefsStore, (prefs) => prefs.appLock);
  const [locked, setLocked] = useState(wanted);
  // The system's sheet takes the app out of "active" itself: its own passing must not lock again.
  const asking = useRef(false);

  const unlock = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: t`Unlock LAPLACE Eidolon`,
      });
      // A phone whose own lock was since removed has nothing left to ask for: staying locked
      // would shut the owner out of the app for good.
      if (result.success || NOTHING_TO_ASK.has(result.error)) setLocked(false);
    } finally {
      asking.current = false;
    }
  }, [t]);

  useEffect(() => {
    if (!wanted) {
      setLocked(false);
      return;
    }
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background" && !asking.current && !systemScreenOpen()) setLocked(true);
    });
    return () => app.remove();
  }, [wanted]);

  useEffect(() => {
    if (!locked) return;
    if (AppState.currentState === "active") void unlock();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") void unlock();
    });
    return () => app.remove();
  }, [locked, unlock]);

  const cover = locked ? (
    <View
      testID="lock"
      className="absolute inset-0 items-center justify-center gap-5 px-8"
      style={{ backgroundColor: colors.surface }}
    >
      <Icon name="lock" size={40} color={colors.onSurfaceVariant} />
      <Text variant="title">{t`LAPLACE Eidolon Is Locked`}</Text>
      {/* A button keeps to its row's start: a row of its own is what the column centres. */}
      <View className="flex-row">
        <Button testID="unlock" label={t`Unlock`} onPress={() => void unlock()} />
      </View>
    </View>
  ) : null;
  return (
    <Locked.Provider value={locked}>
      <View style={{ flex: 1 }}>
        {children}
        {/* iOS presents a modal page above the app's own views: the cover takes the window. */}
        {cover !== null && Platform.OS === "ios" ? (
          <FullWindowOverlay>{cover}</FullWindowOverlay>
        ) : (
          cover
        )}
      </View>
    </Locked.Provider>
  );
}
