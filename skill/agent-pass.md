# Agent pass: DESIGN.md from measured output

How the agent turns `out/<site>/` (tokens, motion, graphics, report, evidence)
into a `DESIGN.md` that passes `node cli.mjs validate`. Follow exactly; the
validator is the definition of done, not taste.

## 0. Inputs (read all of these first)

`tokens.json`, `motion.json`, `graphics.json`, `report.md`, the evidence
screenshots (`evidence/page-1440.png` at minimum) and `refs/refs.md`. The
screenshots tell you what the site looks like; the JSON tells you every value
you are allowed to write down.

## 1. Generate the YAML (mechanical, no judgement except names)

Run `node scripts/agent-pass.mjs out/<site>`. It writes the front matter and
section stubs, asserting every literal against `collectMeasured()` from
`lib/validate.mjs` — it throws instead of writing an invented value.

Role naming (the only judgement in this step), preferring the site's own
variable names from `tokens.json` vars:

- colours: primary / ink / body / muted from the top text clusters; canvas /
  surface / wash from the top surface clusters; accents from high-share accent
  clusters. Key the YAML key off the site's var name where one exists.
- type: map the largest measured groups to display-xl … caption by 1440 size,
  keeping each group's exact size, weight and letter-spacing. `lineHeight`
  is the getdesign unitless ratio: measured line-height px ÷ measured 1440
  font-size px, rounded to 2 decimals (never a px value). Only families the
  page loaded (graphics.json with observed weights or saved files) may
  appear in `fontFamily`. A stack-first face with no embedded file
  (treg's body face) is described in prose, never in the token block.
- rounded / spacing: pick clean measured values (asserted, not rounded by you).
- components: one entry per primary cluster kind (nav, button variants,
  cards, bands, footer). Colours/type/radii as `{token}` refs; padding as
  measured literals only.
- motion: entrances, hover, emphasis, loops with the measured easing strings
  verbatim and measured durations; stagger and periods where measured.

## 2. Write the prose (taste, under a hard literal discipline)

Sections: Overview, Colors, Typography, Layout, Elevation & Depth, Shapes,
Components, Motion, Graphics, Do's and Don'ts, Responsive Behavior, Known
Gaps — in the getdesign shape, plus our motion block and the Motion and
Graphics sections. Say what makes the site look like itself and what to
avoid; name roles; distil motion into a vocabulary.

**Literal discipline (the validator enforces this):**

- Every `#hex` in YAML *and* prose must be an exact measured cluster colour.
  Never cite a gradient-stop or image-dominant hex (they live in
  graphics.json, not tokens.json, and will fail).
- Every `Npx / Nem / Nms / Ns` in YAML *and* prose must be measured
  (durations within one frame). Prefer `{token}` refs; cite bare numbers
  only when they add information.
- Easing function strings must be measured verbatim; bare CSS keywords
  (`ease`, `linear`) only where measured. House-vocabulary names must not
  contain a measurable keyword as a standalone word.
- Font families appear in YAML `fontFamily` only when loaded. Prose may name
  any measured stack face.
- Typography `lineHeight` is a unitless ratio matching a measured lh/fs pair
  (±0.01). A px line-height, or a ratio with no measured pair behind it,
  fails validation.
- `{section.key}` refs must resolve against the YAML (`component.x` is an
  accepted alias for the `components:` section).
- No `#id` selectors, no `Npx`-shaped words, no `h1s`-style digit+letter runs
  in prose. Bare counts ("203 animations", "1.8s" when measured) are fine —
  only number+unit literals are checked, plus colours, easings, fonts, refs.

## 3. Validate until clean

`node cli.mjs validate out/<site>` after every prose edit. Fix each flagged
line by replacing the value with a measured one (or a ref), never by
weakening the validator. All three sites must be fully clean.

## 4. Limits worth stating (not hiding)

If the capture says so, say so in Known Gaps: removed canvas contexts under
software GL, unembedded body faces, unconfirmed scroll-enter candidates,
hover probed on a subset. The report's limits section is the source; prose
repeats it, never softens it.
