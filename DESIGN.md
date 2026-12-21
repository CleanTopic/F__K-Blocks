# F__K Blocks · design system

Source of truth: the tokens at the top of `src/renderer/src/style.css`. Components use tokens, never raw values.
Rules come from taste-skill (restraint: one accent, no glow, no decorative badges beyond the beta mark, plain words)
and animate-skill (transform and opacity, exits faster than enters, `prefers-reduced-motion` respected).

## Colour: onyx and navy

Neutrals are near-black graphite with a faint blue cast, stacked in layers. Navy is the only accent.
Contrast is WCAG 2.x, measured on the surface the colour sits on; every text colour is at least 4.5:1.

| Token            | Hex       | Role                                                  | Contrast                         |
| ---------------- | --------- | ----------------------------------------------------- | -------------------------------- |
| `--bg`           | `#0a0b0e` | window, sidebar (onyx)                                | -                                |
| `--surface`      | `#13151a` | panels, forms                                         | -                                |
| `--raised`       | `#1b1e25` | chips, hover fill, switch track                       | -                                |
| `--track`        | `#2a2e39` | progress track                                        | -                                |
| `--line`         | `#1e2129` | hairlines                                             | -                                |
| `--line-strong`  | `#5b6477` | borders of fields and outlined buttons                | 3.3:1 on bg, 3.1:1 on surface    |
| `--ink`          | `#eceff5` | primary text                                          | 17:1 on bg, 15.9:1 on surface    |
| `--ink-2`        | `#b4bacb` | secondary text                                        | 10.2:1 on bg, 9.4:1 on surface   |
| `--ink-3`        | `#9199ad` | hints, placeholders                                   | 6.9:1 on bg, 5.9:1 on raised     |
| `--accent`       | `#8fb0ff` | light navy: focus ring, progress, "on" marks, links   | 9.2:1 on bg, 8.5:1 on surface    |
| `--accent-hover` | `#aec7ff` | hover of accent text                                  | -                                |
| `--accent-fill`  | `#3058b0` | navy behind primary button, switch, power button "on" | `--on-accent` on it: 7:1         |
| `--accent-fill-hover` | `#3a66cc` | hover of the fill                                | `--on-accent` on it: 5.3:1       |
| `--on-accent`    | `#f4f7ff` | text and icons on the navy fill                       |                                  |
| `--navy-deep`    | `#0b1530` | tint of the search panel                              | accent text 8.4:1                |
| `--ok`           | `#7fd8b0` | success: connected, check passed                      | 11.6:1 on bg                     |
| `--warn`         | `#e8c36a` | warning, reconnecting                                 | 11.7:1 on bg                     |
| `--err`          | `#f3908f` | error text and marks                                  | 8.6:1 on bg                      |
| `--err-solid`    | `#b8322c` | close-button hover                                    | white on it: 6:1                 |

Semantic hues (mint, amber, rose) stay away from the navy accent, so a state is never confused with a selection.
Colour never carries a state alone: each one has words and, where it helps, an icon.

## Type

Onest (local, OFL) for everything: sizes 13 / 14 / 15 / 20 / 28 px, weights 450 / 500 / 600.
Silkscreen Bold (local, OFL, Basic Latin subset) is used only for the "beta" badge: a pixel face that matches the pixel
"F" logo, at 16px so every pixel of the glyph lands on a screen pixel. Licences: `THIRD_PARTY_NOTICES.md`.

## Space, radius, shadow

4px scale (`--s-1` … `--s-8`). Radius 8 / 12 / 16 px, full only for the switch and the power button.
One shadow (`--shadow-1`), pointing down, black, used on the two raised panels only.

## Motion

Only `transform` and `opacity` move. Colour fades on hover and state change are the only other transitions.
Nothing animates layout (width, height, margin). Durations: press 100 ms, hover 150 ms, exit 150 ms,
enter 200 ms, screen 250 ms, progress and attention nudge 300 ms. Easing tokens: `--ease-control`,
`--ease-out-quint` (entering), `--ease-in-cubic` (leaving), `--ease-in-out-cubic` (moving), `--ease-out-cubic` (pulses).

| Where                         | What                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| Screen change                 | `.screen` wrapper (keyed by screen) fades in and rises 10 px (250 ms)                |
| Sidebar                       | marker of the current page grows in; press shrinks the item to 0.98                  |
| Buttons                       | hover colour 150 ms; primary lifts 1 px; press scales to 0.97 (100 ms)               |
| Bypass on / off               | power icon turns in (300 ms); while on, a ring leaves the button every 2.4 s         |
| Phase label                   | old label leaves up (150 ms), new one enters from below (200 ms)                     |
| Strategy search               | panel pops in; bar grows with `scaleX`; a soft light passes along the track; radar and plane keep turning |
| VPN status                    | dot before the words: green pulsing ring = connected, amber breathing = reconnecting, navy breathing = switching, red still = blocked or failed |
| Sandbox tiles                 | tiles rise in with a 25 ms stagger (first ten); hover lifts 2 px; press 0.97; check mark pops |
| Lists and forms               | rows rise in with a 40 ms stagger; editors and chips pop in                           |
| Notices and errors            | notices rise in; errors add a short sideways nudge (300 ms)                           |
| Expanding lists (`<details>`) | content fades and slides 6 px (200 ms in, 150 ms out); the chevron turns              |

Reduced motion (`prefers-reduced-motion: reduce`) switches every animation and transition off with one rule; state
changes become instant and nothing moves. The looping pulses are ambience: the words next to them carry the status.
