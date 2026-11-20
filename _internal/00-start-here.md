# Design engine: start here

Plans for the design engine. Written so any agent can pick up the next step without the chat that produced them.
Read this file, then the one for the phase you're on. Update the Progress table in `06-build-plan.md` when you finish a step.

## What it is

An internal tool that opens a real website in a real browser, **measures** its design, and writes it down:
- **tokens**: colours, type, spacing, radii, shadows, breakpoints, states, components
- **motion**: every animation, with exact timing and easing, in a form the motion studio can replay
- **graphics**: SVGs, images, gradients, textures, fonts, canvas/WebGL, Lottie

The output is a `DESIGN.md` in the same format as the getdesign.md collection
(`~/Documents/PROJECTS/PIPELINES/prod/design/*.md`: YAML token block, then prose), plus the raw measurements and evidence behind it.
First it's an engine (CLI). Later it becomes a skill that installs the engine on first use.

## Decisions (2026-11-18, from the owner)

| Decision | Choice |
|---|---|
| Project | `~/Documents/PROJECTS/DESIGN-ENGINE` (folders directly under `PROJECTS/` are all caps), its own project. The tool and CLI name stay `design-engine` |
| Language | Node.js (same as the motion studio; shares its Chromium) |
| Browser | Real Chromium, driven over raw CDP. Not Kitesurf, not Lightpanda. Why: `01-architecture.md` |
| Motion depth | Full: measured timelines replayable in the motion studio |
| Prose and role naming | Done by the agent running the skill, from the engine's measurements. No LLM API inside the engine |
| Test sites | dusk.bot, omniroute.online (heavily animated), treg.to |
| Scope | Internal use only. Fonts and images downloaded are reference material, never reused in builds |

## The rule that shapes everything

**Code measures, the model judges.** Every number in the output comes from the browser. The model only names roles
("this blue is the primary action colour") and writes the description. It never invents a value.
A validator enforces this (`05-output-and-skill.md`).

Why: the motion studio's own research (copy: `reference/motion-design/reports/Motion design with Claude.md`)
found vision models read appearance well but motion badly (temporal similarity ≤ 0.31 at any frame rate).
So motion is measured from the browser's animation data, never guessed from screenshots.

## Files

| File | What |
|---|---|
| `00-start-here.md` | This page |
| `01-architecture.md` | Browser choice, capture pipeline, CLI, folder layout |
| `02-tokens.md` | How each token family is measured |
| `03-motion.md` | Motion capture, curve fitting, the replay format, the motion studio bridge |
| `04-graphics-assets.md` | SVG, images, gradients, textures, fonts, canvas/WebGL, Lottie/Rive |
| `05-output-and-skill.md` | Output files, the agent pass, the validator, the skill wrapper |
| `06-build-plan.md` | Phases, progress table, test sites, done criteria |
| `07-studio.md` | Local UI (owner decision 2026-11-18): previews captures, runs the engine; grows with each phase |

## Related projects (read, don't edit from here)

- **Motion studio**: `~/Documents/PROJECTS/MOTION DESIGN`. Replay target only. Read its files from the frozen copies in
  `reference/motion-design/` (`AGENTS.md` with the render contract and design references, `lib/motion.js` springs,
  `lib/recipes.js`, `studio/refs.mjs` reference-frame format), never at the live path. Phase 9's changes there are
  written in `bridge/motion-design/` here first (owner decision O4).
- **Design collection**: the owner's publish target, set only through `$DESIGN_ENGINE_PUBLISH_DIR`/`--to`. Format samples are copied in `reference/getdesign/`.
- **Portable skill pattern**: `reference/motion-design/_internal/launch-video-service.md` (copy), section "Portable skill: thin installer plan".
  The design engine skill follows the same pattern.
