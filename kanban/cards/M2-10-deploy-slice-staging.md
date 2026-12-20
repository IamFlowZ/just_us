---
id: M2-10
title: Deploy the slice to EC2 staging
milestone: M2
status: final-approval
depends_on: [M2-02, M2-06, M2-07, M2-08, M2-09]
branch: null
approvals:
  design:
    by: Dakota
    date: 2026-12-19
    note: "'consider everything approved' (2026-12-19), all seven recommendations: box becomes system of record once timers run; try Astro CSP, drop if check breaks; alerts deferred to M5; S3 retention 35/400/35/30/90 days; Indiana once daily + weekly --full on the shared key; t4g standard credits on staging; deploy-check not in just check. Blocking inputs use the design's defaults until Dakota answers."
  final: null
created: 2026-11-07
updated: 2026-12-08
---
## Goal
From M2-02's runbook: provision the instance, Postgres in Docker restored from the latest production dump, the site built and served, the two routes behind the proxy with TLS, systemd timers for incremental ingests, `qa`, the dump to S3 and the static rebuild, and the M1-12 operational-event lines going somewhere a human reads.

Process: Full pipeline.

## Acceptance criteria
- [ ] A staging URL serves the four page types from live data.
- [ ] A timer-driven ingest runs and rebuilds the site; a dump lands in S3.
- [ ] A runbook in `docs/research/` says how to redo it from nothing.

## Research
`docs/research/ec2-deploy-runbook-facts.md` (2026-12-19) on top of M2-02's research.


## Design
`docs/design/M2-10-deploy-slice-staging.md` (2026-12-19).


## Implementation log

## Test report

## Review

