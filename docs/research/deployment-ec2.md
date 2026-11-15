# M2-02: EC2 deployment shape and cost

Researched 2026-11-15 (card M2-02). Nothing was provisioned. Labels: **verified live** (command run or URL
fetched today, with the source), **from docs** (URL), **estimated** (arithmetic or judgement, inputs stated).
Region used for prices: **us-east-2 (Ohio)**, the nearest to Indiana. us-east-1 matches to within 0.5% for every
instance priced here.

## 1. Summary

- **Recommended shape (priced below): one `t4g.medium` (2 vCPU Graviton, 4 GiB), 30 GiB gp3, one public IPv4, one S3
  bucket.** On-demand about **$30.6/month**, 1-year no-upfront about **$21.5/month**. The smaller `t4g.small` (2 GiB)
  is $18.4 / $13.8 and is the floor, not the comfortable choice (see 2.1).
- Prices are the AWS Price List bulk files for us-east-2 (published 2026-11-14 for EC2, 2026-11-09 for S3): verified live.
  `t4g.medium` on-demand $0.0336/h, 1-yr standard no-upfront $0.0211/h; gp3 $0.08/GB-month; snapshot $0.05/GB-month;
  public IPv4 $0.005/h ($3.65/month); S3 Standard $0.023/GB-month.
- ARM (Graviton) is about 19% cheaper than x86 at equal memory (`t4g.medium` $0.0336 vs `t3.medium` $0.0416 on-demand).
  Compatibility is verified live for the pieces checked: `postgres:17-alpine` publishes `linux/arm64/v8`; Node 24 LTS
  (v24.22.3, 2026-11-10) and `just` 1.59.0 publish aarch64 Linux builds; `package-lock.json` already lists linux-arm64
  variants of biome, rolldown and typescript. Native dependencies of the not-yet-written `web` package are unchecked.
- Database is small: dumps are 7.7 / 12.4 / 12.8 MB gzipped (2026-10-02, 2026-10-02, 2026-11-07); backfill doc table
  sizes sum to about 77 MB for tables listed, the card's "~1 GB uncompressed" is an upper working figure. Disk is
  dominated by OS, Docker images and node_modules, not data. 30 GiB is ample for Indiana; gp3 grows online, never shrinks.
- Backups to S3 cost cents: 30 daily dumps of 13 MB is 0.4 GB, about $0.01/month. At 50x data (50 states) still under $1.
- Caddy gives automatic Let's Encrypt/ZeroSSL certificates with no scripts; it needs ports 80/443 reachable and a
  persistent writable data directory. nginx needs certbot plus a renewal timer.
- Logs: pino writes JSON to stdout; under systemd that lands in journald. A human reads it with `journalctl`.
  CloudWatch Logs ingestion is $0.50/GB (verified live), so a few hundred MB/month is cents; the agent itself is free.
- Secrets: a root-only `EnvironmentFile` works with the current `justfile` unchanged (verified live: `just` does not
  override variables already in the environment with `.env` values). SSM Parameter Store standard parameters have no
  storage charge (from docs) but add an instance role, a fetch step and a failure mode.
- **What breaks first under a spike** (estimated, nothing is built yet): the dynamic address-lookup route, not the
  static pages. It is a single Node process that makes an outbound Census Geocoder call (~0.3 s) per request, on a
  burstable CPU; the Census is the shared, unthrottle-able dependency. Static pages served by Caddy from disk are
  cheap on any size here.
- Cheap mitigation: CloudFront in front of the static paths. Its flat-rate Free plan lists 1M requests and 100 GB
  at $0/month with "no overage charges" (from docs); PAYG US rates are $0.085/GB first 10 TB and $1.00 per million
  HTTPS requests (verified live from the price list).
- Gap that touches the card: `just build` does not exist (the justfile has no build recipe; the repo runs sources
  with tsx and has no `web` package yet). The deploy flow needs a build step only for Astro.
