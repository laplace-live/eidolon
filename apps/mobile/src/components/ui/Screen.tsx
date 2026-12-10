import { useIsPreview } from "expo-router";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import { Header, type HeaderProps } from "./Header";
import { GROUPED_PAGE } from "./List";

/** A page: its bar, and its content on the page color. */
export function Screen({ children, ...header }: HeaderProps & { children: ReactNode }) {
  // iOS takes the page color from the bar's screen options, so this view draws nothing and is
  // flattened away: UIKit shrinks a large title only for a scroll view that is the screen's own
  // first child, and a painted wrapper would stand between them.
  // A page shown as a link's preview has no screen behind it to take the color from.
  const preview = useIsPreview();
  const page =
    Platform.OS === "ios" && !preview ? "" : header.grouped ? GROUPED_PAGE : "bg-surface";
  const bar = <Header {...header} />;
  return (
    <View className={`flex-1 ${page}`}>
      {/* Android's bar is a view of this page, above the content. */}
      {Platform.OS === "ios" ? null : bar}
      {children}
      {/* iOS's bar only sets the screen's options, and its items mount views of their own: after
          the content, for the same first-child reason. */}
      {Platform.OS === "ios" ? bar : null}
    </View>
  );
}
