# Milestone 2 plan — the public product, as a slice first (v0.1 draft — 2026-11-07)

Status: **started 2026-11-15** (Dakota: "start working on milestone 2"). CLAUDE.md edits from §"To apply on approval" applied the same day. Written while M1-09 and M1-12 wait at final approval. Supersedes the
"Later milestones" sketch at the end of `docs/plan/milestone-1.md`.

## What changed since the Milestone 1 sketch

Decisions taken in conversation on 2026-11-07 (recorded here so they stop being conversation):

| Topic | Decision | Consequence |
|---|---|---|
| Summaries | **Pure fact for launch.** No generated summaries. Pages and digests show official text only: Congressional Research Service summaries for federal bills (1,386 on record, about half the tracked federal bills) and Indiana's Legislative Services Agency digests, which we do not have yet. The Claude path stays possible later: the `summaries` table and its `generator` column already anticipate it. | The old "M3 summarize" collapses into one ingestion card (Indiana digests) and one display rule. No review queue, no neutrality evaluation, no model cost. *Still to confirm explicitly by Dakota.* |
| Indiana bill text | Confirmed: no bill text is stored at either level (every version has a URL, no `text_content`). | Not needed for pure fact. Pages link to the official PDF or GovInfo page. |
| Hosting | **One small EC2 instance** for now: Postgres in Docker as locally, the Astro server, a reverse proxy for TLS, systemd timers for ingests and dumps to S3. | Single point of failure accepted for the MVP. Backups become the dump routine on a timer. |
| Web stack | **Astro building static pages; Vue islands only where a page needs interaction; shadcn-vue on Reka UI primitives; Tailwind.** Two server routes (address lookup, subscribe) on the Node adapter. | Zero JavaScript by default on legislator, bill and vote pages. |
| Accessibility | **A pillar, with teeth.** WCAG 2.2 AA target; a no-JavaScript reading path for every page and a working no-script form path; automated checks in `just check`; manual screen-reader passes at review; plain-language copy; self-hosted fonts, no third-party scripts; a weight budget per page type. | Written into acceptance criteria of every page card and proposed for CLAUDE.md (§"To apply on approval"). |
| Email provider | Tradeoffs presented (Postmark vs Resend, prices fetched 2026-11-07). **Not decided.** | The digest card designs behind a provider interface; the choice is a gate-1 question on that card. |
| Process for page cards | **Agreed:** one combined research-and-design note per card, Dakota approves, then implementation → testing → review → approval as now. | `docs/working-methods.md` §1 gains the "page card" variant. |
| Long term | Open-source the code before launch with a deliberately chosen licence; publish methodology and data sources; keep per-reader cost near zero (static pages, no generated text, SES-class email pricing at scale); fiscal sponsorship then a 501(c)(3) when traction warrants. | One small card now (licence + methodology page); the rest is not engineering. |

## Goal

By the end of Milestone 2 an Indiana resident can open a public page for any of their legislators, any tracked
bill, or any roll call, read what happened in official plain-English text where it exists, enter their address
on a form that works without JavaScript, and see their five legislators, all served from one EC2 instance that
ingests on a schedule and backs itself up. No email yet (Milestone 4). Launch-critical calendar items (the 2027
session seed, the 120th Congress cutover) ride along because their dates fall inside this milestone.

## Why a slice first

The remaining product is three layers (pages, official summaries, hosting) and the January session is about
eight weeks away. Building them in sequence discovers deployment problems last. The slice builds one legislator
page and one bill page from the real database, deployed to the instance with a scheduled ingest behind it, before
widening to every page type. Each layer is touched only as deep as one page needs; the two research cards that
gate the slice (Indiana digests, deployment shape) start immediately.

## Cards

Dependencies flow downward. Cards on the same row run in parallel worktrees. `R` = research card, `P` = page card
(lighter process), otherwise the full pipeline.

```
M2-01 R  Indiana LSA digests: source and extraction       M2-02 R  EC2 deployment shape and cost      M2-03  Licence + methodology page
   │                                                          │
   │   M2-04 web scaffold: Astro + Vue islands + shadcn-vue + Tailwind + a11y toolchain
   │      └─ M2-05 read models for pages (db queries)
   │            ├─ M2-06 P legislator page ──┐
   │            ├─ M2-07 P bill page ────────┼─ M2-10 deploy the slice to EC2 staging (needs M2-02)
   │            ├─ M2-08 P vote page ────────┤
   │            └─ M2-09 P address lookup ───┘
   └─ M2-11 Indiana digests ingestion (into summaries; display on M2-07)
M2-12 session and Congress cutover (dated: 2026-11-17, 2027-01-03) — independent, starts now
```

