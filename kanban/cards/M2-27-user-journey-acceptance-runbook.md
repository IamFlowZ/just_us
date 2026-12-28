---
id: M2-27
title: "User-journey acceptance runbook: everything a resident can do, checked end to end by hand"
milestone: M2
status: design
depends_on: [M2-10]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28): "a run-book to perform a full e2e analysis of the system from a user's perspective of everything
they can do". A document in `docs/runbooks/` that a person (Dakota, a friend, a future reviewer) follows against the
live site with a browser, a phone and a screen reader, covering every reachable journey: arriving (home, search result,
direct link, www, http, trailing slash), the address lookup in every outcome (match, no match, corrected ZIP, Census 2020
fallback with the matching-address list, invalid input, rate limit, no JavaScript), the five legislator pages and their
sections, bill pages (federal and Indiana, with and without official summary), vote pages (House, Senate, Indiana, en
bloc, no-bill votes), the methodology, CLA, trademark and 404 pages, the sitemap and robots, accessibility passes
(keyboard only, VoiceOver, 400% zoom, reduced motion, contrast), privacy checks a user can see (no cookies, no outside
requests in devtools), and what the user should never be able to do (TRACE, query carried in a redirect, indexing on
staging). Each step: what to do, what must be seen, what to record, which card owns a failure. Written from the code and
design docs, not from memory; every expected text quoted from the source constants.

## Acceptance criteria
- [ ] Every route in `packages/web/src/pages` and every lookup outcome in the geo resolver has at least one step.
- [ ] Expected copy is quoted from the constants (`legislator-copy.ts`, `methodology-copy.ts`, lookup copy) and a test
      pins that the runbook's quotes still match the constants (so the document cannot drift silently).
- [ ] An accessibility section per page type with the WCAG 2.2 AA checks reviewers already record.
- [ ] A one-page checklist at the end that fits on a phone, and a results template.

## Log
- 2026-12-28 filed from Dakota's request. Research (route and outcome inventory) started.
- 2026-12-28 research done (`docs/research/M2-27-user-journey-inventory.md`): Caddy answers 404/308/303/405/503 itself; 429 copy fixed at "about a minute"; public inputs: Statehouse (match), wrong ZIP 46201, "200 W Washington St, IN" (ambiguous), "1 Nonexistent Fixture Way" (no match); much copy is literal markup, not constants (AC2 to be relaxed to "quoted from source files, pinned by test"); several outcomes cannot be produced by hand (list them as "observed in tests only"); defect found: Origin null → 403 (M2-30). Moved to design.
