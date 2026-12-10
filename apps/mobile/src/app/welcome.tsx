import { Trans, useLingui } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "~/components/ui/Button";
import { Icon, type IconName } from "~/components/ui/Icon";
import { Text } from "~/components/ui/Text";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";

const MARK = require("../../assets/images/splash-icon.png");

function Step({ icon, label }: { icon: IconName; label: string }) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-3.5">
      <View className="size-10 items-center justify-center rounded-full bg-primary-container">
        <Icon name={icon} size={20} color={colors.onPrimaryContainer} />
      </View>
      <Text className="flex-1">{label}</Text>
    </View>
  );
}

export default function Welcome() {
  const { t } = useLingui();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  return (
    <View className="flex-1 bg-surface">
      {/* A wash of her color behind the mark, fading into the page. */}
      <View
        className="absolute inset-x-0 top-0 h-[55%]"
        style={{
          backgroundImage: `linear-gradient(to bottom, ${alpha(colors.bubble, 0.22)}, ${alpha(colors.bubble, 0)})`,
        }}
      />
      <View
        className="flex-1 px-8"
        style={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }}
      >
        <View className="flex-1 justify-center">
          <View
            className="size-24 items-center justify-center self-center rounded-[26px] bg-[#030a2e]"
            style={{ borderCurve: "continuous", boxShadow: "0 12px 32px rgba(3, 10, 46, 0.35)" }}
          >
            <Image source={MARK} style={{ width: 72, height: 72 }} contentFit="contain" />
          </View>
          <Text variant="largeTitle" className="mt-8 text-center">
            <Trans>Pair with Your Computer</Trans>
          </Text>
          <Text tone="muted" className="mt-2 text-center">
            <Trans>
              She lives on your computer. This phone is how you reach her from anywhere.
            </Trans>
          </Text>
          <View className="mt-10 gap-5 px-1">
            <Step icon="computer" label={t`Open Eidolon on your computer`} />
            <Step icon="settings" label={t`Go to Settings, then Subspace`} />
            <Step icon="qr" label={t`Scan the pairing code it shows`} />
          </View>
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
    </View>
  );
}
