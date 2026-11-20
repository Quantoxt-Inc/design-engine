# Sample pages: overseer visual QA (2026-11-20 ~05:05)

Method: each `out/<site>/sample.html` was screenshotted at 1440 and laid next to `out/<site>/evidence/page-1440.png`
(top ~3400 px). The composites are in `out/qa/cmp-<site>-<n>.png`: sample on the left, live on the right.

**Verdict: needs work on all three.** The F42 reply said "hero, section order, palette, type scale all match". They
don't. Each sample reads as a different page that borrows the site's colours and some of its words.

**Hard rule for the next sample pass.** Before you claim anything, produce the same composite (sample left, live
right, same scale; `out/qa/shoot.mjs` + PIL) and open it. Check each section below as done or not done, with the
composite as proof. Rebuild the hero first and get it right before doing the rest.

## treg.to: sample 2/10

Live hero (0–380 px at 1440): a pale mint/teal radial wash over the grey canvas, with a faint dot grid.
- **Nav:** logo mark plus "treg" on the left. On the right: Repo (GitHub icon), Community (Discord icon), Tools,
  Catalog, Sign in, and a black **pill** "Start free". The sample left-aligns everything and uses a square button.
- **Pill:** "4,200+ endpoints · 130 providers · open source ↗" (mono, hairline pill), centred above the H1.
- **H1:** "OpenRouter for agent tools" in Geist Pixel at the measured display size. **There is no giant "treg"
  wordmark in the hero.** The 300 px pixel "treg" belongs to the black footer only. Remove it from the hero.
- **Subline:** "Turn [3 small agent icons] into an SDR", in the sans body face. F44: it renders as the fallback,
  not as Suisse.