- SES (M4): new accounts start in a sandbox (200 messages/24 h, 1/s, verified recipients only); production access
  request has a 96-hour first response; $0.10 per 1,000 emails; a dedicated IP is $24.95/month and AWS recommends
  shared IPs for low or irregular volume.

## 2. Findings per question

### 2.1 Instance family, size, ARM vs x86, pricing, disk, monthly cost

**Workload (from repo docs and files read, plus estimate).** Postgres 17 in Docker (`postgres:17-alpine`, compose
publishes 5433; `pgdata` named volume); Node 24 running the ingest CLI (via tsx, no build step) and the Astro web
process; Caddy; one-off Astro static build. Ingest is bursty: federal incremental took 5 s to 7 min per run
(backfill-2026-10.md F-1..F-3) but the full federal first sync took about 3 h 50 min; both are I/O and rate-limit
bound, not CPU bound. Data: dump 12.8 MB gz (2026-11-07); largest tables vote_positions 22 MB, bill_actions 18 MB,
votes 16 MB, bills 12 MB.

**Instance prices (us-east-2, Linux, shared tenancy, per hour). Verified live 2026-11-15** from
`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/us-east-2/index.json`
(publicationDate 2026-11-14T01:29:26Z); the same numbers appear in `https://instances.vantage.sh/instances.json`
(aggregator, 2026-11-15), which also supplied vCPU/memory.

| Instance | vCPU | GiB | On-demand $/h | 1-yr standard no-upfront $/h |
|---|---:|---:|---:|---:|
| t4g.small | 2 | 2 | 0.0168 | 0.0105 |
| t4g.medium | 2 | 4 | 0.0336 | 0.0211 |
| t4g.large | 2 | 8 | 0.0672 | 0.0421 |
| t3.medium (x86) | 2 | 4 | 0.0416 | 0.0261 |
| m7g.medium (fixed CPU, ARM) | 1 | 4 | 0.0408 | 0.0270 |

**Fit (estimated; no measurement was possible because the web package does not exist).**
- 2 GiB (`t4g.small`): Postgres with a ~1 GB database plus Node ingest, Caddy, Docker daemon and the OS leaves little
  margin, and an Astro build over a few thousand static pages runs on the same box. Swap would be needed. Feasible for
  staging, tight for production.
- 4 GiB (`t4g.medium`): room for Postgres `shared_buffers` ~1 GB, a Node process, and a build, without swap. This is
  the smallest size with margin; it is the recommended candidate.
- Burstable credits (from docs, https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-performance-instances-unlimited-mode-concepts.html):
  T4g launches in `unlimited` mode by default; sustained use above baseline is billed per surplus vCPU-hour (the doc's
  worked table lists $0.05/vCPU-hour for Linux). Baseline per vCPU (estimated from AWS's credit table, not fetched
  today): about 20% for small/medium, 30% for large. Hourly ingest at under 10 s plus a build of a minute or two is
  well below baseline; a sustained backfill (3 h 50 min) or a traffic spike is where surplus charges would appear.
  `m7g.medium` (fixed CPU, 1 vCPU) is the non-burstable alternative at 21% more than `t4g.medium` with half the vCPUs.
- ARM vs x86: ARM is 19% cheaper at equal memory. Verified live today: `docker manifest inspect postgres:17-alpine`
  lists `linux/arm64/v8`; `https://nodejs.org/dist/index.json` lists v24.22.3 (LTS "Krypton", 2026-11-10);
  `https://api.github.com/repos/casey/just/releases/latest` lists `just-1.59.0-aarch64-unknown-linux-musl.tar.gz`;
  `package-lock.json` contains `@biomejs/cli-linux-arm64`, `@rolldown/binding-linux-arm64-gnu`,
  `@typescript/typescript-linux-arm64`. Unchecked: native modules the Astro/web package will add (for example an image
  library), `pg`/Drizzle driver (pure JS in the current lock, not re-verified).
