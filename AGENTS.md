# Agents: read this first

1. Read `_internal/00-start-here.md`, then the plan file for the phase you're on.
2. Find the next phase in `_internal/06-build-plan.md` (Progress table). Do that phase only.
3. When it's done, commit (one commit per phase), then update the Progress table: date, what is verified, what isn't.
4. An overseer session reviews each phase. Before starting a phase, read `_internal/review-log.md` and address every open
   finding: mark it `fixed` or `disputed (reason)`. Don't start a new phase while the last one is marked `needs work`.

Speed rules (measured 2026-11-19: of 17 h of Builder work, 5.3 h was one hung command, 3.6 h live-site probe runs,
1 h `sleep` polling; the model itself was ~6 h over 2,190 steps):
- Every shell command gets a hard limit: `timeout -k 10 120 <cmd>` (max `timeout -k 10 300` for one live capture; `-k` matters, see F35). Never pipe a
  long run into `| head`/`| grep` without `timeout`: a full pipe or a hung browser blocks forever.
- Develop against `fixtures/` only (seconds per run). Live sites run once per site at the end of the phase, as the check.
  A live bug becomes a fixture first, then it's fixed on the fixture.
- No `sleep N; tail log` polling. Run the command in the foreground with `timeout`, or wait on the process/marker.
- Batch: read several files and make several edits per step. Don't spend one step per small `ls`/`cat`.
- Probes go in `test/` as fixture tests, not `probe-*.tmp.mjs` scripts re-run by hand.

Hard rules:
- Code measures, the model judges. No value in a DESIGN.md that the engine didn't measure.
- Tests run on `fixtures/` and recorded snapshots, never live sites.
- Don't edit `../MOTION DESIGN` except in phase 9, and only the files `_internal/03-motion.md` names.
- Standalone (owner, O4): nothing reads or imports files outside this repo. Outside sources are frozen copies in
  `reference/` (see its README). Phase 9's files for MOTION DESIGN are written here first, in `bridge/motion-design/`,
  then copied there; this repo's copy is the master.
- `out/` holds other sites' assets: never commit it.