- **Three columns:**
  - Left: an "AGENT" label, then a white card (OpenClaw avatar, "OpenClaw", "agent:leadgen"), then a 4-item
    checklist in mono ("find ICP companies", "enrich decision-makers", "verify work emails", "drafted the outreach
    list", ticks on the right).
  - Centre: the glass gateway sculpture at about 260 px wide. The canvas sprite in the sample is ~1100 px tall,
    which is wrong; match the live size and position. Below it, a command chip "$ treg call hunter.email.finder ✓ 200".
  - Right: "THE OUTBOUND TOOLKIT" label (teal mono), then a 2×3 grid of white cards with brand logos (Hunter,
    Lusha, PDL, Aviato, Crunchbase, Coresignal), "+130 endpoints", and "pay per lookup · no seats".
  - Thin route lines connect the cards to the sculpture (svg.gateway-routes, which holds the gateway-flow
    animation).
- Remove the row of 7 green double-line glyphs under the hero (they don't exist on the live page).

Below the hero:
- **Dark "Give this to your agent" bar:** a black rounded panel, a title row with small agent icons, and a mono line
  "$ set up treg → https://treg.to/llms.txt" with a white "copy" pill on the right. The sample has a thin
  "treg_live_··· one unified key." bar instead, which is wrong.
- **Catalog:**
  - Centred mono label "THE CATALOG · 4,200+ ENDPOINTS · ONE KEY".
  - Each group has a sans heading of about 18 px ("Keyword & rank tracking") followed by a hairline rule to the
    right.
  - Then a 4-column grid of white cards. Each card has a brand favicon (saved images), the tool name in sans
    medium, and a mono subline with a struck-through price ("Semrush · $139/mo") or "no official API". Some have
    an "OAuth" chip.
  - The sample uses colour dots and no sublines: replace them with the real favicons and sublines.
- The real order further down: Publish on socials, Enrich people & company, Buying signals, Competitor creative,
  Measurement, "+ many more expert tools in the catalog" / "Browse all 4,200+ tools". Use 3–4 groups at most.
- The black footer with the giant pixel "treg" is right in the sample. Keep it.

## dusk.bot: sample 3/10

Live hero:
- **Nav:** the dusk bot icon plus "dusk bot" on the left. On the right: download, docs, pricing, and a black pill
  "sign in".
- **Platform pill:** "available on [apple] macos · [win] windows · [linux] linux".
- **H1:** "meet [purple cat icon] dusk bot". The cat SVG sits inline between the words. Make the H1 size match.
- **Subline:** "your own crew of ai helpers, on the [chatgpt]. [claude]. [gemini] or [grok] you already use. each
  has its own computer and memory, so it gets real work done." It has inline brand chips. The sample uses the
  later "text a bot…" paragraph as the subline, which is wrong.
- **Buttons:** a black pill "download for free" with a split dropdown chevron, and a light grey pill "star on github".
  Under them: "free for personal use. add your own models."
- **Hero visual:** the app screenshot (chat UI) inside a **sky-blue rounded frame** with small bot sprites peeking
  over the top edge. The sample shows the pixel landscape here instead; the landscape bands belong further down.
- **"works with" row:** claude · chatgpt · gemini · grok · cursor · copilot · deepseek · "or your own api key", with
  logos.
- **Big statement:** "text a bot [icons] what you need. it does the work on its own computer [icon] and remembers how
  you like things done [icon]." Large, left-aligned, with inline pixel icons.
- **"give each bot a job."** A white card floating over the sailboat pixel scene. Inside it is a 2-column list of 6
  roles, each with a small pixel icon, a bold name and a one-line description (researcher, inbox helper, code
  reviewer, bookkeeper, travel planner, social media writer). The sample has a blue band with the title only.
- **"work with many bots at once."** A two-column heading block plus feature cards ("each bot gets its own
  computer", "ask once and it becomes a routine").
- The pricing section ("Free" in pixel type with tier cards) and the deep-blue "meet your first bot." footer CTA
  exist in the sample. Keep them, but check their copy and layout against the live page further down.

## omniroute.online: sample 2/10

Live hero (beige canvas, large decorative doodle-shape illustrations at the left and right edges, from the saved
images/SVG):
- **Nav:** the OmniRoute logo with a "by Cheaper Inference" subline. Then Providers, Features, More ▾, a
  "★ Star | 88.8k" pill, a theme toggle, "EN ▾", and an outlined pill "↗ OmniRoute Cloud".
- **Announcement pill:** "OmniRoute has joined Cheaper Inference" with a black "Explore ↗" chip inside.
- **H1:** "#1 Open Source AI Router". "#1" has an orange highlighter swipe behind it (that's the
  `highlighter-draw` animation).
- **Subline:** "Route across [icon] 352 providers through one endpoint, with automatic fallback."
- **Buttons:** an orange-tan filled pill "OmniRoute Cloud" and a white outlined pill "Self-host OmniRoute".
- **Three badges:** OpenAI-compatible · Free and open source · 88.8k stars, each with an icon.

Then:
- **QUICK START** (small orange caps label) with the H2 "Install, run, connect.". Under it, a stats strip in a bordered
  row: Provider catalog 352 | Routing strategies 19 | Local endpoint :20128/v1.
- **Three step cards** (01 Install, 02 Run, 03 Connect your tool), each holding a dark terminal block with traffic-light
  dots, a "Copy command" button, and coloured command lines.
- **DEPLOYMENT OPTIONS:** "Run it yourself." with a second line "Or leave the hosting to us." in italic. Two cards,
  SELF-HOSTED and HOSTED FOR YOU, with a dark visual, a 3-tick list, and a pill CTA each ("Self-host OmniRoute" /
  "Get OmniRoute Cloud" in orange).
- **THE CATALOG:** "All behind one endpoint.", with a right-aligned description, and a cloud of provider pills around
  a big "46+".

The sample doesn't have any of this. It invents a "352" hero, a "1.51B" number and a black "88,849" counter box.
Rebuild it from the live structure above. omniroute's fonts weren't saved, so the type is fallback; say so in the
caption and judge on layout and colour.
