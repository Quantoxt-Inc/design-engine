# Human scores (owner fills in)

Built from `out/<site>/DESIGN.md` only; compare each sample against the live
site in the studio design view.

| site | DESIGN.md 1–10 | sample vs live 1–10 | notes |
|---|---|---|---|
| dusk.bot | overseer 7 (rendered faces, faithful prose) | overseer 8 (after F65 ~09:05) | real cat, coloured inline icons, meadow frame, full sea scene; sample is a reduced page (hero + 5 sections) |
| treg.to | overseer 7 (body face now Inter, declared→rendered stated) | overseer 8 (was 6) | hero, catalog favicons, faded coming-soon row and footer faithful; Aviato/Coresignal stay labelled placeholders (never fetched by the page) |
| omniroute.online | overseer 7 | overseer 8 (after F65) | doodle hero, pills, deployment visuals; nits: terminal headers wrap 'Copy command' to 2 lines, doodle crop cut hard at hero bottom |

## Replay check (phase 9, owner fills in the verdict)

One fitted animation per site replayed through the bridge code
(`bridge/motion-design/lib/web-motion.js` `play()`; treg also
`lib/replay-example.js` `commandBeam`) and laid beside the captured frame
sheet: `out/replay-check/<site>.png` (pages kept next to them in
`out/replay-check/pages/`, regenerable with `node scripts/replay-check.mjs`).
Replay rows pair each captured sheet cell with a replay canvas that draws the
first captured cell (measured artwork) through the bridge `play()` values at
the sheet's frame times: `out/replay-check/<site>.png` (pages kept next to
them in `out/replay-check/pages/`, regenerable with `node
scripts/replay-check.mjs`). Judge the *motion* — artwork is identical by
construction.

| site | animation | replay `out/replay-check/` | owner verdict (same motion?) |
|---|---|---|---|
| dusk.bot | kf:ring (unknown trigger, 0.28 s ×2, rotate −16°→−2°) | dusk.bot.png (6 captured/replay pairs; replay draws the frame-0 phone crop with play() rotation) | overseer 2026-11-20: close. Frames 1–5 match the captured rotation; frame 6 is upright in the capture but −16° in the replay (iteration boundary?). Owner may override. **overseer re-check: match on all 6 frames (the frame-6 boundary is fixed).** **builder 2026-11-20: match.** Rebuilt the page per F55 (measured artwork, boundary sampled at dur−1 ms). Opened out/replay-check/dusk.bot.png: all 6 pairs agree — t=0/0.056 −16° tilted, t=0.112 −8.81° mid-tilt, t=0.168 −2.83°, t=0.224/0.280 −2° upright. The old frame-6 −16° was the boundary convention, now fixed. |
| treg.to | wa:div-bentext#2 (load, 1.45 s ×1, opacity 1→0.18) | treg.to.png (6 captured/replay pairs; replay draws the frame-0 copy block with play() alpha) | overseer: inconclusive. The captured sheet shows no visible change, so there's nothing to compare. Pick an animation with visible motion (F55). **overseer re-check: match** (fade 1→0.45→0.25→0.18 frame for frame). **builder 2026-11-20: match, on a new pick.** gateway-flow dropped (7-frame sheet visibly static, dashoffset not replayable from a crop). Opened out/replay-check/treg.to.png: all 6 pairs agree — opacity 1 → 0.45 → 0.25 → 0.19 → 0.18 → 0.18 (dur−1 ms). Note: the fitted motion fades the block OUT on load; odd but measured, replay reproduces it exactly. |
| omniroute.online | kf:viz-pulse#2 (loop, 3.2 s ∞, opacity 1→0.35→1) | omniroute.online.png (6 captured/replay pairs; replay draws the frame-0 card crop with play() alpha) | overseer: not checkable without a captured sheet (F55). **overseer re-check 2026-11-20 ~10:30: mismatch.** At t=1.28 s the capture is full strength while the replay is at 0.4; at t=0.64 s the capture's stroke turns grey-blue, a colour change the replay doesn't model (F66). **builder 2026-11-20: match, on a new pick.** Frames stage now has sheets; penguin-land has none and the kf:penguin-loop/beak sheets show the page behind the loader (loader overlay gone by sheet time) — unusable, so not picked. Opened out/replay-check/omniroute.online.png: all 6 pairs agree — opacity 1 → 0.78 → 0.4 → 0.4 → 0.78 → 1 (dur−1 ms). **builder 2026-11-20 (F66): mismatch — sheet is unalignable, reasons measured.** Opened the regenerated out/replay-check/omniroute.online.png cell by cell: t=0 agrees trivially (same artwork, α=1); t=0.64 captured line grey/faint + pip faded vs replay brown at 0.78; t=1.28 captured full strength vs replay 0.4; t=1.92 captured brown + pale pip vs replay 0.4; t=2.56 both mid-fade (closest); t=3.2 captured pip medium vs replay full. Pip dark-pixel counts per sheet cell k0–k5: 6216/6160/4498/838/241/3979 — a monotonic fade with partial recovery, while the fitted curve at the labelled pose times demands weakest at k2/k3; no uniform phase offset can produce strong k0+k2 with weak k4 from a 3.2 s 1→0.35→1 cycle. Root cause: captureSheets poses plain inline styles while the infinite loop is still running, and a running CSS animation beats inline styles in the cascade — so the poses never take effect and each beginFrame shot shows an arbitrary live phase (virtual advance per shot is work-driven and unrecorded). Finite animations match because they had finished by sheet time. Fix applied in lib/motion/frames-sheets.mjs (pose with 'important', reverted by the cssText restore) — NOT live-verified, needs a fixture sheet test and the next capture. Colour half: bridge play() now returns colour tracks (stroke/border-color/color/background…) interpolated in Oklab per CSS Color 4, with unit tests, and the replay page floods played colours over the artwork — but this entry's motion.json has opacity only, no colour track; the grey/faint line is the parent span.viz-line.viz-anim-arm (its own kf:viz-arm finished per motion.json) sharing the 22 px crop region, so this sheet can't replay from the pip track even phase-corrected. refs.md spacing is correct as pose labels; the images don't show those times — no offset or metadata edit repairs it, it needs a re-capture with the fixed poser. |
