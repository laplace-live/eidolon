import { Text as ComposeText, ExtendedFloatingActionButton, Host } from "@expo/ui/jetpack-compose";
import { semantics, testID as testIdModifier } from "@expo/ui/jetpack-compose/modifiers";
import { View } from "react-native";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import type { FabProps } from "./Fab.types";
import { Glyph } from "./Glyph";

export type { FabProps };

/**
 * Material 3's extended floating action button, 16 dp from the bottom end of the page it is drawn
 * in. A tab's page ends above the navigation bar, so no inset is added here.
 */
export function Fab({ icon, label, onPress, extended = true, testID }: FabProps) {
  const scheme = useColorScheme();
  const colors = useColors();
  return (
    <View pointerEvents="box-none" className="absolute right-4 bottom-4">
      <Host matchContents colorScheme={scheme}>
        <ExtendedFloatingActionButton
          expanded={extended}
          onClick={() => {
            haptics.tap();
            onPress();
          }}
          containerColor={colors.primary}
          modifiers={[
            semantics({ contentDescription: label }),
            ...(testID ? [testIdModifier(testID)] : []),
          ]}
        >
          <ExtendedFloatingActionButton.Icon>
            <Glyph name={icon} color={colors.onPrimary} />
          </ExtendedFloatingActionButton.Icon>
          <ExtendedFloatingActionButton.Text>
            <ComposeText color={colors.onPrimary} style={{ typography: "labelLarge" }}>
              {label}
            </ComposeText>
          </ExtendedFloatingActionButton.Text>
        </ExtendedFloatingActionButton>
      </Host>
    </View>
  );
}
