# EC2 staging runbook (M2-10)

Skeleton written by the implementer on 2026-12-19 from `docs/design/M2-10-deploy-slice-staging.md` §4 and §8.4. The
operator fills in every `OBSERVED:` line on the first provisioning and records deviations inline. Nothing below has
run against AWS yet; the local rehearsal (`just deploy-local-up`) exercises everything except S3, IMDS, systemd and
public TLS.

## 1. What this is

One t4g.medium in one CloudFormation stack (`deploy/aws/staging-stack.yaml`): Postgres, the web server and every job
run in Docker (`deploy/Dockerfile`, images `just-us-web` and `just-us-jobs`); Caddy, Docker, the AWS CLI and `just`
are host packages. Caddy serves the static release from `/srv/just-us/site/current/client` and proxies only
`/lookup/results` to Node on 127.0.0.1:4321. systemd timers run the ingests, `qa`, the site release and the nightly dump
to S3. Logs stay in journald; `just-us-status` is the one command a human reads.

### Blocking inputs

Every placeholder lives in `deploy/inputs.env`. Change it there, commit, publish, deploy.

| # | Input | Placeholder in use | Variable | OBSERVED (value actually used) |
|---|---|---|---|---|
| 1 | AWS account and a laptop identity that can create a stack | none: provisioning blocks | `AWS_PROFILE` (laptop shell) | |
| 2 | Region | `us-east-2` | `AWS_REGION` | |
| 3 | Domain, registrar, DNS | EC2 public DNS of the Elastic IP | `SITE_ADDRESS` | |
| 4 | ACME contact e-mail | none, so `tls internal` | `ACME_EMAIL`, `CADDY_TLS` | |
| 5 | SSH key or SSM only | SSM only | `KEY_PAIR_NAME`, `SSH_CIDR` (both empty) | |
| 6 | API keys for the box | the laptop's keys; federal at 2,000/hour | typed into `just-us-write-secrets`; `FEDERAL_RATE` | |
| 7 | Staging database name | `justus_production` | `JUST_US_DATABASE` | |
| 8 | One box or two | one | `STACK_NAME` | |
| 9 | Code delivery | git bundle in S3 | `DEPLOY_BUCKET` (empty = `just-us-staging-<account>`) | |
| 10 | Budget alarm e-mail | none | `BUDGET_EMAIL` | |

System of record (Dakota, 2026-12-19): once the box runs timers, it is the system of record. The laptop stops
scheduled or production ingests and pulls `dumps/daily/` when it needs production data. Open States' 250/day is shared
by any process using the same key.

## 2. Laptop prerequisites

- AWS CLI v2 and the Session Manager plugin (operator only), signed in: `aws configure sso`, then `export AWS_PROFILE=…`.
- Docker (Colima here). `just deploy-check` must pass: shellcheck, cfn-lint, `caddy validate`, compose config.
- Optional rehearsal: `just deploy-images`, then `just deploy-local-up` (restores the newest `.claude/dumps` file into
  a separate local stack and runs the smoke check at https://localhost:8443); `just deploy-local-down --volumes` resets it.

## 3. From nothing

1. Laptop: `just deploy-check`.
2. Laptop: `deploy/laptop/stack.sh` (no argument) creates the bucket, role, instance profile and security group, and no
   instance; it pins the current Ubuntu 24.04 arm64 AMI. Every run goes through a change set: on an update, parameters
   not given keep their previous values, and a change set that would remove or replace the instance, its Elastic IP or
   the bucket is refused unless `--allow-replace` is passed. The instance, the Elastic IP and the root volume are also
   retained if the stack is deleted. OBSERVED: stack outputs.
3. Laptop: `just deploy-publish HEAD` prints the sha and uploads `source/<sha>.bundle`. Then upload the seed dump:
   `aws s3 cp .claude/dumps/<newest>.dump s3://<bucket>/seed/ --sse AES256`.
4. Laptop: `deploy/laptop/stack.sh source/<sha>.bundle` launches the instance and the Elastic IP. First boot
   (`deploy/install/user-data.sh`) installs the aws-cli snap, verifies and clones the bundle into `/srv/just-us/src`, and
   runs `deploy/install/install.sh` (Docker and Caddy apt repos with pinned key fingerprints, checksummed `just`, dirs,
   units, swap, `systemd-analyze verify`, `caddy validate`; enables only `just-us-imds-guard` and `caddy`).
   First boot waits (up to 10 minutes) until the Elastic IP is associated, so `SITE_ADDRESS` is
   seeded with the Elastic IP's DNS name, not the temporary one. Wait for
   `/var/lib/just-us/first-boot.done` (`aws ssm start-session --target <instance-id>`, then
   `sudo tail -f /var/log/just-us-first-boot.log`). Then check `grep SITE_ADDRESS /etc/just-us/host.env`
   against the stack output `PublicDnsName`; if they differ (or first boot gave up waiting), run
   `sudo just-us-set-site-address <PublicDnsName>` and, after a give-up, `sudo /srv/just-us/src/deploy/install/install.sh`.
   OBSERVED: first-boot duration.
5. SSM session: `sudo just-us-write-secrets` (prompts for the two API keys without echo, generates both database
   passwords, writes `/etc/just-us/{jobs,web,postgres}.env` 0600).
6. SSM session: `sudo just-us-set-site-address` (defaults to the instance's public hostname; install.sh already seeded
   it when input 3 was empty).
7. SSM session: `sudo just-us-deploy <sha> --restore-from seed/<file>.dump`. It converges, builds both images, restores
   (`just-us-restore`: reader role first, refuses an existing database, `pg_restore --exit-on-error
   --single-transaction`), migrates, creates the web role from a SCRAM verifier, forces a release, smoke-checks and
   enables the eight timers. OBSERVED: image build minutes, restore seconds, release `durationMs`.
8. Acceptance: section 5.

## 4. TLS

Before a domain exists, staging serves the EC2 name with Caddy's internal CA (`CADDY_TLS=internal`; browsers warn; the
smoke check and probe take `--insecure`).

