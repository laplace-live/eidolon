import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { View } from "react-native";
import { useColorScheme, useColors } from "~/hooks/useColors";
import type { GlassProps } from "./Glass.types";

export type { GlassProps };

/**
 * Liquid Glass, the material iOS 26 floats its controls on: what sits over content rather than in
 * it, such as the message box and a call's buttons. Before iOS 26 it is a tonal surface, opaque
 * enough to read over anything.
 */
export function Glass({ interactive, tint, style, className, children, ...rest }: GlassProps) {
  const scheme = useColorScheme();
  const colors = useColors();
  // The glass takes its size and corners from `style`; `className` lays out what is on it. Uniwind
  // reads classes on React Native's own views only, and its wrapper for others loses the effect.
  const content = (
    <View className={className} style={{ flexGrow: 1 }}>
      {children}
    </View>
  );
  if (!isLiquidGlassAvailable()) {
    return (
      <View {...rest} style={[{ backgroundColor: tint ?? colors.surfaceContainerHigh }, style]}>
        {content}
      </View>
    );
  }
  return (
    <GlassView
      {...rest}
      glassEffectStyle="regular"
      isInteractive={interactive}
      tintColor={tint}
      // The app's own theme choice, which the system's appearance may differ from.
      colorScheme={scheme}
      style={style}
    >
      {content}
    </GlassView>
  );
}
