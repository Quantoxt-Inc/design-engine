---
name: design-capture
description: Extract the measured design of a website (tokens, motion, graphics) into a validated DESIGN.md. Use when the user says "extract the design of <url>", "get design tokens from", "how does <site> animate", or "make a DESIGN.md for".
---

# Design capture

Turn a live website into a `DESIGN.md` in the getdesign / Google DESIGN.md
format, plus the measured evidence behind it. Rule that shapes everything:
**code measures, the model judges.** Every number in the output comes from the
engine running a real Chromium; you only name roles ("this blue is the primary
action colour") and write the prose. You never invent a value.

## 0. Ensure the engine (once per session)

The skill pins the engine release it was tested with (`engine.lock`). Install
it idempotently — fast on the second run — then use the printed path for every
engine command:

```sh
eval "$(bash <this-skill-dir>/scripts/ensure-engine.sh)"
```

It prints `DESIGN_ENGINE=<path>` (default `~/.design-engine/<tag>`).
Requires Node 20+, ffmpeg, git; the script stops with install instructions
when something is missing and never uses sudo.

Never work inside `$DESIGN_ENGINE`. All outputs go in the user's project.

## 1. Capture

```sh
node "$DESIGN_ENGINE/cli.mjs" capture <url> --out ./design
```

This writes `./design/<site>/`: `tokens.json`, `motion.json`,
`graphics.json`, `report.md`, `evidence/` (screenshots, clips),
`refs/` (motion reference sheets) and `assets/` (fonts, images, SVGs).

Notes: the default run budget is 240 s; large or canvas-heavy pages may need
`--budget 600` (stages past the budget are SKIPPED and listed in `report.md`).
For real-GPU canvas capture set `DESIGN_ENGINE_GPU=1`. Public pages only, one
run per site; if the site blocks headless Chromium, report it and stop — no
bot-wall workarounds.

## 2. Read the outputs

Read `tokens.json`, `motion.json`, `graphics.json`, `report.md`, the evidence
screenshots (`evidence/page-1440.png` at minimum) and `refs/refs.md`. The
screenshots tell you what the site looks like; the JSON is the only source of
values you are allowed to write down.

## 3. Write DESIGN.md

Generate the front matter mechanically — it asserts every literal against the
measured data and refuses to write an invented one:

```sh
node "$DESIGN_ENGINE/scripts/agent-pass.mjs" ./design/<site>
```

Then write the prose (overview, colours, typography, layout, components,
motion, graphics, do's and don'ts, known gaps) following the agent pass
documented at `$DESIGN_ENGINE/skill/agent-pass.md`: name roles from usage
counts and the site's own variable names, distil motion into a vocabulary,
state the capture limits from `report.md` honestly instead of softening them.

**Literal discipline:** every `#hex`, `Npx`/`Nem`, `Nms`, easing string, font
family and typography `lineHeight` ratio in YAML *and* prose must come from
the measured JSON. The validator is the definition of done, not taste.

## 4. Validate until clean

```sh
node "$DESIGN_ENGINE/cli.mjs" validate ./design/<site>
```

Fix each flagged line by replacing the value with a measured one (or a
`{token}` ref) — never by weakening the check. Re-run after every edit until
it reports clean.

## 5. Show, then publish

Show the user the evidence screenshots next to a short summary (look, palette,
type, motion vocabulary), and only on their OK:

```sh
node "$DESIGN_ENGINE/cli.mjs" publish ./design/<site> --to <dir>
```

Publish refuses unless `validate` passes, and never overwrites without
`--force`.

## Rules

- Outputs live in the user's project (`./design/<site>/`, via `--out`).
  Nothing the skill produces ever lands inside `$DESIGN_ENGINE`.
- The engine saves the site's fonts and images as reference material only
  (`assets/`); never reuse them in builds.
