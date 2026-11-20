# Motion

Goal: every animation on the page, measured (what moves, which properties, timing, easing, trigger, stagger),
written as timelines the motion studio can replay. Not "it has smooth fade-ins".

What the test sites need (probed in a browser 2026-11-18):
- **omniroute.online**: 66 `@keyframes`, 334 live animations at load, 416 SVGs, one canvas, 24.5k px tall, Next.js.
  Mostly CSS keyframes and transitions (`hero-line-in`, `highlighter-draw`, `penguin-*` loops, `scroll-progress-grow`).
- **treg.to**: 4 canvases (custom `hero-opening.js`), **Lenis** smooth scroll, 10 keyframes, 141 animations, 2 cross-origin sheets.
- **dusk.bot**: 11 keyframes (`mk-marquee`, `float`, `ev-drift`, `aim-march`), pixel font, 99 SVGs, no canvas.

## 1. Inventory: what animates

Three sources, merged by target element:

| Source | How | Gets |
|---|---|---|
| CSS animations, transitions, Web Animations | CDP `Animation` domain events from page start | Real keyframes, duration, delay, iterations, direction, fill, easing, target node |
| `@keyframes` text | stylesheet text (`CSS.getStyleSheetText`) | The authored rule, including percentages and per-keyframe easing |
| JS-driven motion (Framer Motion, GSAP, custom rAF) | instruments injected at document start (below) | Per-frame values of style properties the script writes |

### JS motion instruments (`lib/instruments/`)

- **style recorder**: a `MutationObserver` on `style` and `class` attributes, plus a wrapped `requestAnimationFrame` that
  stamps each frame. Records (frame time, element id, changed properties, values). Bounded buffer.
- **GSAP hook**: if `window.gsap` appears, read `gsap.globalTimeline.getChildren()` for tweens with real `ease`, `duration`,
  `stagger`, ScrollTrigger start/end. Bundled GSAP without a global: fall back to the style recorder.
- **Framer Motion**: no public global; style recorder captures it. Framer Motion uses springs, so spring fitting (below) matters most here.
- **Lenis / smooth scroll**: detect (`html.lenis`, `window.lenis`), then drive scroll through it or disable it so
  scroll positions are deterministic.

## 2. Triggers: when it animates

For each animation, find what starts it:
- **load**: starts within the first N s with no input.
- **loop**: `iterations: infinite` or the recorder sees a repeating period.
- **hover / focus**: start when `CSS.forcePseudoState` or a real `Input.dispatchMouseEvent` hits the element.
- **scroll-enter**: starts when its element crosses a viewport threshold. Find the threshold by stepping scroll and noting the
  first frame it starts (class toggles from IntersectionObserver show up in the recorder).
- **scroll-linked**: the value tracks scroll position continuously (parallax, progress bars, ScrollTrigger scrub, CSS
  `animation-timeline: scroll()`). Record value against scrollY at fixed steps; output a mapping, not a duration.
- **click**: only on safe elements (tabs, accordions, carousels). Never submit forms or follow links.

## 3. Deterministic capture

- Run under `chrome-headless-shell` with BeginFrame control; advance time in fixed steps (1/60 s) and capture both the
  property values and a screenshot of the element's region per step. No dropped frames.
- For CSS/WAAPI animations, `Animation.seekAnimations` scrubs to exact times: sample 30+ points per animation without
  waiting in real time.
- `Animation.setPlaybackRate(0.1)` as a fallback for long JS-driven sequences.
- Output per animation: sampled tracks + a **frame sheet** `<id>.frames.png` (frames left to right, then down), the same
  format the motion studio's references use (`studio/refs.mjs`, `AGENTS.md` "Design references"), so agents there can read them.
  Match its spec exactly: frames scaled to 360 px wide, tiled with ffmpeg `tile=<cols>x<rows>:padding=4:color=white`,
  and the spacing between frames (seconds) written in `refs.md` next to the file. **Frame count follows `studio/refs.mjs:39`:
  about 2 frames per second of the animation, minimum 6, maximum 24.** Fitting still uses 30+ samples; only the sheet is limited.
- Without `chrome-headless-shell`, fall back to `Page.startScreencast` in real time and mark the capture `"timing": "realtime"`
  in `motion.json` (less exact; `report.md` says so).

## 4. Fit curves

Sampled values become an easing description the replayer can evaluate as a pure function of t:

