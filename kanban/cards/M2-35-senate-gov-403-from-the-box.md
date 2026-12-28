---
id: M2-35
title: "senate.gov answers 403 Access Denied to the staging box intermittently"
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
The first operator digest dry run (2026-12-28) listed 25 failed ingest runs in week 2026-W52. Ten were `senate_gov`
runs on Dec 23, 24, 25 and 27 where `vote_menu_119_1.xml` or a vote detail answered HTTP 403 "Access Denied" (an
edge/CDN page), and the next hourly run succeeded; 14 were `congress_gov` timeouts on Dec 26 (cosponsored-legislation
pages, 30 s, 4 attempts) and one was an abandoned run on Dec 22. Nothing was lost: the watermark overlap re-fetched
everything on the next success. Risk: if the CDN blocks the Elastic IP for longer than a few hours, Senate votes stop
updating silently (only the digest shows it). Research first: does the 403 correlate with request rate or with the
cloud IP range; does the `User-Agent` matter (M1-03 `DEFAULT_USER_AGENT`); what does senate.gov's robots/terms say;
and whether a backoff (treat a 403 from senate.gov as retryable after 15 minutes, once) or a daily "no Senate success
in 24 h" alert in `just-us-status` and the digest is the right response. No proxying through third parties.

## Acceptance criteria
- [ ] Documented cause or correlation from the box's run history (SQL over `ingest_runs`, no live probing beyond one
      request).
- [ ] A rule that makes a sustained block visible within a day without e-mail (status script + digest alert).

## Log
- 2026-12-28 filed from the M2-26 dry run on staging.
- 2026-12-28 research started.
- 2026-12-28 research done (`docs/research/M2-35-senate-gov-403.md` + box SQL results): senate.gov is behind Akamai Bot Manager; we send `user-agent: node` (DEFAULT_USER_AGENT is undefined); 403s are load-independent (only in low-traffic hours, often on the first request) and clear within an hour; a 403 fails the whole run and skips that hour's site release; congress.gov cosponsored-legislation pages can exceed our 30 s timeout. To design.
