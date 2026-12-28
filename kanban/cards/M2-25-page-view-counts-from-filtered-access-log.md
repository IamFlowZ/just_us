---
id: M2-25
title: "Page-view counts from a filtered Caddy access log, aggregated daily; no IPs, cookies or scripts"
milestone: M2
status: done
depends_on: [M2-10]
branch: card/M2-25-filtered-access-log
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; the two public sentences plus the referrer sentence go to gate 2."

  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; tester FAIL → fixes → reviewer APPROVE at cdf85e8 (80/80 adversarial leak cases pass)."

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
- [x] A request's log line contains no IP, user agent, cookie, query string or body; `/lookup/results` lines carry no
      address in any field (fixture test against the adapted Caddy JSON and a container test).
- [x] `page_views_daily` is filled once per day by a timer; reruns are idempotent; the raw log is removed after the
      fold and rotated so a failed fold cannot grow the disk unbounded.
- [x] Methodology copy updated with the plain-language and neutrality tests; `NO_COOKIES_SENTENCE` consumers updated.
- [x] `just-us-smoke` S11-style check: the raw log and the table never contain an IP or the no-match fixture address.

## Log
- 2026-12-28 filed from Dakota's decision (filtered Caddy log + weekly digest, over Plausible). Research started.
- 2026-12-28 research done (`docs/research/M2-25-filtered-access-log.md`, tested on caddy 2.11.9 locally): `format filter` drops IP, headers, TLS and query before writing; bodies never logged; but any text typed into a PATH is logged whole (404 lines, `%3F`-encoded queries), so query stripping alone cannot meet "no address in any field". Orchestrator direction: never log the raw URI; a Caddy `map {uri}` with regex matches classifies the request into a known page type + canonical path (legislator/bill/vote slug patterns, fixed pages, assets, lookup) and everything else becomes `/other` with no path; `log_append` the classified path and referrer host, `delete request>uri`. Also: `methodology-claims.adversarial.test.ts:101-108` asserts no `log` directive (to be replaced by an assertion on the filter set); a second methodology sentence changes; log dir ownership, rotation by restart-free `roll_at` and `ingest_runs.source` enum are design items. Moved to design.
- 2026-12-28 design done (`docs/design/M2-25-page-view-counts-from-filtered-access-log.md`, Caddyfile excerpt proven in a container): whole `request` object deleted; path logged only when the page exists in the release; roll at 00:00 UTC; 304 → 2xx; fold ledger per file in one transaction; smoke S15; three readers skip `access_log` runs (freshness date, rebuild trigger, QA). Box verified: Caddy v2.11.9, `/var/log/caddy` caddy:caddy, host tz UTC. Orchestrator adds the recommended third sentence ("It also counts which websites send people here, when a browser shares that."). Gate 1 recorded; M2-26 design amended per §10; implementation queued (≤3 agents).
- 2026-12-28 implementation started.
- 2026-12-28 implemented (aa31aa8..dcd18ed, 6 commits): migration 0006, `page-views/` parser/aggregator/loader, fold command, Caddy map+filtered log with own-host referrers dropped, fold script/service/timer, smoke S15, three readers skip access_log (cast `source::text` because the shared dev db lacked 0006), three methodology sentences. just check green. To testing + review.
- 2026-12-28 testing FAIL (D1 blocker: site `log` turned on journald access lines for unknown hosts with `Location` carrying typed queries; D2 forged Referer could fail every deploy; D3 midnight roll; D4 strays) + review REQUEST CHANGES (same two + chown -h, stale comment). Fixed 6180c78..cdf85e8; reviewer re-verified APPROVE; just check green (node 8,690 / web 2,678 / build 74). Design amended. Follow-up M2-32 (enum literals). Merged.
- 2026-12-28 deployed to staging (7839a2a, release 20261228T155633Z-7839a2a, 38/38 smoke PASS incl. S15): filtered log lines carry only the allowed keys; journal has no access lines; `/var/log/caddy` caddy:caddy 0750, staging dir uid 1000 0700. The fold timer was not enabled by the deploy (the running deploy script predates the TIMERS change) → enabled by hand; first fold 00:20 UTC 2026-12-29.
