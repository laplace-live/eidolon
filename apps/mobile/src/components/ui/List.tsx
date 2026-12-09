import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import { Icon, type IconName } from "./Icon";
import { Switch } from "./Switch";
import { Text } from "./Text";
import { Touchable } from "./Touchable";

const IOS = Platform.OS === "ios";

/** The page color under grouped lists: iOS's grouped background, Android's Settings page. */
export const GROUPED_PAGE = IOS ? "bg-surface-container" : "bg-surface-container dark:bg-surface";
const ROW_FILL = IOS
  ? "bg-surface dark:bg-surface-container-high"
  : "bg-surface dark:bg-surface-container-high";

export function SectionHeader({ title }: { title: string }) {
  return IOS ? (
    <Text
      variant="footnote"
      tone="muted"
      accessibilityRole="header"
      className="mx-edge px-4 pt-6 pb-2 uppercase"
    >
      {title}
    </Text>
  ) : (
    <Text
      variant="subhead"
      tone="primary"
      accessibilityRole="header"
      className="mx-edge px-2 pt-6 pb-2 font-medium"
    >
      {title}
    </Text>
  );
}

/**
 * A group of rows with an optional title above and footnote below: one inset card with hairlines
 * on iOS, each row its own card 2 dp apart on Android, as each platform's Settings has them.
 */
export function ListGroup({
  title,
  footer,
  children,
}: {
  title?: string;
  footer?: string;
  children: ReactNode;
}) {
  const rows = Children.toArray(children).filter(isValidElement);
  const last = rows.length - 1;
  return (
    <View>
      {title ? <SectionHeader title={title} /> : <View className="h-4" />}
      {IOS ? (
        <View className={`mx-edge overflow-hidden rounded-[22px] ${ROW_FILL}`}>
          {rows.map((row, index) => (
            <View key={row.key ?? index}>
              {row}
              {index < last ? <View className="ml-4 h-px bg-outline-variant" /> : null}
            </View>
          ))}
        </View>
      ) : (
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
      )}
      {footer ? (
        <Text variant="footnote" tone="muted" className={`mx-edge pt-2 ${IOS ? "px-4" : "px-2"}`}>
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
  /** Text at the end (a setting's value) or any node. */
  trailing?: ReactNode;
  /** Shows the disclosure chevron iOS puts on rows that open a page. */
  chevron?: boolean;
  onPress?: () => void;
  /** Deletes something of the owner's: the headline turns error red. */
  destructive?: boolean;
  disabled?: boolean;
  accessibilityRole?: "button" | "link" | "switch";
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  testID?: string;
}

export function ListItem({
  headline,
  supporting,
  leading,
  trailing,
  chevron,
  onPress,
  destructive,
  disabled,
  accessibilityRole,
  accessibilityState,
  testID,
}: ListItemProps) {
  const colors = useColors();
  const lead =
    typeof leading === "string" ? (
      <View className={IOS ? "w-7 items-center" : "size-10 items-center justify-center"}>
        <Icon
          name={leading}
          size={IOS ? 22 : 24}
          color={destructive ? colors.error : IOS ? colors.primary : colors.onSurfaceVariant}
        />
      </View>
    ) : (
      leading
    );
  return (
    <Touchable
      testID={testID}
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole={accessibilityRole ?? (onPress ? "button" : undefined)}
      accessibilityState={{ disabled, ...accessibilityState }}
      className={`flex-row items-center gap-3 px-4 ${IOS ? "min-h-[52px] py-2.5" : "min-h-[72px] gap-4 py-3"} ${disabled ? "opacity-40" : ""}`}
    >
      {lead}
      <View className="flex-1 gap-0.5">
        <Text numberOfLines={1} tone={destructive ? "error" : "default"}>
          {headline}
        </Text>
        {supporting ? (
          <Text variant={IOS ? "footnote" : "subhead"} tone="muted">
            {supporting}
          </Text>
        ) : null}
      </View>
      {typeof trailing === "string" ? (
        <Text numberOfLines={1} tone="muted" className="max-w-[45%] text-right">
          {trailing}
        </Text>
      ) : (
        trailing
      )}
      {chevron && IOS ? <Icon name="chevronRight" size={14} color={colors.outline} /> : null}
    </Touchable>
  );
}

/** A row that flips a boolean: the whole row is the switch. */
export function SwitchItem({
  value,
  onValueChange,
  ...item
}: Omit<ListItemProps, "trailing" | "onPress" | "accessibilityRole" | "accessibilityState"> & {
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <ListItem
      {...item}
      trailing={<Switch value={value} disabled={item.disabled} />}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => {
        haptics.toggle();
        onValueChange(!value);
      }}
    />
  );
}

/** One choice of several: the chosen row carries a checkmark. */
export function ChoiceItem({
  selected,
  onSelect,
  ...item
}: Omit<ListItemProps, "trailing" | "onPress"> & { selected: boolean; onSelect: () => void }) {
  const colors = useColors();
  return (
    <ListItem
      {...item}
      trailing={selected ? <Icon name="check" size={20} color={colors.primary} /> : undefined}
      accessibilityState={{ checked: selected }}
      onPress={() => {
        if (selected) return;
        haptics.select();
        onSelect();
      }}
    />
  );
}
