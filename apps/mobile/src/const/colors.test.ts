import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { palette, withWallpaper } from "./colors";

const css = readFileSync(new URL("../global.css", import.meta.url), "utf8");

function block(scheme: "light" | "dark"): Record<string, string> {
  const start = css.indexOf(`@variant ${scheme} {`);
  const end = css.indexOf("}", start);
  return Object.fromEntries(
    [...css.slice(start, end).matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((match) => [
      match[1]!.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      match[2]!,
    ]),
  );
}

// A class and a native prop of one role must paint the same color.
test("global.css and the palette name the same colors", () => {
  expect(block("light")).toEqual(palette.light);
  expect(block("dark")).toEqual(palette.dark);
});

test("the wallpaper replaces Material's roles and leaves the app's own", () => {
  const painted = withWallpaper(palette.dark, {
    primary: "#B0C6FFFF",
    onPrimary: "#002D6EFF",
    surface: "#111318FF",
    tertiary: "#DDBCE0FF",
  });
  expect(painted).toEqual({
    ...palette.dark,
    primary: "#b0c6ff",
    onPrimary: "#002d6e",
    surface: "#111318",
    bubble: "#b0c6ff",
    onBubble: "#002d6e",
  });
});
