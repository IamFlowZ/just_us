---
id: M1-05
title: senate.gov roll calls and identifier crosswalk
milestone: M1
status: done
depends_on: [M1-02, M1-03]
branch: card/M1-05-senate-votes
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: tie-breaker columns later; positions Indiana-only per recommendation."
  final:
    by: Dakota
    date: 2026-09-30
    note: "'ive reviewed the open branches. all look good. merge them and proceed' Squash-merged to main by the orchestrator."
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Senate roll-call ingestion from senate.gov LIS XML (menu + detail) for a congress/session, the
LIS↔bioguide crosswalk (`cvc_member_data.xml` primary, `congress-legislators` secondary for extra
identifiers), and vote positions resolved to legislators. Runs under `ingest federal --only votes`.

## Acceptance criteria
- [ ] Crosswalk loads `lis`, `bioguide`, `govtrack`, `opensecrets`, `fec`, `wikidata` identifiers into `legislator_identifiers` for current senators; Young = S391 and Banks = S429 resolve.
- [ ] Menu parsing handles the missing year (derive from congress/session), padded vs unpadded vote numbers, and mixed-content `<question>`.
- [ ] Detail parsing handles `vote_date` like `September 24, 2026,  01:45 PM` (Eastern), nominations (`PN`), amendments (bill in `amendment_to_document_number`), en bloc votes (all documents kept in `documents`), and `tie_breaker`.
- [ ] Every bill-type document links to a `bills` row (a partial row is created if absent, `detail_fetched_at` null, hydrated later by M1-04); nominations and motions leave `bill_id` null; nothing is dropped.
- [ ] Incremental: menu fetched with `If-Modified-Since`; new vote numbers fetched; periodic full re-fetch compares `content_sha256`.
- [ ] Redirect-to-HTML responses are treated as not-found, never parsed.
- [ ] `just check` green; parsers unit-tested on recorded XML fixtures.

## Research
`docs/research/senate-gov-votes-and-crosswalk.md`.

## Design
`docs/design/M1-05-senate-votes.md` (designer hand-back, 2026-09-27):
- Client `SenateGovClient` on M1-03 `getXml` (menu with If-Modified-Since, detail, cvc crosswalk); zod output kept as `raw`; `content_sha256` over canonical JSON; 30x typed not-found.
- Pure mappers: Eastern time via Intl with a DST rule verified live; menu year from `sessionYear` with January rollover; mixed-content `<question>`; bill from document or amendment target; `passed` from `vote_result`; tally invariant; all 100 positions keyed by LIS.
- Loader: one transaction per vote; partial bill insert-if-absent; relink keeps `legislator_id` equal to the current `lis` mapping.
- Incremental: watermark = menu Last-Modified; rolling since-window; weekly automatic full pass comparing hashes; failed votes hold the watermark; no new flag.
- Crosswalk: cvc plus `legislators-current.json`, existing legislators only. Entry point `runSenateVotesStep`, called from M1-04's votes step.
- Schema deltas / dependencies: none. Requests: M1-03 register host `unitedstates.github.io`; M1-04 six small additions (DST rule for the 02:30 re-check, Guilty/Not Guilty vote options, `lastSuccessfulFullPass`, a `'not-published'` skip reason, senate.gov `SourceDataError` values, extract `ensurePartialBill`) — carried onto the M1-04 card.

