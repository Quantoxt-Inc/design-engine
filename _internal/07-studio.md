# Studio (local UI)

Owner decision 2026-11-18: the engine gets a local UI, as much of the engine's functions as possible, and above all a way to
**preview what was captured from a site**. This is the main way the owner uses the engine; the CLI stays the source of truth.

## Rules

- **Same pattern as the motion studio** (copy of its refs code in `reference/motion-design/studio/`; never import from it): a plain Node
  HTTP server (`studio.mjs`, `npm run studio`), one `studio/index.html`, vanilla JS modules, hash routes, no build step,
  no framework. Small pure modules with `*.test.mjs` next to them.
- **The UI calls the engine; it never re-implements it.** Capture, validate and publish run the same code as the CLI
  (import the stage functions, or spawn `cli.mjs` and stream its output). Anything the UI shows comes from the files in
  `out/<site>/`; the UI never computes or "fixes" a value. The rule "code measures, the model judges" holds here too.
- **Local only.** Bind to `127.0.0.1`. Serving `out/` files: resolve paths inside `out/` only (no `..`), set
  `Content-Security-Policy` so captured SVGs and HTML can't run script in the studio's origin (serve SVGs as images, never
  inline captured markup).
- **Grows with the engine.** Each phase from 1 on adds its view, and the view is part of that phase's "Done when"
  (below). A view only shows data its phase actually produces; no placeholders that pretend.

## Views (hash routes)

| Route | Shows / does | Lands with |
|---|---|---|
| `#/` | All captures in `out/`: site, date, settled or not, stage pass/fail, thumbnail. "New capture" form (URL, widths, dark on/off, stages) | S0 |
| `#/run/<site>` | A running capture: stage-by-stage progress and log streamed live, cancel button | S0 |
| `#/site/<site>` | Overview: full-page screenshot per width (zoomable, scrollable, width tabs), sections, `report.md` rendered, failures highlighted | S0 |
| `#/site/<site>/colors` | Swatches by cluster: hex/OKLCH, area share, where used (text/surface/border…), the site's var name, contrast pairs with WCAG ratio, light ↔ dark pairs. Click a swatch: highlight where it's used on the screenshot (bboxes from the snapshot) | 1 |
| `#/site/<site>/type` | Each type group rendered **in the site's own downloaded font** (local reference use only), size per width, fluid `clamp()` fit, scale ratio | 1 (fonts after 3) |
| `#/site/<site>/layout` | Spacing histogram and base unit, radii, shadows rendered as real boxes, borders, breakpoints, containers | 1 |
| `#/site/<site>/components` | Component clusters with crops, variants side by side, states (default / hover / focus / active crops and the style diff) | 2 |
| `#/site/<site>/graphics` | SVG gallery by kind (icon set guess), images with role/treatment/dominant colours, gradients re-rendered from parsed stops next to the original crop, textures, fonts with specimen | 3 |
| `#/site/<site>/motion` | Every animation: trigger, timing, easing curve plotted (declared vs fitted, with error), the frame sheet, and a **live replay** of the measured tracks on a stand-in box (WAAPI from `motion.json`), side by side with the captured clip. Scrub bar, speed 0.1×–1×, stagger shown on a timeline | 4–6 |
| `#/site/<site>/canvas` | Canvas/WebGL summaries, frame sheets, shader source viewer, Lottie playback (lottie-web, vendored) | 7 |
| `#/site/<site>/design` | DESIGN.md rendered + raw, validator result inline (every invented value highlighted on its line), "Validate" and "Publish" buttons (publish asks to confirm, never overwrites without `--force` equivalent) | 8 |
| `#/compare/<a>/<b>` | Two captures side by side (two sites, or the same site captured twice): palettes, type, motion vocabulary | after 8 |

## Phase placement

- **S0 (right after phase 0 passes review):** server, `#/`, `#/run`, `#/site/<site>` overview. Done when: a capture can be
  started from the UI, its progress streams, and its screenshots and report display for all 3 test sites. Test: server
  path-traversal test, route tests on a recorded `out/` fixture folder (`test/fixtures/out-sample/`).
- **Phases 1–8:** each adds its row above to its "Done when": "the view shows this phase's data for all 3 sites".
- The phase 8 human score (`_internal/reviews.md`) is done from the studio.

## Open questions (owner)

- Re-capture or re-run one stage from the UI (`--stages`)? Proposed yes, once `--stages` exists.
- Any editing in the UI (rename a role, drop a token) or strictly read-only + run? Proposed: read-only until phase 8; role
  naming stays with the agent pass.

## S1 · Design pass (owner request 2026-11-19, after phase 2)

The owner wants the studio to look **extremely unique and neat**: not a default admin template, not "AI-made". This pass
designs the whole studio once (shell + every existing view) and sets the system every later view follows.

### Direction (overseer's brief; the builder may propose better, with screenshots)

