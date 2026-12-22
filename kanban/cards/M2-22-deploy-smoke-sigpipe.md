---
id: M2-22
title: "just-us-deploy dies with SIGPIPE in the smoke step, so the timers are never enabled"
milestone: M2
status: done
depends_on: [M2-10]
branch: card/M2-22-deploy-smoke-sigpipe
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; inline design by the orchestrator (hotfix found during staging acceptance)."
  final:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; tester no majors; reviewer approve with fixes; fixes 49e596c, fe932fc, dec2990 verified by the orchestrator (deploy-check + 264 tools/deploy tests)."
created: 2026-12-22
updated: 2026-12-22
---
## Goal
On the staging box (2026-12-22) `just-us-deploy <sha>` exits 141 after the smoke check prints the legislators PASS line,
so step 10 (`systemctl enable --now` the six timers) never runs. Cause: `just-us-smoke`'s `first_page` runs
`find … | sort | head -n 1` under `set -o pipefail`; for `bills` (4,009 pages) `sort`'s output exceeds the pipe buffer,
`head` exits after one line, `sort` gets SIGPIPE (141), pipefail propagates it through the command substitution and
`set -e` kills the script. Legislators (198 pages) fit in the buffer, which is why it dies exactly there.

Design (inline): move page discovery into a `first_built_page <client_dir> <type>` function in `just-us-lib.sh` that
writes the sorted listing to a scratch file and reads the first line (no early-closing consumer in a pipeline), use it
from `just-us-smoke`, and audit the deploy scripts for the same `| head` / `| grep -q` shapes under pipefail (fix the
same way or `|| true` only where a failure is genuinely acceptable). Regression test in `tools/deploy/` (vitest, spawns
bash): a fake release with 6,000 `bills/**/index.html` files returns the first path with exit 0.

## Acceptance criteria
- [x] `just-us-smoke` completes against a release with > 4,000 bill pages (exit 0 when all checks pass).
- [ ] `just-us-deploy` reaches step 10 and enables the six timers.
- [x] `just deploy-check` (shellcheck) passes; the regression test runs in `just check`.

## Log
- 2026-12-22 found during M2-10 acceptance (deploy exit 141 twice, timers disabled); card filed, implementer started.
- 2026-12-22 implementation done (a73e76d..492bbdb): `first_built_page` via scratch file (+ `LC_ALL=C sort`); TRACE journal grep and `_astro` lookup also moved off early-exit pipes (the TRACE one could turn a match into PASS); www→apex 308 redirect (`WWW_SITE_ADDRESS`, empty for localhost/EC2 names; drops query per M2-09). Box needs `just-us-set-site-address just-us.fyi` again after deploy. check green (node 8,179 / web 2,631 / web-build 72). Moved to testing.
- 2026-12-22 testing done: no blockers/majors; 23 tests added (edge cases, set-site-address, www container test); old pipeline confirmed exit 141 on a 456 KB listing; audit: no deploy pipe producer exceeds 64 KiB. Minors: IP-literal host gets `www.<ip>` (fix in review pass); newline in filename truncates (Astro never emits). check exit 0 (8,202 / 2,631 / 72). Moved to review.
- 2026-12-22 review: approve with fixes (no blockers). Fix pass sent to the implementer: www only for a one-dot apex (no subdomain/IP), encoded `?`/`#`/space in the www and trailing-slash redirects must not become a query (redirect to bare root), tokenisation comment on `WWW_SITE_ADDRESS`, journalctl failure in the TRACE check reports FAIL.
- 2026-12-22 fix pass (apex-only www, odd-path redirect guards on www and trailing slash, tokenisation comment, journalctl failure → FAIL) verified; merged --no-ff as 9d34dad; worktree, branch, test db removed. Deploy to staging next to prove the timers step (criterion 2 stays open until then).
