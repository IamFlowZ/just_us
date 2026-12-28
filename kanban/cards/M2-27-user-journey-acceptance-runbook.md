---
id: M2-27
title: "User-journey acceptance runbook: everything a resident can do, checked end to end by hand"
milestone: M2
status: done
depends_on: [M2-10]
branch: card/M2-27-user-journey-runbook
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; AC1/AC2 relaxed per research (see log)."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; tester PASS (walk of sections 1, 2, 8 matched; 13 acceptance tests), reviewer APPROVE, minors fixed 4dbe952/83ba285/6ed015e."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28): "a run-book to perform a full e2e analysis of the system from a user's perspective of everything
they can do". A document in `docs/runbooks/` that a person (Dakota, a friend, a future reviewer) follows against the
live site with a browser, a phone and a screen reader, covering every reachable journey: arriving (home, search result,
direct link, www, http, trailing slash), the address lookup in every outcome (match, no match, corrected ZIP, Census 2020
fallback, where the page names which Census address list matched, invalid input, rate limit, no JavaScript), the five legislator pages and their
sections, bill pages (federal and Indiana, with and without official summary), vote pages (House, Senate, Indiana, en
bloc, no-bill votes), the methodology, CLA, trademark and 404 pages, the sitemap and robots, accessibility passes
(keyboard only, VoiceOver, 400% zoom, reduced motion, contrast), privacy checks a user can see (no cookies, no outside
requests in devtools), and what the user should never be able to do (TRACE, query carried in a redirect, indexing on
staging). Each step: what to do, what must be seen, what to record, which card owns a failure. Written from the code and
design docs, not from memory; every expected text quoted from the source constants.

## Acceptance criteria
- [x] Every route in `packages/web/src/pages` and every lookup outcome has at least one step, or a "verified by test only" entry naming the test (outcomes that cannot be produced by hand); 405/413/415 via curl recipes in an appendix.
- [x] Every expected text is quoted from its source file (constant or literal markup) in a fenced `expect` block and a
      drift test pins each quote to that file (whole text run, source comments ignored).
- [x] An accessibility section per page type with the WCAG 2.2 AA checks reviewers already record.
- [x] A one-page checklist at the end that fits on a phone, and a results template.

## Log
- 2026-12-28 filed from Dakota's request. Research (route and outcome inventory) started.
- 2026-12-28 research done (`docs/research/M2-27-user-journey-inventory.md`): Caddy answers 404/308/303/405/503 itself; 429 copy fixed at "about a minute"; public inputs: Statehouse (match), wrong ZIP 46201, "200 W Washington St, IN" (ambiguous), "1 Nonexistent Fixture Way" (no match); much copy is literal markup, not constants (AC2 to be relaxed to "quoted from source files, pinned by test"); several outcomes cannot be produced by hand (list them as "observed in tests only"); defect found: Origin null → 403 (M2-30). Moved to design.
- 2026-12-28 design done (`docs/design/M2-27-user-journey-acceptance-runbook.md`): 66 steps, expect-block syntax, drift test in packages/web (prototype matched all 119 quotes in 20 files). Gate 1 recorded; ACs amended. Follow-up to file: browser check of lookup results in `just check`. Open for Dakota: an iOS 15 device for step 0.2. Implementation started.
- 2026-12-28 implemented (d941355, f71330d; main merged twice: 6272641 runbook for M2-25/M2-30, 1a37266 for M2-29): `docs/runbooks/user-journey-acceptance.md` 68 steps, 168 quotes from 25 sources, drift test + parser/matcher (56 unit tests). To testing + review.
- 2026-12-28 testing PASS + review APPROVE; nine review minors and five matcher minors fixed. Design amended (68 steps, matcher semantics, known limits). First real run owed: VoiceOver per page type (M2-06..M2-09, M2-15), iOS 15 device for 0.2. Merged.
