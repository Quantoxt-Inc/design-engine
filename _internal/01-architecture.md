# Architecture

## Browser: real Chromium over raw CDP

Checked 2026-11-18. The lightweight engines skip exactly what this tool needs:

| Engine | Why not |
|---|---|
| **Lightpanda** (Zig) | No real layout, no real screenshots, partial CSS in computed styles. Fast because it doesn't render, and rendering is our whole job |
| **Kitesurf** (Cloudflare, Rust/Wasm, Apache-2.0, open-sourced 2026-11-13) | Real layout and screenshots (Blitz + Stylo), but JS runs on Boa / Dynamic Workers, a CDP subset, and no stated support for CSS animations, Web Animations, rAF, canvas or WebGL. It can't run omniroute's 66 keyframe sets or treg's canvas hero faithfully. Revisit later as a cheap first pass for static tokens only |
| Cloudflare Browser Rendering | It's Chromium anyway, hosted, with session time limits. No gain for a local internal tool |

**What's actually heavy is Chromium, not Playwright.** So use **`playwright-core`** (library only, no browser download)
and reuse a Chromium that's already on the machine when there is one. See "Browser resolution" below: sharing is an
optimisation for the owner's machine, never a requirement. Someone who clones the repo from GitHub must get a working setup
with no knowledge of the motion studio.

Do almost everything through a **raw CDP session** (`context.newCDPSession(page)`). This is where we beat a normal Playwright scraper:

| CDP domain | What it gives us |
|---|---|
| `DOMSnapshot.captureSnapshot` | Computed styles (**only the properties passed in `computedStyles`**: one exported list in `lib/snapshot.mjs`, see `02-tokens.md`), layout box and paint order for every node **in one call** |
| `CSS.getStyleSheetText` | Full stylesheet text, **including cross-origin sheets** the page's JS can't read (treg.to has 2) |
| `CSS.forcePseudoState` | Hover / focus / active styles without moving a mouse |
| `Animation` (`animationStarted`, `seekAnimations`, `setPlaybackRate`) | Every CSS animation, transition and Web Animation with its real keyframes and timing; scrub them to exact times |
| `HeadlessExperimental.beginFrame` (headless shell, `--enable-begin-frame-control`) | **Deterministic frames**: advance time ourselves and screenshot each frame. No dropped frames, no timing noise |
| `Emulation` | Viewports, `prefers-color-scheme`, `prefers-reduced-motion`, device scale |
| `Network` | Response bodies for fonts, Lottie JSON, `.riv` files, images |
| `Page.addScriptToEvaluateOnNewDocument` | Instrumentation injected before the site's own JS (rAF, canvas, WebGL, GSAP hooks) |

## Browser resolution (portable: works for anyone who clones the repo)

The engine never assumes the owner's machine. No hardcoded paths, no dependency on `../MOTION DESIGN`, no reliance on a
browser some other project happened to install. `lib/browser.mjs` finds a browser in this order and logs which one it used:

1. **`DESIGN_ENGINE_BROWSER`** env var: path to a Chromium / Chrome / `chrome-headless-shell` binary. Explicit always wins.
2. **The browser `playwright-core` expects**, at its own install path (`chromium.executablePath()`), if that file exists.
   On the owner's machine this is the copy the motion studio installed **only if both use the same Playwright version**.
   Pin `playwright-core` **exactly** (`"playwright-core": "1.63.0"`, no caret). The motion studio declares `^1.63.0` and can
   drift; when it does, each project simply installs its own browser. Sharing is best-effort, nothing breaks either way.
3. **A system Chrome / Chromium** (`google-chrome`, `chromium`, `chromium-browser` on PATH; standard install paths on macOS and
   Windows), launched with `executablePath`. CDP works with any recent Chromium; require major version ≥ 120 and check it at launch.
4. **Nothing found**: stop with one clear message: run `npm run setup`.

`npm run setup` (`scripts/setup.mjs`, cross-platform Node, no bash) installs what's missing into Playwright's standard cache:
`playwright-core install chromium` and, for deterministic motion capture, `chrome-headless-shell`. It never uses sudo;
system packages it can't install (ffmpeg) are listed with the install command for the platform.

`node cli.mjs doctor` reports: Node version, which browser was resolved and from which step, its version, whether
`chrome-headless-shell` is available (motion capture degrades to real-time screencast without it, and says so), ffmpeg
for frame sheets and clips, free disk space.

