import type { ReactNode } from "react";
import { View } from "react-native";
import { Header, type HeaderProps } from "./Header";
import { GROUPED_PAGE } from "./List";

/** A page: its bar, and its content on the page color. */
export function Screen({ children, ...header }: HeaderProps & { children: ReactNode }) {
  return (
    <View className={`flex-1 ${header.grouped ? GROUPED_PAGE : "bg-surface"}`}>
      <Header {...header} />
      {children}
    </View>
  );
}
