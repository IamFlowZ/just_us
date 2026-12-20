---
id: M2-09
title: Address lookup form and result page
milestone: M2
status: done
depends_on: [M2-04, M1-14]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all six recommendations: 10 burst / 1 per min per IPv4 or IPv6 /64, 8 in flight, 15 s deadline; POST-only no token; ZIP-corrected notice; one field; `/legislators/<slug>` via shared `site-routes.ts`, M2-06 merges first; home-page form as plain HTML. Caddy headers verified in M2-10."
  final:
    by: Dakota
    date: 2026-12-20
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve with fixes, all applied. VoiceOver pass still owed by Dakota."
created: 2026-11-07
updated: 2026-12-19
---
## Goal
A form that POSTs to an on-demand route; the server calls the Census (with the 2020 fallback) and renders a full HTML result naming the matched address list and the five legislators; a Vue island improves the form when scripts run. Subscription is not on this card.

Process: Page card (lighter process, agreed 2026-11-07): one combined research-and-design note → Dakota approves → implementation → testing → review → Dakota approves.

## Acceptance criteria
- [x] The address never appears in a URL, a log line, a cache key or an error; the `packages/geo` privacy scans pass against the server's logs.
- [x] Rate limited per client to protect the Census; a no-match shows the approved guidance text.
- [x] Complete HTML with no JavaScript; where a form exists, it works without scripts.
- [x] WCAG 2.2 AA: contrast, focus visibility, target size, reflow at 400 percent zoom and reduced motion pass the toolchain; data tables carry header scope; plain language in copy we write.
- [x] Self-hosted fonts, no third-party scripts; weight under the page-type budget measured on the built output.
- [ ] Manual screen-reader pass (VoiceOver) recorded on the card at review.

