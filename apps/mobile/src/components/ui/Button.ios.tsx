import {
  Host,
  HStack,
  ProgressView,
  Button as SwiftButton,
  Image as SwiftImage,
  Text as SwiftText,
} from "@expo/ui/swift-ui";
import {
  buttonBorderShape,
  buttonStyle,
  controlSize,
  disabled as disabledModifier,
  font,
  frame,
  lineLimit,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { View } from "react-native";
import { alpha, type Palette } from "~/const/colors";
import { ICONS } from "~/const/icons";
import { useColorScheme, useColors } from "~/hooks/useColors";
import type {
  ButtonProps,
  ButtonSize,
  ButtonVariant,
  IconButtonProps,
  IconButtonVariant,
} from "./Button.types";
import { Icon } from "./Icon";
import { Touchable } from "./Touchable";

export type { ButtonProps, IconButtonProps };

/** SwiftUI's button styles by this kit's variants: iOS has no outlined button, its bordered one stands in. */
const STYLE: Record<ButtonVariant, "borderedProminent" | "bordered" | "borderless"> = {
  filled: "borderedProminent",
  tonal: "bordered",
  outlined: "bordered",
  text: "borderless",
  danger: "bordered",
};

const CONTROL: Record<ButtonSize, "small" | "regular" | "large"> = {
  sm: "small",
  md: "regular",
  lg: "large",
};

/**
 * SwiftUI's own button in the system's capsule: its press, its disabled look and its Dynamic Type
 * are the system's. A large filled one, the kind a page ends on, is glass on iOS 26.
 */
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
  const scheme = useColorScheme();
  const off = disabled || loading;
  const style =
    variant === "filled" && size === "lg" && isLiquidGlassAvailable()
      ? "glassProminent"
      : STYLE[variant];
  return (
    <Host
      // The mode is read once, when the host mounts.
      key={block ? "block" : "inline"}
      matchContents={block ? { vertical: true } : true}
      colorScheme={scheme}
      style={block ? { alignSelf: "stretch" } : { alignSelf: "flex-start" }}
    >
      <SwiftButton
        testID={testID}
        onPress={onPress}
        role={variant === "danger" ? "destructive" : "default"}
        modifiers={[
          buttonStyle(style),
          buttonBorderShape("capsule"),
          controlSize(CONTROL[size]),
          // A filled button's label is white, which the dark theme's pale primary can't carry.
          tint(
            variant === "danger"
              ? colors.error
              : variant === "filled"
                ? colors.bubble
                : colors.primary,
          ),
          disabledModifier(!!off),
        ]}
      >
        <HStack
          spacing={6}
          modifiers={block ? [frame({ maxWidth: Number.POSITIVE_INFINITY })] : undefined}
        >
          {loading ? (
            <ProgressView />
          ) : icon ? (
            <SwiftImage systemName={ICONS[icon].ios} size={size === "sm" ? 14 : 16} />
          ) : null}
          <SwiftText
            modifiers={[
              font({ textStyle: size === "sm" ? "subheadline" : "body", weight: "medium" }),
              lineLimit(1),
            ]}
          >
            {label}
          </SwiftText>
        </HStack>
      </SwiftButton>
    </Host>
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
