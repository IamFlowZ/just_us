# M2-10 research: facts for the EC2 deploy runbook

Researched 2026-12-19 for card M2-10 (backlog; early start). Extends `docs/research/deployment-ec2.md` (M2-02, 2026-11-15)
and settles the unverified item in `docs/design/M2-09-address-lookup.md` (F13, section 7.3). Nothing was provisioned.
Labels: **verified live** (command run or URL fetched on 2026-12-19; command or URL given), **from docs** (URL),
**from memory** (not re-checked today). Installed versions read from `node_modules`: `astro` 7.4.14, `@astrojs/node` 11.1.15.

## 1. Summary

- **Caddy and the client address (settles F13).** Caddy 2.11.9 (latest tag, 2026-11-05) sets `X-Forwarded-For`,
  `X-Forwarded-Proto`, `X-Forwarded-Host` on every proxied request. With no `trusted_proxies` (the default), the
  incoming values are discarded and replaced: XFF becomes the TCP peer IP alone, so the first XFF value is the real client.
  Read from Caddy's source at tag `v2.11.9`; the docs say only "ignore their values". No live spoofed request was run (see 3.1).
- **Astro 7.4.14 trusts the first `X-Forwarded-For` value only when the host validates against `security.allowedDomains`.**
  The check passes with Caddy's pass-through `Host` plus `X-Forwarded-Proto: https` and an entry `{ hostname, protocol: 'https' }`.
  Without `allowedDomains` the client address is always the socket peer (`127.0.0.1` behind Caddy), one shared bucket.
- `astro.config.ts` today has `output: 'static'`, `adapter: node({ mode: 'standalone' })`, `site: 'https://example.invalid'`,
  `security: { checkOrigin: true }` and no `allowedDomains`. Both `site` and `allowedDomains` need the real host.
- **The node adapter installs no SIGTERM/SIGINT handler** (grep of `astro/dist` and `@astrojs/node/dist`). `systemctl stop`
  ends the process at once; in-flight requests are dropped.
- **Astro wipes `dist/` on every build**, and `astro build --outDir <dir>` exists (verified live: `astro build --help`).
  A symlink flip needs the build to land in a fresh directory; building in place is not atomic.
- **A `pg_restore` of the `-Fc` dump into a fresh Postgres 17 container fails on 15 `GRANT ... TO justus_web_reader` statements
  unless that role exists first** (verified live, section 3.3). With the role created first: exit 0, 3,928 bills, 2,280 votes,
  79 MB, about 3 s. `just db-migrate` then applied cleanly and `ingest qa` ran on the restored data.
- `npm ci --omit=dev` works for tsx-run packages today (verified live): 407 packages, 310 MB (full install 555 MB), `tsx` 4.23.15
  present, `node --import tsx` runs. tsx arrives through a peer of `vite`, not through the root's `devDependencies`: fragile.
- Node 24 LTS is v24.24.0 (2026-12-07); `node-v24.24.0-linux-arm64.tar.xz` is listed with a SHA-256 in `SHASUMS256.txt`.
- **TLS before a domain exists:** `*.compute.amazonaws.com` is a wildcard entry in the Public Suffix List (verified live), so an
  EC2 public DNS name is its own registrable domain. No source found says Let's Encrypt refuses it, and none says it issues.
  The claim "Caddy will not get a public cert for amazonaws.com names" is **not confirmed**; staging ACME test settles it.
  Let's Encrypt now issues IP-address certificates (6-day lifetime, `shortlived` profile; GA 2026-01-15); Caddy support unconfirmed.
- Recommended OS: **Ubuntu 24.04 LTS arm64** (official apt repos for Docker and Caddy; section 3.3). Secrets: **root-owned env
  files under `/etc/just-us/`** for staging; SSM Parameter Store deferred to production (section 3.7).
- Cost: nothing re-priced today. M2-02's $30.6/month on-demand (priced 2026-11-14) stands; items it did not carry are listed in 3.9.
- **Contradiction to flag:** M2-02's Log (2026-12-08) says containerize from day one; its research assumed Node on the host.
  Several facts below (loopback binding, IMDS hop limit, logging driver, tsx/node_modules in images) change under containers.

## 2. What only Dakota can supply

