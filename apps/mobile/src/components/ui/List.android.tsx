import { Host } from "@expo/ui/jetpack-compose";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { useColorScheme } from "~/hooks/useColors";
import type { IconName } from "./Icon";
import { ListRow, type RowAction } from "./ListRow";
import { Text } from "./Text";

/** The page color under grouped lists, as Android's Settings has it. */
export const GROUPED_PAGE = "bg-surface-container dark:bg-surface";
const ROW_FILL = "bg-surface dark:bg-surface-container-high";

export function SectionHeader({ title }: { title: string }) {
  return (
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
 * A group of rows with an optional title above and footnote below: each row its own card 2 dp
 * apart, the group's outer corners wide, as Android's Settings has them.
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

type RowItem = Omit<
  ListItemProps,
  "trailing" | "chevron" | "onPress" | "accessibilityRole" | "accessibilityState"
>;

/** Compose's Material 3 list item in a Host of its own, on the card its group draws under it. */
function Row({
  action,
  value,
  trailing,
  ...item
}: RowItem & { action?: RowAction; value?: string; trailing?: ReactElement }) {
  const scheme = useColorScheme();
  return (
    <Host colorScheme={scheme} matchContents={{ vertical: true }} style={{ alignSelf: "stretch" }}>
      <ListRow {...item} action={action} value={value} trailing={trailing} />
    </Host>
  );
}

/** A row; one that says whether it is checked is drawn with Material's checkbox in place of `trailing`. */
export function ListItem({
  trailing,
  chevron: _,
  onPress,
  accessibilityRole: __,
  accessibilityState,
  ...item
}: ListItemProps) {
  const checked = accessibilityState?.checked;
  return (
    <Row
      {...item}
      action={
        !onPress
          ? undefined
          : checked === undefined
            ? { kind: "click", onPress }
            : { kind: "check", checked, onPress }
      }
      value={typeof trailing === "string" ? trailing : undefined}
      trailing={isValidElement(trailing) ? trailing : undefined}
    />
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
  const { chevron: _, ...row } = item;
  return <Row {...row} action={{ kind: "switch", value, onChange: onValueChange }} />;
}

/** One choice of several: the chosen row's radio button is on. */
export function ChoiceItem({
  selected,
  onSelect,
  ...item
}: Omit<ListItemProps, "trailing" | "onPress"> & { selected: boolean; onSelect: () => void }) {
  const { chevron: _, accessibilityRole: __, accessibilityState: ___, ...row } = item;
  return <Row {...row} action={{ kind: "radio", selected, onSelect }} />;
}
