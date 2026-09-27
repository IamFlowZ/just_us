---
id: M1-05
title: senate.gov roll calls and identifier crosswalk
milestone: M1
status: implementation
depends_on: [M1-02, M1-03]
branch: card/M1-05-senate-votes
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: tie-breaker columns later; positions Indiana-only per recommendation."
  final: null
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

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; bill-linking AC reworded to the product rule; moved to design-approval (gate 1).
- 2026-09-27 loader-contract addendum appended to the design (managedColumns; see docs/design/schema.md).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-05-senate-votes (test db justus_m1_05_test).