Rules that keep it portable:
- Paths through `os.homedir()` / `path.join`, never `~` strings or `/home/...`.
- `DESIGN_ENGINE_HOME` (default `~/.design-engine`) for the skill install; `out/` defaults to the current folder, overridable with `--out`.
- `publish` takes the destination from `--to` or `DESIGN_ENGINE_PUBLISH_DIR`. The owner's
  `~/Documents/PROJECTS/PIPELINES/prod/design/` goes in their own env, **never in the code or defaults**.
- Motion studio integration (phase 9) is an optional output format (`refs/`, `motion.json`). The engine has no import of, and no
  path to, the motion studio. Someone without it loses nothing.
- CI (GitHub Actions) runs tests on a clean Ubuntu runner with `npm ci && npm run setup && npm test`. If it passes there,
  it doesn't secretly depend on this machine. Add macOS to the matrix once it's stable.
- README documents setup for a stranger: requirements, `npm ci`, `npm run setup`, `doctor`, one example run.

## Two browser kinds, one interface

`--enable-begin-frame-control` makes a page render only when the client calls `HeadlessExperimental.beginFrame`, so it can't
also serve the normal stages (settle, screenshots, snapshots would all have to drive frames). So there are two kinds:

| Kind | Binary | Used by |
|---|---|---|
| `live` | resolved Chromium (order above), normal rendering | stages 1–5, 7–9 |
| `frames` | `chrome-headless-shell` with `--enable-begin-frame-control --deterministic-mode` | stage 6 deterministic capture only |

`lib/browser.mjs` exports one `openPage(url, { kind })` returning the same handle shape (page, CDP session, instruments buffer,
close) for both. Build both from phase 0 even though `frames` is first used in phase 5; never hardwire one launcher.
If `chrome-headless-shell` is missing, stage 6 runs in the `live` page with `Page.startScreencast` (see `03-motion.md`).

## Enable before navigation

Everything that records must be switched on **before** `Page.navigate`, or the one load loses data that can't be recovered.
`openPage` does this, in this order, then navigates:

1. `Page.addScriptToEvaluateOnNewDocument` for every instrument in `lib/instruments/` (rAF/style recorder, canvas, WebGL, GSAP hook, layout-shift observer)
2. `Network.enable` (font, Lottie, `.riv` and image bodies; settle detection)
3. `DOM.enable`, then `CSS.enable` (collect `styleSheetAdded` ids; needed for `CSS.getStyleSheetText` on cross-origin sheets)
4. `Animation.enable` (animations that start at load)
5. `Emulation` overrides for the run (viewport, scale, colour scheme)

Phase 0 test: a fixture with an animation starting at t=0 and a stylesheet served from a **second local origin** (the test
server listens on two ports); both must appear in the captured data.

## Pipeline

One run = one URL. Stages run in order; each writes its own JSON so a stage can be re-run alone.

```
1 open      launch, inject instruments, load at 1440 wide, wait for fonts + network idle + no layout shift
2 settle    scroll the whole page slowly so lazy content and scroll-triggered motion fire, then back to top
3 snapshot  DOMSnapshot at 1440, 768, 375 wide (light), and 1440 dark if the site supports it
4 tokens    → tokens.json            (02-tokens.md)
5 states    hover/focus/active on interactive elements → tokens.json states
6 motion    inventory + triggers in the live page; deterministic capture in the `frames` browser
            (the one allowed extra load); curve fits → motion.json   (03-motion.md)
7 graphics  → graphics.json + assets/   (04-graphics-assets.md)
8 evidence  full-page and section screenshots, component crops, frame sheets
9 report    report.md: what was measured, coverage, what failed
```

The agent pass (writing `DESIGN.md`) happens after, outside the engine (`05-output-and-skill.md`).

## Stage details

**Open and settle (stage 1).** Viewport 1440×900, device scale 1. Settled = all of these, checked every 250 ms:
`document.fonts.status === 'loaded'`; no network request in flight for 500 ms (CDP `Network` events, ignoring analytics,
long-poll and websocket hosts); no `layout-shift` entry (PerformanceObserver, injected at start) for 1 s.
Hard cap 30 s, then continue and note "did not settle" in `report.md`. Record what was still pending.

