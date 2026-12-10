import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { Icon } from "~/components/ui/Icon";
import { Spinner } from "~/components/ui/Spinner";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { useColors } from "~/hooks/useColors";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";

/** Says so while the computer can't be reached; nothing while it can. */
export function LinkBanner() {
  const { t } = useLingui();
  const colors = useColors();
  const router = useRouter();
  const status = useStore(linkStore, (link) => link.status);
  const revoked = useStore(linkStore, (link) => link.revoked);
  if (status === "connected") return null;
  if (revoked) {
    return (
      <Touchable
        testID="link-revoked"
        accessibilityRole="button"
        onPress={() => router.push("/scan")}
        className="mx-edge my-2 flex-row items-center gap-3 rounded-2xl bg-error-container px-4 py-3"
      >
        <Icon name="warning" size={20} color={colors.onErrorContainer} />
        <Text variant="subhead" tone="onErrorContainer" className="flex-1">
          {t`Your computer no longer accepts this phone. Tap to pair again.`}
        </Text>
      </Touchable>
    );
  }
  return (
    <View
      testID="link-waiting"
      className="mx-edge my-2 flex-row items-center gap-3 rounded-2xl bg-surface-container-high px-4 py-3"
    >
      {status === "connecting" ? (
        <Spinner size="small" />
      ) : (
        <Icon name="offline" size={20} color={colors.onSurfaceVariant} />
      )}
      <Text variant="subhead" tone="muted" className="flex-1">
        {status === "connecting"
          ? t`Connecting to your computer…`
          : t`Your computer can't be reached. Trying again…`}
      </Text>
    </View>
  );
}
