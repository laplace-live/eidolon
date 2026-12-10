import {
  Checkbox,
  Icon as ComposeIcon,
  ListItem as ComposeListItem,
  Switch as ComposeSwitch,
  Text as ComposeText,
  RadioButton,
  RNHostView,
  type TextFieldProps,
} from "@expo/ui/jetpack-compose";
import {
  clickable,
  clip,
  Shapes,
  selectable,
  testID as testIdModifier,
  toggleable,
} from "@expo/ui/jetpack-compose/modifiers";
import type { ReactElement } from "react";
import { View } from "react-native";
import { alpha, type Palette } from "~/const/colors";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import { Icon, type IconName } from "./Icon";

// Vector drawables: a font glyph here would be read out as a word of the row.
const CHECK = require("../../../assets/icons/check.xml");
const CLOSE = require("../../../assets/icons/close.xml");

/** Compose's Material 3 switch with its thumb icons, for inside a Host; it shows and takes no tap. */
function SwitchControl({ value, disabled }: { value: boolean; disabled?: boolean }) {
  const c = useColors();
  return (
    <ComposeSwitch
      value={value}
      enabled={!disabled}
      colors={{
        checkedThumbColor: c.onPrimary,
        checkedTrackColor: c.primary,
        checkedBorderColor: c.primary,
        checkedIconColor: c.primary,
        uncheckedThumbColor: c.outline,
        uncheckedTrackColor: c.surfaceContainerHighest,
        uncheckedBorderColor: c.outline,
        uncheckedIconColor: c.surfaceContainerHighest,
        disabledCheckedThumbColor: c.surface,
        disabledCheckedTrackColor: alpha(c.onSurface, 0.12),
        disabledCheckedBorderColor: "transparent",
        disabledCheckedIconColor: alpha(c.onSurface, 0.38),
        disabledUncheckedThumbColor: alpha(c.onSurface, 0.38),
        disabledUncheckedTrackColor: alpha(c.surfaceContainerHighest, 0.12),
        disabledUncheckedBorderColor: alpha(c.onSurface, 0.12),
        disabledUncheckedIconColor: alpha(c.surfaceContainerHighest, 0.38),
      }}
    >
      <ComposeSwitch.ThumbContent>
        <ComposeIcon source={value ? CHECK : CLOSE} size={ComposeSwitch.DefaultIconSize} />
      </ComposeSwitch.ThumbContent>
    </ComposeSwitch>
  );
}

/** What a tap on a row does, which also picks the Material control drawn in it. */
export type RowAction =
  | { kind: "click"; onPress(): void }
  | { kind: "switch"; value: boolean; onChange(next: boolean): void }
  | { kind: "radio"; selected: boolean; onSelect(): void }
  | { kind: "check"; checked: boolean; onPress(): void };

export interface ListRowProps {
  headline: string;
  supporting?: string;
  /** An icon, drawn on a circle, or an element such as an avatar. */
  leading?: IconName | ReactElement;
  /** The icon's circle in a color of its own, as Android's Settings gives each kind of thing one. */
  tint?: string;
  /** Text at the row's end, such as a setting's value. */
  value?: string;
  action?: RowAction;
  /** Deletes something of the owner's: the headline and icon turn error red. */
  destructive?: boolean;
  disabled?: boolean;
  testID?: string;
  /** Where the row sits in its group: it then fills and rounds itself as a card of Android's Settings. */
  place?: { first: boolean; last: boolean };
}

/** The corners of a group's first and last card, and of those between. */
const OUTER = 20;
const INNER = 4;

/** A card's corners by where it sits in its group. */
export function cardCorners(place: { first: boolean; last: boolean }) {
  const top = place.first ? OUTER : INNER;
  const bottom = place.last ? OUTER : INNER;
  return { topStart: top, topEnd: top, bottomStart: bottom, bottomEnd: bottom };
}

/** The fill of a row's card on a grouped page: lighter than the page in light, a step up in dark. */
export function useRowFill(): string {
  const colors = useColors();
  return useColorScheme() === "light" ? colors.surface : colors.surfaceContainerHigh;
}

/** The kit's text field on `container`: the theme's ink, cursor and selection, no indicator line. */
export function fieldLook(
  c: Palette,
  container: string,
): Pick<TextFieldProps, "textStyle" | "textSelectionColors" | "colors"> {
  return {
    textStyle: { fontSize: 16, lineHeight: 24, letterSpacing: 0.5 },
    textSelectionColors: { handleColor: c.primary, backgroundColor: alpha(c.primary, 0.4) },
    colors: {
      focusedTextColor: c.onSurface,
      unfocusedTextColor: c.onSurface,
      focusedContainerColor: container,
      unfocusedContainerColor: container,
      focusedIndicatorColor: "transparent",
      unfocusedIndicatorColor: "transparent",
      cursorColor: c.primary,
      focusedPlaceholderColor: c.onSurfaceVariant,
      unfocusedPlaceholderColor: c.onSurfaceVariant,
    },
  };
}

