import { useUniwind } from "uniwind";
import type { ColorScheme, Palette } from "~/const/colors";
import { useStore } from "~/lib/store";
import { themeStore } from "~/lib/theme";

/** The scheme Uniwind renders with, after the owner's theme preference. */
export function useColorScheme(): ColorScheme {
  return useUniwind().theme === "dark" ? "dark" : "light";
}

/** The active palette, for native props that take no className (tints, icons, Compose colors). */
export function useColors(): Palette {
  const scheme = useColorScheme();
  return useStore(themeStore, (theme) => theme.palettes[scheme]);
}
