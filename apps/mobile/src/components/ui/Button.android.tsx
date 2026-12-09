import {
  CircularProgressIndicator,
  Button as ComposeButton,
  IconButton as ComposeIconButton,
  Text as ComposeText,
  FilledIconButton,
  FilledTonalButton,
  FilledTonalIconButton,
  Host,
  OutlinedButton,
  RNHostView,
  Row,
  TextButton,
} from "@expo/ui/jetpack-compose";
import {
  fillMaxWidth,
  height,
  semantics,
  size as sizeModifier,
  testID as testIdModifier,
} from "@expo/ui/jetpack-compose/modifiers";
import { alpha, type Palette } from "~/const/colors";
import { useColorScheme, useColors } from "~/hooks/useColors";
import type {
  ButtonProps,
  ButtonSize,
  ButtonVariant,
  IconButtonProps,
  IconButtonVariant,
} from "./Button.types";
import { Icon } from "./Icon";

export type { ButtonProps, IconButtonProps };

function tokens(
  variant: ButtonVariant,
  c: Palette,
): { fill: string; border?: string; ink: string } {
  switch (variant) {
    case "filled":
      return { fill: c.primary, ink: c.onPrimary };
    case "tonal":
      return { fill: c.secondaryContainer, ink: c.onSecondaryContainer };
    case "outlined":
      return { fill: "transparent", border: c.outlineVariant, ink: c.onSurfaceVariant };
    case "text":
      return { fill: "transparent", ink: c.primary };
    case "danger":
      return { fill: c.errorContainer, ink: c.onErrorContainer };
  }
}

const SIZE: Record<
  ButtonSize,
  { height: number; pad: number; gap: number; icon: number; fontSize: number; lineHeight: number }
> = {
  sm: { height: 32, pad: 12, gap: 6, icon: 18, fontSize: 14, lineHeight: 20 },
  md: { height: 40, pad: 16, gap: 8, icon: 18, fontSize: 14, lineHeight: 20 },
  lg: { height: 56, pad: 24, gap: 8, icon: 24, fontSize: 16, lineHeight: 24 },
};

/** Compose's Material 3 pill button. */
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
  const scheme = useColorScheme();
  const colors = useColors();
  const s = SIZE[size];
  const stretch = !!block;
  const { fill, border, ink } = tokens(variant, colors);
  const borderHex = border as `#${string}` | undefined;
  // A disabled button drops its color for onSurface at 12% and 38%; a loading one keeps its own.
  const disabledContainer =
    loading && !disabled
      ? fill
      : fill === "transparent"
        ? "transparent"
        : alpha(colors.onSurface, 0.12);
  const content = disabled ? alpha(colors.onSurface, 0.38) : ink;
  const Component = border
    ? OutlinedButton
    : variant === "text"
      ? TextButton
      : variant === "tonal"
        ? FilledTonalButton
        : ComposeButton;
  return (
    <Host
      key={stretch ? "block" : "inline"}
      colorScheme={scheme}
      colorOverrides={borderHex ? { outline: borderHex, outlineVariant: borderHex } : undefined}
      matchContents={stretch ? { vertical: true } : true}
      style={stretch ? { alignSelf: "stretch" } : { alignSelf: "flex-start" }}
    >
      <Component
        enabled={!disabled && !loading}
        onClick={onPress}
        contentPadding={{ start: s.pad, top: 0, end: s.pad, bottom: 0 }}
        colors={{
          containerColor: fill,
          contentColor: ink,
          disabledContainerColor: disabledContainer,
          disabledContentColor: content,
        }}
        modifiers={[
          height(s.height),
          ...(stretch ? [fillMaxWidth()] : []),
          semantics({ contentDescription: label }),
          ...(testID ? [testIdModifier(testID)] : []),
        ]}
      >
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: s.gap }}>
          {loading ? (
            <CircularProgressIndicator
              color={content}
              strokeWidth={2}
              modifiers={[sizeModifier(s.icon, s.icon)]}
            />
          ) : icon ? (
            <RNHostView matchContents>
              <Icon name={icon} size={s.icon} color={content} />
            </RNHostView>
          ) : null}
          <ComposeText
            color={content}
            maxLines={1}
            softWrap={false}
            style={{ fontSize: s.fontSize, lineHeight: s.lineHeight, fontWeight: "500" }}
          >
            {label}
          </ComposeText>
        </Row>
      </Component>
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
      return { fill: c.surfaceContainerHighest, ink: c.onSurface };
    case "danger":
      return { fill: c.error, ink: c.onError };
    default:
      return { fill: "transparent", ink: color ?? c.onSurfaceVariant };
  }
}

/** Compose's Material 3 circular icon button. */
export function IconButton({
  icon,
  onPress,
  label,
  variant = "standard",
  size = 40,
  iconSize = 24,
  color,
  disabled,
  testID,
}: IconButtonProps) {
  const scheme = useColorScheme();
  const colors = useColors();
  const { fill, ink } = iconTokens(variant, colors, color);
  const content = disabled ? alpha(colors.onSurface, 0.38) : ink;
  const disabledFill = fill === "transparent" ? "transparent" : alpha(colors.onSurface, 0.12);
  const Component =
    variant === "filled" || variant === "danger"
      ? FilledIconButton
      : variant === "tonal"
        ? FilledTonalIconButton
        : ComposeIconButton;
  return (
    <Host matchContents colorScheme={scheme}>
      <Component
        enabled={!disabled}
        onClick={onPress}
        colors={{
          containerColor: fill,
          contentColor: ink,
          disabledContainerColor: disabledFill,
          disabledContentColor: content,
        }}
        modifiers={[
          sizeModifier(size, size),
          semantics({ contentDescription: label }),
          ...(testID ? [testIdModifier(testID)] : []),
        ]}
      >
        <RNHostView matchContents>
          <Icon name={icon} size={iconSize} color={content} />
        </RNHostView>
      </Component>
    </Host>
  );
}
