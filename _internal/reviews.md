# Human scores (owner fills in)

Built from `out/<site>/DESIGN.md` only; compare each sample against the live
site in the studio design view.

| site | DESIGN.md 1–10 | sample vs live 1–10 | notes |
|---|---|---|---|
| dusk.bot | pending refresh (F44) | overseer 3 (2026-11-20 05:55, see qa-samples.md) | hero visual, subline and job list wrong |
| treg.to | overseer 5: body sans face missing (F44), otherwise faithful | overseer 2 | invented hero wordmark, no 3-column hero, oversized sculpture |
| omniroute.online | pending refresh (F44) | overseer 2 | invented hero/numbers; live structure absent |

## Replay check (phase 9, owner fills in the verdict)

One fitted animation per site replayed through the bridge code
(`bridge/motion-design/lib/web-motion.js` `play()`; treg also
`lib/replay-example.js` `commandBeam`) and laid beside the captured frame
sheet: `out/replay-check/<site>.png` (pages kept next to them in
`out/replay-check/pages/`, regenerable with `node scripts/replay-check.mjs`).
Replay objects are schematics — judge the *motion*, not the artwork.

| site | animation | replay `out/replay-check/` | owner verdict (same motion?) |
|---|---|---|---|
| dusk.bot | kf:ring (load, 0.28 s ×2, rotate −16°→−2°) | dusk.bot.png (captured 6-frame sheet on top, dial replay below) | overseer 2026-11-20: close. Frames 1–5 match the captured rotation; frame 6 is upright in the capture but −16° in the replay (iteration boundary?). Owner may override. |
| treg.to | kf:gateway-flow (loop 3.5 s, dashoffset 100→0) | treg.to.png (captured 7-frame sheet on top, beam replay below) | overseer: inconclusive. The captured sheet shows no visible change, so there's nothing to compare. Pick an animation with visible motion (F55). |
| omniroute.online | kf:penguin-land (loop 1.8 s, squash landing) | omniroute.online.png (replay only — no captured sheet: its frames stage was budget-skipped, see phase 7 row) | overseer: not checkable without a captured sheet (F55). |
