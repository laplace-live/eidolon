import { getMaterialColors, isDynamicColorAvailable } from "@expo/ui/jetpack-compose";
import type { ColorScheme } from "~/const/colors";

/** Whether this phone colors its apps from the wallpaper (Material You, Android 12 and later). */
export const wallpaperColorsAvailable = isDynamicColorAvailable;

/** The wallpaper's Material 3 roles for one scheme, each `#RRGGBBAA`. */
export function wallpaperRoles(scheme: ColorScheme): Readonly<Record<string, string>> {
  return getMaterialColors({ scheme });
}