| Item | Why it blocks | Notes |
|---|---|---|
| AWS account and a billing-safe IAM user or SSO role to provision with | everything | No infrastructure exists. |
| Region | prices (M2-02 used us-east-2), S3 bucket, instance | Not decided anywhere in the repo. |
| Domain name and registrar; DNS provider | Caddy ACME, `site`, `allowedDomains`, CloudFront later, SES DKIM at M4 | Not decided. Staging could use a subdomain. |
| Contact e-mail for ACME | Caddy `email` global option; Let's Encrypt expiry notices | Not a secret; goes in the Caddyfile. |
| SSH public key (or a decision to use only SSM Session Manager) | first login, deploy by ssh | M2-02's deploy flow is ssh; SSM Session Manager needs the agent on Ubuntu (from memory: preinstalled as a snap on AWS Ubuntu AMIs). |
| Production dump to restore | staging data | `.claude/dumps/justus_production-2026-12-11T223649Z.dump` (12,928,624 bytes, mode 0600) is the newest on this laptop. |
| API keys for the instance: `CONGRESS_API_KEY`, `OPENSTATES_API_KEY` | timer-driven ingest | Open States default tier is 250/day; a staging box and a laptop sharing a key share the quota. |
| Whether staging and later production share one instance, and the database name | restore target, `dump-production` recipe | The recipe's database is `justus_production`; the restored staging database could keep that name. |

## 3. Findings per question

### 3.1 Caddy `reverse_proxy` and the client address

| Fact | Label and source |
|---|---|
| Caddy sets or augments `X-Forwarded-For`, sets `X-Forwarded-Proto` and `X-Forwarded-Host`. By default it does not trust these headers from incoming requests and "ignore[s] their values from incoming requests, to prevent spoofing". `trusted_proxies` is a list of CIDRs "trusted to have sent good values for these headers"; the docs recommend setting it as a global option. | from docs, https://caddyserver.com/docs/caddyfile/directives/reverse_proxy (fetched 2026-12-19) |
| What "ignore" does: in `addForwardedHeaders`, a peer not in `trustedProxies` gets `req.Header["X-Forwarded-For"] = []string{clientIP}` (replaced, not appended); `X-Forwarded-Proto` is `https` if `req.TLS != nil` else `http`; `X-Forwarded-Host` is `req.Host`. A trusted peer gets `prior + ", " + clientIP` appended. A peer address that cannot be parsed (and Unix-socket peers) have all three headers deleted. | verified live: `curl https://raw.githubusercontent.com/caddyserver/caddy/v2.11.9/modules/caddyhttp/reverseproxy/reverseproxy.go`, function `addForwardedHeaders`, 2026-12-19 |
| `trusted_proxies static [private_ranges] <cidrs>` sits in global options under `servers { }`. `private_ranges` = `192.168.0.0/16 172.16.0.0/12 10.0.0.0/8 127.0.0.1/8 fd00::/8 ::1`. `trusted_proxies_strict` (since v2.8) parses `X-Forwarded-For` right to left; docs recommend it behind CloudFront/ALB because "the left-most IP address may be spoofed by the client". | from docs, https://caddyserver.com/docs/caddyfile/options (fetched 2026-12-19) |
| Access logs are off unless a `log` directive is in a site block; once present every request is logged; `output discard` keeps the directive and writes nothing. Runtime logs are a separate global `log` option, to stderr. | from docs, https://caddyserver.com/docs/caddyfile/directives/log |
| `Host` passes through to the upstream unchanged (only the three X-Forwarded-* headers differ). | from docs, reverse_proxy page |
| Latest Caddy release is v2.11.9 (2026-11-05). | verified live: `api.github.com/repos/caddyserver/caddy/releases/latest` |

**Astro side (verified live, reading installed `node_modules/astro/dist/core/app/node.js` and `validate-headers.js`).**
The client address is `getFirstForwardedValue(x-forwarded-for)` (first comma-separated value) only if `hostValidated`, where
`hostValidated = validatedHostname !== undefined || validatedForwardedHeaders.host !== undefined`. Otherwise it is
`req.socket.remoteAddress`. `validateForwardedHeaders` returns `{}` when `allowedDomains` is empty ("do not trust any forwarded
header"). Matching rules (`matchOrigin`, same as image `remotePatterns`): protocol, hostname and port are checked together per
entry; an entry without `protocol` allows `http` and `https`; the forwarded protocol is accepted only if an entry for the host
allows it; `X-Forwarded-Port` is trusted only when the entry lists a `port`. `Host` must match `^[\w-]+(\.[\w-]+)*(:\d{1,5})?$`.
Docs for the option: https://docs.astro.build/en/reference/configuration-reference/#securityalloweddomains (fetched 2026-12-19;
that page does not mention `X-Forwarded-For` or `Astro.clientAddress`; the source is the only evidence for them).

