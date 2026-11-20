# design-engine

Internal tool. Opens a website in real Chromium, measures its design (tokens, motion, graphics) and outputs a
`DESIGN.md` in the getdesign.md / Google DESIGN.md format, plus the raw measurements and evidence.
Motion comes out as timelines a motion studio can replay. The project is standalone: outside formats it follows are copied into `reference/`.

**Status:** phase 0 built. `capture` opens a URL in real Chromium, settles, scrolls, writes a stitched
full-page screenshot plus a stub report. Token/motion/graphics extractors land in later phases.

## Requirements

- Node.js 20+
- ffmpeg (frame sheets and clips; `doctor` reports it)
  - macOS: `brew install ffmpeg`
  - Ubuntu: `sudo apt-get install -y ffmpeg`
  - Windows: `winget install ffmpeg`
- A Chromium. Resolution order (`lib/browser.mjs`):
  1. `DESIGN_ENGINE_BROWSER` env var (explicit path wins)
  2. the browser `playwright-core` installed in its own cache
  3. a system Chrome/Chromium on PATH
  4. otherwise: run `npm run setup`

## Setup

```sh
npm ci
npm run setup            # installs Chromium + headless shell if no compatible browser is found
node cli.mjs doctor      # shows which browser it will use and what's missing
```

Uses an existing compatible browser when there is one; set `DESIGN_ENGINE_BROWSER` to force a specific binary.
`DESIGN_ENGINE_HEADLESS_SHELL` forces the deterministic-capture binary (phase 5).

## GPU (F60b)

The live capture uses the real GPU by default: at launch the engine probes
once whether WebGL gets a real (non-SwiftShader) renderer through the pinned
headless shell + ANGLE/Vulkan path, and uses it when it does — otherwise it
silently falls back to the regular browser (CI has no GPU, and the full-chrome
binary exposes no WebGL on some machines). Nothing is spoofed: pages run their
own `failIfMajorPerformanceCaveat` checks. `DESIGN_ENGINE_GPU=0` forces the
software path off, `=1` forces the GPU path on. `report.md` (`renderer:` line)
and `node cli.mjs doctor` state which UNMASKED_RENDERER string was used.

## Use (phase 0)

```sh
node cli.mjs capture https://treg.to                 # → out/treg.to/
node cli.mjs capture <url> --out /tmp/de-check      # custom output root
node cli.mjs doctor
```

## Studio (local UI, phase S0)

```sh
npm run studio                            # → http://127.0.0.1:4321
node studio.mjs --port 4322 --no-open     # custom port, don't open a browser
```

The studio is the main way to use the engine: browse captures, start a new
capture from the form and watch its stage progress live, view screenshots per
width and the rendered `report.md`. It runs the same `runCapture()` as the
CLI and only reads `out/<site>/` files. Binds `127.0.0.1` only.

`validate` and `publish` land in phase 8.

## Skill (phase 10)

`skill/design-capture/` is a portable skill for any project: `SKILL.md` (the
pipeline: ensure engine → `capture --out ./design` → write DESIGN.md per
`skill/agent-pass.md` → `validate` until clean → show evidence, `publish` on
OK), `engine.lock` (pinned engine tag) and
`scripts/ensure-engine.sh` (installs the engine once to
`$DESIGN_ENGINE_HOME/<tag>`, default `~/.design-engine`). Engine outputs and
DESIGN.md always land in the user's project; nothing is written inside the
engine folder.

Every stage has a 60 s timeout and one retry; a failed stage is recorded in
`report.md` and later stages still run. `report.md` is always written, even
when `open` itself fails.

Exit codes: 0 when every stage passed, 2 when some stage failed (output still written), 1 for usage errors.

## Notes

- Output in `out/` contains other sites' fonts and images: reference only, never committed, never shipped.
- Public pages only; one page load per run (+ at most one deterministic-capture load in phase 5); no bot-wall workarounds.
- Never clicks "accept" on consent banners; overlays are recorded then hidden with injected CSS.
