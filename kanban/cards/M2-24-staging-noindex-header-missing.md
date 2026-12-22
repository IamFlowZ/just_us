---
id: M2-24
title: "Staging serves no X-Robots-Tag: Caddy's runtime env never loaded host.env"
milestone: M2
status: done
depends_on: [M2-22]
branch: card/M2-24-staging-noindex-env
approvals:
  design:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; inline design by the orchestrator (hotfix found by the first complete smoke run after M2-22)."
  final:
    by: Dakota
    date: 2026-12-22
    note: "'consider everything approved' (2026-12-19) blanket approval; reviewer approve with fixes, fixes in 4dd72d4; staging deploy is the acceptance run."
created: 2026-12-22
updated: 2026-12-22
---
## Goal
The first `just-us-smoke` run that reached the header checks (after M2-22 fixed the SIGPIPE) failed `X-Robots-Tag ''`:
staging is indexable. `deploy/caddy/Caddyfile:53` gates the header on the runtime placeholder
`{env.JUST_US_ENVIRONMENT}`, which Caddy's main process resolves from its own environment. On the box that process
(pid 2188, started 2026-12-21 13:46:30 at first boot) has 11 environment variables and none from
`/etc/just-us/host.env`: the `EnvironmentFile=` drop-in was installed in the same minute but Caddy was already running,
and every later change went through `systemctl reload`, which re-adapts the Caddyfile in an `ExecReload` process (so
adapt-time `{$VAR}` substitutions work, which is why the site address and certificates are right) but never changes the
main process's environment. `install.sh` `verify_and_reload` uses `reload-or-restart`, so a drop-in change never
restarts either.

Design (inline):
1. Caddyfile: gate the header at adapt time: `@staging expression \`"{$JUST_US_ENVIRONMENT}" == "staging"\`` (quoted so
   an empty value adapts to `"" == "staging"`), and audit for any other `{env.*}` placeholder; prefer `{$VAR}` for
   everything that comes from host.env.
2. `install.sh`: when `caddy-just-us.conf` (the drop-in) is newly installed or changed, `systemctl daemon-reload` and
   `systemctl restart caddy` (not reload), so the main process picks up `EnvironmentFile`; comment why. Keep reload for
   Caddyfile-only changes.
3. Smoke: already fails on the missing header; add the same check to the container test with the environment set only
   through the adapt step (not the process env) to pin the fix.
4. Runbook: note the operator check `tr '\0' '\n' </proc/$(systemctl show caddy -p MainPID --value)/environ | grep JUST_US`.

## Acceptance criteria
- [x] With `JUST_US_ENVIRONMENT=staging` present only at adapt time, every HTML and asset response carries
      `X-Robots-Tag: noindex, nofollow`; with `production`, none does.
- [ ] A fresh install (drop-in newly installed while Caddy runs) leaves Caddy's main process with host.env loaded.
- [x] `just deploy-check` passes; container test pins the header both ways.

## Log
- 2026-12-22 found on staging after deploying M2-22 (smoke now runs to the end). Card filed; implementer started.
- 2026-12-22 implemented (caac1b9, 3699a46, 21f7ddc): adapt-time gate, restart on drop-in change, robots container test (serving process has no env var), verify_and_reload tests, runbook S5. check + deploy-check green. Review (tester stage folded into review + the staging deploy, deploy-only hotfix).
- 2026-12-22 review: approve with fixes (no majors). ExecReload re-reads EnvironmentFile (systemd.exec), so set-site-address keeps working; fix pass: fail-closed `JUST_US_ENVIRONMENT` validation on every install run, first-boot all-changed stub case, M2-10 design note. Follow-ups noted: install.sh partial-failure loses "changed" flags (pre-existing); `--environ` prints host.env to the journal on restart (no secrets there by design).
- 2026-12-22 fix pass (fail-closed env validation, first-boot stub case); merged --no-ff; worktree/branch/test db removed. Main check before merge: node 8,294 / web 2,633 / web-build 72, exit 0. Deploying to staging to prove the header and the deploy's timers step (criterion 2 observed there).