| Scenario | `Astro.clientAddress` | Why |
|---|---|---|
| Caddy in front, `allowedDomains: [{ hostname: 'stg.example.org', protocol: 'https' }]`, request `Host: stg.example.org` | the real client IP | Host validates; XFF has one value, written by Caddy |
| Same, client sends `X-Forwarded-For: 1.2.3.4` | the real client IP | Caddy replaced the header before Astro read it |
| Same config, request reaches Node with a `Host` not in the list (cannot happen via Caddy if the site block names only the host) | `127.0.0.1` | host not validated |
| `allowedDomains` missing or the list names a different host than the one Caddy serves (typo, EC2 DNS name used before DNS exists) | `127.0.0.1` for everyone | M2-09 section 6 warns once in production |
| Caddy gets `trusted_proxies` (CloudFront later) without `trusted_proxies_strict` | first XFF value is client-controlled | per Caddy docs above and the Astro code reading the first value |

`checkOrigin` (docs, same page): applies to on-demand routes and unsafe methods; uses `Sec-Fetch-Site`, falls back to `Origin`
compared with the request URL. Per the M2-09 design F3, without `allowedDomains` that URL origin falls back to `localhost:<port>`,
so `allowedDomains` also fixes browsers that omit `Sec-Fetch-Site`.

**Not run live.** Fetching a Caddy binary to send a spoofed `X-Forwarded-For` through it was refused by the session's permission
classifier and was not retried. The spoofed-header check remains an M2-10 acceptance step on the staging instance
(`curl -H 'X-Forwarded-For: 203.0.113.9' https://<host>/lookup/results` and read the limiter key behaviour, never an address in logs).

### 3.2 Astro node adapter under systemd; static files through Caddy

| Fact | Label and source |
|---|---|
| Standalone: `node ./dist/server/entry.mjs`; `HOST` and `PORT` env override the config; the server serves `dist/client/` itself; hashed `dist/client/_astro/*` gets `Cache-Control: public, max-age=31536000, immutable`; `bodySizeLimit` defaults to 1 GiB. | from docs, https://docs.astro.build/en/guides/integrations-guide/node/ (fetched 2026-12-19) |
| `entry.mjs` starts itself unless `ASTRO_NODE_AUTOSTART=disabled`; `process.env.HOST ?? options.host`, `PORT` likewise; `ASTRO_NODE_LOGGING=disabled` silences the listening line. No `process.on('SIGTERM')` exists in the adapter. A `stop()` exists (closes server, destroys sockets) but nothing calls it on a signal. | verified live: `node_modules/@astrojs/node/dist/{server,standalone}.js`; `rg SIGTERM` over `astro/dist` and the adapter finds only the dev-lockfile code |
| `HOST` set to a loopback address makes Node listen on loopback only (M2-09 7.3 asks for `127.0.0.1`). `SERVER_CERT_PATH` and `SERVER_KEY_PATH` switch to https (unused here). | verified live, `standalone.js` |
| The built server's third-party imports stay external: `@oslojs/encoding`, `devalue`, `piccolore`, `cookie`, `clsx`, `html-escaper`, `send` appear in `dist/server`; workspace packages are bundled (`noExternal`). `pg`, `drizzle-orm`, `pino` do not appear in today's server bundle because no page imports them on demand yet; M2-09 will add them, so `node_modules` must exist beside `dist/server` at runtime. | verified live: `rg` over `packages/web/dist/server` |
| Today's `dist/client` is 160 KB (`index.html`, `404.html`, `_astro/` with fonts, CSS and `client.BAL544K1.js`); `dist/server` is 404 KB. No `/lookup` page exists yet in the build. | verified live, local build of 2026-12-11 |
| Caddy `file_server` redirects a directory request lacking a trailing slash to the slashed URL, unless "an internal rewrite modifies the last element of the path". The site sets `trailingSlash: 'never'` and `build.format: 'directory'` (pages are `lookup/index.html`), so a plain `file_server` would redirect `/lookup` to `/lookup/`. | from docs, https://caddyserver.com/docs/caddyfile/directives/file_server (fetched 2026-12-19). `try_files` interaction is not documented on that page; the rewrite exemption is, and the combination was **not run**. |
| `file_server` precompressed order defaults to `br zstd gzip`; the weight budget (M2-04) assumes gzip level 9 "as Caddy serves". | from docs, same page; budget from `docs/design/M2-04-web-scaffold.md` line 128 |

**Shape of the proxy split (flagged, not decided).** On-demand routes: `POST /lookup/results` (M2-09); everything else static.
A Caddyfile can express this with `root * <current>/dist/client`, a `handle /lookup/results*` block with
`reverse_proxy 127.0.0.1:<port>`, and a fallback `handle` with `try_files {path} {path}/index.html` plus `file_server`
(Caddy docs name `root` as the directive `try_files` shares with `file_server`). `handle_errors` or a `404.html` fallback is needed
for the static 404 (Astro emits `404.html`). Not run.

