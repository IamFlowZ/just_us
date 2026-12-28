---
id: M2-28
title: "Marketing copy kit in project voice: launch announcement, one-pager, social posts, press and civic outreach kit, FAQ"
milestone: M2
status: design
depends_on: []
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28) asked for marketing materials; chosen: launch announcement + one-pager, social posts, press/civic
outreach kit, in **project voice** (neutral third person: "just us is a civic tool that…"; no personal story). Every
claim must be true of the shipped site and sourced to code, design docs or the methodology page; **neutrality is a hard
requirement**: the copy describes what the site does and never characterises legislators, bills, parties or outcomes.
Plain language (same limits as the site: sentences ≤ 25 words, mean ≤ 16). Deliverables under `docs/marketing/`:
`launch-announcement.md`, `one-pager.md` (print-ready structure), `social-posts.md` (launch week and session start;
variants for X/Bluesky/Mastodon, LinkedIn, Facebook, r/Indiana; alt text for any image), `press-release.md`,
`outreach-email.md` (libraries, League of Women Voters chapters, civics teachers), `faq.md` (funding, neutrality, data
sources, privacy, accessibility, corrections, what the site does not do). A test pins every quoted site string and the
dates/figures table against the source constants so the kit cannot drift from the product.

## Acceptance criteria
- [ ] Every factual claim has a source footnote (file, design doc, or methodology section); no claim about legislators.
- [ ] Neutrality and plain-language tests (reuse `packages/web`'s checkers over `docs/marketing/*.md`) pass.
- [ ] Contact and correction details match the methodology page; the domain is just-us.fyi; no private e-mail appears.
- [ ] Dakota approves the final wording at gate 2 (public-facing).

## Log
- 2026-12-28 filed from Dakota's request (materials + project voice). Research started.
- 2026-12-28 research done (`docs/research/M2-28-marketing-fact-base.md`, 18 claims not to make): home meta says "Plain-English summaries" though summaries are official text (fix owned by M2-29); staging is noindex until M5; code AGPL-3.0, unpublished; counts from the laptop db 12-21 (198 legislators, 3,928 bills, 2,280 votes); summaries cover 1,304/2,993 federal and 871/935 Indiana bills. Decisions: publish after M5 with "January 2027" dates; write "just us"; one term for lawmakers chosen by the designer from the home page; press contact = the published corrections mailbox; digest mentioned only as "later in 2027", no sign-up; privacy copy written to be true after M2-25; figures dated, from a `figures.json` the implementer refreshes from staging; Markdown-to-sentences adapter for the checkers. Moved to design.