**"Measurement lab / specimen plates."** The studio is an instrument that measures other people's design, so:
- **The chrome must not colour your judgement.** The UI itself is near-neutral (true greys, no tinted brand hue) so captured
  palettes read accurately. One signal colour only, for live/running state and focus. Swatches always sit on neutral ground,
  with a light/dark ground toggle so a colour can be judged on both.
- **Plates, not cards.** Each piece of evidence is a numbered plate (`Fig. 3.2 · dusk.bot · type`) with a caption line of
  measured facts in monospace, like a scientific specimen sheet or a type foundry specimen.
- **Draw the measurements.** Dimension lines, rulers and tick marks where they explain something: spacing shown as
  annotated gaps, radii with callouts, a ruler along the screenshot edge in px, crosshair + coordinate readout on hover.
  Restraint: annotation is the ornament; no gradients, glows or drop shadows for decoration.
- **Typography does the work.** One characterful open-licence grotesk for text + one mono for every number (tabular figures).
  Vendor them in `studio/fonts/` with their OFL licence files; no CDN, no captured fonts in the chrome.
  No Inter/Roboto/system-ui defaults.
- **Dense but calm.** Built for long review sessions: tight grid, generous gutters around plates, clear hierarchy, numbers
  aligned. Light and dark themes both designed, not inverted.
- **Motion is quiet and functional** (state changes, plate reveal ≤ 200 ms), respects `prefers-reduced-motion`.
  The motion view is where things move, so the chrome stays still.

### Process

- Use the owner's real browser (OpenCode `browse` / browser tool driving their Brave), not headless, so the owner can watch.
  Load any design skill your harness offers (e.g. frontend-design / impeccable / design-taste-frontend) before starting.
- Look-and-fix loop: screenshot every view for all 3 sites, light and dark, at 1440 and at a narrow 390 px window;
  fix what looks off; repeat. Keep before/after screenshots in `_internal/studio-design/` (small PNGs; these are our UI,
  not captured sites, so they may be committed).
- Keep the rules above (no computed values, CSP, 127.0.0.1). Accessibility: contrast AA for UI text, visible focus,
  keyboard reachable tabs.

### Done when

All existing views redesigned to one system, documented in a short `studio/DESIGN.md` (tokens, type, plate anatomy,
annotation rules) that later phases follow; screenshots of every view × 3 sites × light/dark in `_internal/studio-design/`;
tests still pass. Overseer reviews the screenshots; the owner has the final word on taste.

## S2 · Second design pass (owner verdict on S1, 2026-11-19, after phase 3)

Owner: "looks good but not giving that unique vibe; the font is basic, other stuff needs fixing." S1 stays the base
(neutral grounds, mono numbers, Fig. captions, light/dark); S2 makes it distinctive.

**Type.** Main face: **Bricolage Grotesque** (variable, wght 300–700, wdth 75–100%), the motion studio's face. Copy
`bricolage-latin.woff2`, `bricolage-latin-ext.woff2` and `OFL.txt` from `../MOTION DESIGN/studio/fonts/` into
`studio/fonts/` (copy, never reference that folder). Use the width axis on purpose: condensed + heavy (wdth 75, wght 700)
for site names, view titles and big figure numbers; normal width for text. Keep IBM Plex Mono for every number.
Drop Space Grotesk.

**Signature moves (what makes it ours):**
- **Every capture's plate wears its own measurements.** On home, each site card shows the site's palette as a
  proportional strip (by share), its top type sample in its own font (fonts from phase 3), and key numbers, not just a
  screenshot. You recognise a site by its fingerprint.
- **Big condensed figure numbers** in the left margin of plates, hairline rules, and dimension annotations
  (W×H, gaps) drawn on crops and swatches.
- **Rulers on screenshots** with section markers (index + bbox) in the margin of the overview.

**View fixes:**
- **Colour:** replace the card grid with (1) one full-width palette bar of all clusters, widths = share; (2) dense rows:
  chip, hex, site var name, share %, and usage as a small stacked bar (text / surface / border / accent / shadow).
  No raw px² numbers in the UI. Contrast pairs as real "Aa" tiles (fg on bg) with the WCAG ratio.
- **Type:** each group rendered in the site's own downloaded font at its real size; the scale as a ladder (stacked
  samples on baseline rules, size labels in mono); show the family once, hide fallback stacks behind a toggle.
- **Components:** crops fitted with `object-fit: contain` on neutral ground, 1px outline with a W×H label, never
  cover-cropped (the nav crop currently shows as an empty white box).
- **Home:** remove the disabled "Later phases" fieldset; the capture form is one line (URL + button); options appear
  only when they work.
- **Overview:** ruler + section markers as above.

**Done when:** every view redone and screenshotted (all 3 sites × light/dark × 1440/390) in `_internal/studio-design/s2-*`,
`studio/DESIGN.md` updated, tests pass, and **the owner approves** in their browser.