Graceful shutdown facts for the unit: systemd's default stop is SIGTERM then SIGKILL after `TimeoutStopSec` (from memory; systemd
docs not fetched for this); since Node's default SIGTERM action ends the process, `Restart=` and a short `TimeoutStopSec` behave
the same; requests in flight during a deploy restart fail. The card accepts "brief interruption".

### 3.3 Postgres 17 in Docker; OS recommendation

**OS: Ubuntu 24.04 LTS arm64, recommended** over Amazon Linux 2023.

| | Ubuntu 24.04 LTS | Amazon Linux 2023 |
|---|---|---|
| Docker engine + compose plugin | official apt repo, `docker-ce docker-compose-plugin`; arm64 listed (verified live: docs.docker.com/engine/install/ubuntu/, also lists 26.04 and 26.10) | default repos lack the compose plugin; guides pin Docker's CentOS repo to release 9 or drop a plugin binary (web search 2026-12-19; no AWS doc found) |
| Caddy | official apt repo (Cloudsmith), https://caddyserver.com/docs/install | no distro package confirmed; binary or COPR-style install |
| AWS CLI v2, SSM agent | CLI via zip installer; agent as snap on AWS AMIs (from memory) | AWS CLI v2 is in the AL2023 package set (docs list "AWS CLI v2"); agent preinstalled (from memory) |
| systemd | 255 (from memory; packages.ubuntu.com fetch timed out) | 252 (from memory); both exceed 249 for `OnSuccess=` |
| Support end | standard security maintenance May 2029 (https://ubuntu.com/about/release-cycle, 2026-12-19); 26.04 LTS to May 2031 | five years from release (docs.aws.amazon.com/linux/al2023/ug/compare-with-al2.html) |
| Quirk | none found | `/tmp` is tmpfs (same doc): a dump staged in `/tmp` consumes RAM |

Ubuntu 26.04 LTS exists (Docker lists it). It was not compared; 24.04 is the one with the researched repos and the longer track record.

**Postgres image.** `postgres:17-alpine` has `linux/arm64/v8` (verified live: `docker manifest inspect`, 2026-12-19); Docker Hub shows the
tag updated 2026-12-17; newest minor tag seen is `17.12-alpine` (Docker Hub API). The compose file pins only `17-alpine`
(floating minor); the restore test used the same tag.

**Compose file facts.** `docker-compose.yml` today: password `justus`, `container_name: just_us_postgres`, `ports: "5433:5432"`, and
`docker/init-test-db.sql` mounted into `docker-entrypoint-initdb.d` (creates `justus_test`). Docker publishes to all host addresses
when no host address is given, and published ports bypass `ufw`/firewalld (verified live: docs.docker.com/engine/network/port-publishing/
and /packet-filtering-firewalls/). Binding `127.0.0.1:5433:5432` gives "only the Docker host" access; verified live that
`docker run -p 127.0.0.1:55432:5432` shows `5432/tcp -> 127.0.0.1:55432` in `docker port`. The `dump-production` recipe hard-codes
`just_us_postgres` as the container, `justus` as the user, `justus_production` and `.claude/dumps` (both overridable with `--set`).

**Volume.** Named volume on the gp3 root (`/var/lib/docker/volumes`) vs a second EBS volume: not measured; M2-02 sized data at about 79 MB
(restored database today: `pg_size_pretty` = 79 MB, verified live). A second volume adds a mount, a fstab line and $0.08/GB-month;
it buys independent snapshots and detach/reattach. Left to the designer.

**Restore of a `-Fc` dump (verified live 2026-12-19, local scratch container, removed afterwards).**
Command shape from the recipe's own printed hint: `docker exec -i <c> pg_restore -U justus --no-owner -d <db> < <dump>`.

| Run | Result |
|---|---|
| Fresh `postgres:17-alpine`, `createdb restored1`, restore with no extra role | `pg_restore: warning: errors ignored on restore: 15`; every error is `role "justus_web_reader" does not exist` on a `GRANT SELECT ... TO justus_web_reader` or the `ALTER DEFAULT PRIVILEGES`; data loaded (3,928 bills) but exit status is non-zero |
| Same, after `CREATE ROLE justus_web_reader NOLOGIN` in the cluster, `--exit-on-error` | exit 0; 3,928 bills; 2,280 votes; database 79 MB; wall time 2.7 s for the first run |
| `DATABASE_URL=... npm run -w @just-us/db migrate` on the restored database | "Migrations applied", no error; `drizzle.__drizzle_migrations` had 5 rows (migrations 0000-0004, restored from the dump) |
| `node ... ingest/src/cli.ts qa` on the restored database | ran; sample lines: `vote_positions 317 317 0`, identity checks "none" |

Why: roles are cluster-wide, not in a per-database dump; migration `0004_web_reader_role.sql` creates `justus_web_reader` with `CREATE ROLE`
inside migrate, so a bare cluster lacks it at restore time. The login role `justus_web` (from `just web-role`) is also not in the dump.
The dump has ACL entries for 11+ tables (`pg_restore --list`). `PGPASSWORD`/`pg_hba` were not an issue: the container's local socket
is used with `docker exec`.

**SCRAM verifier for `justus_web` (card log item).** From docs, https://www.postgresql.org/docs/17/sql-createrole.html: an already-encrypted
password string is stored as-is "regardless of `password_encryption`"; an unencrypted one "might also be logged in ... the server log".
A fresh `postgres:17-alpine` reports `password_encryption = scram-sha-256` (verified live). The verifier format and the computation
were not tested.

### 3.4 Node 24 on arm64 and `npm ci`

| Fact | Label and source |
|---|---|
| Node 24 LTS "Krypton" current: v24.24.0, 2026-12-07; `node-v24.24.0-linux-arm64.tar.xz` with SHA-256 `1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31` in `https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt`. Laptop runs v24.21.0. Root `engines`: `>=24 <25`. | verified live, 2026-12-19 |
| NodeSource apt repo for Node 24 | not checked; no NodeSource fetch was made |
| Official tarball install is a download, checksum, unpack under `/opt`, symlink; upgrades are manual. | from general practice; not run |

**`npm ci --omit=dev` (verified live).** Scratch directory with only the root and four `packages/*/package.json` files plus
`package-lock.json`, `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`: 407 packages in 5 s, `node_modules` 310 MB
(this laptop's full install is 555 MB).

| Check | Result |
|---|---|
| `node_modules/.bin` has `astro`, `vite`, `tsx`, `tsc` | yes |
| `node --import tsx -e "..."` | runs (tsx 4.23.15) |
| `npm ls tsx --omit=dev` | `@just-us/web -> @astrojs/vue -> vite@8.4.2 -> tsx@4.23.15` |
| root `devDependencies` also lists `tsx` `^4.23.15` | present only through vite's peer here |
| `drizzle-kit` | absent (devDependency of `@just-us/db`); `db-migrate` uses `drizzle-orm`, which is present; `db-check-migrations` cannot run |
| `typescript` | 7.0.2 present at root; `packages/web`'s own TypeScript 6 devDependency absent (no `packages/web/node_modules`) |
| `pg`, `pino`, `drizzle-orm`, `commander`, `fast-xml-parser` | present |

Not run: `astro build` under an `--omit=dev` install (needs sources and `WEB_DATABASE_URL`). The M2-04 review note
(`registerTS` pointing Vue's compiler at TypeScript 6) would make the build depend on a `devDependency` of `packages/web`; flag.

### 3.5 systemd units, timers, rebuild with symlink flip, S3, lifecycle

**Command facts from this repo.** `just ingest <args>`, `just qa`, `just db-migrate`, `just web-build`, `just dump-production` as in
`justfile`. `web-build` runs `npm run -w @just-us/web build` (output `packages/web/dist`, wiped each build). `just` is not needed by units:
`node --conditions=development --import tsx packages/ingest/src/cli.ts <args>` is the recipe body. A `just` aarch64 musl release exists
(M2-02, verified 2026-11-15). Exit code 75 = Open States daily quota stop (CLAUDE.md, M1-13 design); exit semantics for "nothing changed"
were not examined (M2-02 gap stands).

| Unit | Command (exact recipe) | Facts that matter |
|---|---|---|
| ingest federal | `just ingest federal --congress 119 [--since ...] [--rate N]` | Congress.gov 5,000/hour/key; `--since` defaults to the last watermark minus one day; a first full sync took about 3 h 50 min (M2-02) |
| ingest indiana | `just ingest indiana ...` | Open States default 10/min, 250/day; a per-minute 429 waits 61 s once; second 429 exits 75 |
| qa | `just qa` | reads the database only |
| dump | `just dump-production` then `aws s3 cp` | writes `<dir>/<db>-<UTC stamp>.dump` mode 0600 via a hard link; refuses to overwrite; runs `pg_restore --list` check; prints "Wrote <path>"; the file name has a timestamp so the unit must find it (`ls -t`) or pass `--set dumps_directory` to a dedicated directory |
| rebuild | `astro build --outDir <new release dir>` then `ln -sfn` + `mv -T` | see below |

- `just` loads `.env` from the working directory; variables already in the environment (systemd `EnvironmentFile`) win (verified by M2-02 on `just 1.58.0`).
- systemd: `OnSuccess=` added in version 249, default `OnSuccessJobMode=fail`; `OnFailure=` since 201 (verified live,
  https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html). The page does not say how a `Type=oneshot` exit maps to "inactive".
- `OnCalendar=`, `Persistent=true`, `RandomizedDelaySec=`: from memory (systemd.timer); the man page was not fetched. The earlier note that a
  timer does not start a oneshot service that is still active is from memory, not tested.
- **Atomic swap.** Building into `packages/web/dist` would wipe the live tree under Caddy. `astro build --outDir <dir>` is accepted
  (verified live help). Swap pattern: build into `releases/<stamp>/`, `ln -s releases/<stamp> current.new`, `mv -T current.new current`
  (rename is atomic on one filesystem; pattern from general POSIX knowledge, not run). The Node entry resolves `dist/client` relative to
  `entry.mjs` at start, so the Node unit needs a restart after a swap that also changes `dist/server`.
- The static build reads the database (`WEB_DATABASE_URL`, read-only role), so a rebuild needs Postgres up and `justus_web` present.
- **S3 upload.** `aws s3 cp <file> s3://<bucket>/<key>`; stdin streaming `aws s3 cp - s3://...` exists, `--expected-size` is needed only above 50 GB;
  `--sse AES256` available (verified live, https://docs.aws.amazon.com/cli/latest/reference/s3/cp.html, 2026-12-19). The recipe's file-first
  flow means a dump needs local disk of one dump (12.9 MB today). Credentials: the instance profile through IMDSv2; no keys on disk.
- **Lifecycle.** S3 lifecycle rules take a prefix filter and expiration days (from memory and M2-02 section 2.2); not re-fetched. The ages are open.
- One dump (`-Fc`, already compressed) is 12,928,624 bytes (2026-12-11), M2-02's gz dumps were 12.8 MB.

### 3.6 TLS and what happens before a domain exists

| Fact | Label and source |
|---|---|
| Automatic HTTPS prerequisites for public names: A/AAAA records pointing at the server; ports 80 and 443 reachable (HTTP-01 on 80, TLS-ALPN on 443); the domain named in the config; a writable, persistent data directory. Failure handling: retry, other challenge, then other issuer (Let's Encrypt then ZeroSSL), exponential backoff up to one day for up to 30 days. HTTP redirects to HTTPS by default. | from docs, https://caddyserver.com/docs/automatic-https (fetched 2026-12-19) |
| Localhost, IP addresses and internal names get certificates from Caddy's local CA by default, installed in the local trust store if permitted; other clients see security errors. `tls internal` = "Caddy's internal, locally-trusted CA". | from docs, same page and https://caddyserver.com/docs/caddyfile/directives/tls |
| `*.compute.amazonaws.com`, `*.compute.amazonaws.com.cn`, `*.compute-1.amazonaws.com` are Public Suffix List entries, so `ec2-<ip>.<region>.compute.amazonaws.com` is itself a registrable domain, not a subdomain of `amazonaws.com`. | verified live: `curl https://publicsuffix.org/list/public_suffix_list.dat`, 2026-12-19 |
| Let's Encrypt limit: 50 certificates per registered domain (or IPv4 or IPv6 /64) per 7 days. | from docs, https://letsencrypt.org/docs/rate-limits/ (web search 2026-12-19; page snapshot said updated June 2025) |
| Let's Encrypt IP-address certificates GA 2026-01-15: valid 160 hours, `shortlived` profile only, the ACME client must select the profile; the post names no challenge types. | from docs, https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability.html |
| Caddy `tls { issuer acme { profile ... } }` exists but "the ACME profile specification is still in draft state"; Caddy's page has no IP-certificate guidance. A Caddy issue from about Dec 2025 reported Let's Encrypt rejecting IP identifiers (predates GA). | from docs, tls directive page; web search, https://github.com/caddyserver/caddy/issues/7399 (not opened) |
| An EC2 public DNS name changes on stop/start unless an Elastic IP is attached; an Elastic IP in use costs the same $0.005/h as any public IPv4 (M2-02). | from docs/memory; not re-fetched |

**Answer to "Caddy will not get a public cert for amazonaws.com names".** Not confirmed. Evidence points the other way (PSL entry), but
nothing in the sources read says a certificate was issued. Options listed for the designer, none tested: (a) wait for the real domain;
(b) `tls internal` (browsers warn; `Astro.clientAddress` and the lookup form still work; testers click through); (c) try a
Let's Encrypt staging-CA request for the EC2 DNS name or IP (the `ca` option on the `acme` issuer; staging avoids the production limits).

### 3.7 Secrets on the instance

Keys: `CONGRESS_API_KEY`, `OPENSTATES_API_KEY`, `ANTHROPIC_API_KEY` (blank until M3), `DATABASE_URL` (owner, ingest and `db-migrate`),
`WEB_DATABASE_URL` (read-only login, web build and server), `LOG_LEVEL`, `POSTGRES_PASSWORD` (compose). The web process's schema reads only
`WEB_DATABASE_URL` and `LOG_LEVEL` (`packages/web/src/server/web-environment.ts`).

| | Root-owned env files | SSM Parameter Store SecureString |
|---|---|---|
| Cost | $0 | standard parameters "no additional charge", standard-throughput interactions free (verified live, aws.amazon.com/systems-manager/pricing/); AWS managed KMS key has no storage fee, requests billable beyond 20,000/month free (verified live, aws.amazon.com/kms/pricing/) |
| Mechanics | `EnvironmentFile=/etc/just-us/ingest.env` (0600 root:root; systemd reads it as root); `just` ignores `.env` values already set | instance role with `ssm:GetParametersByPath` and `kms:Decrypt`; a pre-start step writes `/run/just-us/*.env` |
| Failure modes | rotation by ssh edit; file on the EBS volume (and in snapshots) | role/KMS misconfiguration; a failed fetch blocks every unit; adds an `ExecStartPre` |
| Blast radius | two files let the web unit see only `WEB_DATABASE_URL` | same with two paths |

Recommendation: **env files for staging**, two files (ingest/ops vs web), since the web process needs one URL and none of the API keys.
SSM at M5 production. Under containers (the card's decision), an `env_file:` or compose `secrets:` replaces `EnvironmentFile`; not checked.
Postgres inside compose needs a non-default `POSTGRES_PASSWORD`; the owner URL in the ingest env file must match.

### 3.8 Minimum IAM for the instance profile

All from AWS IAM semantics (general knowledge), not re-fetched today; the policy below is a sketch of actions, not tested.

| Purpose | Actions | Resource |
|---|---|---|
| Upload dumps | `s3:PutObject` | `arn:aws:s3:::<bucket>/dumps/*` |
| Restore drill and listing | `s3:GetObject`, `s3:ListBucket` (condition on prefix) | bucket and `dumps/*` |
| Optional site mirror or log export | none for staging | n/a |
| SSM Session Manager (if used instead of ssh) | AWS managed policy `AmazonSSMManagedInstanceCore` | n/a |
| SSM parameters (only if chosen) | `ssm:GetParametersByPath`, `kms:Decrypt` | `arn:aws:ssm:<region>:<acct>:parameter/just-us/*` |

No `s3:DeleteObject`: lifecycle rules delete without a client permission. The bucket needs Block Public Access (default on new buckets, from memory)
and SSE; `aws s3 cp --sse AES256` is available. IMDSv2 hop limit 1 reaches the role from host processes; a container needs hop limit 2 (from M2-02, estimated).
SES (M4) adds `ses:SendEmail` on the verified identity.

### 3.9 Cost sanity against M2-02

M2-02 figures (priced 2026-11-14, not refreshed today): t4g.medium on-demand $0.0336/h = $24.53; gp3 30 GiB $2.40; public IPv4 $3.65;
S3 about $0.01; total about $30.6/month on-demand, about $21.5 on a 1-year no-upfront reservation.

| Line | In M2-02 total? | Status today |
|---|---|---|
| Compute, EBS, IPv4, S3 dumps | yes | unchanged inputs; 12.9 MB dumps match the 13 MB assumption |
| Route 53 hosted zone ($0.50/month) and a domain (about $10-15/year) | no | from memory; depends on Dakota's registrar choice |
| Extra gp3 volume for Postgres | no | $0.08/GB-month; 10 GiB would be $0.80 |
| EBS snapshots | no | $0.05/GB-month of stored data |
| CloudWatch Logs | no (journald default) | $0.50/GB ingested; M2-02 |
| ECR if images are pulled rather than built on the box | no | $0.10/GB-month (from memory) |
| t4g burst surplus | no | `unlimited` default; a full backfill (3 h 50 min) or a build loop is where surplus accrues |

The 2 GiB vs 4 GiB question M2-02 left for staging is still unmeasured: the build today renders two pages.

## 4. Trimmed samples (real shapes)

Caddy source, `v2.11.9`, `modules/caddyhttp/reverseproxy/reverseproxy.go` (untrusted peer path, trimmed):
```go
prior, ok, omit := allHeaderValues(req.Header, "X-Forwarded-For")
if !omit {
    if trusted && ok && prior != "" { ... req.Header["X-Forwarded-For"] = []string{prior + ", " + clientIP} ...
    } else if clientIP != "" {
        req.Header["X-Forwarded-For"] = []string{clientIP}
    }
}
```
Astro 7.4.14, `core/app/node.js` (client address):
```js
const hostValidated = validatedHostname !== undefined || validatedForwardedHeaders.host !== undefined;
const forwardedClientIp = hostValidated ? getFirstForwardedValue(req.headers["x-forwarded-for"]) : undefined;
const clientIp = forwardedClientIp || req.socket?.remoteAddress;
```
Restore error, trimmed (first run):
```
pg_restore: error: could not execute query: ERROR:  role "justus_web_reader" does not exist
Command was: GRANT SELECT ON TABLE public.votes TO justus_web_reader;
pg_restore: warning: errors ignored on restore: 15
```
Restore success: `exit=0`, `3928` (bills), `2280` (votes), `79 MB`. Node checksum line:
`1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31  node-v24.24.0-linux-arm64.tar.xz`.

## 5. Gaps and risks

- **No live Caddy.** The header behaviour rests on source at a tag plus docs; the spoofed-header request and the `try_files`/trailing-slash behaviour need staging.
- **Containers vs host.** M2-02's decision to containerize conflicts with this research's host-process assumptions (loopback bind, IMDS hop limit,
  `node_modules` and tsx in images, log driver, building arm64 images on an arm64 host or with buildx). None was tested.
- **Restore ordering.** A restore without the role exits non-zero with 15 errors; a scripted restore that treats any non-zero exit as failure
  fails by default. `justus_web` login and its grants are separate from the dump.
- **tsx via a vite peer** under `--omit=dev`; any lockfile change could drop it. `drizzle-kit` is absent, so `db-check-migrations` is not runnable on the box.
- **Build under `--omit=dev` untested**; TypeScript 6 for Vue's compiler is a `devDependency` of `packages/web`.
- **No SIGTERM handling** in the adapter: restarts during a lookup return a connection error to that user.
- **Dump recipe assumptions:** container name, user and database are fixed; `/tmp` is tmpfs on AL2023; the file name is timestamped.
- **Rebuild frequency:** hourly federal ingest implies up to 24 rebuilds a day unless gated; no "changed" signal was examined (M2-02 gap stands).
- **Open States quota (250/day)** is shared with any other process using the same key.
- **Prices** not refreshed since 2026-11-14; AL2023 and Ubuntu systemd versions from memory; systemd timer directive details from memory.
- **Public EC2 DNS names change** on stop/start without an Elastic IP; `allowedDomains` and `site` are bound to the host name chosen.

## 6. Open questions for the designer

1. Containers on the box: Node web and ingest as images (per M2-02's Log) or host processes with only Postgres in Docker? Where are arm64 images built and stored?
2. Staging host name before the domain exists: wait, `tls internal`, a Let's Encrypt staging-CA test on the EC2 DNS name, or an IP certificate? What `allowedDomains` value follows?
3. Caddyfile shape: exact static/proxy split, 404 handling, `try_files` for `trailingSlash: 'never'`, `encode`, whether to add `log { output discard }` or leave logging off.
4. Where Node's SIGTERM is handled (a small entry wrapper, `ExecStop`, or accepted) and what `TimeoutStopSec` is.
5. Release layout and swap: directory tree, `--outDir`, who restarts Node after a swap, how many releases are kept, and how rebuild is gated on "changed".
6. Restore procedure: create `justus_web_reader` first, or restore with privileges excluded? Where `justus_web` is created (SCRAM verifier computed where)?
7. Database name on the box, separate EBS volume or root volume, compose file split (no test-db init script, non-default password, loopback binding).
8. Ubuntu 24.04 vs 26.04; Node via tarball vs NodeSource; env files vs SSM (research default here: env files for staging).
9. Lifecycle ages, dump cadence, S3 prefix layout, SSE choice; whether the restore drill runs on a timer.
10. Whether `npm ci` on the box is full or `--omit=dev`, and whether `tsx` becomes an explicit dependency of the runtime packages.
11. Timer cadences and ordering (ingest then qa then rebuild), `OnFailure=` destination, and where the M1-12 operational-event lines are read (journald only vs CloudWatch).
