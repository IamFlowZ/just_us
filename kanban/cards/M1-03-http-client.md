---
id: M1-03
title: Shared HTTP client, env config, logger, error base
milestone: M1
status: design
depends_on: [M1-01]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
`packages/shared`: zod-validated env config, pino logger with address redaction, a base error class
with stable codes, typed Result helpers, and an `HttpClient` with per-host rate limiting (token
bucket), retries with exponential backoff and jitter honouring `Retry-After`, timeouts, zod-parsed
JSON/XML/text responses, and a fixture-recording mode for tests.

## Acceptance criteria
- [ ] Env parsing fails fast with a message naming every missing/invalid variable.
- [ ] Unit tests with fake timers cover: token bucket refill and burst; 429 with `Retry-After` (seconds and HTTP-date); 5xx backoff with jitter bounds; network error retry; non-retryable 4xx; timeout abort; max-attempts exhaustion producing a typed error carrying the attempt history.
- [ ] Responses are parsed through a caller-supplied zod schema; a parse failure produces a typed error that includes the endpoint and the first issues.
- [ ] XML responses can be parsed (fast-xml-parser) into a zod-validated object.
- [ ] Recording mode writes trimmed fixtures to a caller-supplied path; replay mode serves them.
- [ ] Logger never emits a field named `address` or a value matching a street-address pattern.
- [ ] `just check` green.

## Research
No external source; conventions in CLAUDE.md. Rate limits to honour: Congress.gov 5,000/hr,
GovInfo 36k/hr, Open States 10/min & 250/day (default tier), senate.gov and Census undocumented
(be polite: ≤ 2 req/s), congress.gov scraping ≤ 10/min (avoid; use GovInfo).

## Design

## Implementation log

## Test report

## Review

## Log
- 2026-09-26 created; research folded from docs/research; moved to design.
- 2026-09-26 designer started; output expected at docs\/design\/M1-03-http-client.md.
