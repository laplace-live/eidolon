import { CircularProgressIndicator, Host, LoadingIndicator } from "@expo/ui/jetpack-compose";
import { size as sizeModifier } from "@expo/ui/jetpack-compose/modifiers";
import { useColors } from "~/hooks/useColors";

/** Material 3's loading indicator for a region, its circular progress for an inline wait. */
export function Spinner({ size = "large", color }: { size?: "small" | "large"; color?: string }) {
  const colors = useColors();
  return (
    <Host matchContents>
      {size === "large" ? (
        <LoadingIndicator color={color ?? colors.primary} modifiers={[sizeModifier(48, 48)]} />
      ) : (
        <CircularProgressIndicator
          color={color ?? colors.primary}
          trackColor="transparent"
          strokeWidth={2.5}
          modifiers={[sizeModifier(20, 20)]}
        />
      )}
    </Host>
  );
}