## Log
- 2026-11-07 created from docs/plan/milestone-2.md (draft v0.1).
- 2026-12-08 M2-02 closed with decisions for this card: containerize first (one image per process, systemd/compose on the box), CloudFront for static paths at first traction, on-demand then reserve; smaller choices default to the research doc; domain/DNS still Dakota's.
- 2026-12-08 From M2-04 review: `web-login-role.ts` puts the password as a literal in CREATE/ALTER ROLE, so a failure writes it to the Postgres server log (`log_min_error_statement`). On EC2 send a client-computed SCRAM-SHA-256 verifier instead. Also `registerTS` in astro.config.ts should point Vue's compiler at TypeScript 6 so prop types can be imported.
- 2026-12-19 research started early under Dakota's launch push (researcher agent → `docs/research/ec2-deploy-runbook-facts.md`); design can proceed while the page cards are implemented; provisioning waits on Dakota's AWS account, domain and keys.
- 2026-12-19 research handed back. Caddy 2.11.9 sets X-Forwarded-For/Proto/Host and, with no `trusted_proxies`, replaces any incoming X-Forwarded-For with the peer IP (read in `reverseproxy.go` v2.11.9); Astro 7.4.14 reads the first X-Forwarded-For only when `Host` validates against `security.allowedDomains` (`{hostname, protocol:'https'}`), otherwise every client is 127.0.0.1. `pg_restore` of the `-Fc` dump into a fresh `postgres:17-alpine` needs `justus_web_reader` created first (15 role errors otherwise), then 3 s / 79 MB and `db-migrate` + `qa` run clean. `npm ci --omit=dev` keeps tsx (via vite peer) but drops drizzle-kit and the TS 6 dev pin. Node adapter has no SIGTERM handler; `--outDir` enables release-dir symlink swaps. amazonaws.com public DNS names are PSL entries, cert issuance unconfirmed → staging-CA test. Recommends Ubuntu 24.04 arm64, two root-owned env files for staging, SSM deferred. The session's permission classifier refused downloading the Caddy binary; the spoofed-header test stays an acceptance step on the staging box. Dakota-only inputs: AWS account/region, domain + registrar + DNS, ACME e-mail, SSH key or SSM-only, API keys for the instance (Open States quota shared with the laptop), staging db name and one-box vs two. Moved to design (designer agent).
- 2026-12-19 design handed back and gate 1 approved with recommendations under the blanket approval. Blocking inputs (Dakota): AWS account; region [us-east-2]; domain + DNS [EC2 public DNS]; ACME e-mail [none → tls internal]; SSH key or SSM-only [SSM]; API keys for the box [laptop keys, --rate 2000]; staging db name [justus_production]; one box or two [one]; code delivery [git bundle in S3]; budget alarm e-mail [none]. Repo-side implementation (deploy/ artefacts, local compose test) starts when an implementer slot frees (three running); provisioning waits on the AWS account.
- 2026-12-19 worktree `.claude/worktrees/M2-10-deploy`, branch `card/M2-10-deploy`, test db `justus_m2_10_test`; moved to implementation (implementer agent) for the repo-side artefacts with placeholder inputs.
- 2026-12-19 implementation handed back (17 commits, 53cbf4d..f2d0f44): `deploy/` (inputs.env single placeholder file, Dockerfile pinned by digest, 3 compose files, Caddyfile, 15 host scripts, 6 services + 6 timers, unit-failed handler, IMDS guard, install.sh/user-data, CloudFormation `staging-stack.yaml`, check image, 5 `just deploy-*` recipes), web `site-origin.ts`/`site-configuration.ts`, `astro.config` `site`+`allowedDomains` from `SITE_ORIGIN` and `security.csp: true` (kept: web-check green), `scram-verifier.ts` (web-login-role sends a verifier, never the password: closes the M2-04 follow-up), `release-site.ts` + `serve-release.ts`, runbook `docs/research/ec2-staging-runbook.md`. Local rehearsal: restore into a throwaway container (3,928 bills, 80 MB, 70 s under load; refuses an existing db), migrate, web-role, qa, release-site (7.4 s; second run skipped as unchanged), serve-release drains on SIGTERM; found and fixed a relative `--site-root` bug (211cd1b). Not tested: image builds (network ≈ 5 KB/s), `deploy-local-up`, `deploy-check`, anything AWS. Deviation accepted under the blanket approval: data version = count of succeeded runs that wrote something (ingest_runs.id is a random UUID, the design's "greatest id" cannot work). Check: 7,400 passed, 7 shared timing fails under load (untouched). Moved to testing (tester agent).
- 2026-12-19 tester: NOT ready (4 test commits). BLOCKER: Caddyfile `email {$ACME_EMAIL:}` leaves `email` with no argument when the e-mail is unset (the shipped default), so `caddy validate` fails and install.sh aborts. MAJOR: `.dockerignore` `.env`/`.env.*` match the root only; `COPY packages/` would carry nested `.env` files into the jobs image → `**/.env*`. MINOR: shellcheck SC2155/SC1091/SC2015 fail `deploy-check`; data version ignores `deactivated`/`termsOpened`/`termsClosed`/`termsRestored`; `AllowSsh` opens 22 without a key pair; trailing-slash 308 drops the query (by M2-09's intent, keep); drain-cap log wording. Verified with real Caddy 2.11.9: only POST /lookup/results proxied, query-bearing results route → 303, spoofed X-Forwarded-For replaced by the peer, headers, 503 + Retry-After; CloudFormation role/SG/lifecycle/IMDSv2; systemd cadences; release swap/rollback/HOLD; restore refusals; SCRAM-only role script. Untestable: image builds (network), AWS, boot. Fix pass sent; then review.
- 2026-12-20 fix pass done (bdebe84, 27f45c3, 405a1a8 on top of the tester's a2ce1b3..226e783): `.dockerignore` `**/.env*`, `**/.claude/`, dumps; `AllowSsh` requires key pair + CIDR; data version counts deactivated/terms writes; Caddyfile blocker fixed by dropping the global `email` for `tls {$CADDY_TLS:internal}` (validates unset/empty/set); `@badMethods` TRACE/TRACK → 405 with `order error before redir` (TRACE was proxied with a 200 before); smoke step `TRACE /lookup/results?x=PROBE` with journal scan; shellcheck clean; `serve-release` starts the release through M2-09's `createWebServer` (loaded at run time; web image copies `serve-web.ts`), logs "drain timed out" on the cap. `deploy-check` 5/5; tools/deploy 197 passed; web scripts 171 passed. Merge order: M2-09 before M2-10 (image build needs `serve-web.ts` on main; it must import only Node built-ins). Full check pending a quiet machine. Moved to review (reviewer agent).
- 2026-12-20 reviewer: request changes. Blocker: depends on M2-09 (`serve-web.ts`, middleware mode) → M2-09 is now on main; merge main into the branch (astro.config.ts conflicts on mode/trailingSlash) and re-test serve-release against the real entry. Major: open redirect `GET /%5Cevil.com/` → `308 Location: /\evil.com` (browsers read `/\` as `//`) → absolute `https://{host}` target or refuse `\`; a stack update can delete/replace the box (explicit empty `SourceBundleKey` flips the instance condition; SSM AMI re-resolved on every update; root volume `DeleteOnTermination`) → `UsePreviousValue`, pinned AMI after create, `DeletionPolicy: Retain`, change-set review; `just-us-site-release --force` exits 0 when a timer holds the lock so a deploy reports success on the old release → wait or fail. Minors: first boot before EIP association; S3 versioning so dumps cannot be overwritten; set-site-address validation; rollback checks only the web image tag. Clean: secrets, Caddy TRACE/405, query-less redirect, X-Forwarded-For, restore, lifecycle, IAM, IMDSv2, data version. Fix pass sent; follow-ups to card at merge (qa exit 3 noise, unit hardening, alerts M5).
- 2026-12-20 fix pass done (bf18ffc merge main w/ M2-09; 8d48818 drain test on real serve-web; b537aa1 absolute redirect + backslash refusal; 4e5024b change-set stack.sh, pinned AMI, Retain policies, root volume kept, S3 versioning; b757ba0 lock wait, EIP wait, set-site-address, rollback jobs tag, publish-source cleanup; dfda4ef jobs image writable .astro/.vite, find under pipefail; b538c82 site-origin no `url.search`). Local stack rehearsal with the 2026-12-11 dump: images built (web 441 s, jobs 1,051 s), restore 91 s, release 27.5 s, smoke passes except the three page types not yet merged, Caddy probes clean, rate limiter 429 by request ten. Check: 8,369 passed; 13 fails = 1 real (fixed) + lock timeouts + shared timing. Repo-side work merged to main (--no-ff); design amended at merge. Card stays open (final-approval) for provisioning: blocked on Dakota's AWS account/region, domain + DNS, ACME e-mail, SSM-vs-SSH, API keys for the box, budget e-mail. AC1 (staging URL) and AC2 (timer + S3 dump) need the box; AC3 runbook drafted (`docs/research/ec2-staging-runbook.md`).
