# Design direction

Nothing here is copied from a film, manga or game: no characters, logos, title lettering or compositions. It borrows a design language, and everything is drawn from scratch.

The app has themes (chosen under System). A theme sets the colors **and** how much decoration there is: **Original** is the language below in full, the others share one quiet style, described after it. Zen mode has a look of its own, whatever the theme.

## Original: the language, in short
Late-80s Japanese animation and print design at night: **ink and paper, not glowing screens.**

- **Palette.** Deep inky blacks (slightly warm, not blue), bone/paper off-white for text, and a hot family of **reds and pinks** as the identity — signal red / vermilion, crimson in the shadows, hot pink and dusty rose as secondaries. Cool steel-grey or muted teal only as atmosphere (haze, distant sky). Amber like sodium street lamps for warnings. Color is flat, like print — light comes from small points (windows, lamps, tail-lights), not from glowing UI borders.
- **Texture.** Halftone dots and screentone gradients, a little paper grain, slight print misregistration (a red plate offset by a pixel) instead of RGB "glitch". Used sparingly so text stays crisp.
- **Type.** Heavy condensed grotesk for display and labels; a heavy Japanese gothic for katakana/kanji accents; a plain condensed sans for UI text; JetBrains Mono for terminals and data. No arcade/techno faces.
- **Motifs.** A distant city skyline at night, in layers fading into haze, with scattered lit windows, red aircraft-warning lights blinking on the tallest towers, the occasional light streak along an elevated highway near the horizon. Thin hazard stripes, stencil labels, registration marks and catalogue numbers ("TDZ-01") as graphic-design details. Speed lines for motion.
- **Motion.** Still lots of it, but cinematic rather than arcade: slow parallax drift of the city layers, windows switching on and off, blinking beacons, streaks; quick wipes or speed-line transitions between pages; stepped, "animated on twos" movement for sprites and small details. Calm mode turns the ambient motion off.
- **Out:** synthwave sun and perspective grid, katakana rain, CRT scanlines/flicker, RGB-split glitch, neon glow outlines, rotating neon borders, bevelled arcade buttons, Orbitron / Rajdhani / DotGothic16.
- **Sprites:** pixel art stays; recolored and redrawn to sit in the ink-and-red palette. Original characters only.

## The quiet themes
**Restraint: a lot of dark, and one light in it.** Six of them:

- **Night city**: cold near-black, bone text, the skyline far off, red.
- **Concrete**: cool mid-dark grays and a faded red. No city.
- **Deep sea, Midnight, Forest, Slate**: the colors of the zen themes of those names, each with its own accent: sea green, lilac, green, pale blue. No city, no red.

- **Color.** One ground, boxes barely lighter than it. The accent is for the main action of a page and for where you are, never text: an action every row offers is a plain button, and what went wrong is a light coral. "Needs you" is amber and the strongest thing on a page. No state looks like the accent: in a green theme, busy is not that green. An agent's color is a small dot.
- **Type.** The plain condensed sans in sentence case, regular and medium; JetBrains Mono for paths, commands and the terminal. No capitals, no Japanese.
- **Shapes.** One hairline around a box with soft corners, space instead of rules. No sprites, plates, stripes, offset shadows, texture or catalogue numbers. A state is a shape, a color and a word.
- **The city**, in a theme that has one, is dim, still and low: beside the title of a page, and taller only on the Zone while nothing runs.
- **Motion.** Almost none, so the effects switch is not offered.
- Text is at least 4.5:1 on its ground, also on a tint of it.
- **Icon.** One large pale shape cut by the ground, with a light where the theme has one. Each has an outline of its own, as the phone's status bar shows only that.

**Adding one** takes no new styles:

1. Its id and a line in `THEMES` in `shared/themes.ts`: its name, `quiet`, `city`, its ground, and the color of the dot on the tab's icon.
2. A block of colors in `web/src/styles/themes.css`, with the same names as Night city's (the `--city-*` ones only if it has the city). `--on-accent`, the words on the main button, is the ground unless that is too light for it. A theme that zen mode has too shares its block in `zen-themes.css`, and only what differs is in `themes.css`. The tests ask for every color, for the contrast, and that the states stand apart from the accent.
3. A drawing in `DRAWINGS` in `web/scripts/build-sprites.ts`, then `npm run sprites` in `web/` for its icons.

The choice on the System page, the page and manifest the server writes, the terminal and the notifications follow from these.

## Zen mode
The one place that leaves all of this behind, on purpose: **deep water, not ink.**

- **Palette.** One flat, deep, cool ground, never a gradient. Five themes: Deep sea (teal and navy), Midnight (blue to indigo), Forest (cool green) and Slate (gray-blue), whose grounds read as a color, never as black; and Night city, the near-black of the app's theme with a pale blue accent. Each has accents of its own family. Sand means "needs you", a muted coral means something went wrong. No red.
- **Type.** The plain condensed sans in sentence case. The only Japanese is its mark, 禅.
- **Shapes.** Text, a dot and space. No frames, plates, stripes, texture or sprites; small soft corners on what opens.
- **Motion.** One short fade in and out of it. Nothing else moves.
