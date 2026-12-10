import { ActivityIndicator } from "react-native";
import { useColors } from "~/hooks/useColors";

export function Spinner({ size = "large", color }: { size?: "small" | "large"; color?: string }) {
  const colors = useColors();
  return <ActivityIndicator size={size} color={color ?? colors.onSurfaceVariant} />;
}
