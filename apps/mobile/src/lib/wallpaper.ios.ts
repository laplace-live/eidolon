import type { ColorScheme } from "~/const/colors";

/** iOS has no such colors (wallpaper.android.ts). */
export const wallpaperColorsAvailable = false;

export function wallpaperRoles(_scheme: ColorScheme): Readonly<Record<string, string>> {
  return {};
}
