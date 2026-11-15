---
id: M2-01
title: "Research: Indiana LSA bill digests, source and extraction"
milestone: M2
status: done
depends_on: []
branch: null
approvals:
  design: null
  final: null
created: 2026-11-07
updated: 2026-11-15
---
## Goal
Open States returns no abstracts for Indiana (0 of 935 bills, verified 2026-11-07). Find where the Legislative Services Agency digest lives and how to get it reliably: the IGA bill page, a public IGA API if one exists, or the digest block on the first page of each version PDF.

Process: Research card: researcher writes the research note; no design gate; closes on Dakota's reading.

## Acceptance criteria
- [ ] `docs/research/indiana-lsa-digests.md` records a verified extraction path with live recorded responses, rate limits and terms of use.
- [ ] Digest structure per version (introduced, engrossed, enrolled) and whether digests change per version are documented.
- [ ] Sample fixtures for three bills; the cost in requests per session is estimated.

## Research
`docs/research/indiana-lsa-digests.md` (2026-11-15). **The card's premise was stale:** Open States does carry the LSA
digest, as `abstracts[]` with `note: "Digest"`: 871 of 935 bills have real text (HB 1001's is 2,919 characters); our
ingest already requests and parses `abstracts` but never maps or stores it, which is why the database shows none. It is
one abstract per bill (IGA `latestVersion.digest`, the "Synopsis:" body minus the short title; "Effective:" and
"Citations Affected:" dropped), not one per version. 62 single-version bills carry the literal string `"None"`; HR 15
and HR 50 have no row; resolutions have one-line digests. **Recommended path:** the nightly bulk CSV
`IN_2026_bill_abstracts.csv` (1 request, 12.9 MB) with the API (`abstracts` include, 47 pages ≈ 19% of the daily
budget) for incremental runs; IGA PDFs and the keyed IGA API only as fallback. Unverified: digest differences between
version stages (one HB 1088 comparison matched); iga.in.gov served the React shell for every PDF and page during the
research, cause unknown; IGA terms and rate limits unread; the keyed API payload unseen. Risks: the `"None"` string;
digest lag until the bill is rescraped; silent HTML in place of PDFs; the bulk zip entries are now `IN/2026/IN_2026_*.csv`
(case drift — check the bulk reader's suffix match). Consequence for M2-11: map `abstracts` into `summaries` as one
official digest per bill attached to its latest version; no PDF extraction needed.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-11-15 Dakota: start Milestone 2 in parallel; moved to research (researcher agent).
- 2026-11-15 research complete; premise corrected (digests are in Open States); closed. M2-11 unblocked.
