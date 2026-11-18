# Tokens

Source data: the DOMSnapshot node table (computed styles + layout box + paint order + visibility) at each width,
plus full stylesheet text from `CSS.getStyleSheetText`.

**DOMSnapshot returns only the computed styles you ask for.** Keep one exported list, `SNAPSHOT_STYLES` in `lib/snapshot.mjs`,
and add to it whenever a token, graphics or motion module reads a new property. Starting list:
- colour: `color`, `background-color`, `border-{top,right,bottom,left}-color`, `outline-color`, `fill`, `stroke`, `text-decoration-color`, `caret-color`, `accent-color`
- type: `font-family`, `font-size`, `font-weight`, `font-style`, `line-height`, `letter-spacing`, `text-transform`, `font-feature-settings`, `font-variation-settings`, `text-align`, `text-decoration-line`
- box: `display`, `position`, `visibility`, `opacity`, `z-index`, `overflow`, `width`, `height`, `max-width`, `padding-*`, `margin-*`, `gap`, `row-gap`, `column-gap`, `grid-template-columns`, `flex-direction`, `flex-wrap`, `justify-content`, `align-items`
- shape: `border-*-width`, `border-*-style`, `border-*-radius` (all four corners), `outline-width`, `outline-style`, `outline-offset`, `box-shadow`, `text-shadow`
- effects: `filter`, `backdrop-filter`, `mix-blend-mode`, `background-image`, `background-size`, `background-blend-mode`, `mask-image`, `clip-path`, `object-fit`
- motion: `transform`, `transition-property`, `transition-duration`, `transition-timing-function`, `transition-delay`, `animation-name`, `animation-duration`, `animation-timing-function`, `animation-delay`, `animation-iteration-count`, `animation-timeline`, `will-change`

**Weight everything by what a visitor sees.** A colour used on 2 px of a hidden menu matters less than the hero background.
Weight = visible painted area (layout box clipped to viewport-scrolled page, not hidden, opacity > 0, top of paint order where it matters).
Text weights by character count × font size.

## The site's own tokens first

- Collect every custom property on `:root`, `html`, `body`, theme classes (`.dark`, `[data-theme]`).
- Resolve `var()` chains to final values. Record which properties use each var, and on how many visible nodes.
- When a measured value matches a site variable, **use the site's name** (`--color-primary`, `--hds-color-heading-solid`).
  Getdesign's analyses quote these names; it's the most trustworthy naming available.
- Unused variables are listed separately, not dropped (design systems ship more than a page shows).

## Colour

- Parse every colour-bearing property: `color`, `background-color`, `border-*-color`, `outline-color`, `fill`, `stroke`,
  `text-decoration-color`, `caret-color`, shadow colours, gradient stops (`04` parses gradients).
- Convert to OKLab; cluster with ΔE < 2 (perceptual near-duplicates merge); keep alpha separately.
- Per cluster: hex, OKLCH, alpha variants, area weight, and **where it's used** (text / surface / border / shadow / accent / link),
  with counts. This usage split is what lets the agent name roles correctly.
- Contrast pairs: the actual text-on-background combinations seen, with WCAG ratio.
- Dark mode: re-run under `prefers-color-scheme: dark` and under any theme toggle class; pair light↔dark tokens by usage.

## Typography

- Group text nodes by (family stack, resolved face, size, weight, line-height, letter-spacing, text-transform,
  font-feature-settings, font-variation-settings). Weight by characters shown.
- Tag each group by role signals: element (`h1`…, `button`, `a`, `code`), position (hero, nav, footer), size rank.
- Fluid type: measure the same node at 1440 / 768 / 375 and fit `clamp(min, a·vw + b, max)`; check against the declared
  `clamp()` in the stylesheet when present.
- Scale: report the ratio between steps when one exists (e.g. 1.25), else just the steps.
- Fonts: resolved faces from `document.fonts` + `@font-face` src URLs (files downloaded in `04`).

## Spacing and layout

- Histograms of padding, margin, gap, inset values on visible nodes. Detect the base unit (4 / 8 / other) by divisibility.
- Container widths (max-width on wide wrappers), page gutters per width, section vertical rhythm.
- Grids: `grid-template-columns`, flex wrap patterns, column counts per breakpoint.
- Breakpoints: every `@media` width condition in the stylesheets, ranked by how many rules use it.

## Shape and depth

- Radii (per corner, normalized), border widths and styles, outline/focus rings.
- Shadows: parse multi-layer `box-shadow` into layers (x, y, blur, spread, colour); cluster whole stacks, not single layers
  (Stripe-style tinted two-layer shadows only make sense as a stack).
- Opacity levels, `backdrop-filter` / `filter` values, blend modes, z-index layers (nav, overlays, modals).

## States

- For every interactive node (a, button, input, [role=button], [tabindex]): force `:hover`, `:focus-visible`, `:active`
  via `CSS.forcePseudoState`, re-read computed styles, store the diff.
- Transitions on those properties are recorded here and handed to `03-motion.md` as hover motion.
- Disabled and placeholder styles where present.

## Components

- Fingerprint each element subtree by style signature (tag + key styles + child structure). Cluster repeated fingerprints:
  buttons, cards, nav items, inputs, badges, pills, list rows.
  - Signature = tag/role + rounded box size class (xs/s/m/l by area) + background token + border + radius + padding
    (rounded to the base unit) + font group + child tag sequence to depth 2.
  - Same signature ≥ 2 times = a component. Differences only in background or text colour = variants of one component.
  - Name candidates from signals: `button`/`[role=button]`/`a` with padding and background → button; repeated sibling boxes with
    image + heading + text → card; inside `nav`/`header` → nav item; `input`/`textarea`/`select` → input. The agent finalizes names.
- Per component: token references (not raw values where a token matches), padding, radius, states, and a crop screenshot path.
- Variant detection: same structure, different colour/size → variants of one component.

## Output: `tokens.json`

```json
{
  "site": "dusk.bot", "captured_at": "...", "widths": [1440, 768, 375], "schemes": ["light"],
  "vars": { "--color-bg": { "value": "#0b0b0f", "used_by": 412, "props": ["background-color"] } },
  "colors": [ { "id": "c1", "hex": "#0b0b0f", "oklch": [...], "area": 0.61, "uses": { "surface": 380, "text": 0 }, "var": "--color-bg" } ],
  "type": [ { "id": "t1", "family": "General Sans", "size": [64, 48, 36], "weight": 600, "lh": 1.05, "ls": "-0.02em", "chars": 230, "roles": ["h1","hero"] } ],
  "space": { "base": 4, "steps": [4, 8, 12, 16, 24, 32, 48, 64, 96], "containers": [1200], "breakpoints": [640, 768, 1024, 1280] },
  "radii": [...], "shadows": [...], "borders": [...], "effects": [...],
  "states": { "<selector>": { "hover": { "background-color": ["#...", "#..."] } } },
  "components": [ { "id": "button-primary", "count": 6, "tokens": {...}, "states": {...}, "crop": "evidence/components/button-primary.png" } ]
}
```

## Ground truth

Before trusting live sites, build `fixtures/tokens.html` with known values (3 colours at known areas, a known type scale,
a known shadow stack, a hover state). The extractor must return exactly those. Unit tests run against recorded snapshots.
