import type { ReactNode } from "react";
import { View, type ViewStyle } from "react-native";

/** Where a line stands in a run of one speaker's: its bubble's corners close up toward its neighbours. */
export type Place = "single" | "first" | "middle" | "last";

const ROUND = 20;
const TIGHT = 6;

/** A bubble's corners: round, but tight on the speaker's side where another of their lines adjoins. */
export function bubbleShape(mine: boolean, place: Place): ViewStyle {
  const top = place === "single" || place === "first" ? ROUND : TIGHT;
  const bottom = place === "single" || place === "last" ? ROUND : TIGHT;
  return {
    borderCurve: "continuous",
    borderTopLeftRadius: mine ? ROUND : top,
    borderBottomLeftRadius: mine ? ROUND : bottom,
    borderTopRightRadius: mine ? top : ROUND,
    borderBottomRightRadius: mine ? bottom : ROUND,
  };
}

export function Bubble({
  mine,
  place,
  faded,
  children,
}: {
  mine: boolean;
  place: Place;
  faded?: boolean;
  children: ReactNode;
}) {
  return (
    <View
      className={`max-w-[78%] px-3.5 py-2 ${mine ? "self-end bg-bubble" : "self-start bg-surface-container-high"}`}
      style={[bubbleShape(mine, place), faded ? { opacity: 0.6 } : null]}
    >
      {children}
    </View>
  );
}
