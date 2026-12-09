import { Host } from "@expo/ui/jetpack-compose";
import { useColorScheme } from "~/hooks/useColors";
import { SwitchControl } from "./ListRow";

/** The switch in a Host of its own, shown only: the row around it takes the tap and carries the switch role. */
export function Switch({ value, disabled }: { value: boolean; disabled?: boolean }) {
  const scheme = useColorScheme();
  return (
    <Host matchContents colorScheme={scheme} pointerEvents="none">
      <SwitchControl value={value} disabled={disabled} />
    </Host>
  );
}
