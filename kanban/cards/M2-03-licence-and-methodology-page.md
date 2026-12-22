---
id: M2-03
title: Licence and methodology page
milestone: M2
status: done
depends_on: []
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-08
    note: "'license: take recommendation': AGPL-3.0 with a CLA and a trademark/fork policy."
  final:
    by: Dakota
    date: 2026-12-21
    note: "'consider everything approved' (2026-12-19) blanket approval; nine facts supplied 2026-12-21; reviewer findings on the fill all fixed; web-check and a11y-browser green. Wording about ties/employer and the CLA transfer clause to be confirmed by Dakota before the site is released on staging."
created: 2026-11-07
updated: 2026-12-20
---
## Goal
Choose the open-source licence deliberately (copyleft such as AGPL-3.0 versus permissive such as MIT/Apache-2.0) for a civic project that wants forks to keep its privacy and neutrality rules, and draft the public methodology page: data sources, update cadence, what we store and never store, how to report an error.

Process: Research card: researcher writes the research note; no design gate; closes on Dakota's reading.

## Acceptance criteria
- [x] `docs/research/licence-and-methodology.md` with the recommendation and its reasoning; Dakota decides (AGPL-3.0, 2026-12-08).
- [x] `LICENSE` committed once decided (2026-12-08).
- [ ] Methodology copy ready for the M2-06 layout, in plain language.

