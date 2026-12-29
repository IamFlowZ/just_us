---
id: M2-35
title: "senate.gov answers 403 Access Denied to the staging box intermittently"
milestone: M2
status: implementation
depends_on: [M2-10]
branch: card/M2-35-senate-gov-resilience
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval. Flagged for Dakota: this reverses the M1-03 review choice to send no custom User-Agent (now `just-us/<version> (+https://just-us.fyi/methodology)` to every host); the webmaster message in design §11 is theirs to send."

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
- 2026-12-28 design done (`docs/design/M2-35-senate-gov-resilience.md`): UA on every host; one 60 s retry for the Akamai 403 page (`HTTP_EDGE_DENIED`); exit 4 = a scope failed but bills completed, ExecStopPost releases the site; `ingest freshness` 24 h rule for status + digest; crosswalk every 20 h; 119-1 weekly after 7 days; 90 s timeout on legislation lists, unreadable member lists skipped and named. Recorded 403 head copied from the box (stored error is truncated after ~200 chars; the head carries `<TITLE>Access Denied</TITLE>` and `<H1>Access Denied</H1>`). Gate 1 recorded; implementation started.
- 2026-12-28 implemented (7 commits, just check green 9,511/3,297/101). Design gap: `data-version.ts` counted only succeeded runs, so an exit-4 release could rebuild nothing → approved: count finished runs with writes. Also: schedules (weekly closed session, 20 h crosswalk) apply only after a success; a failure retries next hour. Fix pass sent; review next.
