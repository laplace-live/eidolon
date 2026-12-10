// No "~/" alias or react-native here: colors.test.ts imports this file under Node.

/**
 * The palette under Material 3's role names, which Compose widgets and Uniwind classes share:
 * neutral surfaces and the brand's blue, as the web app has them. colors.test.ts holds global.css
 * to this file.
 */
export const palette = {
  light: {
    primary: "#1447e6",
    onPrimary: "#ffffff",
    primaryContainer: "#dbe5ff",
    onPrimaryContainer: "#0b2a8f",
    bubble: "#1447e6",
    onBubble: "#ffffff",
    secondaryContainer: "#e4e7f5",
    onSecondaryContainer: "#1f2740",
    error: "#ba1a1a",
    onError: "#ffffff",
    errorContainer: "#ffdad6",
    onErrorContainer: "#93000a",
    success: "#1f7a4d",
    warning: "#9a5b00",
    surface: "#ffffff",
    onSurface: "#0f1114",
    onSurfaceVariant: "#5b5f66",
    surfaceContainerLow: "#f7f7f8",
    surfaceContainer: "#f1f1f3",
    surfaceContainerHigh: "#eaeaee",
    surfaceContainerHighest: "#e3e3e8",
    inverseSurface: "#26282d",
    inverseOnSurface: "#f1f1f3",
    outline: "#8b9098",
    outlineVariant: "#dcdde2",
  },
  dark: {
    primary: "#8ea6ff",
    onPrimary: "#061a5c",
    primaryContainer: "#1b3bb3",
    onPrimaryContainer: "#dbe5ff",
    bubble: "#2f5cf2",
    onBubble: "#ffffff",
    secondaryContainer: "#2a3050",
    onSecondaryContainer: "#dfe3f7",
    error: "#ffb4ab",
    onError: "#690005",
    errorContainer: "#93000a",
    onErrorContainer: "#ffdad6",
    success: "#7fd6a4",
    warning: "#f2bd6b",
    surface: "#0b0c10",
    onSurface: "#ecedf1",
    onSurfaceVariant: "#a4a8b1",
    surfaceContainerLow: "#121419",
    surfaceContainer: "#181a20",
    surfaceContainerHigh: "#20232a",
    surfaceContainerHighest: "#2a2d35",
    inverseSurface: "#ecedf1",
    inverseOnSurface: "#26282d",
    outline: "#6f747d",
    outlineVariant: "#30333b",
  },
} as const satisfies Record<"light" | "dark", Record<string, string>>;

export type ColorScheme = keyof typeof palette;
export type ColorRole = keyof (typeof palette)["light"];
export type Palette = Record<ColorRole, string>;

/** Hex with an alpha byte, e.g. a state layer: `alpha(colors.onSurface, 0.1)`. */
export function alpha(hex: string, opacity: number): string {
  const byte = Math.round(Math.min(1, Math.max(0, opacity)) * 255);
  return `${hex.slice(0, 7)}${byte.toString(16).padStart(2, "0")}`;
}

/**
 * A palette with the wallpaper's Material 3 roles (`#RRGGBBAA`) in the brand's place. The roles
 * Material has none of stay: the status hues as they are, the owner's bubble on the new primary.
 */
export function withWallpaper(brand: Palette, roles: Readonly<Record<string, string>>): Palette {
  const out: Palette = { ...brand };
  for (const role of Object.keys(out) as ColorRole[]) {
    const value = roles[role];
    if (value) out[role] = `#${value.slice(1, 7).toLowerCase()}`;
  }
  out.bubble = out.primary;
  out.onBubble = out.onPrimary;
  return out;
}