### M2-01 Research: Indiana LSA bill digests (R)
Open States returns no abstracts for Indiana (0 of 935 bills). Find where the Legislative Services Agency digest
lives and how to get it reliably: the IGA bill page, an IGA API if one exists for the public, or the "Digest of
Introduced Bill" block on the first page of each version PDF. Record live responses, rate limits, terms of use, the
digest's structure per version (introduced, engrossed, enrolled), and whether digests change per version. **AC:**
`docs/research/indiana-lsa-digests.md` with a verified extraction path, sample fixtures for three bills, and the
cost in requests per session.

### M2-02 Research: EC2 deployment shape and cost (R)
Instance family and size for Node + Postgres in Docker at MVP load; disk and backup to S3 (the dump routine on a
timer, retention); TLS and reverse proxy (Caddy vs nginx); systemd timers for `ingest`, `qa`, dumps and the static
rebuild; secrets handling; deploy flow from a tagged `main`; monthly cost; what breaks first if traffic spikes;
the SES path for later. **AC:** `docs/research/deployment-ec2.md` with a priced recommendation and a runbook
outline. No infrastructure is created.

### M2-03 Licence and methodology page
Research the implications of a copyleft licence (AGPL-3.0) versus a permissive one (MIT/Apache-2.0) for a civic
project that wants forks to keep the privacy and neutrality rules; recommend; Dakota decides. Draft the public
methodology page copy: data sources, update cadence, what we store and never store, how to report an error.
**AC:** `LICENSE` committed; `docs/research/licence-and-methodology.md`; methodology copy ready for M2-06's layout.

### M2-04 Web scaffold (`packages/web`)
Astro with static output, the Node adapter for two on-demand routes, `@astrojs/vue`, Tailwind, shadcn-vue
initialised with a token set that meets AA contrast in light and dark, a base layout (landmarks, skip link,
heading order, `lang`, self-hosted fonts, print styles, reduced motion), and the accessibility toolchain: axe
against every template with representative data, a crawl of the built site with an accessibility linter, and a
weight budget per page type, all wired into `just check`. Reads from `@just-us/db` through a read-only role.
**AC:** `just check` runs the new checks; an empty page passes them; dependencies listed with reasons.

### M2-05 Read models for pages
Pure query functions in `packages/web` (or a `packages/read` if cleaner) for: legislator page (identity, current
term and district, sponsorships by role, recent votes), bill page (identity, sponsors, actions, versions with
official links, roll calls, the current official summary when one exists), vote page (question, result, positions
by legislator with party and district), and the lists that the static build enumerates. All filter with
`notRemoved`. **AC:** integration tests against the seeded test database; every query has an index to use;
the static build enumerates all 162 legislators, every tracked bill and every roll call from the production
stand-in in under five minutes.

### M2-06 Legislator page (P)
The first slice page. Identity, chamber, district, party, term dates, how to reach their official page,
sponsorships grouped by role, recent roll calls with their position, links to bills and votes. **AC:** complete
HTML with no JavaScript; passes the toolchain; manual VoiceOver pass recorded on the card; readable at 400 percent
zoom; weight under budget; every one of the 162 pages builds.

### M2-07 Bill page (P)
Identifier, titles, status and latest action, sponsors, action history, versions with links to the official text,
roll calls, and the official summary block: CRS summary for federal bills, LSA digest for Indiana once M2-11 lands,
otherwise an honest "no official summary yet". **AC:** as M2-06, plus the summary block's three states.

### M2-08 Vote page (P)
Question, date, result, totals, and the positions table: one row per legislator with party and district, proper
header scope, sortable only by the server (static), screen-reader tested. **AC:** as M2-06, plus the table audit.

### M2-09 Address lookup (P)
A form that POSTs to an on-demand route; the server calls the Census (and the 2020 fallback from M1-14) and renders
a full HTML result page naming the matched address list and the five legislators; a Vue island improves the form
when scripts run. The address is never in a URL, a log, or a cache key; the privacy tests from `packages/geo`
apply at the HTTP layer too. Subscription is not on this card. **AC:** works with JavaScript disabled; the geo
privacy scans pass on the server's logs; rate limited per client to protect the Census.

