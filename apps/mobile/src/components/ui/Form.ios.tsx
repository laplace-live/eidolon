import {
  Host,
  HStack,
  Label,
  LabeledContent,
  NavigationStack,
  Picker,
  RNHostView,
  Section,
  Spacer,
  Button as SwiftButton,
  Form as SwiftForm,
  Image as SwiftImage,
  Text as SwiftText,
  TextField,
  Toggle,
  useNativeState,
  VStack,
} from "@expo/ui/swift-ui";
import {
  background,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  labelsHidden,
  navigationTitle,
  pickerStyle,
  scrollContentBackground,
  shapes,
  submitLabel,
  tag,
  tint,
  toolbarTitleDisplayMode,
} from "@expo/ui/swift-ui/modifiers";
import { Stack } from "expo-router";
import { type ReactElement, useEffect, useRef } from "react";
import { ICONS, type IconName } from "~/const/icons";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { haptics } from "~/lib/haptics";
import type { FormProps, FormRow } from "./Form.types";

export type { FormProps, FormRow, FormSection } from "./Form.types";

/** SwiftUI's button role, which a lint rule for ARIA roles would take for one of those. */
const DESTRUCTIVE = "destructive" as const;

/** An icon on a colored rounded tile, as each row of the system's Settings has. */
function Tile({ icon, tint }: { icon: IconName; tint: string }) {
  return (
    <SwiftImage
      systemName={ICONS[icon].ios}
      size={15}
      color="white"
      modifiers={[
        frame({ width: 29, height: 29 }),
        background(
          tint,
          shapes.roundedRectangle({ cornerRadius: 7, roundedCornerStyle: "continuous" }),
        ),
      ]}
    />
  );
}

function Title({ row, fallback }: { row: FormRow; fallback: string }) {
  const title =
    "note" in row && row.note ? (
      <VStack alignment="leading" spacing={2}>
        <SwiftText>{row.label}</SwiftText>
        <SwiftText modifiers={[font({ textStyle: "footnote" }), foregroundStyle("secondary")]}>
          {row.note}
        </SwiftText>
      </VStack>
    ) : (
      <SwiftText>{row.label}</SwiftText>
    );
  if (row.leading) {
    return (
      <HStack spacing={12}>
        <RNHostView matchContents>{row.leading}</RNHostView>
        {title}
      </HStack>
    );
  }
  return row.icon ? (
    <Label icon={<Tile icon={row.icon} tint={row.tint ?? fallback} />}>{title}</Label>
  ) : (
    title
  );
}

/** SwiftUI's own text field, which keeps what is typed itself and hands it over on Done. */
function TextRow({ row }: { row: Extract<FormRow, { kind: "text" }> }) {
  const text = useNativeState(row.value);
  const typed = useRef(row.value);
  // The name as the computer has it, once it changes there.
  useEffect(() => {
    typed.current = row.value;
    text.set(row.value);
  }, [row.value, text]);
  return (
    <TextField
      testID={row.testID}
      text={text}
      placeholder={row.label}
      maxLength={row.maxLength}
      onTextChange={(next) => {
        typed.current = next;
      }}
      onFocusChange={(focused) => {
        if (focused) return;
        row.onSubmit(typed.current);
        // A field left empty goes back to what it held.
        if (typed.current.trim() === "") {
          typed.current = row.value;
          text.set(row.value);
        }
      }}
      modifiers={[submitLabel("done")]}
    />
  );
}

