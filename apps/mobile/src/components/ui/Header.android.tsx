import {
  Box,
  IconButton as ComposeIconButton,
  Text as ComposeText,
  TopAppBar as ComposeTopAppBar,
  FilledTonalIconButton,
  Host,
  RNHostView,
  TextField,
  type TextFieldRef,
} from "@expo/ui/jetpack-compose";
import {
  fillMaxWidth,
  padding,
  semantics,
  size as sizeModifier,
} from "@expo/ui/jetpack-compose/modifiers";
import { useLingui } from "@lingui/react/macro";
import { Stack, useCanGoBack, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { BackHandler, View } from "react-native";
import { alpha, type Palette } from "~/const/colors";
import { useColorScheme, useColors } from "~/hooks/useColors";
import { Glyph } from "./Glyph";
import type { HeaderAction, HeaderItem, HeaderProps } from "./Header.types";
import { Menu } from "./Menu";

export type { HeaderAction, HeaderItem, HeaderProps } from "./Header.types";

function BarButton({
  item,
  colors,
  onPress,
}: {
  item: Pick<HeaderItem, "icon" | "label" | "disabled">;
  colors: Palette;
  onPress?: () => void;
}) {
  return (
    <ComposeIconButton
      enabled={!item.disabled}
      onClick={onPress}
      colors={{
        contentColor: colors.onSurfaceVariant,
        disabledContentColor: alpha(colors.onSurface, 0.38),
      }}
      modifiers={[semantics({ contentDescription: item.label })]}
    >
      <Glyph name={item.icon} />
    </ComposeIconButton>
  );
}

/** A bar button that opens its menu under itself. */
function BarMenu({
  item,
  menu,
  colors,
}: {
  item: HeaderItem;
  menu: readonly HeaderAction[];
  colors: Palette;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Box>
      <BarButton item={item} colors={colors} onPress={() => setOpen(true)} />
      <Menu actions={menu} open={open} onClose={() => setOpen(false)} />
    </Box>
  );
}

/** The bar's search field, in the title's place while the owner searches. */
function SearchField({
  search,
  colors,
  onText,
  field,
}: {
  search: NonNullable<HeaderProps["search"]>;
  colors: Palette;
  onText(text: string): void;
  field: React.RefObject<TextFieldRef | null>;
}) {
  return (
    <TextField
      ref={field}
      autoFocus
      singleLine
      onValueChange={onText}
      keyboardOptions={{ imeAction: "search", capitalization: "none" }}
      textStyle={{ fontSize: 16, lineHeight: 24, letterSpacing: 0.5 }}
      textSelectionColors={{
        handleColor: colors.primary,
        backgroundColor: alpha(colors.primary, 0.4),
      }}
      colors={{
        focusedTextColor: colors.onSurface,
        unfocusedTextColor: colors.onSurface,
        focusedContainerColor: "transparent",
        unfocusedContainerColor: "transparent",
        focusedIndicatorColor: "transparent",
        unfocusedIndicatorColor: "transparent",
        cursorColor: colors.primary,
        focusedPlaceholderColor: colors.onSurfaceVariant,
        unfocusedPlaceholderColor: colors.onSurfaceVariant,
      }}
      modifiers={[fillMaxWidth(), semantics({ contentDescription: search.placeholder })]}
    >
      <TextField.Placeholder>
        <ComposeText style={{ typography: "bodyLarge" }}>{search.placeholder}</ComposeText>
      </TextField.Placeholder>
    </TextField>
  );
}

/**
 * Compose's Material 3 top app bar, drawn in the screen above its content. Its search is a button
 * that turns the bar into the field, as Material's messaging apps have it; back leaves the search
 * before it leaves the page.
 */
export function Header({ title, titleView, large, back, items, search, grouped }: HeaderProps) {
  const { t } = useLingui();
  const router = useRouter();
  const scheme = useColorScheme();
  const colors = useColors();
  const canGoBack = useCanGoBack();
  const [searching, setSearching] = useState(false);
  const [typed, setTyped] = useState(false);
  const field = useRef<TextFieldRef>(null);
  const report = search?.onChangeText;

  const stopSearching = () => {
    setSearching(false);
    setTyped(false);
    report?.("");
  };
  useEffect(() => {
    if (!searching) return;
    const press = BackHandler.addEventListener("hardwareBackPress", () => {
      setSearching(false);
      setTyped(false);
      report?.("");
      return true;
    });
    return () => press.remove();
  }, [searching, report]);

  const goBack = searching
    ? stopSearching
    : typeof back === "function"
      ? back
      : (back ?? canGoBack)
        ? () => router.back()
        : undefined;
  const container = grouped && scheme === "light" ? colors.surfaceContainer : colors.surface;
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <Host
        colorScheme={scheme}
        matchContents={{ vertical: true }}
        style={{ alignSelf: "stretch" }}
      >
        <ComposeTopAppBar
          colors={{
            containerColor: container,
            titleContentColor: colors.onSurface,
            navigationIconContentColor: colors.onSurface,
            actionIconContentColor: colors.onSurfaceVariant,
          }}
        >
          {/* Always there: Compose doesn't draw a slot that is added after the bar. */}
          <ComposeTopAppBar.NavigationIcon>
            {goBack ? (
              <FilledTonalIconButton
                onClick={goBack}
                colors={{
                  containerColor: colors.surfaceContainerHighest,
                  contentColor: colors.onSurface,
                }}
                modifiers={[
                  padding(4, 0, 4, 0),
                  sizeModifier(40, 40),
                  semantics({ contentDescription: t`Back` }),
                ]}
              >
                <Glyph name="back" />
              </FilledTonalIconButton>
            ) : null}
          </ComposeTopAppBar.NavigationIcon>
          <ComposeTopAppBar.Title>
            {searching && search ? (
              <SearchField
                search={search}
                colors={colors}
                field={field}
                onText={(text) => {
                  setTyped(text !== "");
                  search.onChangeText(text);
                }}
              />
            ) : titleView ? (
              <RNHostView matchContents={{ vertical: true }}>
                <View>{titleView}</View>
              </RNHostView>
            ) : title ? (
              <ComposeText
                maxLines={1}
                overflow="ellipsis"
                style={{ typography: large ? "headlineMedium" : "titleLarge" }}
              >
                {title}
              </ComposeText>
            ) : null}
          </ComposeTopAppBar.Title>
          <ComposeTopAppBar.Actions>
            {searching ? (
              typed ? (
                <BarButton
                  item={{ icon: "close", label: t`Clear` }}
                  colors={colors}
                  onPress={() => {
                    void field.current?.clear();
                    setTyped(false);
                    report?.("");
                  }}
                />
              ) : null
            ) : (
              <>
                {search ? (
                  <BarButton
                    item={{ icon: "search", label: t`Search` }}
                    colors={colors}
                    onPress={() => setSearching(true)}
                  />
                ) : null}
                {items?.map((item) =>
                  item.menu ? (
                    <BarMenu key={item.label} item={item} menu={item.menu} colors={colors} />
                  ) : (
                    <BarButton
                      key={item.label}
                      item={item}
                      colors={colors}
                      onPress={item.onPress}
                    />
                  ),
                )}
              </>
            )}
          </ComposeTopAppBar.Actions>
        </ComposeTopAppBar>
      </Host>
    </>
  );
}
