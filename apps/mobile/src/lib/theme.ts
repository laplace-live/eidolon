import { useEffect } from "react";
import { AppState } from "react-native";
import { Uniwind } from "uniwind";
import { type ColorScheme, type Palette, palette, withWallpaper } from "~/const/colors";
import { createStore, memoryStorage } from "~/lib/store";
import { wallpaperColorsAvailable, wallpaperRoles } from "~/lib/wallpaper";

export { wallpaperColorsAvailable };

type Palettes = Record<ColorScheme, Palette>;

/** The palettes the app paints with: the brand's, or the wallpaper's roles over them. */
export const themeStore = createStore<{ palettes: Palettes }>(
  "theme",
  { palettes: palette },
  memoryStorage,
);

const SCHEMES = ["light", "dark"] as const;
const cssVar = (role: string) =>
  `--color-${role.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

/** Repaints the app, classes and native props alike, from the brand or from the wallpaper. */
export function applyColorSource(wallpaper: boolean): void {
  const palettes: Palettes =
    wallpaper && wallpaperColorsAvailable
      ? {
          light: withWallpaper(palette.light, wallpaperRoles("light")),
          dark: withWallpaper(palette.dark, wallpaperRoles("dark")),
        }
      : palette;
  if (JSON.stringify(palettes) === JSON.stringify(themeStore.get().palettes)) return;
  themeStore.set({ palettes });
  for (const scheme of SCHEMES) {
    Uniwind.updateCSSVariables(
      scheme,
      Object.fromEntries(
        Object.entries(palettes[scheme]).map(([role, value]) => [cssVar(role), value]),
      ),
    );
  }
}

/**
 * Paints the app from the wallpaper while `on`. The wallpaper is read again each time the app
 * comes forward: Android restarts the screen when it changes, but not this code.
 */
export function useWallpaperColors(on: boolean): void {
  useEffect(() => {
    applyColorSource(on);
    if (!on) return;
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") applyColorSource(true);
    });
    return () => watch.remove();
  }, [on]);
}
