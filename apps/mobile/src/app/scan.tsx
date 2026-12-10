import { parsePairingInput } from "@eidolon/subspace/protocol";
import { Trans, useLingui } from "@lingui/react/macro";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, IconButton } from "~/components/ui/Button";
import { Text } from "~/components/ui/Text";
import { useAppActive } from "~/hooks/useAppActive";
import { haptics } from "~/lib/haptics";
import { withSystemScreen } from "~/lib/system-screen";

export default function Scan() {
  const { t } = useLingui();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [permission, request, recheck] = useCameraPermissions();
  const found = useRef(false);
  // Android keeps the app running while the camera is allowed in Settings, and the hook reads the
  // permission only as it mounts.
  const active = useAppActive();
  useEffect(() => {
    if (active) void recheck();
  }, [active, recheck]);

  return (
    <View className="flex-1 bg-black">
      {permission?.granted ? (
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => {
            // The camera reports the same code many times a second.
            if (found.current || !parsePairingInput(data).ok) return;
            found.current = true;
            haptics.success();
            router.replace({ pathname: "/pair", params: { code: data } });
          }}
        />
      ) : (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <Text tone="none" className="text-center text-white">
            <Trans>The camera reads the pairing QR code your computer shows.</Trans>
          </Text>
          {permission && !permission.canAskAgain ? (
            <Button label={t`Open Settings`} onPress={() => void Linking.openSettings()} />
          ) : (
            <Button label={t`Allow Camera`} onPress={() => void withSystemScreen(request)} />
          )}
        </View>
      )}
      <View className="absolute right-4" style={{ top: insets.top + 8 }}>
        <IconButton icon="close" label={t`Close`} variant="tonal" onPress={() => router.back()} />
      </View>
      {permission?.granted ? (
        <View className="absolute inset-x-8 items-center" style={{ bottom: insets.bottom + 32 }}>
          <Text variant="subhead" tone="none" className="text-center text-white">
            <Trans>Point the camera at the QR code in Settings, Subspace on your computer.</Trans>
          </Text>
        </View>
      ) : null}
    </View>
  );
}