Let's Encrypt trial for the EC2 name (S10): in `/etc/just-us/host.env` set
`ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory`, `ACME_EMAIL=<real address>`, `CADDY_TLS=<same
address>`; `sudo systemctl reload caddy`; `journalctl -u caddy | grep -E 'certificate obtained|could not get
certificate'`; `curl -kvI https://<name> 2>&1 | grep issuer`. Staging issuer → switch `ACME_CA` to production, reload,
confirm a trusted issuer. Refused → record the error verbatim and return to `CADDY_TLS=internal`.
OBSERVED: outcome.

Adding a domain later: A record → Elastic IP; `sudo just-us-set-site-address <domain>`; staging CA first as above;
then `sudo just-us-site-release --force` because the origin changed (`allowedDomains` and canonical URLs are built in).

## 5. Acceptance checklist

`$O` is `SITE_ORIGIN`. Add `--insecure` / `-k` while `CADDY_TLS=internal`.

| # | Check | Pass | OBSERVED |
|---|---|---|---|
| S1 | `just-us-smoke "$O" /srv/just-us/site/current` | every page type 200 `text/html` `no-cache`; `/_astro/*` immutable | |
| S2 | `curl -sI $O/legislators/<slug>/` and `curl -sI $O/legislators/<slug>` | 308 to the slashless URL; slashless 200, no redirect | |
| S3 | `curl -s -o /dev/null -w '%{http_code}' $O/no-such-page` | 404 with the site's `404.html` | |
| S4 | `curl -si -X POST "$O/lookup/results?address=1%20Nonexistent%20Fixture%20Way" -d x=` | 303 `Location: /lookup`; `just-us-logs --web --since -5min` shows no new line | |
| S5 | headers on `/` and on one `/_astro/*` asset; then Caddy's own environment: `sudo cat /proc/$(systemctl show caddy -p MainPID --value)/environ \| tr '\0' '\n' \| grep JUST_US` (`sudo` on `cat`: a `<` redirect would run unprivileged and `environ` is root-only) | HSTS, nosniff, Referrer-Policy, X-Frame-Options, CSP, `X-Robots-Tag: noindex, nofollow`, no `Server`; the main process lists `JUST_US_ENVIRONMENT=staging` (host.env loaded by the drop-in). An empty list means Caddy was started before the drop-in existed and only ever reloaded: `sudo systemctl daemon-reload && sudo systemctl restart caddy`. The header itself no longer depends on it (it is fixed when the Caddyfile is adapted, M2-24) | 2026-12-22: `X-Robots-Tag` missing on staging (smoke `X-Robots-Tag ''`); Caddy's main process had no host.env variables; fixed by M2-24 |
| S6 | `just-us-rate-limit-probe "$O" --count 1` | 200 and `Cache-Control: no-store`; one `address lookup request finished` line with `outcome`, no address | |
| S7 | **Shared-bucket and spoofed X-Forwarded-For (M2-09 §6.1).** Source A = the laptop; source B = the instance itself (curl to its own public name: hairpin through the internet gateway, source = the Elastic IP) or CloudShell. From A `just-us-rate-limit-probe "$O" --count 11`; then from B `--count 1`; then from A `just-us-rate-limit-probe "$O" --count 1 --spoof <B's public IP>` (sends `X-Forwarded-For: <B's IP>`) | A: ten 200 then 429; B's first request 200; A's spoofed request 429 (Caddy replaced the header, so it counted against A); `just-us-logs --web` has no loopback warning | |
| S8 | `sudo systemctl start just-us-ingest-indiana.service`, then wait for natural ticks (federal hourly :17, Indiana 06:30) | `just-us-status`: runs succeeded; `site release finished` with `decision` build or skip as data dictates; web restarted only on build | OBSERVED 2026-12-22: Indiana run succeeded (session 2027 live, 81 bills) and triggered a release. Federal hourly runs at 16:18 and 18:18 were each killed at `TimeoutStartSec=2h` inside the bills step: the seed dump's last federal watermark was 2026-10-02, so the feed since 2026-10-01 marked ~3,000 tracked bills for refresh (≈ 5 requests each at `FEDERAL_RATE=2000` ≈ 320 bills/h ≈ 9 h). Progress persists per bill (`detail_fetched_at`), so the backlog drained in two runs: the 16:18 run was killed at 2 h, the 18:18 run succeeded at 20:16 (watermark 2026-12-22 20:06) and the 20:17 run took 27 min; one `critical` unit-failed alert in total. Steady-state hourly volume is far smaller. **After restoring a dump older than a day, run `sudo just-us-job ingest federal --hydrate --rate 4500` once by hand before relying on the timer** (the key allows 5,000/h; nothing else uses it on the box). |
| S9 | `sudo systemctl start just-us-dump.service`; `aws s3 ls s3://$DUMPS_BUCKET/dumps/daily/` | object listed, size equals the local file, `.uploaded` marker in `/var/lib/just-us/dumps` | |
| S10 | TLS trial (section 4) | staging issuer, then production; or the refusal recorded | |
| S11 | Caddy log privacy: from A, `sudo docker compose --project-directory /srv/just-us/compose -f /srv/just-us/compose/compose.yml -f /srv/just-us/compose/compose.staging.yml stop web`, POST `/lookup/results`, start web; `openssl s_client -connect <host>:443 </dev/null` | `journalctl -u caddy --since -10min` has neither A's IP nor `/lookup/results`; the 503 page came with `Retry-After` | |
| S12 | `sudo just-us-site-rollback`, then `sudo just-us-site-release` | previous release served; the timer run logs `skip held`; `sudo just-us-deploy <same sha>` clears it | |
| S13 | Sizing: `release-site`'s `durationMs`; `docker stats --no-stream` during a forced build; `free -m` | recorded (decides t4g.small vs medium for production) | |
| S14 | IMDS guard: `sudo docker compose … --profile jobs run --rm --entrypoint node jobs -e "fetch('http://169.254.169.254/latest/api/token',{method:'PUT'}).then(()=>process.exit(1),()=>process.exit(0))"`; as root `aws sts get-caller-identity` | container refused (exit 0); host call succeeds | |
| S15 | Access-log privacy (M2-25). S1's smoke check, run with `sudo` and `JUST_US_DATABASE` set (`set -a; . /etc/just-us/host.env`), ends with it. Then `sudo tail -n 3 /var/log/caddy/access.log`; `sudo ls -la /var/log/caddy /srv/just-us/state/page-view-logs`; after the next 00:20 UTC, `sudo just-us-status` | three S15 passes: the log grew, holds no address, IP or request field, and `page_views_daily` holds none; lines have only Caddy's own fields plus `page_type`, `page_path`, `method`, `referrer_host`; directories `caddy:caddy` 0750 and uid 1000 0700; `page_views:<day>` succeeded and no `access-*` file is left | |

