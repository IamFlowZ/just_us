---
id: M1-05
title: senate.gov roll calls and identifier crosswalk
milestone: M1
status: design
depends_on: [M1-02, M1-03]
branch: null
approvals:
  design: null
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
- [ ] Votes link to a `bills` row when the document is a bill we track; otherwise `bill_id` is null and nothing is dropped.
- [ ] Incremental: menu fetched with `If-Modified-Since`; new vote numbers fetched; periodic full re-fetch compares `content_sha256`.
- [ ] Redirect-to-HTML responses are treated as not-found, never parsed.
- [ ] `just check` green; parsers unit-tested on recorded XML fixtures.

## Research
`docs/research/senate-gov-votes-and-crosswalk.md`.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
