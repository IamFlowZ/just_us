---
id: M1-15
title: Strip request query strings from network-failure messages for private hosts
milestone: M1
status: backlog
depends_on: [M1-12]
branch: null
approvals:
  design: null
  final: null
created: 2026-10-03
updated: 2026-10-03
---
## Goal
A transport error whose message embeds the request URL would put a geocoder query (an address, or the point on the
coordinates path) on stderr and in the log. Node 24's undici names only host:port today (pinned by an M1-14 loopback
test), so this is hardening, not a live leak.

## Acceptance criteria
- [ ] For hosts with `logQueryString: false`, the shared HTTP client strips the request's query string, raw and
  percent-decoded, from every network-failure message and `cause` chain before the error leaves the client.
- [ ] A unit test feeds a transport whose error message embeds the full URL and asserts nothing after `?` survives in
  the thrown error, its `cause`, or the log line.
- [ ] M1-14's `it.todo` for this case (`packages/geo`, tester defect 3) becomes a passing test.

## Research
M1-14 test report (tester defect 3) and review follow-ups, 2026-10-03.

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-10-03 created from the M1-14 review follow-ups.
