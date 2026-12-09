import { ActivityIndicator, View } from "react-native";
import { alpha, type Palette } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import type {
  ButtonProps,
  ButtonSize,
  ButtonVariant,
  IconButtonProps,
  IconButtonVariant,
} from "./Button.types";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { Touchable } from "./Touchable";

export type { ButtonProps, IconButtonProps };

function tokens(
  variant: ButtonVariant,
  c: Palette,
): { fill: string; border?: string; ink: string } {
  switch (variant) {
    case "filled":
      return { fill: c.primary, ink: c.onPrimary };
    case "tonal":
      return { fill: alpha(c.primary, 0.14), ink: c.primary };
    case "outlined":
      return { fill: c.surfaceContainerHigh, ink: c.onSurface };
    case "text":
      return { fill: "transparent", ink: c.primary };
    case "danger":
      return { fill: alpha(c.error, 0.14), ink: c.error };
  }
}

// UIKit's button sizes: small 28, medium 34, large 50, in the continuous capsule iOS 26 gives them.
const SIZE: Record<
  ButtonSize,
  { height: number; pad: number; icon: number; text: "subhead" | "body" | "headline" }
> = {
  sm: { height: 30, pad: 12, icon: 15, text: "subhead" },
  md: { height: 38, pad: 16, icon: 17, text: "body" },
  lg: { height: 50, pad: 20, icon: 19, text: "headline" },
};

/** A capsule button at UIKit's sizes; the press dims it, as the system's do. */
export function Button({
  label,
  onPress,
  variant = "filled",
  size = "md",
  icon,
  loading,
  disabled,
  block,
  testID,
}: ButtonProps) {
  const colors = useColors();
  const s = SIZE[size];
  const { fill, ink } = tokens(variant, colors);
  const off = disabled || loading;
  const content = disabled ? alpha(colors.onSurface, 0.3) : ink;
  return (
    <Touchable
      testID={testID}
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      className={`flex-row items-center justify-center gap-1.5 rounded-full ${block ? "self-stretch" : "self-start"}`}
      style={{
        height: s.height,
        paddingHorizontal: variant === "text" ? 4 : s.pad,
        backgroundColor: disabled && fill !== "transparent" ? alpha(colors.onSurface, 0.08) : fill,
      }}
    >
      {loading ? (
        <ActivityIndicator size="small" color={content} />
      ) : icon ? (
        <Icon name={icon} size={s.icon} color={content} />
      ) : null}
      <Text
        variant={s.text}
        numberOfLines={1}
        className={size === "lg" ? "" : "font-medium"}
        style={{ color: content }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

function iconTokens(
  variant: IconButtonVariant,
  c: Palette,
  color?: string,
): { fill: string; ink: string } {
  switch (variant) {
    case "filled":
      return { fill: c.primary, ink: c.onPrimary };
    case "tonal":
      return { fill: c.surfaceContainerHigh, ink: c.onSurface };
    case "danger":
      return { fill: c.error, ink: c.onError };
    default:
      return { fill: "transparent", ink: color ?? c.primary };
  }
}

export function IconButton({
  icon,
  onPress,
  label,
  variant = "standard",
  size = 36,
  iconSize = 20,
  color,
  disabled,
  testID,
}: IconButtonProps) {
  const colors = useColors();
  const { fill, ink } = iconTokens(variant, colors, color);
  return (
    <Touchable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      className="items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        backgroundColor: disabled && fill !== "transparent" ? alpha(colors.onSurface, 0.08) : fill,
      }}
    >
      <View pointerEvents="none">
        <Icon name={icon} size={iconSize} color={disabled ? alpha(colors.onSurface, 0.3) : ink} />
      </View>
    </Touchable>
  );
}
