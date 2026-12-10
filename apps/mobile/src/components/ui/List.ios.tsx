import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { useColors } from "~/hooks/useColors";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";

/** The page color under grouped lists: iOS's grouped background. */
export const GROUPED_PAGE = "bg-surface-container";
const ROW_FILL = "bg-surface dark:bg-surface-container-high";

/** A group of rows with an optional footnote below: one inset card with hairlines, as iOS's Settings has it. */
export function ListGroup({ footer, children }: { footer?: string; children: ReactNode }) {
  const rows = Children.toArray(children).filter(isValidElement);
  const last = rows.length - 1;
  return (
    <View>
      <View className="h-4" />
      <View className={`mx-edge overflow-hidden rounded-[22px] ${ROW_FILL}`}>
        {rows.map((row, index) => (
          <View key={row.key ?? index}>
            {row}
            {index < last ? <View className="ml-4 h-px bg-outline-variant" /> : null}
          </View>
        ))}
      </View>
      {footer ? (
        <Text variant="footnote" tone="muted" className="mx-edge px-4 pt-2">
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

export function ListItem({ headline, supporting, leading }: ListItemProps) {
  const colors = useColors();
  return (
    <View accessible className="min-h-[52px] flex-row items-center gap-3 px-4 py-2.5">
      {typeof leading === "string" ? (
        <View className="w-7 items-center">
          <Icon name={leading} size={22} color={colors.primary} />
        </View>
      ) : (
        leading
      )}
      <View className="flex-1 gap-0.5">
        <Text numberOfLines={1}>{headline}</Text>
        {supporting ? (
          <Text variant="footnote" tone="muted">
            {supporting}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