1. **Declared easing first.** When CSS/WAAPI states `cubic-bezier(...)`, `steps()`, or `linear(...)`, use it and verify against the samples.
2. **Cubic Bézier fit** for JS motion: least-squares over the normalized curve. Accept if max error < 1.5% of the range.
3. **Spring fit** if it overshoots or settles slowly: fit stiffness `k` and damping `d` of a unit-mass damped spring,
   **the same model as the motion studio's `spring(t, k, d)` in `lib/motion.js`**, so values drop straight into
   `spring()` / `track()` and compare with its `PRESETS` (snappy 320/30, def 170/26, heavy 110/22, playful 200/14).
4. Otherwise keep sampled `linear()` points (still replayable, just not a named curve).

Record the fit error with every track so a bad fit is visible.

**Stagger**: when sibling elements run the same tracks offset in time, collapse them into one track + `stagger: { each, from, order }`.

## 5. Replay format: `motion.json`

```json
{
  "site": "omniroute.online",
  "animations": [
    {
      "id": "hero-line-in",
      "target": { "selector": "h1 .line", "role": "hero headline line", "bbox": [120, 210, 980, 96], "count": 3 },
      "source": "css-animation",
      "trigger": { "type": "load", "at": 0.2 },
      "duration": 0.9, "delay": 0.0, "iterations": 1, "fill": "both",
      "stagger": { "each": 0.08, "order": "dom" },
      "tracks": [
        { "prop": "translateY", "unit": "px", "keys": [[0, 40], [1, 0]],
          "easing": { "type": "cubic-bezier", "p": [0.16, 1, 0.3, 1], "declared": true, "err": 0.003 } },
        { "prop": "opacity", "keys": [[0, 0], [1, 1]], "easing": { "type": "spring", "k": 210, "d": 24, "err": 0.011 } }
      ],
      "frames": "refs/hero-line-in.frames.png",
      "clip": "evidence/motion/hero-line-in.mp4"
    }
  ],
  "scroll_linked": [ { "id": "...", "prop": "scaleX", "map": [[0, 0], [24547, 1]], "scrollRange": [0, 24547] } ],
  "canvas": [ "see 04-graphics-assets.md" ],
  "global": { "smooth_scroll": "lenis", "reduced_motion_respected": true }
}
```

Keys use normalized time 0–1 inside `duration`; `trigger`, `delay` and `stagger` place it on the page timeline.
Transform props are split (`translateX`, `translateY`, `scale`, `rotate`, `skew`), never a raw matrix, so a replayer
can map them to canvas transforms.

`reduced_motion_respected`: switch the already-open page to `prefers-reduced-motion: reduce` with `Emulation.setEmulatedMedia`
(no reload, owner decision O1), then diff the Animation domain and style recorder output. Limit, stated in `report.md`: CSS media
queries update at once, but scripts that read `matchMedia` only at load won't notice, so JS-driven sites can under-report.

## 6. Motion studio bridge

Target: `~/Documents/PROJECTS/MOTION DESIGN`. **Factory change, not by a film agent** (its `AGENTS.md`). Owner decision O4 (2026-11-20): the Builder makes it on a branch there, the overseer reviews, and the owner approves the merge. No cross-project imports: copy shared code and name its source.

- New `lib/web-motion.js` there, pure functions of t, obeying its render contract (`AGENTS.md`, "Render contract":
  no CSS transitions, no rAF state, seeded noise only):
  - `bezier(p)(x)` → eased value (Newton–Raphson on the curve, same as browsers)
  - `linearPoints(points)(x)`
  - `play(anim, t)` → `{ prop: value }` for a `motion.json` animation at film time t, honouring delay, stagger index, iterations
  - spring tracks call the existing `spring(t, k, d)` from `lib/motion.js`, so there's one spring model
- A recipe-style example in its docs that replays one captured animation (e.g. treg's command beam), next to `lib/recipes.js`.
- **References**: the engine also writes `refs/refs.md` + `*.frames.png` in the studio's references format, so a captured site
  can be attached to a brief as a design reference (`studio/refs.mjs` handles uploads today; add an "import from design-engine
  output folder" path there).
- Replay check: render the replayed animation in the studio and compare its frame sheet with the captured one side by side.
  A human decides "same motion or not"; log the verdict (the studio lacks human signal, its research says so).

## Hard limits (be honest in report.md)

- Canvas/WebGL motion is drawn by code, not styles. We record shader sources and draw-call summaries (`04`) and frame sheets,
  not a replayable timeline. Replay = re-implement from evidence.
- Physics / pointer-follow effects depend on input; record their response to a scripted mouse path, mark them interactive.
- Randomized motion (particles with Math.random) can't be matched frame for frame; capture parameters and distributions.
