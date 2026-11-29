---
name: customize-ui
description: Change how the Eidolon app looks on this computer, its colors and corner roundness in the light and the dark theme, through `eidolon theme`, which every open window of the app applies at once. Use when asked to restyle, recolor or theme the app or a part of it (the sidebar, the buttons, the accent color), or to undo such a change.
---

# Customize the UI

Eidolon's app, in its window or a browser tab, takes its colors and corner radius from
`theme.json` in Eidolon's data home, over its default palette. `eidolon theme` reads and writes
that file: it checks every value before it writes one, and each open window of the app applies the
change as soon as it is saved. The theme is the deliverable; nothing goes into the task's folder.

## What you need

- **The `bash` tool.** Without it, stop and report that this needs commands.
- **`eidolon`**, on your commands' PATH: Eidolon's own command line, run as the owner. Each
  command you run waits for the owner's OK on the task's card, so plan the whole change first and
  make it with one `eidolon theme set`.

## Steps

1. **Look.** Run `eidolon theme`. It prints every token: what it colors, and its value in the light
   and the dark theme, a `*` marking each value theme.json sets now. A file that doesn't check out
   is named with why; the app keeps the colors it had until it does.
2. **Plan** the values, in both themes unless the brief names one:
   - Change a surface with its neighbors: `sidebar` with `sidebar-accent`, `sidebar-border` and
     `sidebar-foreground`; `primary` with `primary-foreground`, `ring`, `link` and
     `sidebar-primary`; `background` with `card`, `popover`, `muted`, `accent`, `border` and their
     `*-foreground` tokens.
   - Keep text readable. A `*-foreground` token is the text on the token of its name, and
     `muted-foreground` is quieter text on `background` and `card`. In oklch, keep a text color at
     least 0.45 apart in lightness (L) from the surface under it, about 4.5:1 contrast. The dark
     theme's surfaces are dark and its text light; keep them that way.
   - Write colors as the defaults are: `oklch(L C H)`, L from 0 to 1, C from 0 (gray) to about
     0.3, H a hue in degrees (29 red, 55 orange, 85 amber, 145 green, 195 cyan, 264 blue, 328
     magenta). Also taken:
     `#rrggbb`, `rgb()`, `hsl()`, `color-mix(in oklab, …)`, a color name, an alpha after `/`
     (`oklch(1 0 0 / 10%)`), and `var(--token)` for another token's color.
3. **Write** with one `eidolon theme set`, each pair quoted for the shell:

   ```bash
   eidolon theme set 'light.sidebar=oklch(0.96 0.02 75)' 'dark.sidebar=oklch(0.24 0.02 60)' 'radius=0.75rem'
   ```

   A name is `light.<token>`, `dark.<token>` or `radius`, the corner radius every corner scales
   from (default `0.625rem`). It prints each value before and after. A pair it refuses is named with
   why, and then nothing is written: fix the pair and run it again.
4. **Report**, in the owner's language: what you changed in each theme, in words (a warmer
   sidebar, an orange accent) rather than a list of values, and how to undo it: asking you again,
   or `eidolon theme unset <names>`, which puts those values back to their defaults, and
   `eidolon theme reset`, which puts every one back.

## Never

- Never write theme.json, or any other file in Eidolon's data home, another way: `eidolon theme`
  is the only writer here.
- Never set every token at once for a small change; the defaults are the app's own design.