## 6. Daily operation

- `sudo just-us-status`: timers, failed units, operational events of the last 24 h, current release and `HOLD`, newest
  S3 dumps, last ten `ingest_runs`, disk and swap.
- `sudo just-us-logs --events --since -7d`; `--unit ingest-federal`; `--web`; `--postgres`; `--caddy`.
- One-off jobs: `sudo just-us-job ingest indiana`, `sudo just-us-job qa`.
- Monday after 07:00 Indianapolis: on the laptop, run `just digest`. It lists the stored weeks and prints the newest;
  `just digest 2026-W52` prints one week. Weeks are Monday to Sunday UTC, kept 400 days. If last week is missing, nothing
  alerts you: over SSM run `systemctl status just-us-digest.service` and `sudo just-us-logs --unit digest`, then
  `sudo systemctl start just-us-digest.service` (same week). `sudo just-us-digest --dry-run` prints without uploading;
  `--force` replaces a stored week.
- Unit failure meanings (each also writes a `unit-failed` operational event under `just-us-alert`):

| Unit | Exit | Meaning | Action |
|---|---|---|---|
| ingest-federal | 3 | item failures (treated as success; holds retry next hour) | none unless repeated |
| ingest-federal | 1, 2 | run failed / invalid usage | read `just-us-logs --unit ingest-federal` |
| ingest-indiana(-full) | 75 | Open States daily quota stop | wait for the UTC day; check nothing else uses the key |
| qa | 3 | data-quality findings | read `just-us-job qa` |
| site-release | 1 | build failed, sanity check refused the release, or web unhealthy after 60 s | current release stays; read the unit log |
| fold-page-views | 1 | a rolled log could not be folded (`INGEST_ACCESS_LOG_FORMAT`: the Caddyfile and `PAGE_TYPES` disagree) or the database failed; files stay in `/srv/just-us/state/page-view-logs` and the next run retries them | read `just-us-logs --unit fold-page-views`; rerun `sudo systemctl start just-us-fold-page-views.service` |
| dump | 1 | upload failed or size mismatch; the local file is kept | rerun `sudo systemctl start just-us-dump.service` |
| digest | 1 | rendering or upload failed (nothing stored), or the digest was stored with a section "Not available" (its alerts are listed again next week) | read `just-us-logs --unit digest`; fix, then rerun, with `sudo just-us-digest --force` if the week is already stored |

