import { Trans, useLingui } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "~/components/ui/Button";
import { Text } from "~/components/ui/Text";

const MARK = require("../../assets/images/splash-icon.png");

export default function Welcome() {
  const { t } = useLingui();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  return (
    <View
      className="flex-1 bg-surface px-8"
      style={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }}
    >
      <View className="flex-1 items-center justify-center gap-4">
        <View className="size-28 items-center justify-center rounded-[28px] bg-[#030a2e]">
          <Image source={MARK} style={{ width: 84, height: 84 }} contentFit="contain" />
        </View>
        <Text variant="largeTitle" className="mt-4 text-center">
          <Trans>Pair With Your Computer</Trans>
        </Text>
        <Text tone="muted" className="text-center">
          <Trans>
            She lives on your computer. Open Eidolon there, go to Settings, then Subspace, and show
            the pairing code.
          </Trans>
        </Text>
      </View>
      <View className="gap-3">
        <Button
          testID="scan"
          label={t`Scan QR Code`}
          icon="qr"
          size="lg"
          block
          onPress={() => router.push("/scan")}
        />
        <Button
          testID="paste"
          label={t`Enter Pairing Link`}
          variant="text"
          size="lg"
          block
          onPress={() => router.push("/pair")}
        />
      </View>
    </View>
  );
}