**Open questions for Dakota** (orchestrator's position in brackets):
1. Partial bills for every bill the Senate votes on (~54/session, ~270 hydration requests). [Confirmed per the product rule; AC reworded above.]
2. Add `tie_breaker_by` / `tie_breaker_option` columns now or later? [Later; kept in `raw`, `passed` is already correct.]
a. yes
3. Positions rule for both chambers: all members (this design) vs Indiana-only (M1-04's recommendation). [Indiana-only for MVP in both chambers; it is a one-line filter either way. Dakota decides.]
a. follow recommendation 

## Implementation log
Implementer (opus, 2026-09-27), 10 commits on `card/M1-05-senate-votes`, no new deps. Client
(`federal/senate/{senate-gov-urls,roll-call-vote-schema,vote-menu-schema,cvc-member-data-schema,senate-gov-client}`,
`crosswalk/congress-legislators-{schema,client}`, dev recorder); pure modules (timestamps with the DST rule, menu
dates, question, bill reference, vote classification, XML invariants, menu/vote mappers, fetch planner, identifier
mapping/planning); loader/command (`senate-votes-{reader,writer,session,step,dependencies}`, `load-senate-vote`,
`relink-senate-positions`, `step-report`, `crosswalk/legislator-crosswalk`). Entry point
`runSenateVotesStep(deps: { db; http; logger; clock }, options: { congress; session: 1|2; since?; refresh?;
dryRun? }) → { crosswalk, votes }` (caller holds the ingest lock, runs after members). Every file in
`federal/senate/support/` carries TODO(M1-08) for consolidation with M1-04's `common/`. Fixtures: menus 119-2,
119-1, 116-2 (incl. a secret-session entry), 120-1/120-2 as recorded 302s; details 119-2 00009/00050/00073/00225
(en bloc)/00228/00241 (nomination)/00242 (amendment)/00244 (both Indiana senators), 119-1-00015, 116-2-00033/
00292, 00999 (301); cvc; legislators-current trimmed. Tests 273 unit + 45 integration green; a live check of all
244 votes of 119-2 and 66 of 119-1 found no invariant failures. Full suite 2,193 green with
`--hookTimeout=300000`. Deviations: per-session entry point (weekly full pass applies to the latest session;
`refresh` covers older); Indiana-only positions with the tally checked over all 100; concurrence rule
`/\bConcur(?:ring|rence)?\b/` (the design's `/\bConcur/` misclassified vote 244 "On the Concurrent Resolution");
secret-session entries never fetched, counted skipped; partial bill for every bill-type document; crosswalk
failures return a failed report.

## Test report
Tester (sonnet, 2026-09-27): 15 new files / 203 tests (201 pass, 2 left red as repros); all seven acceptance areas
PASS independently (crosswalk incl. S391/S429; menu parsing incl. secret-session entries; detail parsing incl. DST
vectors and host-TZ independence; partial bills never overwrite hydrated ones; 304-then-200 watermark; redirect-to-
HTML never reaches zod; attack list incl. Jan-3 rollover). Suite 520/522. **Defects:** (1) **major** — a vote
missing from the menu on a full pass is only warned about, never marked `removed_at` (`plan-vote-fetches.ts`
misreads the M1-10 addendum; the implementer's own test asserts the opposite); restore and `notRemoved` paths work
once a row is marked. Repro: `senate-votes-step.soft-delete.acceptance.integration.test.ts › "DEFECT: a vote
missing from the menu…"`. (2) **minor** — `VoteFetchPlan.fetches` documented ascending but the menu-driven branch
does not sort (`plan-vote-fetches.acceptance.test.ts`). No live network used.

Fix pass (2026-09-28, opus; commits fc47055, 58fe07f): on a FULL pass only, after per-vote loads and before relink,
`markRowsRemoved(votes)` scoped to `senate_gov` + session row + `congress_session`, keep-keys = every menu entry
(secret-session entries included); marked votes count as `removed`; positions untouched (hidden via parent).
Incremental runs never mark; a redirecting menu marks nothing; dry run only reports. Planner now sorts fetches
ascending in both branches. Suite 520/522 → 530/530. Reviewer note from the implementer: an empty-but-valid menu
would mark every vote until the next good menu restores them. Design conflict resolved by the orchestrator: M1-10
§4.9 told M1-05 to keep `knownMissingFromMenu` unmarked; that bullet contradicted the convention and is superseded
(addendum on the M1-05 design).

## Review
Reviewer round 1 (opus, 2026-09-28): **REQUEST CHANGES.** 530/530, tsc/Biome clean, no new deps, real fixtures.
1. **major** `senate-votes-session.ts:371-385`, `plan-vote-fetches.ts:127-146`: nothing guards the full-pass
   removal; the schema accepts `votes: ''`, so an empty, truncated or stale (CDN) menu marks every live vote in the
   session, and since they are no longer "known", 304 incremental runs never re-fetch them. Fix: before fetching
   details throw `SourceDataError` (`menu-lost-votes`) when the menu is empty, its Last-Modified precedes the
   previous one, or more than ~5 votes would be marked; nothing marked, watermark held, next run retries.
2. **minor** `senate-votes-session.ts:287-296`: a redirecting menu for a scope with stored votes succeeds at info
   level with `since` null and counts as the week's full pass.
3. **minor** `support/partial-bill.ts:41-54`: M1-05 leaves `source_url` null where M1-04 sets `billWebUrl(key)`;
   everything else (source id, slug, identifier, chamber, type, number, session row) is identical.
4. minor (accepted): a reassigned LIS id keeps the old mapping and counts the new claim `failed` each run —
   acceptable since LIS ids are never reused.
5. minor → follow-up: a permanently failing vote pins the watermark at its date forever.
Verified: removal scope cannot reach House votes or other sessions/congresses; keep keys come from this run's
menu; only a succeeded run advances the watermark; one transaction per vote; hash compared before writes; DST,
`voted_on`, January rollover, `modify_date` correct; 30x never parsed; both hosts at 2 req/s.
Follow-ups (M1-08): run the crosswalk once then sessions newest-first; map counts to `FederalRunCounts`; QA lists
identifier conflicts; consolidation deltas (`abandonStaleRuns` scope, null watermark, `SourceDataError` fields,
canonical-JSON vs byte hashes).

Fix pass 2 (2026-09-28, opus; be3e690, d8eb1f5, 5e093f1): `menu-loss-guard.ts` runs after planning and before any
detail fetch, throwing `SourceDataError` `menu-lost-votes` on `empty-menu` (no entries but stored live votes),
`stale-menu` (Last-Modified earlier than the previous watermark, a stand-in since the schema stores no previous
Last-Modified), or `too-many-vanished` (> `MAX_VANISHED_VOTES_PER_FULL_PASS`, default 5, overridable per run); a
refused run fails with zero counts, marks nothing, holds the watermark, records no full pass. A redirecting menu for
a session with stored votes fails (`menu-unavailable`); one with none stays a no-op. Partial bills get `source_url`
via a `billWebUrl` matching M1-04's format exactly. Two full-pass tests updated for the new contract. 530 → 567 green.

Reviewer round 2 (opus, 2026-09-28): **APPROVE.** 567/567, tsc/Biome clean, tree clean, lockfile unchanged. All
three round-1 findings fixed: the guard runs before any detail fetch and the only marking call depends on a plan that
exists only on full passes; a refused run is `failed` with a null watermark and lookups read only `succeeded` rows;
redirect handling and `source_url` verified against M1-04. `stale-menu` judged sound (false positives only if
Last-Modified goes backward, loud and self-clearing); keep the absolute threshold of 5, optionally also refuse above
25% of stored votes. New minor → M1-08: a recurring refusal freezes the latest session (every run becomes a full pass;
the override is API-only and `stale-menu` has none) — add CLI overrides or fall back to a non-marking incremental
plan; store the menu's own Last-Modified so `stale-menu` stops using the watermark as a stand-in. M1-12: alert on
both invariants.

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; bill-linking AC reworded to the product rule; moved to design-approval (gate 1).
- 2026-09-27 loader-contract addendum appended to the design (managedColumns; see docs/design/schema.md).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-05-senate-votes (test db justus_m1_05_test).
- 2026-09-27 implementation complete (318 tests green); moved to testing (sonnet).
- 2026-09-27 tester: 1 major (vanished votes not marked), 1 minor; looped back to implementation; review follows directly.
- 2026-09-28 fix landed (530 green); moved to review (opus).
- 2026-09-28 reviewer round 1: REQUEST CHANGES (unguarded full-pass removal); looped back for a fix pass; re-review follows.
- 2026-09-28 fix pass 2 landed (567 green); moved to review round 2 (opus).
- 2026-09-28 reviewer round 2: APPROVE; moved to final-approval (gate 2).
- 2026-09-30 Dakota approved at gate 2; squash-merged to main; worktree removed; done.
