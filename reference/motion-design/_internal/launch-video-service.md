# Launch videos as a service

Sell finished launch films to SaaS and AI startups at a fixed price, made with this factory.
Not a tool, not a course: the client buys the video, we keep the engine.

Status: **scoped, not validated.** Nobody has paid yet. Prices below are starting guesses to test.

## Why this, why now

- Startups launch constantly (Product Hunt, X, YC batches) and every launch post wants a 20–45 s video.
- Brands already pay X creators per launch post (unfair.so, okara, goated…), so the budget line exists.
- The factory already does the hard part: brief → shotlist → checked render → music/SFX → −14 LUFS, in every aspect ratio.
- **Threat:** "Claude can make launch videos" tools (snapcn.dev, Claude Motion, HyperFrames skills) make the
  *average* AI launch video free. We only win on taste and finish. A video that looks like the genre
  (black bg + one accent + corner brackets + giant kinetic type, see `reports/Motion design with Claude.md`) is worth $0.

## Offer

| Tier | What they get | Price (test) |
|---|---|---|
| **Teaser** | 15–20 s, 1 format (16:9 or 9:16), music + SFX, 1 revision round | $249 |
| **Launch** *(the one to sell)* | 30–45 s, 3 formats (16:9, 9:16, 1:1), posting copies, 2 revision rounds | $599 |
| **Launch+** | Launch + image set from `pge/` (OG image, 3–5 slide carousel, poster) + 2 short cutdowns | $999 |

- Turnaround: **5 working days** from complete inputs. Rush (48 h) +50%, only when the queue is empty.
- Payment: **50% upfront, 50% before final files.** Watermarked preview until paid.
- Revisions: a round = one list of notes, sent at once. Extra rounds $75. Changing the script or concept after shotlist approval = new job.
- Retainer later (not at launch): 2 films/month for teams that ship often, ~$1,000/mo.

Market anchors (rough, not researched properly): Fiverr motion designers $100–500, small studios $2k–10k,
AI tools ~free. We sit between: studio finish at a freelancer price, because the factory does the labor.

## What the client must send (intake)

Use the studio brief form (`_raw/brief-template.md`) as the intake; send a trimmed version as a form.

- Product name, one-line pitch, launch date, where it'll be posted
- Logo (SVG), brand colors, font if they have one
- **Real** screenshots or a screen recording of the product. No real UI = no job (fake UI is a tell).
- 3–5 key points, real numbers only (no invented stats)
- 1–3 reference videos they like + what to take from each
- Music: let us pick, or they supply a licensed track (run `beats.py` on it)

## Delivery flow (maps to the studio)