function Row({ row, fallback }: { row: FormRow; fallback: string }): ReactElement {
  const colors = useColors();
  switch (row.kind) {
    case "switch":
      return (
        <HStack>
          <Title row={row} fallback={fallback} />
          <Spacer />
          <Toggle
            testID={row.testID}
            isOn={row.value}
            onIsOnChange={(next) => {
              haptics.toggle();
              row.onChange(next);
            }}
            // The dark theme's primary is a pale tint, which a white knob is lost on.
            modifiers={[labelsHidden(), disabled(!!row.disabled), tint(colors.bubble)]}
          />
        </HStack>
      );
    case "value":
      return (
        <LabeledContent testID={row.testID} label={<Title row={row} fallback={fallback} />}>
          <SwiftText>{row.value}</SwiftText>
        </LabeledContent>
      );
    case "text":
      return <TextRow row={row} />;
    case "check":
      return (
        <SwiftButton
          testID={row.testID}
          onPress={row.onPress}
          modifiers={[buttonStyle("plain"), contentShape(shapes.rectangle())]}
        >
          <HStack>
            <Title row={row} fallback={fallback} />
            <Spacer />
            {row.checked ? (
              <SwiftImage systemName="checkmark.circle.fill" size={22} color={colors.bubble} />
            ) : (
              <SwiftImage systemName="circle" size={22} color={colors.outlineVariant} />
            )}
          </HStack>
        </SwiftButton>
      );
    case "picker":
      return (
        <Picker
          testID={row.testID}
          label={<Title row={row} fallback={fallback} />}
          selection={row.selected}
          onSelectionChange={row.onSelect}
          modifiers={[
            pickerStyle(row.inline ? "inline" : "menu"),
            ...(row.inline ? [labelsHidden()] : []),
          ]}
        >
          {row.options.map((option) => (
            <SwiftText key={option.value} modifiers={[tag(option.value)]}>
              {option.label}
            </SwiftText>
          ))}
        </Picker>
      );
    case "link":
      return row.destructive ? (
        <SwiftButton testID={row.testID} role={DESTRUCTIVE} onPress={row.onPress}>
          <SwiftText modifiers={[foregroundStyle(colors.error)]}>{row.label}</SwiftText>
        </SwiftButton>
      ) : row.action ? (
        <SwiftButton testID={row.testID} onPress={row.onPress}>
          <SwiftText>{row.label}</SwiftText>
        </SwiftButton>
      ) : (
        <SwiftButton
          testID={row.testID}
          onPress={row.onPress}
          // The whole row answers a tap, not only its words.
          modifiers={[buttonStyle("plain"), contentShape(shapes.rectangle())]}
        >
          <HStack>
            <Title row={row} fallback={fallback} />
            <Spacer />
            {row.value ? (
              <SwiftText modifiers={[foregroundStyle("secondary")]}>{row.value}</SwiftText>
            ) : null}
            <SwiftImage
              systemName="chevron.right"
              size={13}
              modifiers={[
                font({ weight: "semibold", size: 13 }),
                foregroundStyle({ type: "hierarchical", style: "tertiary" }),
              ]}
            />
          </HStack>
        </SwiftButton>
      );
  }
}

/**
 * SwiftUI's own Form: the system's grouped list, its switches, its menus. It scrolls itself and
 * fills the page under the bar. With a `title` it brings its own bar and large title: UIKit's bar
 * can't follow a list that scrolls inside SwiftUI, so the title would never shrink.
 */
export function Form({ sections, title, sheet }: FormProps) {
  const scheme = useColorScheme();
  const colors = useColors();
  const form = (
    <SwiftForm
      modifiers={[
        ...(title === undefined ? [] : [navigationTitle(title), toolbarTitleDisplayMode("large")]),
        ...(sheet ? [scrollContentBackground("hidden")] : []),
      ]}
    >
      {sections.map((section) => (
        <Section
          key={section.key}
          title={section.title}
          footer={section.footer ? <SwiftText>{section.footer}</SwiftText> : undefined}
        >
          {section.rows.map((row) => (
            <Row key={row.label} row={row} fallback={colors.primary} />
          ))}
        </Section>
      ))}
    </SwiftForm>
  );
  return (
    <>
      {title === undefined ? null : <Stack.Screen options={{ headerShown: false }} />}
      <Host style={{ flex: 1 }} colorScheme={scheme} seedColor={colors.primary}>
        {title === undefined ? form : <NavigationStack>{form}</NavigationStack>}
      </Host>
    </>
  );
}