### M2-10 Deploy the slice to EC2 staging
From M2-02's runbook: provision the instance, Postgres in Docker restored from the latest production dump, the
site built and served, the two routes behind the proxy with TLS, systemd timers for incremental ingests, `qa`,
the dump to S3 and the static rebuild, and the operational-event log lines from M1-12 going somewhere a human
reads. **AC:** a staging URL serves M2-06..09 from live data; a timer-driven ingest runs and rebuilds; a dump lands
in S3; a runbook in `docs/research/` says how to redo it.

### M2-11 Indiana digests ingestion
From M2-01: fetch the LSA digest per bill version and store it in `summaries` with an appropriate generator
(decision at design: extend `summary_generator` with `lsa`, a migration, or reuse `human`), `input_sha256` as the
dedupe key, `review_status` auto-approved as official text. Idempotent and set-replaced like every other child.
**AC:** every 2026 Indiana bill with a published digest has a current summary row; QA gains a coverage check.

### M2-12 Session and Congress cutover (dated)
Seed the 2027 Indiana session before Organization Day (2026-11-17) with `end_on` at the constitutional deadline
until sine die is known (M1-09 Q2 follow-up); re-run the Indiana roster after the 17th and verify departures and
arrivals; before 2027-01-03 run the final 119th pass and prepare `--congress 120` (members, new delegation seats,
geocoder layer names already read by pattern); verify the Census layer names after the new year. **AC:** dated
checklist on the card with results recorded as each date passes.

## Accessibility, operationalised

Every page card carries these acceptance criteria verbatim: complete HTML with no JavaScript; a working form path
without scripts where a form exists; WCAG 2.2 AA with contrast, focus visibility, target size, reflow at 400
percent and reduced motion checked by the toolchain; data tables with header scope and a screen-reader pass; plain
language in copy we write; self-hosted fonts and no third-party scripts; a weight budget per page type measured
on the built output. The reviewer records the manual pass on the card.

## Milestones after this one (sketch)

- **M3 is gone** as a milestone. Official summaries live in M2-11; a generated-summary layer can return as its
  own card later, behind the existing table design, if pure fact proves insufficient.
- **M4 digest** — subscribe with a magic link (schema exists: `subscribers`, `subscriber_districts`,
  `magic_link_tokens`), cadence rules (weekly in session, monthly otherwise), skipped only when nothing happened in the
  period (no significance score: Dakota decided 2026-12-28 that ranking is subjective and the launch reports purely
  objective observations, every action and vote in date order), Postmark as the provider (decided 2026-12-28; tracking
  off), one-click unsubscribe, `sends` idempotency, bounce and complaint handling. Event alerts and calendar notices
  were considered and deferred.
- **M5 launch hardening** — production instance from the M2-10 runbook, monitoring and alert delivery, privacy
  policy, load test of the lookup route, the first public announcement.

## Dependencies this milestone adds (each a decision, named here)

Astro, `@astrojs/vue`, `@astrojs/node`, Vue, Tailwind, the shadcn-vue CLI output and its runtime (Reka UI,
class-variance-authority, clsx, tailwind-merge, lucide-vue-next), axe-core with a runner, an accessibility crawler
(pa11y-ci or equivalent), and whatever M2-01 needs for digest extraction (a PDF text library only if the IGA site
offers nothing better). Nothing for email yet.

## Risks

- **Indiana digests** may need PDF extraction; that is the one unknown that could make Indiana bill pages thin at
  launch. M2-01 resolves it first.
- **Calendar**: eight weeks. The slice protects against discovering hosting late; the page cards are the schedule.
- **Machine load**: wall-clock test budgets flake under macOS indexing (filed on M1-11); the one-suite-at-a-time
  rule stands until per-file test databases exist.
- **Open States roster lag** after Organization Day; M2-12 verifies rather than assumes.

## To apply on approval (orchestrator edits)

- `CLAUDE.md`: Stack line → "Astro static + Vue islands + shadcn-vue + Tailwind (web, M2); official summaries only
  (no generated text at launch); email provider TBD (M4); one EC2 instance (M5)". New **Accessibility** convention
  paragraph (the list above). Repo map gains `packages/web`. Product context: "Summaries" bullet rewritten to pure
  fact.
- `docs/working-methods.md`: the page-card variant (applied with this draft, see §1).
- `kanban/`: cards M2-01..M2-12 created in backlog with this draft.
