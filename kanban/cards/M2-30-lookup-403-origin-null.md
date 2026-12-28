---
id: M2-30
title: "Lookup POST gets a bare 403 on browsers without Sec-Fetch-Site: Referrer-Policy no-referrer makes Origin null"
milestone: M2
status: done
depends_on: [M2-10]
branch: card/M2-30-referrer-policy-same-origin
approvals:
  design:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; inline design by the orchestrator (defect found by M2-27 research, confirmed on staging)."
  final:
    by: Dakota
    date: 2026-12-28
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer APPROVE, review fixes applied (Referer leak test, meta-referrer on POSTed pages, +Content-Security-Policy)."

created: 2026-12-28
updated: 2026-12-28
---
## Goal
Confirmed on staging 2026-12-28: `POST /lookup/results` with `Origin: null` and no `Sec-Fetch-Site` returns Astro's
plain-text 403; with `Origin: https://just-us.fyi` or with `Sec-Fetch-Site: same-origin` it returns 200. Per the Fetch
standard, a page served with `Referrer-Policy: no-referrer` makes the browser send `Origin: null` on every form POST,
even same-origin. Modern browsers also send `Sec-Fetch-Site: same-origin`, which Astro's `checkOrigin` accepts first, so
they work; Safari before 16.4 (iOS 15 devices such as the iPhone 6s/7, still in use) sends no `Sec-Fetch-Site` and so
cannot use the address lookup at all. M2-09 F3 accepted the 403 only for "forged cross-site posts"; this is a same-site
post. A civic tool must not fail the one form it has on older phones.

Design (inline): change the Caddy header to `Referrer-Policy: same-origin` (browsers then send the full `Origin` on
same-origin POSTs, and still send no referrer to any other site, so the privacy promise holds: nothing leaves the site;
the results page is a POST so no address can be in any referrer anyway). Update `tools/deploy/caddyfile.test.ts`, the
smoke check's expectation (value, not only presence), the M2-09 design F3 row and §7.3 (amendment), and the methodology
copy if it names the policy (check). Container test: POST with `Origin: null` + no `Sec-Fetch-Site` through Caddy to a
stub upstream asserting the browser-visible behaviour cannot be fixed by Caddy alone, PLUS a web-package integration
test that boots the Astro server with `allowedDomains` set and asserts `Origin: https://<domain>` passes and
`Origin: null` is now unreachable by a same-origin form (document that a browser under `same-origin` never sends null
for same-origin). Also assert the page's `<meta name="referrer">`, if any, agrees with the header.

## Acceptance criteria
- [x] Header value `same-origin` on every response; caddyfile test and smoke assert the value.
- [x] Web integration test: lookup POST accepted with the full Origin; design F3 amended.
- [x] No referrer is sent cross-origin (header semantics documented; test on the Caddy header value).

## Log
- 2026-12-28 found by M2-27 research, confirmed with curl on staging (403 / 200 / 200 / 200 for null / full origin / no headers / Sec-Fetch-Site). Implementation started.
- 2026-12-28 implemented (f4ca652..634f102): Referrer-Policy same-origin; `(security_headers)` snippet imported by the site block and all handle_errors blocks (error responses previously had no security headers and exposed Server: Caddy); smoke asserts the set on / and a 404; container test over 200/303/308/404/405/503; web integration test Origin full 200 / null 403. just check green on d017c71. To testing + review.
- 2026-12-28 review APPROVE; fixes c439aef (site CSP added with `+` beside Astro's hashed per-page CSP, which Caddy had been replacing) and 0f11587. just check green at 0f11587. Design amendments applied to M2-09 F3/§7.3 and M2-10. Follow-ups noted: port-80 redirect still sends Server: Caddy and proxied responses Via: 1.1 Caddy (low); smoke does not assert two CSP headers on a lookup response (check after deploy). Merged.
- 2026-12-28 deployed to staging (57b5aff, release 20261228T151923Z-57b5aff, 30/30 smoke PASS): 404 carries the full header set and no Server header; lookup POST response carries two Content-Security-Policy headers; Origin null still 403 (expected; real browsers under same-origin send the full Origin).
