import { useUniwind } from "uniwind";
import { type ColorScheme, type Palette, palette } from "~/const/colors";

/** The scheme Uniwind renders with, after the owner's theme preference. */
export function useColorScheme(): ColorScheme {
  return useUniwind().theme === "dark" ? "dark" : "light";
}

/** The active palette, for native props that take no className (tints, icons, Compose colors). */
export function useColors(): Palette {
  return palette[useColorScheme()];
}