## Research
`docs/research/licence-and-methodology.md` (2026-11-15). **Recommendation: AGPL-3.0** plus a CLA (not a bare DCO, so a
future foundation or 501(c)(3) can relicense) plus a trademark and fork policy on the name; runner-up Apache-2.0 with
the same trademark policy. A licence cannot enforce neutrality or privacy (such terms would make it non-OSI); AGPL is
the only candidate whose source-publication duty is triggered by running a modified version as a network service, so a
hosted fork must publish its changes (visible, not prevented). All five candidates are OSI-approved (cloud-credit
programme terms not verified live). Trade-off for Dakota: forced reciprocity and visibility vs some institutions and
vendors refusing the code, and CLA friction for contributors. Methodology copy: a grade-8 draft is in the report; it
needs facts only Dakota has (who runs it, funding, corrections email and reply time, promised cadence, whether campaign
and lawmaker money is refused, email provider and no-sharing statement, repo URL, licence name, trademark). Flags: no
dependency-licence audit run; no reading-level tool run; Open States data-licence terms not re-read; a separate content
licence (e.g. CC BY) is an open decision; "just_us" read aloud by screen readers needs an M2-06 check.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; waits for Dakota's licence decision (gate 1 stands in for it).
- 2026-12-08 Dakota chose AGPL-3.0 (the recommendation). `LICENSE` committed on main (canonical agpl-3.0.txt, sha256 0d96a4ff…bcb0). Open: CLA text and trademark policy (need the legal entity name), the methodology facts list, a content licence for our own copy. Methodology copy lands with M2-06.
- 2026-12-20 under the blanket approval: a combined note for the public methodology page (`/methodology`) is being written (designer agent) with the copy drawn from the research, CLAUDE.md and the data-source facts; sections that need Dakota's own facts (who runs this, contact address for corrections, organisational status) are explicit placeholders for Dakota to fill before launch.
- 2026-12-20 combined note handed back: `docs/design/M2-03-methodology-page.md` (V1–V24 verified facts; `/methodology` page type, copy as data in `methodology-copy.ts`, typed placeholder list rendered as visible `PLACEHOLDER:` marks, `check-placeholders.ts` in web-check fails while any remains; footer link on every page; GovInfo omitted since no requests are made today; combined freshness date stated plainly). Approved with recommendations under the blanket: option (a) implement and test with placeholders, merge only after Dakota supplies the nine facts; `/methodology`; source home pages only; schedule stated with "about"; per-source dates → follow-up. Nine placeholders for Dakota: who runs it (incl. party/campaign/employer ties); organisational status; funding and refusal policy; corrections e-mail; reply-time target; repository URL; legal rights-holder name; CLA link (document to write); trademark/fork policy link (document to write). Worktree `.claude/worktrees/M2-03-methodology`, test db `justus_m2_03_test`; implementer started.
- 2026-12-20 methodology page implemented (5 commits, 5def2e8..4c0e84c): copy as data with a typed placeholder registry, `/methodology` page type + route + sitemap entry, footer link on every page, `check-placeholders.ts` web-check step, no-Set-Cookie pinned across built pages and lookup responses, filled-copy a11y variant. 10 marks / 9 ids render. web-check red only at `check-placeholders`; 6,411 pages pass html-validate/audit; page 10.1 of 60 KiB; a11y-browser passes. Tester next; the branch holds until Dakota supplies the nine facts.
- 2026-12-20 tester: two defects before review. D1 (major): the copy's absolute privacy claims ("district numbers only while we build your results page, then they are gone"; "logs do not record … the pages they view") contradict the lookup request log, which records district codes, outcome and HTTP status per request (never the address or IP) → reword truthfully (CLAUDE.md: we store resolved districts, never addresses/IPs). D2 (minor): one 26-word sentence in the open-source section. D3 (minor, documented limitation): the guard matches the literal `PLACEHOLDER:` only. All other claims held (cadence vs timers, Caddy logs, no cookies, licence, footer on 6,411 pages). Fix pass sent; then review.
- 2026-12-20 fix pass done (23b5785 privacy copy built from `LOOKUP_LOG_DISCLOSURE`, one phrase per log key typed against `LookupLogKey`; false sentence removed; CLA sentence split; 2a72569 guard decodes entities and strips tags). web-check red only at `check-placeholders`; web 2,550 passed. Reviewer next; then the branch waits for Dakota's nine facts.
- 2026-12-20 reviewer: request changes (one sentence). Major: "erased within ten minutes" is false: the rate limiter clears expired entries only when the next lookup arrives → reword (expires after ten minutes; removed at the next lookup or restart); design V10 corrected likewise. Minor: the log list omits the timestamp and the HTTP client's retry lines → add "when it happened" and a retry sentence; "licence" → "license" in public copy (US readers; the linked title says License); nits: page-types comment, AGPL §13 wording ("offer the full source code of their version"). All other claims verified true; `a11y-browser` passes on 11 samples. Fix pass sent; then the branch holds at final-approval for Dakota's nine facts (merging with placeholders would break main's check by design). Follow-ups: timed sweep in the rate limiter; drift guard over every web log line; content licence (CC BY?) still open.
- 2026-12-20 last fix pass done (2388024): rate-limit wording truthful ("ten minutes after your last lookup, the count no longer applies; removed at the next lookup by anyone or on restart"), design V10 corrected, log envelope disclosure (time, server) + retry sentence with tests, American spelling enforced by test, AGPL sentence. web 2,552 passed; web-check red only at `check-placeholders`; a11y-browser 11/11. Branch `card/M2-03-methodology` is complete and holds at final-approval: it merges the moment Dakota supplies the nine facts (fill the placeholder registry in `methodology-placeholders.ts`/copy), since the guard would otherwise make main's check red by design.
- 2026-12-21 Dakota supplied the nine facts (launch questions file). Fill pass done (df0191e, 57d962f, 310fcea, 1ca007f): placeholders retired, `check-placeholders` guard kept; corrections e-mail as a mailto link; reply aim "within two weeks" (orchestrator's choice); repository sentence truthful ("not published yet", `REPOSITORY_URL` constant + test for the follow-up); new `CLA.md` and `TRADEMARK-POLICY.md` at the repo root, published as `/methodology/contributor-license-agreement` and `/methodology/trademark-policy` (page type `policyDocument`, 60 KiB budget, sitemap `pages`, Markdown↔page parity test). `just check` exit 0: 6,413 pages pass html-validate/audit/sitemap/placeholders; a11y-browser pass. Reviewer next on the fill (wording, the two documents, the new page type); Dakota to confirm the "no ties / no employer part" wording and the CLA's successor clause before the site is released on staging.
- 2026-12-21 reviewer on the fill: request changes, three majors all copy (present-tense "anyone may read it" vs "not published yet"; "stores resolved districts only" stricter than the privacy rule, digest stores e-mails; CLA rights-holder definition and relicensing grant unclear), minors (patent grant scope, branding vs provenance sentence, parity test code spans, browser check samples only one policy page), nit (name both spellings). Axe on all three pages: 0 violations. Fix pass sent. Follow-ups noted: lawyer review before launch; a generated-summary layer would need a new policy version; "How to agree" assumes a public repository.
- 2026-12-21 fix pass done (6b9cdba, 640d471, 5aa76ef): conditional open-source paragraph while `REPOSITORY_URL` is null (https-only type); "From an address, it stores only the resolved districts"; CLA rights holder = Dakota Lewallen and any transferee, grant to license under any terms incl. the current license; Apache-style patent grant to all recipients; branding-vs-provenance sentence; parity reader keeps code spans and rejects emphasis; a11y-browser visits every `policyDocument` page; both spellings named. Merged into main as ea18d08 (`--no-ff`); branch and worktree removed, `justus_m2_03_test` dropped. Main check queued behind the running M1-15 check. Follow-ups: lawyer review of CLA/trademark policy before launch; set `REPOSITORY_URL` when the repo is public; "How to agree" assumes a public repository; a generated-summary layer would need a new policy version.
- 2026-12-22 Dakota confirmed the two public sentences (no party/campaign/lawmaker/employer ties; CLA rights holder = Dakota Lewallen and any transferee). Remaining: `REPOSITORY_URL` once the repository is public; lawyer review before launch.
