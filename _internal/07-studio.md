# Studio (local UI)

Owner decision 2026-11-18: the engine gets a local UI, as much of the engine's functions as possible, and above all a way to
**preview what was captured from a site**. This is the main way the owner uses the engine; the CLI stays the source of truth.

## Rules

- **Same pattern as the motion studio** (`../MOTION DESIGN/studio/`, read for reference, never import from it): a plain Node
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
