import { useLingui } from "@lingui/react/macro";
import { Image } from "expo-image";
import { useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconButton } from "~/components/ui/Button";

/** One photo, whole, on black. */
export default function Viewer() {
  const { t } = useLingui();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { uri } = useLocalSearchParams<{ uri: string }>();
  return (
    <View className="flex-1 bg-black">
      <StatusBar style="light" />
      <Image source={{ uri }} style={{ flex: 1 }} contentFit="contain" />
      <View className="absolute right-4" style={{ top: insets.top + 8 }}>
        <IconButton icon="close" label={t`Close`} variant="tonal" onPress={() => router.back()} />
      </View>
    </View>
  );
}
