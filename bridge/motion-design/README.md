# Motion-studio bridge (master copy)

Phase 9 of the DESIGN-ENGINE build plan. These files are the master for the
matching paths in MOTION DESIGN (owner decision O4): edit them here, then
copy them over — never the reverse. No code in either project imports from
the other; `lib/web-motion.js` uses MOTION DESIGN's own `./motion.js` spring
(a relative import inside that project).

Files copied to MOTION DESIGN (same relative paths):

- `lib/web-motion.js` — new. Pure functions of film time over motion.json
  animations: `bezier`, `linearPoints`, `play` (+ `stepsEase`,
  `parseCssEasing`, `easingFn`). Spring tracks call `./motion.js`.
- `lib/web-motion.test.mjs` — new. Unit tests, no browser.
- `lib/replay-example.js` — new. Recipe-style example replaying treg.to's
  command beam (`kf:gateway-flow`) from its frozen capture.
- `lib/replay-example.test.mjs` — new. Fake-context tests, no browser.
- `studio/refs.mjs` — changed. Adds `importDesignEngine(dir)`: read a
  design-engine output folder (`motion.json` + `refs/*.frames.png` +
  `refs.md`) as design references. Data files only.
- `studio/refs-import.test.mjs` — new. Tmp-folder fixture tests.

Not copied — local harness only:

- `lib/motion.js` — unchanged copy of MOTION DESIGN's spring file, so the
  bridge tests run standalone (`web-motion.js` imports `./motion.js`). Never
  edit it here and never copy it back; it must stay identical to that
  project's file.