- 1-year no-upfront is 37% below on-demand for `t4g.medium` (0.0211 vs 0.0336) and locks the family for 12 months.
  Staging (M2-10) before production (M5) argues for on-demand until the shape is settled; a Savings Plan was not priced.

**EBS (gp3).** Verified live: $0.08/GB-month, snapshots $0.05/GB-month (same price-list file). gp3 includes 3,000 IOPS
and 125 MB/s at no extra charge (from docs, https://aws.amazon.com/ebs/pricing/, "free baseline performance of 3,000
provisioned IOPS ... and 125 provisioned MB/s"). Sizing (estimated): OS about 4-8 GiB, Docker images ~1 GiB,
`node_modules` ~1 GiB, repo and build output < 1 GiB, a plain-SQL scratch restore in the volume ~ 1 GiB uncompressed.
30 GiB leaves ~20 GiB for Postgres; a 50-state database at 50x the Indiana-only size would be tens of GB and a
volume resize (online, grow-only) is the answer then, not a day-one size.

**Monthly cost (730 h, us-east-2; compute and EBS verified live, totals are arithmetic).**

| Line | A: t4g.small | B: t4g.medium (recommended) | C: t3.medium (x86) |
|---|---:|---:|---:|
| Compute on-demand | $12.26 | $24.53 | $30.37 |
| Compute 1-yr no-upfront | $7.67 | $15.40 | $19.05 |
| EBS gp3 30 GiB | $2.40 | $2.40 | $2.40 |
| Public IPv4 ($0.005/h) | $3.65 | $3.65 | $3.65 |
| S3 dumps (about 0.4 GB, 30 retained) | ~$0.01 | ~$0.01 | ~$0.01 |
| **Total on-demand** | **~$18.3** | **~$30.6** | **~$36.4** |
| **Total 1-yr no-upfront** | **~$13.8** | **~$21.5** | **~$25.1** |

Not in the table: outbound data beyond the first 100 GB/month (S3 page: "first 100GB per month" free; the per-GB rate
beyond it, $0.09/GB, is from memory and not verified today); optional CloudWatch Logs ($0.50/GB ingested, $0.03/GB-month
stored, verified live from the AmazonCloudWatch price list 2026-11-04); optional EBS snapshots ($0.05/GB-month of
stored data); Route 53 hosted zone and domain (not priced); SES (section 2.8). `t4g.large` (8 GiB) for headroom later
is $49.06 on-demand / $30.73 1-yr compute only.

### 2.2 Backups: `pg_dump | gzip` to S3

- Existing routine (from `docs/research/backfill-2026-10.md`): plain SQL, gzip, outside the Docker volume. The doc
  records the **restore** command and sizes but **not the dump command itself**: restore is
  `docker exec just_us_postgres createdb -U justus <db> && gzip -dc <file> | docker exec -i just_us_postgres psql -U justus -d <db>`.
  The dump counterpart is not written down anywhere in the files read (gap).
- A dump runs against a live database: `pg_dump` takes a consistent MVCC snapshot, so a running ingest does not
  corrupt it (from Postgres docs, general behaviour; not re-tested today).
- Size: 7.7 MB (2026-10-02 Indiana only), 12.4 MB (2026-10-02 full), 12.8 MB (2026-11-07). Growth with daily ingest
  is slow; the largest tables hold `raw jsonb` about half their size (backfill doc).
- S3 cost (verified live, us-east-2 price list 2026-11-09): Standard $0.023/GB-month first 50 TB; Standard-IA
  $0.0125/GB-month; PUT/POST/LIST $0.000005 each ($0.005 per 1,000). 30 daily 13 MB dumps is 0.4 GB, one PUT per day:
  about $0.01/month. At a 50x database (650 MB per dump) 30 dumps is ~20 GB, about $0.45/month.
- Retention mechanism: an S3 lifecycle rule on a prefix with expiration days (from docs, general S3 behaviour), for
  example daily dumps under `daily/` expiring at a set age and a copy under `monthly/` kept longer. The ages are an open
  decision. Standard-IA has a 128 KB minimum object size and 30-day minimum storage (from memory, not fetched);
  irrelevant at these sizes.
- Instance role scope (from docs of IAM, general): `s3:PutObject` on the bucket prefix; a read role for the restore
  drill. Bucket default encryption (SSE-S3) and Block Public Access are default on new buckets (from memory).
- **Restore drill (outline, estimated):** fetch the newest object with `aws s3 cp`, `createdb` a scratch database,
  `gzip -dc | psql`, compare row counts against production (the 2026-10-02 verification compared bills, votes, positions,
  actions, ingest_runs, migrations) and run `just qa` against it, drop the scratch database. Dump import of 12.8 MB
  ran in the existing verification; wall time was not recorded in the backfill doc (gap).
- Single point of failure (plan table accepts it): recovery is new instance, restore the latest dump. An hourly
  ingest means up to a day of data loss on daily dumps, which a re-ingest repairs (ingestion is idempotent and
  `--since` is watermark-based). EBS snapshots via Data Lifecycle Manager are an optional second layer at $0.05/GB-month.

### 2.3 TLS and reverse proxy: Caddy vs nginx

- **Caddy** (from docs, https://caddyserver.com/docs/automatic-https, fetched 2026-11-15): automatic HTTPS for any
  domain named in the config; ACME HTTP challenge (port 80) and TLS-ALPN (port 443) enabled by default; DNS records must
  point at the server and ports 80/443 must be reachable; certificates renew automatically ("retries once, then tries
  the next challenge type, then the next issuer (Let's Encrypt, then ZeroSSL)", backoff of at most a day for up to 30
  days); state lives in the data directory, which must be writable and persistent; use the Let's Encrypt staging
  endpoint when experimenting (production rate limits can block "for up to a week").
- **nginx** (from general knowledge, not fetched): TLS needs a separate ACME client (certbot) with its own timer and
  reload hook; no automatic redirect or cert logic in nginx itself.
- Fit: a few lines of `Caddyfile` cover static `file_server`, `reverse_proxy` to the Node process, gzip/zstd. Caddy has
  no distro package on Amazon Linux 2023 (to be confirmed); Ubuntu publishes a Caddy apt repository (from memory; not
  verified today).
- If CloudFront is later placed in front, the origin certificate/ACME flow changes (CloudFront origin connects to the
  instance over HTTPS; HTTP-01 still works if port 80 stays open).

### 2.4 systemd units and timers, logging

Existing commands (justfile read today): `just ingest <args>` runs
`node --conditions=development --import tsx packages/ingest/src/cli.ts "$@"`; `just qa` runs
`... packages/ingest/src/cli.ts qa`; `just db-migrate`, `just db-seed`. Known cadence from the backfill doc: hourly
federal (7 scopes) and daily Indiana (3 scopes), about 170 `ingest_runs` rows/day. Open States default tier is
10/min, 250/day (CLAUDE.md), the Congress.gov key 5,000/hour; the federal incremental run used about 120 requests.

Outline of units (estimated; all `Type=oneshot`, `WorkingDirectory` the checked-out tag, `EnvironmentFile` the secrets file):

| Unit | Runs | Timer |
|---|---|---|
| `just-us-ingest-indiana.service` | `just ingest indiana ...` | daily `OnCalendar=`, `Persistent=true`, `RandomizedDelaySec` |
| `just-us-ingest-federal.service` | `just ingest federal --congress 119 ...` | hourly |
| `just-us-qa.service` | `just qa` | after ingest or daily |
| `just-us-dump.service` | `pg_dump | gzip | aws s3 cp -` | daily |
| `just-us-rebuild.service` | Astro build, swap output directory | `OnSuccess=` of an ingest, or its own timer |
| `OnFailure=` unit | notification | all of the above |

Facts and cautions:
- A oneshot service that is still active is not started a second time by its timer (from systemd docs, general
  behaviour; not tested). The first federal sync took about 3 h 50 min, so an hourly federal timer would collide with a
  backfill; incremental runs took 5 s to 7 min.
- `OnSuccess=` needs systemd 249+ (from memory). Not verified for the chosen OS image.
- Rebuild frequency: hourly ingest implies up to 24 rebuilds/day unless the rebuild is gated on "something changed".
  Whether the ingest CLI exposes a changed/unchanged signal in its exit code was not examined. Build duration is
  unknown (no web package yet).
- `just` on the server must be installed (aarch64 musl release exists, verified). The units may call `node ... cli.ts`
  directly to skip `just`.
- `just` + `.env` interplay (verified live 2026-11-15 with `just 1.58.0`: `FOO=fromenv just x` printed `fromenv` with a
  `.env` holding `FOO=fromfile`): environment variables set by systemd's `EnvironmentFile` win over a `.env`.
- **Logs.** pino JSON to stdout is captured by journald per unit. Persistent storage needs `/var/log/journal` (or
  `Storage=persistent`) and a size cap (`SystemMaxUse=`) (from systemd docs, general). A human reads
  `journalctl -u <unit> -o cat | jq` (estimated). CloudWatch Logs ingestion is $0.50/GB, storage $0.03/GB-month
  (verified live, price list publicationDate 2026-11-04); the agent has no charge of its own (from memory). Log volume
  of the ingest at `LOG_LEVEL=info` was not measured (gap). M1-12 added an operational-event hook that emits log lines
  (`operational event`, warn/error); a CloudWatch metric filter or any alert on those lines is a M5 item (plan §M5).

### 2.5 Secrets

Keys needed (`.env.example` read today): `CONGRESS_API_KEY`, `OPENSTATES_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_URL`
(`LOG_LEVEL`). Later: email provider credentials.

| Option | Cost | Mechanics | Failure modes |
|---|---|---|---|
| Root-only `.env` / systemd `EnvironmentFile` (mode 0600/0640) | $0 | copied at provision; `just` reads it or systemd injects | rotating a key means editing a file by ssh; the file lives on the EBS volume |
| SSM Parameter Store SecureString | Standard parameters have no storage charge and free API interactions at standard throughput (from docs, https://aws.amazon.com/systems-manager/pricing/); advanced parameters $0.05/month each | instance role with `ssm:GetParametersByPath`; a fetch step writes `/run/...` (tmpfs) at boot or per unit | IAM role + KMS key to configure; the default `aws/ssm` key being free is not stated on the fetched page (from memory only) |

- Node runs on the host, not in Docker, so the instance role is reachable with default IMDSv2 hop limit 1 (estimated;
  a container would need hop limit 2).
- The S3 dump needs an instance role either way. The role is the only way to avoid an access key on disk.
- Compose currently hard-codes `POSTGRES_PASSWORD: justus` and publishes 5433 on the host (docker-compose.yml read today);
  a production compose file would need a different password and no public port publication (security group closed to
  5433 by default; flagged because Docker-published ports bypass host firewalls like ufw).

### 2.6 Deploy flow from a tagged `main`

- Current repo facts: no build step for TypeScript (tsx runs sources, `engines.node >=24 <25`); `npm ci` via `just install`;
  `just check` for verification. **No `just build` recipe**, no `web` package, no Astro dependency yet.
- Option 1 (estimated): ssh, `git fetch --tags && git checkout <tag>`, `npm ci`, `just db-migrate`, Astro build into a
  new directory, swap a symlink, restart the Node unit, `systemctl reload caddy`. Simple, no registry, rollback is
  checking out the previous tag. Brief interruption during restart is accepted by the card.
- Option 2: container image per tag, needs a registry (ECR storage $0.10/GB-month, from memory, not verified) and a build
  host or CI; extra moving parts for a single instance. The ingest CLI uses the repository checkout and tsx, so an image
  would carry the whole workspace.
- Node 24 install: official tarball `linux-arm64` (nodejs.org) or a distro/NodeSource package. Package availability of
  Node 24 on Amazon Linux 2023 was not checked (gap).
- Docker on the instance: Docker engine and the compose plugin (the justfile falls back from `docker-compose` to
  `docker compose`). OS image (Amazon Linux 2023 vs Ubuntu 24.04) was not decided or compared.
- Migrations: `just db-migrate` applies `DATABASE_URL`; run once per deploy; production dumps should precede a
  migration run (estimated).

### 2.7 What breaks first under a traffic spike

Estimated from architecture, not load-tested (no pages exist yet):
1. **The address-lookup route** (SSR, outbound to the Census Geocoder at ~0.3 s per call): bounded by one Node
   process and by the Census service; M2 plan §M2-10 already mentions rate limiting per client to protect the Census.
2. **CPU credits on a burstable instance**: sustained load pushes CPU past the baseline; in `unlimited` mode the
   instance keeps running and bills surplus credits ($0.05 per vCPU-hour in the doc's example), in `standard` mode
   it is throttled.
3. **Postgres connections and memory** if every page view queries the database rather than reading static output.
4. **Outbound transfer** is only a cost, not a failure: first 100 GB/month free; a 100 KB gzipped page times a
   million views is about 100 GB (estimated).
5. Caddy serving static files from disk is the last to fail on this hardware.

Cheap mitigation: CloudFront in front of static paths with a long TTL and invalidation after rebuild.
- Flat-rate plans (from docs, https://aws.amazon.com/cloudfront/pricing/, 2026-11-15): Free $0/month with 1M requests
  and 100 GB, Pro $15/month with 10M requests and 50 TB, "No overage charges". What happens at the Free plan's cap
  (throttle or block) was not stated on the page (gap).
- Pay-as-you-go US rates (verified live, `.../AmazonCloudFront/current/index.json` price list): $0.085/GB first 10 TB,
  $0.0000075 per HTTP request ($0.75 per million), $0.000001 per HTTPS request ($1.00 per million). Whether a
  pay-as-you-go always-free allowance still exists was not confirmed (the fetched page described only flat plans).
- CloudFront adds a second certificate path (ACM in us-east-1) and a cache-invalidation step to the rebuild unit.

### 2.8 SES path for Milestone 4 (noted only)

- Sandbox (from docs, https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html): per-Region; sends
  only to verified addresses/domains or the mailbox simulator; 200 messages per 24 hours; 1 message per second.
- Exit: console "Request production access" or `aws sesv2 put-account-details --production-access-enabled --mail-type
  {TRANSACTIONAL|MARKETING} --website-url ... --additional-contact-email-addresses ... --contact-language EN`;
  acknowledgement that recipients explicitly requested the email and bounce/complaint handling exists; "initial
  response ... within 96 hours"; verifying the sending domain first "helps ... get approved faster". The page also
  notes EC2 may throttle outbound port 25; sending over the SES API or port 587/465 avoids that (from general
  knowledge for the latter).
- Price (from docs, https://aws.amazon.com/ses/pricing/): $0.10 per 1,000 emails; dedicated IP (standard) $24.95/month
  per IP; managed dedicated IPs $15/month/account plus $0.08 per 1,000 emails (0-10M); attachments $0.12/GB. A few
  thousand subscribers at weekly cadence is on the order of $1-2/month in sends (estimated: 5,000 x 4.3 x $0.0001).
- Dedicated IP threshold (from docs, https://docs.aws.amazon.com/ses/latest/dg/dedicated-ip.html): "If you don't plan to
  send large volumes of email on a regular and predictable basis, we recommend ... shared IP addresses"; for a
  reputation to be tracked ISPs need "several hundred emails within a 24-hour period at least once per month" per
  ISP; standard dedicated IPs need a manual warm-up. No numeric volume threshold is published on that page.
- DKIM, SPF, DMARC: SES provides Easy DKIM (CNAME records) per verified domain (from memory); DMARC is a TXT record you
  publish; Gmail and Yahoo bulk-sender rules (about 5,000/day) require authentication and one-click unsubscribe (from
  memory, not fetched today). Domain DNS must be under the project's control, which also serves Caddy.
- SES is region-scoped and independent of where the instance runs; sending through the API from the instance role
  needs `ses:SendEmail` on the verified identity.

## 3. Trimmed samples (real shapes)

Price-list extraction (us-east-2, 2026-11-14 file):
```
t4g.medium	OnDemand 0.0336000000	Reserved 1yr/standard/No Upfront 0.0211000000
USE2-EBS:VolumeUsage.gp3	0-Inf=0.0800000000
USE2-EBS:SnapshotUsage	0-Inf=0.0500000000
S3 USE2-TimedStorage-ByteHrs	0-51200=0.0230000000;51200-512000=0.0220000000;512000-Inf=0.0210000000
S3 USE2-Requests-Tier1	0-Inf=0.0000050000
CloudWatch USE2-DataProcessing-Bytes	0-Inf=0.5000000000
```
Existing dumps (local, `.claude/dumps/`):
```
-rw-r--r--  7727992  Oct  1 20:12 justus_production-2026-10-02-indiana.sql.gz
-rw-r--r-- 12402242  Oct  2 01:13 justus_production-2026-10-02.sql.gz
-rw-r--r-- 12778037  Nov  7 13:48 justus_production-2026-11-07.sql.gz
```
Architecture check: `docker manifest inspect postgres:17-alpine` platforms include `linux/arm64/v8`.

## 4. Gaps and risks

- **No measurement**: the web package, Astro build time, build memory and Node SSR memory do not exist yet. Instance
  sizing is estimated from component sizes. M2-10 staging is the first place to measure; the 2 GiB vs 4 GiB choice
  should be re-read then.
- **No `just build`** and no Astro dependency: the deploy flow's build step is undefined until the web package lands.
- **Dump command not recorded** in `docs/research/backfill-2026-10.md` (restore is); dump flags (`--no-owner`,
  plain format) are not documented. Restore wall time not recorded.
- **Ingest "changed" signal** for gating the rebuild was not examined; hourly federal is up to 24 rebuilds/day otherwise.
- **First federal sync takes 3 h 50 min** (backfill doc): any hourly timer must tolerate a long run; the production
  restore from dump avoids this on the new instance.
- **Docker-published ports** bypass host firewalls; compose publishes 5433 to all interfaces by default form
  (`"5433:5432"`); the AWS security group is the only barrier unless the binding is changed. Hard-coded dev password.
- **Single instance**: one AZ, no standby; recovery is rebuild plus restore; Open States and Congress API keys have no
  secondary.
- **Aggregator vs list**: instance specs (vCPU, memory) from instances.vantage.sh (third party); prices cross-checked
  against the AWS Price List file for the five instances in the table. Pages on aws.amazon.com did not render regional
  price tables to the fetch tool; the bulk Price List JSON was used instead.
- **Unverified items marked "from memory"** above: $0.09/GB outbound beyond 100 GB, burst baselines, `OnSuccess=`
  version, SSM default key cost, Caddy/Node 24 package availability on a given OS, ECR price, Gmail/Yahoo thresholds.
- **Cloudfront Free plan** cap behaviour and PAYG free-tier existence unconfirmed.
- **Domain and DNS** provider and domain are not decided anywhere in the files read; Caddy, CloudFront and SES all need it.
- Cadences, retention ages, region, OS image, reserved vs on-demand, CloudWatch vs journald-only are left open here.