1. Intake → `_raw/<brand>.md` → **Start film**
2. Agent drafts shotlist → **send the shotlist to the client for approval** (this is the cheapest place to catch "not what we wanted")
3. Animatic (`--animatic`) → optional client check on pacing for Launch+
4. Checks pass → primary format render → **internal approval** → client preview (watermarked)
5. Revisions via **Revision notes** / **Words, colours and timing** (no full restart)
6. Paid → other formats + `finalize.mjs` → deliver `<brand>-<format>-WxH.mp4` + `-posting.mp4` + image set
7. Back up `brands/<brand>/` (it's gitignored) and log the client's score in the film's `review_log.md`

## Quality bar before anything ships

- Ask: "would this look like every other Claude launch video?" If yes, redo the concept, not the effects.
- Use the client's real UI, real data, a chosen typeface, no default viewfinder layer unless it fits the brand.
- Watch the **final encode** in every format end-to-end (the gates run on the scan; escapes have happened in the encode and the square format).
- Get a 1–10 score from every client. That's the human signal the factory lacks (only one so far: 6.5).

## Unit economics (fill in from the first 3 jobs)

| Item | Note |
|---|---|
| Render time | Measured 29–65 s wall per film-second → a 40 s film ≈ 20–45 min per format |
| Your hands-on time | **Measure it.** Target ≤ 4 h for a Launch tier; above 8 h the price is wrong |
| Agent cost | Claude/OpenCode subscription, flat. Watch it if you go to API billing |
| Payment fees | ~3–5% + FX |

If Launch takes 4 h of your time, $599 is ~$150/h. If it takes 12 h, it's $50/h and you should raise prices or cut scope.

## Getting paid (from Nigeria)

- Invoice in USD. Options to check: **Dodo Payments** (merchant of record, works for non-US founders), Lemon Squeezy, or Payoneer/Wise invoices for direct clients.
- Stripe isn't directly available in Nigeria. Don't build a checkout flow until there are repeat clients; a payment link + invoice is enough.
- Keep a simple ledger from job 1 (client, amount, fees, date). Taxes are your call with an accountant.

## Getting clients

The engine is the product demo. Every lead sees a film first.

1. **Portfolio reel first (week 1).** 30 s reel from the best existing films (`brands/portfolio`, `quantoxt`, `unburn`, …) + one landing page with the three tiers and a "send your launch" form. Nuxt page, nothing fancy.
2. **Spec films (limit: 3).** Pick 3 real recent launches (Product Hunt top 5, X launches with weak videos), make a 15 s film from their public site, post it on X tagging them: "made you a launch video". Public proof + direct lead. Stop at 3; spec work doesn't scale.
3. **Daily outreach.** Product Hunt "coming soon" pages, YC batch launches, indie hackers posting "launching next week". Short DM + link to a sample. Target 10/day.
4. **Post every finished film** (with client OK) on X as "launch video for X, made in 5 days". That builds the audience that the paid-post platforms (unfair, okara) need too.
5. Add a "Made with ___" credit line in the client's post where they agree.

## 30-day test

| By | Goal |
|---|---|
| Day 7 | Reel + landing page live, 3 spec films posted |
| Day 14 | 100 DMs sent, ≥ 5 replies, ≥ 1 paid job |
| Day 30 | 3 paid jobs, hands-on time measured, client scores logged |

**Kill or change course if:** 0 paid jobs after 150 targeted DMs + 3 spec films (fix the offer or the reel, not the engine),
or hands-on time stays above 8 h/film after job 3 (the factory needs work before the business does).

## Side income from the same engine

- **Agensi.io** reached out about listing the engine. Non-exclusive, 70% on paid sales, 90% via own affiliate link.
  Keep GitHub free; sell a premium pack (brand presets, recipe sheets, the `motion-reel` skill + brief templates).
  Before uploading: check their marketplace actually has motion buyers ("150k visitors" is their claim).
  Don't list anything that holds client material.
- Later, only if the service works: a productized "launch kit" (video + OG images + carousel) as one SKU.

## Portable skill: thin installer plan

Today `.agents/skills/motion-reel/SKILL.md` only works inside this repo: it points at `lib/`, `render*.mjs`,
`brands/_template/`. Goal: a skill anyone can drop into Claude Code / OpenCode in **any** project, which fetches
the engine on first use. The engine stays in one place (this repo); the skill stays tiny, so updating one never means re-shipping the other.

### Shape

```
skill/motion-reel/            # in this repo: source of truth, zipped for Agensi / releases
  SKILL.md                    # the pipeline (today's motion-reel), with paths rewritten to $MOTION_ENGINE
  engine.lock                 # one line: the engine tag the skill was tested with, e.g. v1.4.0
  scripts/ensure-engine.sh    # install / update / doctor (bash; a .ps1 later if Windows buyers show up)
  premium/                    # paid pack only: brand presets, recipe sheets, brief templates
```

### What `ensure-engine.sh` does

1. **Where:** engine lives at `~/.motion-engine/<tag>/` (override with `MOTION_ENGINE_HOME`). One copy per machine, shared by every project.
2. **Install if missing:** `git clone --depth 1 --branch <tag>` from GitHub (or download the release tarball if git is missing),
   then `npm ci --omit=optional` and `npx playwright install chromium`.
3. **Doctor:** check Node ≥ 20, `ffmpeg`/`ffprobe`, Chromium; print exactly what to install and stop. Never `sudo` anything itself.
4. **Print** `MOTION_ENGINE=<path>`, which the skill uses for every command.
5. Idempotent and fast on the second run (a `.ready` stamp per tag), so the skill can call it at the start of every film.

### Where films live

Films go in the **user's project** (`./motion/<brand>/`), not inside the engine folder, so the engine can be
deleted or upgraded without losing work. Every engine script already takes `--dir`; **verify** none of them
assume `brands/` under the engine root (template copy, `finalize.mjs`, `revise.mjs`), and fix any that do.

### Updating

- **Engine change:** commit, tag (`v1.4.0`), push. Old skills keep working on their pinned tag.
- **Skill change:** edit `skill/motion-reel/`, bump `engine.lock` if it needs the new engine, re-zip.
  The next run sees a tag it doesn't have and installs it next to the old one.
- `ensure-engine.sh --update` = install the newest tag and rewrite `engine.lock` (for you and power users).
- `ensure-engine.sh --prune` = delete engine tags older than the current one.
- Pinned tags (not "latest main") because a paid buyer's skill must not break when you push a half-done change.

### Engine changes this needs

- Start tagging releases (no tags today) and keep a short `docs/changelog.md` entry per tag.
- Move studio-only deps (`node-pty`, `@xterm/*`, `ws`) to `optionalDependencies` so skill installs skip the native build.
  The studio stays a "clone the repo" feature, not part of the skill.
- Split `SKILL.md` text: repo-only rules (never edit the engine, log bugs in `docs/bug-docs.md`) stay in `AGENTS.md`;
  the portable skill keeps only the pipeline and the gates.
- A `make-skill-zip` script that builds `motion-reel.zip` (free) and `motion-reel-pro.zip` (with `premium/`) from `skill/`.

### Free vs paid

- **Free:** skill + engine (GitHub). Good for stars and Agensi discovery.
- **Paid:** the same skill plus `premium/` (presets, recipe sheets, brief templates). No licence server; it isn't worth building at this size.
  Accept that the premium files can be shared.

### Done when

- A fresh machine with only Node + ffmpeg: drop the zip into a new project, ask "make a launch video for X",
  and the agent installs the engine and renders a film into `./motion/x/` without touching anything else.
- Bumping the tag in `engine.lock` upgrades cleanly; the old tag still renders.

## Open questions

- [ ] Real hands-on hours per film today? (Decides whether $599 works.)
- [ ] Which existing films can go in a public reel (client permission)?
- [ ] Brand name for the service: Quantoxt, or separate?
- [ ] Licensing: synthesized music is ours. Confirm any client-supplied track is licensed for ads.
