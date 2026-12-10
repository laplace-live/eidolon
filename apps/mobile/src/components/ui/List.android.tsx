import { Host } from "@expo/ui/jetpack-compose";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { useColorScheme } from "~/hooks/useColors";
import type { IconName } from "./Icon";
import { ListRow } from "./ListRow";
import { Text } from "./Text";

/** The page color under grouped lists, as Android's Settings has it. */
export const GROUPED_PAGE = "bg-surface-container dark:bg-surface";
const ROW_FILL = "bg-surface dark:bg-surface-container-high";

/**
 * A group of rows with an optional footnote below: each row its own card 2 dp apart, the group's
 * outer corners wide, as Android's Settings has them.
 */
export function ListGroup({ footer, children }: { footer?: string; children: ReactNode }) {
  const rows = Children.toArray(children).filter(isValidElement);
  const last = rows.length - 1;
  return (
    <View>
      <View className="h-4" />
      <View className="gap-0.5 px-edge">
        {rows.map((row, index) => (
          <View
            key={row.key ?? index}
            className={`overflow-hidden ${ROW_FILL} ${index === 0 ? "rounded-t-[20px]" : "rounded-t-sm"} ${index === last ? "rounded-b-[20px]" : "rounded-b-sm"}`}
          >
            {row}
          </View>
        ))}
      </View>
      {footer ? (
        <Text variant="footnote" tone="muted" className="mx-edge px-2 pt-2">
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

export interface ListItemProps {
  headline: string;
  supporting?: string;
  /** An icon, or an element such as an avatar. */
  leading?: IconName | ReactElement;
}

/** Compose's Material 3 list item in a Host of its own, on the card its group draws under it. */
export function ListItem(item: ListItemProps) {
  const scheme = useColorScheme();
  return (
    <Host colorScheme={scheme} matchContents={{ vertical: true }} style={{ alignSelf: "stretch" }}>
      <ListRow {...item} />
    </Host>
  );
}
