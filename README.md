# design-engine

Internal tool. Opens a website in real Chromium, measures its design (tokens, motion, graphics) and outputs a
`DESIGN.md` in the getdesign.md / Google DESIGN.md format, plus the raw measurements and evidence.
Motion comes out as timelines the motion studio (`../MOTION DESIGN`) can replay.

**Status:** planned, not built. Plans and progress: `_internal/00-start-here.md`.

## Stack

- Node.js 20+
- `playwright-core` to launch Chromium, raw CDP for capture
- `chrome-headless-shell` for deterministic frame capture (phase 5)
- ffmpeg for frame sheets and clips

## Setup (once built)

```sh
npm ci
npm run setup            # installs Chromium + headless shell if no compatible browser is found
node cli.mjs doctor      # shows which browser it will use and what's missing
```

Uses an existing compatible browser when there is one; set `DESIGN_ENGINE_BROWSER` to force a specific binary.

## Use (once built)

```sh
node cli.mjs capture https://treg.to                 # → out/treg.to/
node cli.mjs validate out/treg.to
node cli.mjs publish out/treg.to --to <design-dir>   # or set DESIGN_ENGINE_PUBLISH_DIR
```

## Notes

- Output in `out/` contains other sites' fonts and images: reference only, never committed, never shipped.
- Public pages only; one page load per run; no bot-wall workarounds.
