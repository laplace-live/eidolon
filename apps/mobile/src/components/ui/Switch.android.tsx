import { Switch as ComposeSwitch, Host } from "@expo/ui/jetpack-compose";
import { alpha } from "~/const/colors";
import { useColorScheme, useColors } from "~/hooks/useColors";

/** Compose's Material 3 switch, shown only: the row around it takes the tap and carries the switch role. */
export function Switch({ value, disabled }: { value: boolean; disabled?: boolean }) {
  const scheme = useColorScheme();
  const c = useColors();
  return (
    <Host matchContents colorScheme={scheme} pointerEvents="none">
      <ComposeSwitch
        value={value}
        enabled={!disabled}
        colors={{
          checkedThumbColor: c.onPrimary,
          checkedTrackColor: c.primary,
          checkedBorderColor: c.primary,
          uncheckedThumbColor: c.outline,
          uncheckedTrackColor: c.surfaceContainerHighest,
          uncheckedBorderColor: c.outline,
          disabledCheckedThumbColor: c.surface,
          disabledCheckedTrackColor: alpha(c.onSurface, 0.12),
          disabledUncheckedThumbColor: alpha(c.onSurface, 0.38),
          disabledUncheckedTrackColor: alpha(c.surfaceContainerHighest, 0.12),
          disabledUncheckedBorderColor: alpha(c.onSurface, 0.12),
        }}
      />
    </Host>
  );
}