**Overlays.** Cookie banners, newsletter popups and chat widgets hide the design. Never click "accept" on someone else's site.
Detect them (fixed/sticky elements covering > 15% of the viewport or matching known consent tools: OneTrust, Cookiebot,
Didomi, Usercentrics, Osano, Termly, and chat widgets: Intercom, Crisp, Drift), record them as a component (they are part of the design),
then hide them with injected `display: none !important` before snapshots and screenshots. If the page is unusable without
consent (content blocked), stop and report.

**Scroll (stage 2).** Disable smooth scroll first (Lenis: `lenis.stop()` or set `html.style.scrollBehavior='auto'`, then
scroll via `window.scrollTo`). Step 1/3 of the viewport height, wait 400 ms per step (longer if the network is active),
to the bottom, then wait 1 s and scroll back to top. Infinite scroll: stop at 5 viewport heights past the first footer-like
element or 40 steps. The motion stage (03) re-scrolls with its own deterministic stepping; this pass only wakes lazy content.

**Sections.** Split the page into sections for crops: direct children of `main` (or `body`) that are ≥ 60% of viewport width
and ≥ 200 px tall, merged when adjacent ones share a background. Each section gets an index, bbox, background token and a crop.

**Full-page screenshots.** Chromium can't capture taller than about 16,384 px in one go (omniroute is 24,547 px). Capture
viewport-height tiles with `Page.captureScreenshot` + `clip` and stitch them with `pngjs` (pure JS; no `sharp`, whose native
binaries hurt portability. If image k-means in `04` later needs `sharp`, decide once for the whole project). Fixed/sticky elements
appear on every tile: hide them after the first tile and screenshot them once on their own.

**Timeouts and failures.** Per stage: timeout (default 60 s, motion 5 min), one retry, then mark the stage failed in
`report.md` with the error and continue. A failed stage never stops later independent stages. Exit code 0 only when every
stage passed; 2 when some failed (output still written).

**Instrument budgets.** Injected recorders keep ring buffers (style recorder: 200k entries; canvas: per-frame counts only,
not every call) so a page like omniroute (334 live animations) can't exhaust memory.

## CLI

```sh
node cli.mjs capture https://dusk.bot              # all stages → out/dusk.bot/
node cli.mjs capture <url> --stages tokens,motion  # re-run stages from saved JSON/snapshots; reopens the URL only if a stage needs a live page
node cli.mjs capture <url> --widths 1440,375 --no-dark
node cli.mjs validate out/dusk.bot                 # checks DESIGN.md against tokens.json (05)
node cli.mjs publish out/dusk.bot                  # copy DESIGN.md into PIPELINES/prod/design/<site>.md
```

## Folder layout

```
DESIGN-ENGINE/
  cli.mjs
  lib/
    browser.mjs        launch, CDP session, instruments injection, wait-for-settled
    snapshot.mjs       DOMSnapshot → normalized node table
    tokens/            color.mjs type.mjs space.mjs shape.mjs states.mjs components.mjs breakpoints.mjs
    motion/            inventory.mjs triggers.mjs capture.mjs fit.mjs scroll.mjs canvas.mjs
    graphics/          svg.mjs images.mjs gradients.mjs fonts.mjs lottie.mjs
    instruments/       *.js injected into the page (raf, style-recorder, canvas, webgl, gsap)
    report.mjs validate.mjs publish.mjs
  test/                unit tests on recorded snapshots (no live sites in tests)
  fixtures/            small local HTML pages with known tokens/animations, for ground truth
  out/<site>/          results (gitignored)
  _internal/           these plans
```

## Being a decent visitor

Per run: **one normal page load** in the `live` browser, plus **at most one extra load** of the same URL in the `frames`
browser for deterministic motion capture, plus asset fetches the page itself makes. Reduced motion is checked on the already-open
page (`Emulation.setEmulatedMedia`), never by reloading. `--stages` re-runs work from saved JSON and snapshots and reopens the URL
only for a stage that needs a live page, noted in `report.md`. (Owner decision O1, 2026-11-18.) No crawling beyond the URL given (a `--pages` list is
fine for a handful). Public pages only, no logins. Identify honestly in the user agent's default Chrome string; don't
spoof bots. If a site blocks headless Chrome, stop and report; don't fight bot walls.
