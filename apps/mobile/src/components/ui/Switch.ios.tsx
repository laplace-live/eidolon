import { Switch as NativeSwitch } from "react-native";
import { useColors } from "~/hooks/useColors";

/** UIKit's switch, shown only: the row around it takes the tap and carries the switch role. */
export function Switch({ value, disabled }: { value: boolean; disabled?: boolean }) {
  const colors = useColors();
  return (
    <NativeSwitch
      value={value}
      disabled={disabled}
      pointerEvents="none"
      trackColor={{ true: colors.primary }}
    />
  );
}
