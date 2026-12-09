import {
  AlertDialog,
  Column,
  Text as ComposeText,
  Host,
  Row as Line,
  RadioButton,
  Shape,
  Spacer,
  TextButton,
  TextField,
  type TextFieldRef,
  useNativeState,
} from "@expo/ui/jetpack-compose";
import {
  fillMaxWidth,
  height,
  imePadding,
  padding,
  selectable,
  selectableGroup,
  testID as testIdModifier,
  verticalScroll,
} from "@expo/ui/jetpack-compose/modifiers";
import { useLingui } from "@lingui/react/macro";
import { Fragment, type ReactElement, useEffect, useRef, useState } from "react";
import { alpha } from "~/const/colors";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import type { FormProps, FormRow } from "./Form.types";
import { ListRow, useRowFill } from "./ListRow";

export type { FormProps, FormRow, FormSection } from "./Form.types";

type Place = { first: boolean; last: boolean };
type Picker = Extract<FormRow, { kind: "picker" }>;
/** One card of a group, drawn once its place among the others is known. */
type Card = { key: string; draw(place: Place): ReactElement };

/** A picker as Android's Settings has a list preference: its row opens a dialog of the choices. */
function PickerRow({ row, place }: { row: Picker; place: Place }) {
  const { t } = useLingui();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const chosen = row.options.find((option) => option.value === row.selected);
  return (
    <>
      <ListRow
        testID={row.testID}
        headline={row.label}
        supporting={chosen?.label}
        leading={row.leading ?? row.icon}
        tint={row.tint}
        action={{ kind: "click", onPress: () => setOpen(true) }}
        place={place}
      />
      {open ? (
        <AlertDialog
          onDismissRequest={() => setOpen(false)}
          colors={{
            containerColor: colors.surfaceContainerHigh,
            titleContentColor: colors.onSurface,
            textContentColor: colors.onSurfaceVariant,
          }}
        >
          <AlertDialog.Title>
            <ComposeText style={{ typography: "headlineSmall" }}>{row.label}</ComposeText>
          </AlertDialog.Title>
          <AlertDialog.Text>
            <Column modifiers={[selectableGroup()]}>
              {row.options.map((option) => {
                const selected = option.value === row.selected;
                return (
                  <Line
                    key={option.value}
                    verticalAlignment="center"
                    horizontalArrangement={{ spacedBy: 12 }}
                    modifiers={[
                      fillMaxWidth(),
                      height(56),
                      selectable(
                        selected,
                        () => {
                          setOpen(false);
                          if (selected) return;
                          haptics.select();
                          row.onSelect(option.value);
                        },
                        "radioButton",
                      ),
                    ]}
                  >
                    <RadioButton
                      selected={selected}
                      colors={{
                        selectedColor: colors.primary,
                        unselectedColor: colors.onSurfaceVariant,
                      }}
                    />
                    <ComposeText color={colors.onSurface} style={{ typography: "bodyLarge" }}>
                      {option.label}
                    </ComposeText>
                  </Line>
                );
              })}
            </Column>
          </AlertDialog.Text>
          <AlertDialog.DismissButton>
            <TextButton onClick={() => setOpen(false)} colors={{ contentColor: colors.primary }}>
              <ComposeText style={{ typography: "labelLarge" }}>{t`Cancel`}</ComposeText>
            </TextButton>
          </AlertDialog.DismissButton>
        </AlertDialog>
      ) : null}
    </>
  );
}

/**
 * Compose's text field as a group's card. It keeps what is typed and hands it over on Done, on
 * losing focus and on leaving the page: a tap elsewhere doesn't take a Compose field's focus.
 */
