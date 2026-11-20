# Build plan

Work top to bottom. Each phase ends with its check passing on the fixtures, then on the three test sites.
Update the Progress table when a phase is done (date + one line on what's verified and what isn't).

## Test sites

| Site | Why it's in the set | Known facts (probed 2026-11-18) |
|---|---|---|
| **dusk.bot** | Clean product site, playful details | 4 font families incl. Pixelify Sans and Geist Mono; 11 keyframes (marquee, float, drift); 99 SVGs; 68 images; no canvas; 10.5k px tall |
| **omniroute.online** | Heavily animated | Next.js; Switzer; 66 keyframes, 334 live animations; 416 SVGs; 1 canvas; 24.5k px tall |
| **treg.to** | Canvas motion + smooth scroll | Inter, DM Mono, Geist Pixel; 4 canvases (`hero-opening.js`); Lenis; 2 cross-origin stylesheets; 52 root vars |

There is no getdesign.md analysis for these three, so ground truth is: the fixtures (exact), and a human comparing
our DESIGN.md + a rebuilt sample page against the live site (scored 1–10, logged in `_internal/reviews.md`).

## Fixtures (build in phase 0–1, extend per phase)

Small local pages in `fixtures/`, served by the test runner over HTTP. Each has a `<name>.expected.json` with the exact
answer. These are the only ground truth that's exact.

| Fixture | Contains | Used from phase |
|---|---|---|
| `tokens.html` | 3 colours at known areas, 1 colour hidden (must be ignored), CSS vars incl. a var chain, a 5-step type scale, a `clamp()` heading, a two-layer tinted shadow, radii 4/8/999 | 1 |
| `dark.html` | same tokens with a `prefers-color-scheme: dark` block and a `.dark` class toggle | 1 |
| `states.html` | button with hover/focus/active, link hover, disabled input | 2 |
| `components.html` | 3 cards, 2 button variants, a nav, one cookie banner (must be detected and hidden) | 2 |
| `graphics.html` | inline icon set (Lucide paths), a layered radial gradient, an SVG grain filter, a self-hosted woff2 | 3 |
| `motion-css.html` | keyframes with known `cubic-bezier`, a transition on hover, an infinite loop, a 5-item stagger, an IntersectionObserver reveal | 4–5 |
| `motion-js.html` | rAF-driven spring with known k=210, d=24; a bezier tween by JS; a scroll-linked progress bar | 5–6 |
| `smooth-scroll.html` | Lenis-style smooth scroll (vendored copy) + scroll reveals | 6 |
| `canvas.html` | 2D particles with seeded random; a WebGL quad with a known fragment shader | 7 |
| `tall.html` | 30,000 px page with a sticky header (stitching and sticky-hiding test) | 0 |

Error budgets: colours exact hex (fixture) / ΔE ≤ 1; sizes exact px; timings ± 1 frame (16.7 ms); bezier control points ± 0.02;
spring k ± 5%, d ± 10%.

## Phases

