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
  font-size px, rounded to 2 decimals (never a px value). `fontFamily`
  names the RENDERED face from tokens.json `rendered` (F44), not the
  declared stack: declared "Suisse Intl" renders "Inter", declared
  "General Sans" renders "General Sans Variable". Only rendered faces with
  `webfont: true` may appear in the token block; local fallback coverage
  (DejaVu Sans, Noto Sans Math) is described in prose, never tokenised.
  Write `declared → rendered` in the Typography prose wherever they differ.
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

## 5. Rebuild the sample (the look, not a token showcase)

`out/<site>/sample.html` is a reduced but faithful rebuild of the live page:
the hero plus 4–6 representative sections, enough to judge the look. It is
not a swatch strip and it never invents values.

- **Structure:** follow the live page's real section order and structure,
  taken from the evidence (`evidence/page-1440.png`, `evidence/components/`,
  `evidence/gradients/` crops). Reduced length, same sequence: hero first,
  footer last.
- **Material:** the site's own measured material only — saved SVGs and icons
  (`assets/svg/`, `<img>`, never inlined), images and logos
  (`assets/images/`), and the real text from the snapshot (fluid fits,
  graphics alt texts, DESIGN.md prose — never paraphrased marketing copy).
- **Motion:** the measured keyframes from `motion.json` (key names, keyed
  values, fitted easings, durations/periods), applied to the elements they
  belong to: e.g. treg's `gateway-flow` (`stroke-dashoffset` 100→0, `3.5s`
  `linear` infinite) on the route pulses, the catalogue `kwslide`
  (`translateX` −50%, `36s` `linear`) on the keyword band, entrances on
  `cubic-bezier(0.22, 1, 0.36, 1)` over `200ms` with measured stagger delays.
- **Canvas:** where the site runs a WebGL canvas with captured shaders
  (treg), run the captured vertex/fragment shaders in a `<canvas>` with the
  measured uniforms (`uTime` driven by time). A captured shader that cannot
  run standalone (custom point attributes, uniform arrays) instead plays its
  region frame sheet as a stepped sprite animation (`refs/*.frames.png`,
  frame count and spacing from `refs.md`), with a one-line caption saying
  which capture it is. Sites with no drawn canvas (dusk) ship no canvas.
- **Literal discipline:** every colour, px, em, ms, easing, font and
  line-height ratio in `sample.html` comes from `DESIGN.md` or the measured
  JSON. Pure layout glue is exempt: `display`, `flex*`, `grid-template*`
  declarations, `%` values, `auto`, and `0`. Bare numbers (frame counts,
  opacities, SVG geometry) are not literals and are unchecked — keep all
  real values in CSS so the check sees them.
- **Check:** `node scripts/agent-pass.mjs out/<site> --sample`, then
  `node cli.mjs validate out/<site>` (the sample is validated automatically
  with the same rules). Fix each flagged line with a measured value or a
  ref. Render `sample.html` in the browser at 1440 next to
  `evidence/page-1440.png` and compare before calling it done.
