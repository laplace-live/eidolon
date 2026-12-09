import { View } from "react-native";
import { useColors } from "~/hooks/useColors";
import type { GlassProps } from "./Glass.types";

export type { GlassProps };

/** Material has no glass: what floats over content is a tonal surface. */
export function Glass({ interactive: _, tint, style, className, children, ...rest }: GlassProps) {
  const colors = useColors();
  return (
    <View {...rest} style={[{ backgroundColor: tint ?? colors.surfaceContainerHigh }, style]}>
      <View className={className} style={{ flexGrow: 1 }}>
        {children}
      </View>
    </View>
  );
}
