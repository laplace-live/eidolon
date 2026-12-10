import { View } from "react-native";
import { Glass } from "~/components/ui/Glass";
import { Icon } from "~/components/ui/Icon";
import { Text } from "~/components/ui/Text";
import { Touchable } from "~/components/ui/Touchable";
import { type CallControlProps, CONTROL } from "./CallControl.types";

/** She may be as bright as the label over her: it keeps an edge of its own. */
const OVER_HER = {
  textShadowColor: "rgba(0, 0, 0, 0.75)",
  textShadowOffset: { width: 0, height: 1 },
  textShadowRadius: 4,
} as const;

/** A call's button on Liquid Glass, as the system's own call screen has them. */
export function CallControl({ icon, label, active, danger, onPress, testID }: CallControlProps) {
  return (
    <View className="items-center gap-1.5">
      <Glass
        interactive
        tint={danger ? "#ff3b30" : active ? "#ffffff" : undefined}
        style={{ width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2 }}
      >
        <Touchable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ selected: !!active }}
          onPress={onPress}
          className="flex-1 items-center justify-center rounded-full"
        >
          <Icon name={icon} size={26} color={active && !danger ? "#000000" : "#ffffff"} />
        </Touchable>
      </Glass>
      {/* The button says its own name to VoiceOver. */}
      <Text
        variant="caption"
        tone="none"
        className="text-white"
        style={OVER_HER}
        accessible={false}
      >
        {label}
      </Text>
    </View>
  );
}
