# Output, agent pass, skill

## Output per site: `out/<site>/`

```
DESIGN.md        written by the agent (below); the deliverable
tokens.json      02
motion.json      03
graphics.json    04
report.md        coverage, failures, limits, source URLs of every downloaded file
evidence/
  page-1440.png page-768.png page-375.png page-1440-dark.png
  sections/*.png components/*.png states/*.png
  motion/*.mp4
refs/            refs.md + <id>.frames.png (motion studio references format)
assets/          fonts/ svg/ images/ lottie/ rive/ shaders/
```

## DESIGN.md format

Match the current getdesign.md format (see any file in `~/Documents/PROJECTS/PIPELINES/prod/design/`, e.g. `slack.md`),
which follows Google's DESIGN.md spec:
1. YAML front matter: `version`, `name`, `description`, `colors`, `typography`, `rounded`, `spacing`, `components`
   (component values reference tokens: `"{colors.primary}"`).
2. Prose sections: visual theme and atmosphere, colour roles, typography rules, layout, components, depth, do's and don'ts.
3. **Added by us:** a `motion` block in the YAML (durations, easings, springs, triggers, stagger: the house motion
   vocabulary distilled from `motion.json`) and a "Motion" prose section; a "Graphics" section (icons, imagery treatment,
   gradients, textures, canvas).
Keep the getdesign fields exactly as they are so existing tools and agents read our files like theirs.

## The agent pass

Inputs: `tokens.json`, `motion.json`, `graphics.json`, `report.md`, the evidence screenshots and frame sheets.
The agent:
- names roles (primary, surface, ink, accent…) from usage counts and screenshots, preferring the site's own variable names;
- picks the type ramp names (display-xl… caption) from the measured groups;
- distils motion into a vocabulary ("entrances: 0.9 s ease-out-expo, 80 ms stagger; hovers: 150 ms; loops: …");
- writes the prose: what makes this site look like itself, and what to avoid.

**It never invents a value.** Every hex, px, ms, easing and font in `DESIGN.md` must come from the JSON files.

## Validator: `node cli.mjs validate out/<site>`

- Every colour in DESIGN.md exists in `tokens.json`: exact match, or within ΔE 1 of the cluster representative **or of any
  measured member** of a cluster (clusters merge at ΔE < 2, so a member can sit more than 1 from the representative).
- Every px/em/ms/easing value exists in the measured data.
- Every font family was actually loaded by the page.
- YAML parses; component token references resolve.
- Optional: lint with Google's DESIGN.md linter (`@google/design.md`, referenced on getdesign.md) if installed.
Fails list each invented value with its line, so the agent fixes it.

## Publish

`node cli.mjs publish out/<site>` copies `DESIGN.md` to `--to <dir>` or `$DESIGN_ENGINE_PUBLISH_DIR/<site>.md`
(the owner sets it to `~/Documents/PROJECTS/PIPELINES/prod/design/` in their own env; it is never a default in code).
Only after `validate` passes. Never overwrites a getdesign.md file of the same name without `--force`.

## The skill (last phase)

Same pattern as the motion studio's thin installer (`~/Documents/PROJECTS/MOTION DESIGN/_internal/launch-video-service.md`,
"Portable skill: thin installer plan"):
- `skill/design-capture/SKILL.md` + `engine.lock` (pinned engine tag) + `scripts/ensure-engine.sh`.
- Engine installs once to `$DESIGN_ENGINE_HOME/<tag>/` (default `~/.design-engine`), then runs `npm run setup`, which
  reuses a compatible browser when present and installs one otherwise (browser resolution order in `01-architecture.md`).
- Triggers: "extract the design of <url>", "get design tokens from", "how does <site> animate", "make a DESIGN.md for".
- Flow in the skill: ensure engine → `capture` → read outputs → write DESIGN.md → `validate` until clean → show the user
  the evidence screenshots next to the summary → `publish` on their OK.
- Internal only: no marketplace listing (the engine downloads other people's fonts and images).