> **The aws CLI is a snap.** snap-confine revokes inherited file descriptors that point at host files, so
> `aws … > file` writes nothing and exits 0 (kernel log: `apparmor="DENIED" operation="file_inherit"`). Capture its
> output through a pipe (`aws … | cat > file`) or `$(…)`; reading a file by path (`aws s3 cp file s3://…`) works.
> Found by the first digest dry run, 2026-12-28.

## 7. Deploy a new revision, roll back, restore drill

> **Timers added by a revision are enabled only on the next deploy.** `just-us-deploy` reads its `TIMERS` list when it starts, before converge installs the new script, so a timer that first appears in a revision is not enabled by that revision's deploy. Enable it by hand (`sudo systemctl enable --now <timer>`) or deploy again. Observed 2026-12-28 with `just-us-fold-page-views.timer`.

- Deploy: laptop `just deploy-publish <ref>` → box `sudo just-us-deploy <sha>`. If a timer's site release holds the
  lock, the deploy's forced release (and a rollback) waits up to 10 minutes and fails loudly rather than reporting the
  old release as deployed. It takes a predeploy dump first
  (`dumps/predeploy/`), then migrates; migrations are additive within a milestone.
- First rollout of the weekly digest (M2-26), in this order: (1) laptop `deploy/laptop/stack.sh`, or the upload gets
  AccessDenied; expect changes to `Bucket` and `InstanceRole` only, no replacement; (2) deploy, then `sudo systemctl enable
  --now just-us-digest.timer` (see the note above); (3) `sudo just-us-digest --dry-run`, then `sudo systemctl start
  just-us-digest.service`.
- Rollback: `sudo just-us-site-rollback [<release-name>]` pins an older release and its image, writes `HOLD`; the next
  `just-us-deploy` clears it. Data is never rolled back by this; restore a predeploy dump into a new name instead.
- Restore drill: `sudo just-us-restore dumps/daily/<file>.dump --database justus_restore_check`, compare `bills`/`votes`
  counts with `just-us-status`, then the operator drops `justus_restore_check` by hand. OBSERVED: drill date and counts.

## 8. Disaster recovery

Terminate the instance (or lose it), then `deploy/laptop/stack.sh source/<sha>.bundle` again (the bucket is retained),
steps 5–7 of section 3 with `--restore-from dumps/daily/<newest>.dump` instead of `seed/`.

## 9. Teardown

Emptying the bucket is an operator decision (it holds the only off-box backups). Then
`aws cloudformation delete-stack --stack-name just-us-staging --region us-east-2`; the bucket has `DeletionPolicy:
Retain` and must be removed separately.

## 10. Costs

Design §8.6: about $30.6/month on-demand in us-east-2 (t4g.medium $24.53, gp3 30 GiB $2.40, public IPv4 $3.65, S3
cents). OBSERVED: first month's bill.
