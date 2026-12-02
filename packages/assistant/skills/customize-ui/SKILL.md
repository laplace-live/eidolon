---
name: customize-ui
description: Change how the Eidolon app looks and is laid out on this computer, through `eidolon theme` for its colors and corner roundness in the light and the dark theme, and `eidolon layout` for the page it opens on and the sidebar's pages, their order and which show. Every open window of the app applies either at once. Use when asked to restyle, recolor or theme the app or a part of it (the sidebar, the buttons, the accent color), to reorder, hide or bring back what the sidebar lists, to choose the page the app opens on, or to undo such a change.
---

# Customize the UI

Eidolon's app, in its window or a browser tab, takes its colors and corner radius from
`theme.json` in Eidolon's data home, over its default palette, and its layout from `layout.json`
beside it. `eidolon theme` and `eidolon layout` read and write those files: each checks every
value before it writes one, and each open window of the app applies the change as soon as it is
saved. The change is the deliverable; nothing goes into the task's folder. A page of its own, a
section on Home or CSS beyond the colors is a mod's: the ui-mod skill.

## What you need

- **A command tool, `bash` or `powershell`.** Without one, stop and report that this needs
  commands.
- **`eidolon`**, on your commands' PATH: Eidolon's own command line, run as the owner. Each
  command you run waits for the owner's OK on the task's card, so plan the whole change first and
  make it with one `eidolon theme set`, one `eidolon layout set`, or one of each.

## Steps

1. **Look** at what the brief touches. `eidolon theme` prints every token: what it colors, and
   its value in the light and the dark theme, a `*` marking each value theme.json sets now.
   `eidolon layout` prints the page the app opens on and the sidebar top to bottom, each name with
   what it is, a `*` marking what layout.json sets. A file that doesn't check out is named with
   why; the app keeps what it had until it does.
2. **Plan** the values.
   - **Colors**, in both themes unless the brief names one:
     - Change a surface with its neighbors: `sidebar` with `sidebar-accent`, `sidebar-border` and
       `sidebar-foreground`; `primary` with `primary-foreground`, `ring`, `link` and
       `sidebar-primary`; `background` with `card`, `popover`, `muted`, `accent`, `border` and
       their `*-foreground` tokens.
     - Keep text readable. A `*-foreground` token is the text on the token of its name, and
       `muted-foreground` is quieter text on `background` and `card`. In oklch, keep a text color
       at least 0.45 apart in lightness (L) from the surface under it, about 4.5:1 contrast. The
       dark theme's surfaces are dark and its text light; keep them that way.
     - Write colors as the defaults are: `oklch(L C H)`, L from 0 to 1, C from 0 (gray) to about
       0.3, H a hue in degrees (29 red, 55 orange, 85 amber, 145 green, 195 cyan, 264 blue, 328
       magenta). Also taken: `#rrggbb`, `rgb()`, `hsl()`, `color-mix(in oklab, …)`, a color name,
       an alpha after `/` (`oklch(1 0 0 / 10%)`), and `var(--token)` for another token's color.
   - **Layout**, with the names `eidolon layout` lists:
     - `start`, the page the app opens on and its logo leads to: `home` (its default), `call`,
       `chats`, `studio`, `tasks`, `jobs`, `usage` or `settings`. The sidebar keeps Home unless
       `sidebar.hidden` leaves it out.
     - `sidebar.order`, the pages to list first, top to bottom; the rest keep their order after
       them. Only the pages move: New Chat stays above them and the chats below.
     - `sidebar.hidden`, what the sidebar leaves out: pages, `new-chat` or `chats`. Settings always
       shows. A page left out still opens from its links.
     - A list replaces the one the file has: to leave out one more page, write every name it
       should leave out, the ones `*` marks now too.
3. **Write** with one command per file, each pair quoted for the shell:

   ```bash
   eidolon theme set 'light.sidebar=oklch(0.96 0.02 75)' 'dark.sidebar=oklch(0.24 0.02 60)' 'radius=0.75rem'
   eidolon layout set 'start=chats' 'sidebar.order=call,tasks' 'sidebar.hidden=jobs,usage'
   ```

   A theme name is `light.<token>`, `dark.<token>` or `radius`, the corner radius every corner
   scales from (default `0.625rem`). Each command prints every value before and after. A pair it
   refuses is named with why, and then nothing is written: fix the pair and run it again.
4. **Report**, in the owner's language: what you changed, in words (a warmer sidebar, an orange
   accent, the app opening on the chats, Jobs and Usage off the sidebar) rather than a list of
   values, and how to undo it: asking you again; `eidolon theme unset <names>` or
   `eidolon layout unset <names>`, which put those values back to their defaults; and
   `eidolon theme reset` or `eidolon layout reset`, which put every one back.

## Never

- Never write theme.json, layout.json, or any other file in Eidolon's data home, another way:
  `eidolon theme` and `eidolon layout` are the only writers here.
- Never set every token at once for a small change; the defaults are the app's own design.
