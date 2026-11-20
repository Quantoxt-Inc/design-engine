# Reference copies

This project stands alone (owner decision O4, 2026-11-20): nothing in it reads or imports files outside this folder.
These are frozen copies of the outside files the plans cite. Read them here, never at the source path. Code never
imports from `reference/`: if code needs logic from here, copy it into `lib/` with a comment naming the file.

| Copy | Source | Taken |
|---|---|---|
| `motion-design/lib/motion.js` (spring model), `lib/recipes.js` | MOTION DESIGN @ 3b853c3 | 2026-11-20 |
| `motion-design/studio/refs.mjs` (frame-sheet / refs format) | same | 2026-11-20 |
| `motion-design/AGENTS.md` (render contract, Design references) | same | 2026-11-20 |
| `motion-design/_internal/launch-video-service.md` (thin installer plan, phase 10) | same | 2026-11-20 |
| `motion-design/reports/Motion design with Claude.md` (research) | same | 2026-11-20 |
| `getdesign/airtable.md`, `getdesign/slack.md` (DESIGN.md format samples) | PIPELINES/prod/design | 2026-11-20 |

When a source changes, re-copy it on purpose and update this table. Never link to the live path.
