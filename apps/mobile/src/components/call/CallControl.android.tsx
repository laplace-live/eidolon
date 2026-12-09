import { FilledIconButton, Host, ToggleButton } from "@expo/ui/jetpack-compose";
import {
  graphicsLayer,
  Shapes,
  semantics,
  size as sizeModifier,
  testID as testIdModifier,
} from "@expo/ui/jetpack-compose/modifiers";
import { View } from "react-native";
import { Glyph } from "~/components/ui/Glyph";
import { Text } from "~/components/ui/Text";
import { haptics } from "~/lib/haptics";
import { type CallControlProps, CONTROL } from "./CallControl.types";

export type { CallControlProps };

// The call screen is dark, or her picture, in every theme: its controls keep colors of their own,
// solid enough to read over a bright avatar.
const IDLE = "#34363dee";
const END = "#dc362e";
const INK = "#ffffff";
const ON_INK = "#111318";

/**
 * A call's button in Material 3 Expressive: a toggle that squares off while it is on, and a round
 * red one that ends the call.
 */
export function CallControl({ icon, label, active, danger, onPress, testID }: CallControlProps) {
  const modifiers = [
    sizeModifier(CONTROL, CONTROL),
    // A shadow gives a white button its edge where her picture is white too.
    graphicsLayer({
      shadowElevation: 4,
      shape: active && !danger ? Shapes.RoundedCorner(16) : Shapes.Circle,
    }),
    semantics({ contentDescription: label }),
    testIdModifier(testID),
  ];
  return (
    <View className="items-center gap-1.5">
      <Host matchContents colorScheme="dark">
        {danger ? (
          <FilledIconButton
            onClick={onPress}
            colors={{ containerColor: END, contentColor: INK }}
            modifiers={modifiers}
          >
            <Glyph name={icon} size={28} />
          </FilledIconButton>
        ) : (
          <ToggleButton
            checked={!!active}
            onCheckedChange={() => {
              haptics.toggle();
              onPress();
            }}
            colors={{
              containerColor: IDLE,
              contentColor: INK,
              checkedContainerColor: INK,
              checkedContentColor: ON_INK,
            }}
            modifiers={modifiers}
          >
            <Glyph name={icon} size={26} />
          </ToggleButton>
        )}
      </Host>
      {/* The button says its own name to a screen reader; the chip keeps the label readable
          where her picture is as bright as it. */}
      <View
        className="rounded-full bg-black/40 px-2 py-0.5"
        importantForAccessibility="no-hide-descendants"
      >
        <Text variant="caption" tone="none" className="text-white">
          {label}
        </Text>
      </View>
    </View>
  );
}
