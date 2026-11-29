// theme.json's colors and radius over index.css's, as GET /api/local/ui/live streams them: a style
// element after index.css whose rules, :root:not(.dark) and :root.dark, follow the theme lib/theme.ts
// applies. Declarations go in through the CSSOM, where no value can close its rule. The last theme
// applied is kept in localStorage, so a reload paints it before the stream answers.
import type { UiTheme } from "@/lib/api";

const STORAGE_KEY = "eidolon.uiTheme";
const STYLE_ID = "eidolon-ui-theme";

export interface ThemeRule {
  readonly selector: string;
  readonly properties: readonly (readonly [string, string])[];
}

/**
 * The tokens the desktop app's glass sidebar sets on itself, from its foreground, over :root's:
 * index.css takes theme.json's own from --ui-<token> there instead, when it sets them.
 */
const GLASS_TOKENS: ReadonlySet<string> = new Set(["sidebar-accent", "sidebar-border"]);

/** The rules that put `theme` over index.css: one per theme, the radius in both. */
export function themeRules(theme: UiTheme): ThemeRule[] {
  const radius = theme.radius === null ? [] : [["--radius", theme.radius] as const];
  return (
    [
      [":root:not(.dark)", theme.light],
      [":root.dark", theme.dark],
    ] as const
  ).map(([selector, colors]) => ({
    selector,
    properties: [
      ...Object.entries(colors).flatMap(([name, value]) => [
        [`--${name}`, value] as const,
        ...(GLASS_TOKENS.has(name) ? [[`--ui-${name}`, value] as const] : []),
      ]),
      ...radius,
    ],
  }));
}

/** Puts `theme` over index.css in place of the one before; null leaves index.css's alone. */
export function applyUiTheme(theme: UiTheme | null): void {
  document.getElementById(STYLE_ID)?.remove();
  if (theme === null) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  document.head.append(style);
  const sheet = style.sheet as CSSStyleSheet;
  for (const rule of themeRules(theme)) {
    const index = sheet.insertRule(`${rule.selector} {}`, sheet.cssRules.length);
    const declarations = (sheet.cssRules[index] as CSSStyleRule).style;
    for (const [name, value] of rule.properties) declarations.setProperty(name, value);
  }
}

function isColors(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((color) => typeof color === "string")
  );
}

/** The theme `storage` kept, or null for none or one that isn't a theme. */
export function storedUiTheme(storage: Pick<Storage, "getItem">): UiTheme | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { light, dark, radius } = value as Record<string, unknown>;
    if (!isColors(light) || !isColors(dark)) return null;
    if (radius !== null && typeof radius !== "string") return null;
    return { light, dark, radius };
  } catch {
    return null;
  }
}

/** Keeps `theme` for the next page load; null forgets it. */
export function keepUiTheme(theme: UiTheme | null): void {
  try {
    if (theme === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(theme));
  } catch {
    // Storage can be off (private windows, blocked site data); the stream still applies it.
  }
}

/** Applies the theme the last page kept. Call once at boot, before the first paint. */
export function initUiTheme(): void {
  try {
    applyUiTheme(storedUiTheme(localStorage));
  } catch {
    // Storage can be off; index.css's colors show until the stream answers.
  }
}
