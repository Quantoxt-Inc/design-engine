# Review log

Overseer findings, newest at the top. Builder: before each phase, mark every open finding `fixed` or `disputed (reason)`.

## 2026-11-18 · phase 0 builder note

- F11 fixed: `.github/workflows/ci.yml` has a guard step that fails on any tracked `out/**` path or font file outside `fixtures/`. Verified locally: `git ls-files` shows neither.
- F13 fixed: phase 0 row in `06-build-plan.md` no longer lists `lib/browser.mjs` twice.
- Phase 0 built and committed. `npm test`: 4/4 pass. Manual `capture` on fixtures (tall: 1440x30264, 34 tiles, settled) and on dusk.bot (settled, 13 tiles, 348 animations, 14 stylesheets). Clean-Ubuntu CI proof pending first Actions run.

## Needs owner decision

(none open)

## Resolved owner decisions

- **O1 · resolved 2026-11-18: proposal accepted as written.** Added to `01-architecture.md` ("Being a decent visitor", "Two browser
  kinds", CLI `--stages`) and `03-motion.md` §5 (reduced motion on the live page, with the `matchMedia`-at-load limit stated).
  Original question: What does "one page load per run" allow?** Three planned steps need more than one load: deterministic capture under
  `chrome-headless-shell` with BeginFrame control (a different browser binary, so a second launch and load, see F2), the
  `prefers-reduced-motion` diff (`03-motion.md` §5: "re-run"), and `--stages tokens,motion` "on the last open" (`01-architecture.md`, CLI).
  Overseer proposal: one load in the main browser; at most one extra load for motion capture in the headless shell; reduced
  motion via `Emulation.setEmulatedMedia` on the live page (no reload), with motion read from the Animation domain afterwards;
  `--stages` re-runs work from the saved stage JSON and snapshots, and re-open the URL only for stages that need a live page,
  saying so in `report.md`. Owner to confirm or change, then update `01-architecture.md` "Being a decent visitor".

---

## 2026-11-18 · recheck of O1, F1–F9 · verdict: pass (all fixes verified in the plan files; `main` pushed, in sync with origin; no secrets or `/home` paths tracked)

New, because the repo was **public** (made **private** 2026-11-18 on owner request; F10 and F11 still apply if it goes public again):

**F10 · deferred (repo private) ·** No `LICENSE`. A public repo without one is "all rights reserved", and the README calls it an
"Internal tool". Owner picks a licence (or states none on purpose); README says the code is public and `out/` contents are not.

**F11 · phase 0 · open.** `out/` holds other sites' fonts and images; on a public repo one bad commit publishes them. Add a CI
step that fails if any tracked path is under `out/` or is a font file (`*.woff2`, `*.woff`, `*.ttf`, `*.otf`) outside `fixtures/`.

**F12 · phase 6 · open.** The vendored Lenis copy in `fixtures/smooth-scroll.html` must keep its MIT licence header/notice.

**F13 · trivial · open.** Phase 0 row in `06-build-plan.md` lists `lib/browser.mjs` twice; merge the two descriptions.

---

## 2026-11-18 · pre-phase-0 plan review · verdict: n/a (nothing built yet)

Plans read in full; referenced motion studio files checked (`lib/motion.js` `spring(t, k=170, d=26)` and `PRESETS` match
`03-motion.md`; `studio/refs.mjs` uses 360 px + `tile=…:padding=4:color=white`; motion studio has `playwright` 1.63.0 installed).

**F1 · blocker for phase 0 · fixed 2026-11-18 (owner session): `git init` on `main`, `.gitignore` (`node_modules/`, `out/`, `.env*`), first commit pushed to **public** `github.com/quantoxt/design-engine` (owner chose public).** No git repo in `DESIGN-ENGINE/`. AGENTS.md requires one commit per phase and reviews use
`git diff`; phase 0's "CI passes on a clean runner" also needs a GitHub remote. Fix: `git init` as the first act of phase 0,
add `.gitignore` (`out/`, `node_modules/`) in the first commit, and ask the owner for the remote (private repo) before
claiming the CI criterion.

**F2 · plan gap, affects phase 0 design · fixed: `01-architecture.md` "Two browser kinds, one interface" (`live` / `frames`, one `openPage(url, { kind })`).** `01-architecture.md` doesn't say how BeginFrame capture (phase 5) fits the
pipeline. With `--enable-begin-frame-control` the page only renders when the client calls `HeadlessExperimental.beginFrame`,
so settle, screenshots and snapshots would all have to drive frames, or motion capture runs in a second browser/load.
Fix: in phase 0 keep `lib/browser.mjs` able to launch two kinds of browser (normal Chromium for stages 1–5, 7–8; headless shell
for stage 6) behind one interface, and pick the strategy once O1 is decided. Don't hardwire one launcher.

**F3 · phase 0 · fixed: `01-architecture.md` "Enable before navigation" (order + two-origin test); added to phase 0 "Done when".** CDP domains must be enabled **before** navigation, or the single page load loses data that can't be
recovered: `Animation.enable` (animations started at load), `CSS.enable` + `DOM.enable` (stylesheet ids from `styleSheetAdded`,
needed for `getStyleSheetText` on cross-origin sheets), `Network.enable` (font/Lottie bodies), and
`Page.addScriptToEvaluateOnNewDocument` for instruments. Phase 0's `browser.mjs` owns this order; give it a test that a
fixture animation starting at t=0 and a cross-origin-style sheet (second local origin in the test server) are both seen.

**F4 · phase 5 · fixed: `03-motion.md` §3 states the ~2 fps, 6–24 frame rule.** "Match its spec exactly" (`03-motion.md` §3) omits the frame-count rule in `studio/refs.mjs:39`:
about 2 frames per second, min 6, max 24. Keep 30+ samples for fitting, but frame sheets follow the 6–24 rule so the studio
reads them like its own. Update `03-motion.md` §3 to state it.

**F5 · phase 1 · fixed: `02-tokens.md` `SNAPSHOT_STYLES` starting list; `01` CDP table reworded.** `DOMSnapshot.captureSnapshot` only returns the computed styles listed in its `computedStyles`
argument; "every node's computed styles" (`01-architecture.md`) isn't literal. Fix: one exported property list in
`lib/snapshot.mjs`, covering every property `02-tokens.md` and `04` read (colour props, font-*, spacing, radii, shadows,
filters, transforms, position, z-index, opacity, visibility, display, background-image, transition-*, animation-*).

**F6 · minor · fixed: `05-output-and-skill.md` validator checks cluster members too.** Error budgets conflict: colours cluster at ΔE < 2 (`02-tokens.md`) but the validator accepts ΔE ≤ 1 of a
cluster (`05`). A member colour can be > 1 from its cluster's representative and fail validation although measured.
Fix: validator checks against cluster members too, not only the representative.

**F7 · minor · fixed: `01-architecture.md` stitching uses `pngjs`.** Stitching: prefer `pngjs` (pure JS) over `sharp` (native binaries) for the portability goal, unless
sharp is needed later for image k-means; then decide once.

**F8 · minor · fixed: `01-architecture.md` pins `playwright-core` exactly to 1.63.0.** Pinning: plan says pin `playwright-core` to 1.63.0 to share the browser; motion studio declares
`^1.63.0`, so its install can drift. Pin exactly (`"playwright-core": "1.63.0"`) here; sharing stays best-effort, as the plan says.

**F9 · trivial · fixed: count dropped from `00-start-here.md`.** `00-start-here.md` says the design collection has 86 files; it has 88 today. Drop the count or update it.
