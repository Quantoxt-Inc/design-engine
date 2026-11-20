# Studio design system — measurement lab / specimen plates

The studio is an instrument that measures other people's design. The chrome must
not colour your judgement, so the UI is near-neutral and every number is set in
mono. Later phases follow this file; do not restyle per view.

## Grounds

Two designed grounds, light and dark, toggled in the top bar (persisted,
OS default first). Neither is an inversion of the other.

| token | light | dark |
|---|---|---|
| `--ground` (page) | `#fafafa` | `#141414` |
| `--plate` (surface) | `#ffffff` | `#1e1e1e` |
| `--ink` | `#1a1a1a` | `#ededed` |
| `--muted` (secondary) | `#616161` | `#a3a3a3` |
| `--hairline` | `#e0e0e0` | `#2e2e2e` |
| `--hairline-strong` | `#c9c9c9` | `#4a4a4a` |

One signal colour only, for live/running state and focus:
`--signal` `#c2410c` (light) / `#ff7a45` (dark). Text on signal uses
`--signal-ink`. Status: `--ok` green, `--bad` red (both grounds AA).

Radius is 3 px everywhere. Borders are 1 px hairlines; no shadows, glows or
gradients for decoration (shadows appear only *inside* specimen boxes when a
measured shadow is being demonstrated).

## Type (S2: Bricolage Grotesk replaces Space Grotesk)

- Grotesk: **Bricolage Grotesk** variable wght 300–700, wdth 75–100%
  (`studio/fonts/bricolage-latin{,-ext}.woff2`, OFL). UI voice, headings,
  body. Condensed + heavy (`font-stretch: 75%`, `font-weight: 700`) for site
  names, view titles and big figure numbers; normal width for text.
  Display: h1 34 px condensed heavy; body 15 px/1.5.
- Mono: **IBM Plex Mono** 400/500/600 (`studio/fonts/ibmplexmono-*.woff2`,
  OFL). Every number, caption, label, log, code. Tabular figures everywhere
  (`font-variant-numeric: tabular-nums` on body).
- No Inter/Roboto/system-ui defaults. The *sites'* own voices render from
  the captured font files (phase 3 `@font-face` per family); never faked
  with a lookalike.

## Plate anatomy

Every piece of evidence is a numbered plate. Plates carry a big condensed
figure number in their left margin (30 px grotesk, wdth 75, wght 700,
`--hairline-strong`); grid cards hide the margin number (no room) and keep
only the caption number. Both numbers come from one counter, sequential in
document order per page load.

```
┌ plate ─────────────────────────┐
│ content (screenshot, swatch,   │
│ specimen, table)               │
├────────────────────────────────┤ ← 1px hairline
│ Fig. N · site · view │ caption │ ← mono 11.5px, muted;
│                                 │ right side holds the key measure
└────────────────────────────────┘
```

- `Fig. N` numbering restarts per page load, in document order.
- The caption carries the load-bearing fact in one line: dimensions and tile
  count for shots; hex/oklch/share for colours; size-per-width for type.
- Cards on the home page are plates too (fingerprint strip + meta + caption).

## S2 view system

- **Home:** one-line capture form (URL + button; no disabled fieldsets).
  Site cards wear the site's fingerprint: palette strip (segment widths =
  share), top type sample in the rendered face (`declared → renders as`
  in the title when they differ), key numbers
  (colours · type · components · gradients · fonts).
- The top bar keeps the wordmark, flash, and ground toggle on one row
  under ~480 px ("SPECIMEN ROOM" hides); the tab strip edge-fades and
  keeps the active tab in view.
- **Overview:** ruler + section markers down the shot's left margin (index
  chips, title = name + bbox).
- **Colour:** full-width palette bar (widths = share); dense rows (chip ·
  hex · site var · share % · stacked usage bar text/surface/border/accent/
  shadow · highlight button — no raw px²); tiny var-less same-hue clusters
  fold into "spectrum (n)" rows; the usage legend is neutral greys only
  (the signal colour never reads as a measured colour). Contrast as real
  "Aa" tiles.
- **Type:** scale ladder covers every measured size step up to the largest
  display size, each "Ag" in that step's own captured face (single quotes
  inside style attributes — double quotes truncate them). Groups name the
  rendered face from `tokens.json` (`declared X → renders as Y`, web font
  vs local); old captures without `rendered` show the declared stack.
- **Components:** crops `object-fit: contain` on neutral ground with a 1 px
  outline and a W×H label; never cover-cropped.
- **Graphics:** same plate system, figure numbers and W×H labels;
  SVG tiles sit on a neutral checker ground (white SVGs read on both
  grounds); gradient rows pair the original crop with a div re-rendered
  from the parsed stops (proof of parse).

## Annotation rules

Annotation is the ornament. Allowed, in this order of preference:

1. **Ruler** along the top of every full-page screenshot: px ticks (every
   100 image-px, labels every 500). Ticks scale with the image, never the
   viewport.
2. **Crosshair + readout** on screenshot hover: 1 px signal lines and an
   `x, y px` chip in image pixels. Hidden until hover; never on touch.
3. **Bars** for spacing histograms (ink bars on neutral, value labels below,
   thinned to ~12 ticks so they never overlap; the rest keep values in titles).