## Research

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-08 From M2-04 review: `check-page-weight.ts` and the link audit count only `<script type=module src>`; Astro islands load via `<astro-island component-url/renderer-url>` plus an inline script, so the lookup island's Vue runtime (~74 KB raw) would escape the 90 KiB budget. Extend both before the lookup page ships.
- 2026-12-11 Dakota: "get started" (2026-12-11). Moved to design: combined research-and-design note (designer agent). Independent of M2-05 (uses packages/geo).
- 2026-12-11 combined note handed back: `docs/design/M2-09-address-lookup.md`. `GET /lookup` static form (Vue island enhances only); `POST /lookup/results` on-demand, GET/HEAD/query string → 303 to `/lookup`; `handleLookupRequest` never throws (the Node adapter prints the request URL on errors); one fixed-vocabulary log line per request; `no-store`/`noindex`; rate limit per IPv4 / IPv6 /64 via HMAC under a per-process key, in memory, 10-minute TTL; 8 in flight, 15 s deadline; M1-14 no-match wording moved into a shared geo module; weight script and dist audit count `<astro-island>` component/renderer/before-hydration files transitively (closes the 2026-12-08 follow-up); privacy test runs the built server as a child process and scans its output. No schema change; no npm deps; web gains workspace dep `@just-us/geo` (+ `./testing` export). Unverified: Caddy proxy headers (M2-10 must test with a spoofed header and set `security.allowedDomains`). Six open questions (Q1 limits 10 burst / 1 per min / 8 in flight / 15 s; Q2 POST-only, no token; Q3 ZIP-changed notice yes; Q4 one field; Q5 `/legislators/<slug>` for both levels, merge M2-06 first; Q6 home-page form as plain HTML). Waiting on the other notes before gate 1.
- 2026-12-11 moved to design-approval (gate 1); open questions consolidated for Dakota by the orchestrator.
- 2026-12-19 gate 1 approved with all recommendations under Dakota's blanket approval. Designer amending the note for M2-05 §12 before implementation starts.
- 2026-12-19 note amended to v0.2 (link gating via `isPageTypeBuilt`, `legislatorPath(slug)`, §6.1 M2-10 dependency + staging shared-bucket test, decisions recorded). Worktree `.claude/worktrees/M2-09-address-lookup`, branch `card/M2-09-address-lookup`, test db `justus_m2_09_test`; moved to implementation (implementer agent) in parallel with M2-05, with a local shim for the two M2-05 route helpers until M2-05 merges.
- 2026-12-19 implementation handed back (13 commits, 6d48410..9e89258; a network outage interrupted and the agent resumed). `GET /lookup` + `POST /lookup/results` built; privacy test runs the real built server per scenario and finds no address fragments or location-shaped keys in its output, one log line per request; weights: static lookup 51.9 KiB, miss/422 with island 52.1, resolved 6.0, problem 5.6 (budget 90); web-check passes; `@just-us/geo` is a workspace dep of web with a `./testing` export; `legislator-links.ts` stands in for M2-05's `site-routes.ts`. Check: 7,473 passed, 4 redaction timing fails (packages/shared untouched, load ≈ 29). Decision taken under the blanket approval: html-validate `valid-autocomplete` turned off because a single `<input autocomplete="street-address">` is a spec violation (token reserved for multi-line fields) and a `<textarea>` would stop Enter submitting; reason recorded here per M2-04 §7.6. Deviations: `planLookupResponse(asOf)`, `readClientAddress` guard, `novalidate` on the hydrated form, miss-page form directly in `<main>`, credential regex skips two documented example strings, per-suite test role names. Moved to testing (tester agent).
- 2026-12-19 tester: pass with minor defects (73 adversarial cases, commit 29b91bb). Hostile requests (413s, malformed multipart, addresses in field names/headers/paths/query) leak nothing; methods 405/403/415 as designed; limiter and gate verified; no-JS and axe pass; planted scripts/islands fail the audit. D2 (privacy, fix before review): `POST /lookup/results/?address=…` gets the Node adapter's 308 trailing-slash redirect whose `Location` echoes the query, before our handler runs. D1: the audit checks scripts only; third-party stylesheets/preloaded fonts pass. D3 info: 303s carry no cache headers (fine). Check: 7,500 passed, only shared timing budgets failed; five db/ingest files lock-timed-out and passed alone. Fix pass sent for D2 and D1; then review.
- 2026-12-19 fix pass done: 17f0c44 (D2) `trailingSlash: 'ignore'` (Astro's slash redirect and the Node adapter's directory 301 both ran before middleware and echoed the query) + `src/fetch.ts`/`no-echo-fetch.ts` fetch handler: `/lookup/results/` → bare 303, any remaining redirect rebuilt with no body and no query/fragment; built-server test over 18 paths × 2 queries × 5 methods asserts no header carries a forbidden fragment. c8c81c0 (D1) audit `third-party-asset` check fails cross-origin `<link href>` (canonical exempt), `@import`/`url()` to other origins in inline and linked styles. Consequence: `/lookup/` and `/lookup` both serve; canonical slash redirect belongs in Caddy (M2-10). Check: 7,558 passed, 6 shared timing fails + 1 lock timeout, all green on re-run; web-check passes. Moved to review (reviewer agent).
- 2026-12-19 reviewer: approve with fixes. Major 1: `TRACE /anything?address=…` makes `new Request` throw inside the Node adapter before our fetch handler, and the adapter prints `Could not render <url>` to stdout → fix in code (adapter `mode: 'middleware'` behind our own `http.createServer` that rejects TRACE/TRACK and strips queries from anything the adapter could print), plus M2-10 keeps the Caddy query redirect and adds a TRACE/TRACK 405 with a journal-scanned smoke test. Major 2: `server-database.ts` attaches no `pool.on('error')` → a Postgres restart would kill the web process; add the listener writing through `lookup-log.ts`. Minors: `getLookupServices()` outside the never-throws boundary; database acquired before the lookup so a no-match during a db outage shows an error instead of guidance → lazy; `valid-autocomplete` is off site-wide (noted: later forms are checked by hand); M2-10 Caddyfile comment says `'never'`. Merge-time swap for `legislator-links.ts` recorded by the reviewer; one conflict expected in `web-login-role-for-tests.ts` (take main's, keep the branch's comment). Fix pass sent (incl. merging main and doing the swap now); then final check and merge.
- 2026-12-20 last fix pass done: daaaa2b merge main (M2-05, M2-14), 42aa40a `legislator-links.ts` re-exports from `site-routes.ts`; ca41979 adapter in `mode: 'middleware'` + `scripts/serve-web.ts` (`createWebServer`; 405 for methods outside the allowed set, 400 for undecodable URLs, before the adapter; raw-socket test for TRACE/TRACK/CONNECT/PROPFIND with an address in the query, no leak); 04e7e10 pool error listener logging `{errorName, errorCode}` only; ed08c90 services built inside the never-throws boundary, lazy database so a no-match during an outage still shows guidance (geo `DatabaseSource`), `valid-autocomplete` note in the justfile; edecd1c per-process login role name for the build suite. Check: 7,939 passed, 13 files failed on lock waits/connection terminations/shared timing/the since-fixed plan test, all pass on re-run; web-check green (lookup 52.0 of 90 KiB). M2-16 merged to main after this, so one more main merge rebases the toolchain edits onto `PageFacts` (notes on the M2-16 card) before the orchestrator merges.
- 2026-12-20 main (M2-16) merged into the branch (76e76e0): toolchain edits rebased onto `PageFacts` (five new facts with jsdom-oracle coverage, 69/69), audit and weight checks read facts, transitive island closure memoised per entry set, `a11y-browser` uses `listBuiltPagePaths`. All suites pass on the quiet machine; web-check green. Ready to merge under the blanket approval once main's running full check finishes (merging mid-run would corrupt it).
- 2026-12-20 merged to main (--no-ff) after main's full check (7,687 passed; 2 known M1-11 timing budgets under load). Open: AC6 manual VoiceOver pass (Dakota); M2-10 owns the Caddy canonical slash redirect, TRACE/TRACK 405 and the staging shared-bucket test.