function TextRow({ row, place }: { row: Extract<FormRow, { kind: "text" }>; place: Place }) {
  const colors = useColors();
  const fill = useRowFill();
  const field = useRef<TextFieldRef>(null);
  const text = useNativeState(row.value);
  const typed = useRef(row.value);
  const handed = useRef(row.value);
  const submit = useRef(row.onSubmit);
  useEffect(() => {
    submit.current = row.onSubmit;
  });
  // The value as the computer has it, once it changes there.
  useEffect(() => {
    typed.current = row.value;
    handed.current = row.value;
    text.set(row.value);
  }, [row.value, text]);
  const hand = () => {
    if (typed.current === handed.current) return;
    handed.current = typed.current;
    submit.current(typed.current);
  };
  useEffect(
    () => () => {
      if (typed.current !== handed.current) submit.current(typed.current);
    },
    [],
  );
  const outer = (at: boolean) => (at ? 20 : 4);
  return (
    <TextField
      ref={field}
      value={text}
      singleLine
      maxLength={row.maxLength}
      onValueChange={(next) => {
        typed.current = next;
      }}
      onFocusChanged={(focused) => {
        if (!focused) hand();
      }}
      keyboardOptions={{ imeAction: "done", capitalization: "sentences" }}
      keyboardActions={{
        onDone: () => {
          hand();
          void field.current?.blur();
        },
      }}
      textStyle={{ fontSize: 16, lineHeight: 24, letterSpacing: 0.5 }}
      textSelectionColors={{
        handleColor: colors.primary,
        backgroundColor: alpha(colors.primary, 0.4),
      }}
      shape={Shape.RoundedCorner({
        cornerRadii: {
          topStart: outer(place.first),
          topEnd: outer(place.first),
          bottomStart: outer(place.last),
          bottomEnd: outer(place.last),
        },
      })}
      colors={{
        focusedTextColor: colors.onSurface,
        unfocusedTextColor: colors.onSurface,
        focusedContainerColor: fill,
        unfocusedContainerColor: fill,
        focusedIndicatorColor: "transparent",
        unfocusedIndicatorColor: "transparent",
        cursorColor: colors.primary,
        focusedPlaceholderColor: colors.onSurfaceVariant,
        unfocusedPlaceholderColor: colors.onSurfaceVariant,
      }}
      modifiers={[fillMaxWidth(), ...(row.testID ? [testIdModifier(row.testID)] : [])]}
    >
      <TextField.Placeholder>
        <ComposeText style={{ typography: "bodyLarge" }}>{row.label}</ComposeText>
      </TextField.Placeholder>
    </TextField>
  );
}

/** A row as its cards: an inline picker is one card a choice. */
function cards(row: FormRow): Card[] {
  const one = (draw: Card["draw"]): Card[] => [{ key: row.label, draw }];
  switch (row.kind) {
    case "picker":
      if (!row.inline) return one((place) => <PickerRow row={row} place={place} />);
      return row.options.map((option) => ({
        key: `${row.label}-${option.value}`,
        draw: (place) => (
          <ListRow
            testID={row.testID ? `${row.testID}-${option.value}` : undefined}
            headline={option.label}
            action={{
              kind: "radio",
              selected: row.selected === option.value,
              onSelect: () => row.onSelect(option.value),
            }}
            place={place}
          />
        ),
      }));
    case "text":
      return one((place) => <TextRow row={row} place={place} />);
    case "switch":
      return one((place) => (
        <ListRow
          testID={row.testID}
          headline={row.label}
          supporting={row.note}
          leading={row.leading ?? row.icon}
          tint={row.tint}
          disabled={row.disabled}
          action={{ kind: "switch", value: row.value, onChange: row.onChange }}
          place={place}
        />
      ));
    case "check":
      return one((place) => (
        <ListRow
          testID={row.testID}
          headline={row.label}
          supporting={row.note}
          leading={row.leading ?? row.icon}
          tint={row.tint}
          action={{ kind: "check", checked: row.checked, onPress: row.onPress }}
          place={place}
        />
      ));
    case "value":
      return one((place) => (
        <ListRow
          testID={row.testID}
          headline={row.label}
          leading={row.leading ?? row.icon}
          tint={row.tint}
          value={row.value}
          place={place}
        />
      ));
    case "link":
      return one((place) => (
        <ListRow
          testID={row.testID}
          headline={row.label}
          supporting={row.note}
          leading={row.leading ?? row.icon}
          tint={row.tint}
          value={row.value}
          destructive={row.destructive}
          action={{ kind: "click", onPress: row.onPress }}
          place={place}
        />
      ));
  }
}

/**
 * The form as one Compose tree: Material 3's list items on the cards of Android's Settings, which
 * scrolls itself. `title` is iOS's; here the page's own top bar carries it.
 */
export function Form({ sections }: FormProps) {
  const scheme = useColorScheme();
  const colors = useColors();
  return (
    <Host colorScheme={scheme} style={{ flex: 1 }}>
      <Column modifiers={[imePadding(), verticalScroll(), padding(16, 0, 16, 40)]}>
        {sections.map((section) => {
          const rows = section.rows.flatMap(cards);
          return (
            <Fragment key={section.key}>
              {section.title ? (
                <ComposeText
                  color={colors.primary}
                  style={{ typography: "titleSmall" }}
                  modifiers={[padding(8, 24, 8, 8)]}
                >
                  {section.title}
                </ComposeText>
              ) : (
                <Spacer modifiers={[height(16)]} />
              )}
              {rows.map((card, at) => (
                <Fragment key={card.key}>
                  {at > 0 ? <Spacer modifiers={[height(2)]} /> : null}
                  {card.draw({ first: at === 0, last: at === rows.length - 1 })}
                </Fragment>
              ))}
              {section.footer ? (
                <ComposeText
                  color={colors.onSurfaceVariant}
                  style={{ typography: "bodySmall" }}
                  modifiers={[padding(8, 8, 8, 0)]}
                >
                  {section.footer}
                </ComposeText>
              ) : null}
            </Fragment>
          );
        })}
      </Column>
    </Host>
  );
}