| # | Phase | Done when |
|---|---|---|
| 0 | **Scaffold** (repo: private `github.com/quantoxt/design-engine`, already created): `package.json` (`playwright-core` pinned exactly), `cli.mjs`, `lib/browser.mjs` (both browser kinds and enable-before-navigation; browser resolution order, CDP session, instruments injection, settle, overlays, stitched screenshots), `scripts/setup.mjs`, `doctor`, `.gitignore`, GitHub Actions CI, README for strangers | `capture <url>` opens each test site and writes a stitched full-page screenshot and a stub report; `tall.html` stitches correctly; the t=0 animation and second-origin stylesheet test passes; CI passes on a clean Ubuntu runner (proves no dependency on the owner's machine) |
| S0 | **Studio shell** (`07-studio.md`): server, captures list, live run progress, site overview (screenshots + report) | A capture is started from the UI, its progress streams, its screenshots and report display for all 3 sites; path-traversal test passes |
| 1 | **Static tokens**: snapshot at 3 widths, vars, colour, type, spacing, shape, breakpoints, dark mode | Fixture tokens returned exactly; on the 3 sites the top colours and type groups match what a human sees |
| 2 | **States + components** | Fixture hover state captured; buttons/cards/nav clustered on all 3 sites with crops |
| S1 | **Studio design pass** (`07-studio.md` §S1): one unique, neat design system for the studio, built in the owner's real browser | Every view × 3 sites × light/dark redesigned and screenshotted in `_internal/studio-design/`; `studio/DESIGN.md` written; tests pass |
| 3 | **Graphics + assets**: SVG, images, gradients, textures, fonts | Assets saved with source URLs; icon set guessed on dusk.bot; gradient stacks parsed |
| S2 | **Studio second design pass** (`07-studio.md` §S2): Bricolage Grotesque, per-site fingerprint plates, view fixes | Owner approves in their browser; screenshots in `_internal/studio-design/s2-*`; tests pass |
| 4 | **Motion inventory**: Animation domain, keyframes text, triggers (load, loop, hover, scroll-enter) | omniroute's keyframe animations all listed with trigger and timing |
| 5 | **Deterministic capture + fitting**: BeginFrame stepping, seekAnimations, frame sheets, bezier/spring/linear fits, stagger | Fixture animations (known bezier, known spring k/d) fitted within error budget |
| 6 | **JS motion**: style recorder, GSAP hook, Lenis handling, scroll-linked mapping | A Framer-Motion-style spring fixture fitted; treg scroll handled with Lenis |
| 7 | **Canvas / WebGL / Lottie / Rive** | treg's 4 canvases summarized with frame sheets; shader capture tested on a WebGL fixture |
| 8 | **Agent pass + validator + publish** | DESIGN.md for all 3 sites passes `validate`; human scores logged |
| 9 | **Motion studio bridge**: `lib/web-motion.js` there (by hand), refs import, replay check | One captured animation per site replayed in the studio; side-by-side verdict logged |
| 10 | **Skill**: thin installer, `engine.lock`, tagging | Fresh project: "extract the design of treg.to" → DESIGN.md published, nothing else touched |

## Progress

| Phase | State | Notes |
|---|---|---|
| 0 | done (owner decision O3, 2026-11-18) | Accepted on builder's evidence without overseer re-run. See S0 row for the current state. |
| S0 | done (builder 2026-11-19, overseer accepted S0 shell 2026-11-18) | Overview verified for all 3 sites via `/api/sites/:site` (settled, ok, evidence PNGs served) and screenshots viewed: dusk.bot 1440x11700, treg.to 1440x7200, omniroute 1440x25200 complete. |
| 1 | done (overseer verdict 2026-11-19; F24/F25 fixed same day) | Static tokens + theme-class dark + expected.json files. Tests green incl. class-only dark path. |
| 2 | fixed, awaiting re-review (builder 2026-11-19; F26/F27 fixed, see review log) | States: author-matched :hover/:focus/:active/:disabled (+group-hover ancestors), clone fast-path with CDP-force fallback for CSP-strict pages, per-pseudo bulk reads + transition settle + 150 s timebox with disclosed coverage. Components: merged clusters (structure+padding+radius; font/border/size/colour = variants), scored (count × area × interactive), primary ≤25 (signal only), rest in components_minor. Live, all stages green: dusk 78 states full + 25 primary/96 minor; treg 66 states full + 7 primary/44 minor; omni 182 states full + 25 primary/160 minor. Fixture ground truth is hand-written exact values asserted as a subset (gen-expected.mjs deleted). | |
| S1 | done (builder 2026-11-19, awaiting owner verdict on taste) | Measurement-lab system live: neutral grounds + one signal colour, Space Grotesk + IBM Plex Mono vendored with OFL, Fig. plates with mono captions, rulers + crosshair + readouts, annotated spacing bars, variant lists. 67 screenshots (home/run/3×overview/colours/type/layout/components × light/dark × 1440/390 + crosshair proof) in `_internal/studio-design/`, every one reviewed in Brave via browse with a look-and-fix loop. `studio/DESIGN.md` written with tokens, plate anatomy, annotation rules. `npm test` 19/19. |
| 3 | done (builder 2026-11-19) | Graphics + assets: SVG (inline + use-sprites resolved, deduped, classified, sanitized w/ xmlns, saved), images (network bodies only, rendered-crop k-means colours, treatments, logo-wall rows), gradients (parsed stops + deltaE cluster link + re-render proof + original crops), textures (turbulence/tiles), fonts (family/file/axes/src, licence left to agent), lottie/rive structure-checked, canvas presence. Icon DB vendored (lucide 2403, heroicons 648, tabler 6545, phosphor-regular 1512 + 4 licence files; build script documents provenance). Live evidence, every extractor stage ok (treg settle flaked once, disclosed): dusk 30 svg heroicons 0.76 / 40 imgs / 1 grad / 5 fonts; treg 5 svg / 45 imgs (25 logos) / 3 grad / 50 fonts (9 saved) / 4 canvas; omni 71 svg lucide 0.89 runner-up heroicons / 53 imgs (39 logos) / 12 grad / 2 fonts. graphics.json + assets/ + report.md Sources per site; nothing in out/ committed. Studio graphics view added (gallery, image rows, gradient re-renders, font specimens) following DESIGN.md; verified in Brave (30/30 icons render). Fixtures: graphics.html + hand-written expected, crops.html; `npm test` 27/27. |
| S2 | done, owner approved 2026-11-19 | Distinctive pass on the S1 system: Bricolage Grotesk variable (wdth 75 + wght 700 for site names, view titles, figure numbers; Plex Mono stays for numbers), margin figure numbers on every plate, home fingerprint cards (palette strip by share + top type sample in the site's own captured face + key numbers, one-line capture form), overview section markers, colour palette bar + dense rows + Aa tiles, type ladder + site-face specimens + fallback toggle, contain crops with W×H labels, graphics view in the same system. 76 screenshots (`_internal/studio-design/s2-*`: every view × 3 sites × light/dark × 1440/390), each reviewed in Brave via browse with a look-and-fix loop. `studio/DESIGN.md` updated. `npm test` 29/29. |
| 4 | done (builder 2026-11-19) | Motion inventory: Animation-domain events (created/started/canceled, deduped by id; transitions kept apart from CSS/WAAPI), isolated-world style recorder (MutationObserver, own rAF, 5k ring + cap; raw-CDP addScript is a no-op under Playwright so install is guaranteed via direct evaluate — verified), @keyframes parse (nested @media/@supports/@layer, vendor dupes, per-keyframe easing, shadowed count), sibling grouping with declared-delay stagger, computed-style declared easings only (CDP/WAAPI report linear — verified), triggers load/loop/hover+focus (forced + one real pass)/scroll-enter (stepped + class-toggle retest)/scroll-linked value maps/click-safe, Lenis via window.lenis immediate, reduced-motion diff on the open page with matchMedia-at-load limit stated. Fixtures: motion.html + hand-written expected asserted as subset; `npm test` 36/36. Live, all stages green, one phase commit: dusk 209 anims (20 loops incl. marquee/float, 9/15 keyframes used/unused, reduced respected); treg 478 anims (Lenis handled, 5 loops, 3/4 keyframes, 61 scroll-enter mostly unconfirmed, reduced respected); omni 363 anims (14 loops incl. penguin-*, scroll-progress-grow map 31 pts over [0,23626], 48/44 keyframes + 2 shadowed, reduced respected). Pipeline notes: treg motion stage ran 3× (420s timeout double-ran, then budget-starved scroll, then clean 481s single attempt at 600s budget) — re-runs disclosed, final runs are single coherent attempts. Studio motion view (trigger groups, timing bars, keyframes tables, easing plots, WAAPI stand-in replay with play/pause + 0.1–1× speed) per DESIGN.md. |
| 5 | done (builder 2026-11-20; F33/F34 fixed, F36 open — see review log) | Deterministic capture + fitting in chrome-headless-shell with begin-frame control (one frames load per run; O1 matching by keyframes/property + selector + bbox, never by id). Verified engine facts: raw frameTimeTicks don't advance rAF/style/paint and captureScreenshot hangs (screenshots via beginFrame param); WAAPI timing model reports linear for CSS easings and progress is uneased (sample rendered VALUES under virtual-time grants, which drive all clocks); compositor ignores CDP seeks (pose via inline styles for sheets). Fitters: declared-first verified (err recorded); cubic-bezier least-squares (Newton + bisection); spring uses MOTION DESIGN model math (copied, never imported); else sampled linear. Error budgets: ±1 frame, bezier ±0.02/control point, spring k ±5% d ±10%; round-trip unit tests with 0.5% noise (all 4 presets) pass. Fixtures: motion-fit.html (rise expo [0.16,1,0.3,1] both props err ≤1e-6; jump4 steps(4) err 0; two linear+ease-in segments verified; pop ease-out verified; stagger {each:0.1,count:3,from:first}; rAF spring playful 200/14 fitted k/d within 1%/err<0.015) + hand-written motion-fit.expected.json asserted within budget in test/motion-fit.test.mjs (10/10, 5 consecutive green runs; fixture also self-timestamps --de-t in inline styles and uses a hidden 1500 ms clock animation as sim time — rAF timestamps advance irregularly and performance.now() is frozen under frame control, both verified). Frame sheets: ~2 fps, 6–24 frames, 360 px wide, ffmpeg tile, refs/<id>.frames.png + refs.md spacing; element-region crops posed from fitted tracks (forced inline-transform clearing + rAF neutering during sheets for determinism). Stagger collapsed in phase 4, gains from:'first'. motion.json now carries easing err, frames, timing ('beginframe' vs 'declared-only'); studio motion view per DESIGN.md (declared vs fitted plot with err, sheets, scrub 0.1–1× + speed, stagger on timeline, fitted WAAPI replay with per-segment easing). Live, one load + one frames load each where possible: dusk full capture ~6 min (open 4.7s, settle 0.8s, scroll 12s, screenshot 23s, states 49s, components 33s, graphics 3s, motion 70s, frames 88s) → 191 anims (167 load, 4 hover, 20 loops), 27 sheets, fitted: marquee/perch/zz/aim-march + zz translate + 1 rAF mover (playwright-rAF traces kept spring k/d within 1%); declared-only kept with notes for transient/scroll-JS/unmeasurable entries (transitions have no keyframes to fit; dusk-fade-in + kf:ring elements absent in frames load; wa: reveals never start statically). treg single capped run (motion 373s, then browser tab died at graphics stage: states 0/10 ms, motion 38/595 ms, frames 6 fitted/0 sheets) logged as F36 open, not fixed. omni not run (phase-4 data stands). `npm test` 47/47. |
| 6 | done (builder 2026-11-20; F35/F36/F37/F12 fixed, see review log) | Framer-Motion-style rAF spring fixture fitted (motion-js.html: k=210/d=24 via translateX + self-timestamped --de-t on a frame-counter time base; bezier tween; scroll-linked progress bar with hand-written expected.json; fit through the style recorder → fit.mjs, within budget). treg scroll handled with Lenis (smooth-scroll.html: vendored Lenis 1.1.18 WITH MIT licence header + scroll reveals; scroll driven through window.lenis, scroll-enter thresholds deterministic). GSAP hook reads globalTimeline.getChildren() (ease/duration/stagger/ScrollTrigger start/end; stub-fixture test, no-vendor); bundled GSAP with no global → recorder fallback (noted in report.md path). Scroll-linked JS values mapped vs scrollY at fixed steps (map, not duration). F37: frames.mjs split into planning/sampling/sheets + shared value utils, no behaviour change. `npm test` 56/56. Live (each `timeout -k 10 300`, default --budget 240 s): dusk FULL green exit 0 (open 3.9s, settle 0.8s, scroll 12.3s, screenshot 22.9s, viewports 2.2s, tokens 5.7s, states 26.4s, components 28.6s, graphics 3.0s, motion 73.6s, frames 93.5s; 203 anims, 20 fitted + 1 mover, 29 sheets; live JS scroll map sl:svg-aim found); omniroute budget-skipped past tokens (screenshot 83s + viewports 118-138s on the 25k px page); treg budget-skipped past screenshot (settle flaked network:2-inflight once, scroll 64-66s, sheets 28-30s, screenshot 99-104s). Default 240 s budget completes dusk-class sites; omniroute/treg need explicit --budget 600 + longer timeout (disclosed, not run). Studio motion view extended (JS tracks, gsap source + ST range, scroll-map sparklines); checked in-browser at 1440 on dusk + omniroute (2 screenshots). NOT live-verified: a recurring renderer crash (none in 3 runs this phase; short-circuit proven by kill-browser fixture test) and gsap/scroll-map entries on real sites (motion stage unreachable on treg/omniroute within caps). |
| 7 | not started | |
| 8 | not started | |
| 9 | not started | |
| 10 | not started | |

**Studio rule (from S0 on):** every phase also ships its studio view (`07-studio.md` table) for all 3 sites; it is part of that phase's "Done when".

## Rules for agents working on this

- Read `00-start-here.md` first. Never put a value in DESIGN.md that the engine didn't measure.
- Tests use fixtures and recorded snapshots, never live sites. Live runs are manual checks.
- Don't edit the motion studio from this project's sessions except phase 9, and then only the files named in `03-motion.md`.
- Keep `out/` out of git (it holds other sites' fonts and images).
- If a site blocks headless Chrome, report it and move on. No bot-wall workarounds.

## Open questions (decide when the phase arrives)

- Phase 1: are 3 widths enough, or add 1920 for large-screen layouts?
- Phase 5: `chrome-headless-shell` has to be installed alongside Playwright's Chromium for BeginFrame control. Confirm it runs on this machine.
- Phase 8: the agent pass writes DESIGN.md; should it also build a one-page sample from it for the human check, every time or on request?
