import { Stack } from "expo-router";
import { useColors } from "~/hooks/useColors";

export default function Layout() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface } }}
    />
  );
}
