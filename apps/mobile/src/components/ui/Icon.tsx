import { SymbolView } from "expo-symbols";
import iconFont from "expo-symbols/androidWeights/regular";
import type { ColorValue } from "react-native";
import { ICONS, type IconName } from "~/const/icons";
import { useColors } from "~/hooks/useColors";

export type { IconName };

/** expo-symbols' Material Symbols font, which the root layout loads on Android before its first render. */
export const ICON_FONT = iconFont;

interface IconProps {
  name: IconName;
  size?: number;
  color?: ColorValue;
}

/** An SF Symbol on iOS, a Material Symbol on Android. */
export function Icon({ name, size = 20, color }: IconProps) {
  const colors = useColors();
  return (
    <SymbolView
      name={ICONS[name] as never}
      size={size}
      tintColor={color ?? colors.onSurface}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
