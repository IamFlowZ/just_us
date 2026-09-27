---
id: M1-04
title: Congress.gov client and federal ingest
milestone: M1
status: implementation
depends_on: [M1-02, M1-03]
branch: card/M1-04-congress-gov
approvals:
  design:
    by: Dakota
    date: 2026-09-27
    note: "Answers inline: fetch cosponsors at discovery; Indiana-only sponsorships and positions."
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Federal ingestion: Indiana's delegation for a congress; each member's sponsored and cosponsored
legislation; bill hydration (detail, actions, text versions, CRS summaries) with GovInfo text URLs;
House roll calls via `house-vote` with per-member positions; the `ingest federal` command with
`--congress`, `--since`, `--only members|bills|votes`, `--hydrate`, `--dry-run`.

## Acceptance criteria
- [ ] `ingest federal --congress 119 --only members` upserts 11 legislators with terms, districts, party, image, website; re-run changes nothing.
- [ ] `--only bills` creates bill rows for every sponsored/cosponsored item (partial rows allowed, `detail_fetched_at` null) and sponsorship rows with role and dates; `--hydrate` fills detail, actions, versions (with GovInfo `text_url`), and CRS summaries as `generator = 'crs'`.
- [ ] `--since` uses `/bill/{congress}?fromDateTime…` intersected with tracked bills plus a member re-list; default `since` = last watermark minus one day.
- [ ] `--only votes` loads House roll calls (117th+) with positions keyed by `bioguideID`; pages newest-first and stops at known, unchanged votes; falls back to Clerk XML when `house-vote` errors.
- [ ] All responses parsed with zod schemas derived from recorded fixtures; `format=json` always; pagination URLs built locally.
- [ ] Every run writes an `ingest_runs` row with counts and watermark; failures of one bill never abort the run and are counted.
- [ ] `just check` green; mappers unit-tested against fixtures; loaders integration-tested.

## Research
`docs/research/congress-gov-api.md`.

## Design
`docs/design/M1-04-congress-gov.md` (designer hand-back, 2026-09-27):
- Client: URL builders always append `format=json`; the key travels as an `X-Api-Key` header (a query key would be logged and hashed into fixture names); local limit/offset paging; zod DTOs; vote counts summed from `/members`; Clerk XML fallback.
- Pure mappers; Indiana-only people rows; GovInfo `text_url` derived with zero GovInfo calls; one `terms` row per congress (start Jan 3 of startYear, inclusive `end_on`, chained on re-election).
- Bills: re-list the 22 member lists; updated-bills feed ∩ tracked → full refresh of the bill (not `/cosponsors?fromDateTime`, which misses withdrawals); budgeted `--hydrate` queue with a text-missing tier (the feed ignores text-only updates).
- Watermark held back by failed items; votes stop at known-unchanged; advisory lock per scope; circuit breaker; exit codes.
- Schema deltas: none. Requests: M1-02 exports `upsertReferenceRows` as `upsertByNaturalKey` (R1, sent to the M1-02 fix-up implementer). New dependencies: none.
- Orchestrator note: the design worked around the upsert-overwrites-omitted-columns flaw that the M1-02 review is fixing (`managedColumns` contract); the design's loader section must be re-aligned to the new signatures before implementation.

**Open questions for Dakota** (orchestrator's recommendation in brackets):
1. Cosponsor dates on partial rows: member lists carry no cosponsorship date, so `--only bills` without `--hydrate` leaves `sponsored_on`/`is_original_cosponsor` null until hydration. Alternative: fetch `/cosponsors` for each newly discovered cosponsored bill (+~2,500 requests once for the 119th, then 10–30/day). [Fetch at discovery. The weekly digest needs the date a cosponsorship happened; the cost is ~30 minutes of quota once.]
a. yes
2. Store sponsorships and vote positions for Indiana members only, or for everyone? Indiana-only keeps tables ~20× / ~48× smaller and makes every null `legislator_id` a real resolution failure; bill/vote pages then cannot list non-Indiana names from our DB. [Indiana-only for MVP; chamber outcome lives in the vote counts. Same policy for M1-05.]
a. yes
3. Where the `upsertByNaturalKey` export lands. [Folded into the M1-02 fix-up pass.]
a. appears solved

## Coordination items from M1-05 (fold into the design re-alignment)
DST rule for the 02:30 re-check; Guilty/Not Guilty vote options; `lastSuccessfulFullPass`; a `'not-published'`
skip reason; senate.gov `SourceDataError` values; extract `ensurePartialBill` for shared use.

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research done; moved to design.
- 2026-09-27 design delivered; moved to design-approval (gate 1).
- 2026-09-27 loader-contract addendum appended to the design (managedColumns; see docs/design/schema.md).
- 2026-09-27 Dakota answered the open questions inline (lines starting 'a.'); design approved (gate 1).
- 2026-09-27 M1-02/M1-03/M1-10 merged; moved to implementation on branch card/M1-04-congress-gov (test db justus_m1_04_test).