4. **Real boxes** for radii and shadows: render the radius/border/shadow on a
   neutral box at true px. No diagrams *of* a shadow; show the shadow.
5. **Highlight rectangles** on the screenshot for colour usage (signal stroke,
   8 px in image space, list capped at 60 boxes).

Never: arrows, glow halos, gradient text, emoji as icons, section numbers,
kickters/eyebrows, metric-hero headers.

## Motion & state

- One quiet moment: plates rise 3 px / 180 ms on insert, then still.
- `prefers-reduced-motion: reduce` disables all of it (including the live dot).
- Focus is always visible: 2 px signal outline, 2 px offset.
- Live/running state is the only pulse (1.2 s dot). Nothing else blinks.
- Errors and failures are red text, never red grounds.

## Accessibility & browser surfaces

- Body and secondary text meet AA on both grounds (body 16.67:1 / 15.74:1;
  secondary `#616161` on `#fafafa` = 5.93:1, `#a3a3a3` on `#141414` = 7.30:1;
  signal 4.96:1 / 7.12:1; ok/bad pairs ≥ 4.5:1).
- All tabs and toggles are real buttons/links, keyboard reachable, `aria-selected`
  where applicable. Canvas-free: rulers and highlights are DOM/SVG.
- Browser chrome is themed: `::selection` uses the signal colour, scrollbars
  are thin neutral, numerals are tabular everywhere.

## What each view must show (phase 1+2 scope)
- `#/` — capture cards (thumbnail plate, settled/stage badges, key counts),
  capture form (URL only; later phases enable their fields, disabled + labelled
  until then).
- `#/site/:site` — width tabs, screenshot plate with ruler + crosshair,
  rendered `report.md`, failures highlighted, evidence list.
- `#/site/:site/colors` — swatches on neutral ground (judge both grounds via
  the toggle), hex/oklch/share/uses/var-name, click-to-highlight on the shot,
  contrast-pair table.
- `#/site/:site/type` — specimens in the studio grotesk (labelled as such),
  sizes per width, scale ratio, fluid fits.
- `#/site/:site/layout` — annotated spacing histogram, radii/borders/shadows
  as real boxes, breakpoints ranked, containers, gutters, effects.
- `#/site/:site/components` — primary component cards with crops, variant
  lists, linked hover/focus/active diffs; minor clusters in `<details>`.
- `#/site/:site/graphics` (phase 3 scope) — icon-set guess with score +
  runner-up, SVG gallery by kind (icons as 28 px cells, never inlined);
  image rows (thumb, role, rendered size, dominant-colour swatches,
  treatment, source URL); gradient rows (original crop + div re-rendered
  from parsed stops, proving the parse); textures table; font specimens
  set in the captured faces via `@font-face` to the file endpoint
  (reference display only); canvas/Lottie/Rive presence.
- `#/site/:site/canvas` (phase 7 scope) — one plate per canvas: measured
  summary (draw calls/frame by type, composite ops, line-length histogram
  as bars, GPU draw counts when the engine records them, "0 draw frames"
  stated honestly otherwise), region frame sheet (`refs/` format),
  WebGL plates (.vert + .frag shown together in one `<details>`, deduped
  programs as `×n`, uniform names, time-like uniform ranges), THREE
  scene summary when a renderer is reachable, Lottie played with vendored
  lottie-web (no CDN), Rive files linked with the runtime limit stated.
  The view never requests files the engine didn't save (`.vert`/`.frag`/
  `.glsl` ride the file endpoint; missing optionals hide their tile).
  Canvas motion is evidence, not a timeline — the lede says so.
- `#/site/:site/motion` — animations grouped by trigger (`unknown`
  triggers head an "unclassified" group). Repeated selectors collapse to
  `sel ×n`; zero-sample raf loops fold into one line (first ids + count);
  same-element repeats show `repeat ×n · every Ns` from the engine's
  `repeat` field; CSS transitions are labelled as transitions (never
  "JS-sampled"); stagger prints only measured parts, no "from ?". Top 6
  rows per group with "show all" (full data stays one click away);
  keyframe tracks live in collapsed `<details>` with a one-line essence
  summary per row (stagger / tracks / scroll map / gsap / JS-sampled).
- `#/site/:site/design` — DESIGN.md rendered from joined paragraphs and
  real GFM tables; `{group.name}` refs render as code, `{colors.x}` as a
  swatch chip from the frontmatter palette.

S2 amends the above: Bricolage condensed titles/figures, margin numbers,
home fingerprint cards, palette bar + dense rows + Aa tiles, type ladder
in site faces, contain crops with W×H labels, overview section markers.

## Files

- `studio/index.html` — shell: topbar (wordmark, flash, ground toggle), `#app`.
- `studio/style.css` — the whole system above. No other CSS files.
- `studio/app.mjs` — hash routes, plates, ruler + crosshair, run streaming.
- `studio/fonts/` — vendored woff2 + OFL licence texts. Bricolage Grotesk
  (variable, `bricolage-latin{,-ext}.woff2` + `OFL.txt`) and IBM Plex Mono.
  Never a CDN, never a captured font in the chrome.
- `studio/vendor/lottie.min.js` + `lottie-LICENSE.md` — vendored lottie-web
  5.12.2 (MIT, Bodymovin) for the canvas view Lottie playback. No CDN.
- `studio/DESIGN.md` — this file.
