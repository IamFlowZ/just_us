---
id: M2-25
title: "Page-view counts from a filtered Caddy access log, aggregated daily; no IPs, cookies or scripts"
milestone: M2
status: research
depends_on: [M2-10]
branch: null
approvals:
  design: null
  final: null
created: 2026-12-28
updated: 2026-12-28
---
## Goal
Dakota (2026-12-28) wants to know the narrative of what happens on the site without a third-party script. Static pages are
served by Caddy from disk, so Node never sees them; M2-09 §7.3 banned the access log because it would store IPs and
request URIs. Replace the ban with a filtered log: Caddy writes requests with the client IP, user agent, cookies, query
string and request body removed before the line is written, keeping method, path, status, size, referrer host and
response time. A nightly job folds the previous day's log into `page_views_daily` (day, path, status class, referrer
host, count) and deletes the raw log, so nothing finer than a daily count per path survives. The methodology page's
"no analytics" sentence becomes a truthful description (own-server page counts; no cookies, no outside scripts, no IP
addresses kept). Unique-visitor estimates (hashed IPs) are explicitly out of scope.

## Acceptance criteria
- [ ] A request's log line contains no IP, user agent, cookie, query string or body; `/lookup/results` lines carry no
      address in any field (fixture test against the adapted Caddy JSON and a container test).
- [ ] `page_views_daily` is filled once per day by a timer; reruns are idempotent; the raw log is removed after the
      fold and rotated so a failed fold cannot grow the disk unbounded.
- [ ] Methodology copy updated with the plain-language and neutrality tests; `NO_COOKIES_SENTENCE` consumers updated.
- [ ] `just-us-smoke` S11-style check: the raw log and the table never contain an IP or the no-match fixture address.

## Log
- 2026-12-28 filed from Dakota's decision (filtered Caddy log + weekly digest, over Plausible). Research started.