/**
 * Compose's Material 3 list item, for inside a Host: Form draws a page of them in one Host, List
 * one a row. Its switch, radio button or checkbox only shows; the row takes the tap and says its
 * role and state to a screen reader.
 */
export function ListRow({
  headline,
  supporting,
  leading,
  tint,
  value,
  action,
  destructive,
  disabled,
  testID,
  place,
}: ListRowProps) {
  const c = useColors();
  const fill = useRowFill();
  const dim = (color: string) => (disabled ? alpha(color, 0.38) : color);
  const on = !disabled;

  const press = !action
    ? null
    : action.kind === "switch"
      ? toggleable(
          action.value,
          () => {
            haptics.toggle();
            action.onChange(!action.value);
          },
          { role: "switch", enabled: on },
        )
      : action.kind === "check"
        ? toggleable(
            action.checked,
            () => {
              haptics.select();
              action.onPress();
            },
            { role: "checkbox", enabled: on },
          )
        : !on
          ? null
          : action.kind === "radio"
            ? selectable(
                action.selected,
                // The chosen option reports its tap too: a chat pins the level it only inherited.
                () => {
                  if (!action.selected) haptics.select();
                  action.onSelect();
                },
                "radioButton",
              )
            : clickable(action.onPress);

  const lead =
    action?.kind === "radio" ? (
      <RadioButton
        selected={action.selected}
        enabled={on}
        colors={{
          selectedColor: c.primary,
          unselectedColor: c.onSurfaceVariant,
          disabledSelectedColor: alpha(c.onSurface, 0.38),
          disabledUnselectedColor: alpha(c.onSurface, 0.38),
        }}
      />
    ) : typeof leading === "string" ? (
      // The row's merged words are what a screen reader says, so the icon stays a hidden view.
      <RNHostView matchContents>
        <View
          className="size-10 items-center justify-center rounded-full"
          style={{
            backgroundColor: destructive ? c.errorContainer : (tint ?? c.secondaryContainer),
            opacity: disabled ? 0.38 : 1,
          }}
        >
          <Icon
            name={leading}
            size={22}
            color={destructive ? c.onErrorContainer : tint ? "#ffffff" : c.onSecondaryContainer}
          />
        </View>
      </RNHostView>
    ) : leading ? (
      <RNHostView matchContents>{leading}</RNHostView>
    ) : null;

  const trail =
    action?.kind === "switch" ? (
      <SwitchControl value={action.value} disabled={disabled} />
    ) : action?.kind === "check" ? (
      <Checkbox
        value={action.checked}
        enabled={on}
        colors={{
          checkedColor: c.primary,
          uncheckedColor: c.onSurfaceVariant,
          checkmarkColor: c.onPrimary,
        }}
      />
    ) : value ? (
      <ComposeText maxLines={1} overflow="ellipsis" style={{ typography: "bodyMedium" }}>
        {value}
      </ComposeText>
    ) : null;

  return (
    <ComposeListItem
      // Compose doesn't draw a slot that is added after the item, so a new set of slots is a new item.
      key={`${supporting ? "s" : ""}${lead ? "l" : ""}${trail ? "t" : ""}`}
      colors={{
        containerColor: place ? fill : "transparent",
        contentColor: dim(destructive ? c.error : c.onSurface),
        supportingContentColor: dim(c.onSurfaceVariant),
        trailingContentColor: dim(c.onSurfaceVariant),
      }}
      modifiers={[
        ...(place ? [clip(Shapes.RoundedCorner(cardCorners(place)))] : []),
        ...(press ? [press] : []),
        ...(testID ? [testIdModifier(testID)] : []),
      ]}
    >
      <ComposeListItem.HeadlineContent>
        <ComposeText maxLines={1} overflow="ellipsis" style={{ typography: "bodyLarge" }}>
          {headline}
        </ComposeText>
      </ComposeListItem.HeadlineContent>
      {supporting ? (
        <ComposeListItem.SupportingContent>
          <ComposeText style={{ typography: "bodyMedium" }}>{supporting}</ComposeText>
        </ComposeListItem.SupportingContent>
      ) : null}
      {lead ? <ComposeListItem.LeadingContent>{lead}</ComposeListItem.LeadingContent> : null}
      {trail ? <ComposeListItem.TrailingContent>{trail}</ComposeListItem.TrailingContent> : null}
    </ComposeListItem>
  );
}
