# M2-10 design: deploy the slice to EC2 staging (v0.1, 2026-12-19)

Card: `kanban/cards/M2-10-deploy-slice-staging.md`. Research: `docs/research/ec2-deploy-runbook-facts.md` (2026-12-19,
cited as R§n) on top of `docs/research/deployment-ec2.md` (M2-02, cited as D§n). Decisions carried in from M2-02's card
(Dakota, 2026-12-08): one t4g.medium, 30 GiB gp3, one S3 bucket, Caddy, systemd timers, Docker, **containerize from day
one (one image per process)**, CloudFront on static paths at first traction (not now), on-demand now and a 1-year
reservation after launch. The smaller choices take the research defaults unless noted: Ubuntu 24.04 arm64, root-owned
env files (SSM Parameter Store later), journald (CloudWatch later).

Read for this design: M2-04 (web scaffold), M2-09 §6.1 and §7.3 (client address, loopback bind, shared-bucket test),
M1-13 (dump recipe, Open States minute window, exit codes), M1-12 §3.9 (operational-event lines), the `justfile`,
`docker-compose.yml`, `packages/web/astro.config.ts`, `packages/web/scripts/web-login-role.ts`, the installed
`@astrojs/node` 11.1.15 (`standalone.js`, `server.js`, `shared.js`) and the local build in `packages/web/dist/server`.

## 0. Blocking inputs (only Dakota can supply them)

The implementer builds and tests everything below with these placeholders. Provisioning waits for rows 1–2. The other
rows have defaults that work.

| # | Input | Default the implementer uses | Where it lands |
|---|---|---|---|
| 1 | AWS account and an SSO or IAM identity on the laptop that can create a CloudFormation stack | none: provisioning blocks | `aws configure sso` on the laptop |
| 2 | Region | `us-east-2` (Ohio; M2-02 priced it) | stack region, `AWS_REGION` in `host.env` |
| 3 | Domain, registrar, DNS provider | none. Staging runs on the Elastic IP's EC2 public DNS name (`ec2-a-b-c-d.us-east-2.compute.amazonaws.com`) | `SITE_ADDRESS` in `host.env`; an A record later |
| 4 | ACME contact e-mail | none, so `CADDY_TLS=internal` (Caddy's own CA; browsers warn) until it is given. Let's Encrypt refuses `example.*` contacts, so a placeholder e-mail cannot be used | `ACME_EMAIL` and `CADDY_TLS` in `host.env` |
| 5 | SSH key, or SSM Session Manager only | **SSM only**: no key pair, no port 22 | stack parameters `KeyPairName` and `SshCidr`, both empty |
| 6 | API keys for the instance | the laptop's keys. Federal runs at `--rate 2000`, leaving 3,000/hour for the laptop. Open States' 250/day is shared (see Q1) | `/etc/just-us/jobs.env`, typed in by `just-us-write-secrets` |
| 7 | Staging database name | `justus_production`. It is restored from the production dump, the `dump-production` recipe already uses that name, and `db-reset` refuses `*_production` names | `JUST_US_DATABASE` in `host.env` |
| 8 | One box or two | **one box**: staging now, promoted to production at M5, then reserved | — |
| 9 | How code reaches the box | **a git bundle uploaded to the bucket** from the laptop, so the box holds no GitHub credential | `source/<sha>.bundle` in S3 |
| 10 | Budget alarm e-mail | empty: no AWS Budget resource is created | stack parameter `BudgetEmail` |

## 1. Context and scope

The card delivers one deployable unit and the procedure to run it:

1. **Repo artefacts** under a new `deploy/` directory:
   - one multi-stage Dockerfile that yields two images, `web` and `jobs`;
   - compose files: a common one, a staging override and a laptop override;
   - a Caddyfile, systemd units and timers, and host scripts;
   - an idempotent `install.sh`, and a CloudFormation stack for the bucket, role, security group, instance and Elastic IP.
2. **Small code deltas** in `packages/web`:
   - `site` and `security.allowedDomains` come from `SITE_ORIGIN`;
   - a release builder that is gated on data changes and swaps a symlink;
   - a server wrapper that drains requests on SIGTERM;
   - the web login role is created from a client-computed SCRAM-SHA-256 verifier (card log, 2026-12-08).
3. **A restore procedure** that turns a `dump-production` `-Fc` file into a running database on the box.
4. **An acceptance checklist for staging.** It includes:
   - M2-09's shared-bucket test and the spoofed `X-Forwarded-For` test;
   - `try_files` and trailing-slash behaviour;
   - a Let's Encrypt staging-CA test for the EC2 name.
5. **The runbook** `docs/research/ec2-staging-runbook.md` (AC3). The implementer writes it from §4 and §8.4, and the
   operator completes it with observed values on the first provisioning.

**Non-goals.**
- CloudFront and an ACM certificate (first traction).
- SSM Parameter Store and CloudWatch Logs or alarms (M5).
- A container registry (ECR) and CI-built images.
- A second EBS volume.
- A production instance separate from staging.
- Push alerting (Q3).
- SES (M4).
- M2-04's `registerTS` review note. It changes the build's dependency on TypeScript 6. This design is compatible with
  it, because the `jobs` image has the full install, but it does not do it.
- Load testing (M5).

### Schema changes

None. The release builder reads `ingest_runs` (`id`, `status`, `counts`) through the existing read-only role.
`ingest_runs` is a public table, and `data-freshness.ts` already reads it as `justus_web`.

### The containers-vs-host contradiction (R§1, R§5): resolved for containers

Our own code runs only in containers. Postgres, the web server and every one-shot job run under Docker on the host.
Caddy, Docker, the AWS CLI and `just` are host infrastructure, installed from apt or snap or a checksummed tarball.
Under ECS they would be replaced (an ALB instead of Caddy), so they are not packaged as images. The research assumed
host processes, so four facts change:

| Fact | Host-process assumption (R) | This design |
|---|---|---|
| Loopback bind (M2-09 §6.1) | Node binds `127.0.0.1` | The `web` container uses **`network_mode: host`** with `HOST=127.0.0.1`. Node listens on the host's loopback, Caddy (on the host) is its only peer, and `Astro.clientAddress` behaves as M2-09 F2 describes. M2-09's loopback warning still fires, because the peer is literally `127.0.0.1`. No port is published, so Docker's firewall bypass (R§3.3) does not apply. Postgres stays on the bridge network and is published on `127.0.0.1:5432` only. |
| IMDS hop limit | 1 reaches the role from the host | The hop limit is set explicitly to 1 with IMDSv2 required. Bridged containers (Postgres) cannot reach IMDS. Host-networked containers (`web`, `jobs`) could reach it, so **`just-us-imds-guard.service` rejects traffic to 169.254.169.254 from every uid except root** (`iptables -m owner ! --uid-owner 0`). Containers run as uid 1000 (`node`). The only consumers of the role are root-run host processes: the AWS CLI in the dump and deploy scripts, and the SSM agent. A compromised web process therefore cannot read dumps, which hold subscriber e-mail from M4 on. |
| Log driver | pino stdout to journald via the unit | Docker's default log driver is set to `journald` (`daemon.json`). `web` and `postgres` log with `tag: just-us-web` / `just-us-postgres` (the `SYSLOG_IDENTIFIER`). One-shot jobs run attached (`docker compose run --rm -T`) under their systemd unit, with `logging.driver: none` on the `jobs` service. Their stdout and stderr therefore land once, under the unit's name. `-T` (no TTY) also keeps pino on JSON instead of pino-pretty (`create-logger.ts` chooses pretty only on a TTY). |
| `node_modules` and tsx | `npm ci` on the host | The `jobs` image has the **full** install: tsx as a declared root devDependency (not through vite's peer), drizzle-kit, and TypeScript 6 for Vue. The `web` image has `npm ci --omit=dev --ignore-scripts`, the variant R§3.4 verified: 407 packages. The server bundle imports its third-party packages from there. |

### Migrations: from the `jobs` image, not a separate image

`db-migrate` is `node --import tsx packages/db/src/migrate.ts` and uses drizzle-orm's migrator, not drizzle-kit. The
`jobs` image already has tsx, the sources and the migration folder, so `just-us-job migrate` runs migrations. A
`migrate` image would duplicate that image's layers to run one command. `db-check-migrations` (drizzle-kit) stays a
laptop and `just check` concern; it never runs on the box.

## 2. Module layout

The layering is adapted to the deploy. The **host scripts** are the edge and own all side effects (docker, aws,
systemctl). The **release planner** is a pure core (decide, name, prune, sanity-check). The **release CLI** is a thin
command.

```
.dockerignore                                     NEW excludes .env*, .claude/, .git, **/node_modules, **/dist, **/dist-types, **/.astro, kanban/, docs/, .deploy-local/
.gitignore                                        Δ + .deploy-local/
justfile                                          Δ deploy-check, deploy-images, deploy-local-up, deploy-local-down, deploy-publish (§7.3)

deploy/
  Dockerfile                                      NEW stages: manifests → deps-full → jobs; manifests → deps-runtime → web
  compose.yml                                     NEW services postgres, web, jobs (profile "jobs"); env-file and site paths interpolated
  compose.staging.yml                             NEW web + jobs network_mode host; postgres published 127.0.0.1:5432
  compose.local.yml                               NEW laptop: project network, loopback ports, a caddy service, .deploy-local/ paths
  caddy/Caddyfile                                 NEW static file_server + reverse_proxy /lookup/results; headers; filtered runtime log
  docker/daemon.json                              NEW log-driver journald, live-restore, no-new-privileges
  env/host.env.example                            NEW non-secret config (site address, TLS mode, bucket, db name, image tag file)
  env/jobs.env.example                            NEW DATABASE_URL, WEB_DATABASE_URL, CONGRESS_API_KEY, OPENSTATES_API_KEY, LOG_LEVEL
  env/web.env.example                             NEW WEB_DATABASE_URL, LOG_LEVEL
  env/postgres.env.example                        NEW POSTGRES_PASSWORD
  jobs/entrypoint.sh                              NEW closed vocabulary: ingest | qa | migrate | web-role | release-site
  bin/just-us-lib.sh                              NEW sourced by every script: strict mode, host.env, image tag, compose(), log helpers
  bin/just-us-job                                 NEW docker compose run --rm -T --no-deps jobs "$@"
  bin/just-us-deploy                              NEW <sha> [--restore-from <s3-key|path>]: source → converge → images → (restore) → dump → migrate → web-role → release → web → smoke → timers
  bin/just-us-restore                             NEW <s3-key|path>: reader role → createdb → pg_restore → migrate → web-role → qa
  bin/just-us-site-release                        NEW flock; release-site; restart web iff the current symlink moved
  bin/just-us-site-rollback                       NEW [<release>]: hold, swap to the previous release, pin its image tag, restart web
  bin/just-us-dump                                NEW [--prefix daily|predeploy]: the dump-production recipe, then aws s3 cp + head-object check
  bin/just-us-status                              NEW timers, failed units, last 24 h operational events, current release, last dump, last runs
  bin/just-us-logs                                NEW journalctl wrapper: --unit, --web, --events (operational events only), --since
  bin/just-us-write-secrets                       NEW prompts for API keys; generates DB passwords; writes the 0600 env files
  bin/just-us-set-site-address                    NEW [<host>]: SITE_ADDRESS/SITE_ORIGIN in host.env (default: the IMDS public-hostname); caddy reload
  bin/just-us-smoke                               NEW <base-url> <site-dir>: four page types, 404, trailing slash, query redirect, headers, one lookup
  bin/just-us-rate-limit-probe                    NEW <base-url> [--spoof <ip>] [--count 11]: M2-09 §6.1 probe; prints status codes only
  systemd/just-us-ingest-federal.{service,timer}  NEW hourly
  systemd/just-us-ingest-indiana.{service,timer}  NEW daily
  systemd/just-us-ingest-indiana-full.{service,timer} NEW weekly --full
  systemd/just-us-qa.{service,timer}              NEW daily, after Indiana
  systemd/just-us-site-release.{service,timer}    NEW OnSuccess of ingests; daily floor
  systemd/just-us-dump.{service,timer}            NEW nightly
  systemd/just-us-unit-failed@.service            NEW OnFailure target: writes an operational-event-shaped line to journald
  systemd/just-us-imds-guard.service              NEW iptables owner rule, Before=docker.service
  systemd/caddy-just-us.conf                      NEW drop-in for caddy.service: EnvironmentFile=/etc/just-us/host.env
  systemd/journald-just-us.conf                   NEW Storage=persistent, SystemMaxUse=1G, MaxRetentionSec=3month
  install/install.sh                              NEW idempotent converge from a checkout (packages, dirs, files, verify, reload)
  install/user-data.sh                            NEW first boot: aws-cli snap, fetch the bundle, clone to /srv/just-us/src, run install.sh
  aws/staging-stack.yaml                          NEW CloudFormation: bucket + lifecycle, role + profile, SG, instance, EIP, optional budget
  check/Dockerfile                                NEW deploy-check image: python:3.13-slim + shellcheck (apt) + cfn-lint (pinned pip)
  laptop/publish-source.sh                        NEW git bundle of a commit → s3://<bucket>/source/<sha>.bundle
  laptop/local-stack.sh                           NEW up | down: local env files, images, restore the newest dev dump, release, web, caddy

packages/web/
  astro.config.ts                                 Δ site + security.allowedDomains from siteConfiguration(process.env.SITE_ORIGIN)
  src/server/site-origin.ts                       NEW pure: SITE_ORIGIN → { site, allowedDomains } (zod)
  src/server/errors.ts                            Δ WEB_SITE_ORIGIN_INVALID, WEB_RELEASE_MANIFEST_INVALID, WEB_RELEASE_SANITY_FAILED, WEB_RELEASE_BUILD_FAILED
  scripts/serve-release.ts                        NEW the web image's entry: pins the current release, starts the adapter, drains on SIGTERM. Node builtins only
  scripts/release-site.ts                         NEW CLI: decide → build into releases/<name> → sanity → manifest → swap → prune
  scripts/site-release/release-manifest.ts        NEW zod schema of release.json; read (missing → undefined), write
  scripts/site-release/release-plan.ts            NEW pure decideRebuild()
  scripts/site-release/release-names.ts           NEW pure releaseName(), RELEASE_NAME_PATTERN, choosePrunableReleases()
  scripts/site-release/release-sanity.ts          NEW pure checkReleaseSanity() over the built file list
  scripts/site-release/data-version.ts            NEW readDataVersion(executor): one query over ingest_runs
  scripts/site-release/release-filesystem.ts      NEW edge: list files, atomic symlink swap (symlink + rename), remove a failed partial
  scripts/scram-verifier.ts                       NEW pure computeScramSha256Verifier(password, salt)
  scripts/web-login-role.ts                       Δ PASSWORD '<verifier>' instead of the plaintext; ASCII-printable password rule

tools/deploy/                                     NEW unit tests over the deploy files (picked up by the root `node` Vitest project)
  compose-files.test.ts  caddyfile.test.ts  systemd-units.test.ts  dockerignore.test.ts
  deploy-scripts.test.ts  runbook-commands.test.ts  stack-template.test.ts

docs/research/ec2-staging-runbook.md              NEW (implementer skeleton from §4/§8.4; the operator fills in observed values)
```

### Box layout

| Path | Owner, mode | Holds |
|---|---|---|
| `/srv/just-us/src` | root 0755 | git checkout (detached at the deployed sha); `deploy/` is read from here by `install.sh` |
| `/srv/just-us/bin` | root 0755 | copies of `deploy/bin/*`; symlinked into `/usr/local/sbin` |
| `/srv/just-us/compose/` | root 0755 | copies of the three compose files. Copies, not the checkout, so a `git checkout` never changes a running stack |
| `/srv/just-us/state/image-tag` | root 0644 | the deployed sha (the image tag compose interpolates) |
| `/srv/just-us/site/` | uid 1000, 0755 | `releases/<name>/{client,server,release.json}`, `current -> releases/<name>` (relative link), `HOLD` (rollback pin) |
| `/var/lib/just-us/dumps` | root 0700 | local dumps (newest 7 kept once uploaded) |
| `/etc/just-us/` | root 0750 | `host.env` (0644, no secrets), `jobs.env`, `web.env`, `postgres.env` (0600) |
| Docker volume `just-us-pgdata` | — | Postgres data, on the 30 GiB root volume |
| `/swapfile` | root 0600 | 2 GiB of swap: a safety margin until the build's peak memory is measured (§8.4) |

## 3. Public interfaces

### 3.1 Site origin (`src/server/site-origin.ts`)

```ts
import { z } from 'zod';

/** Used when SITE_ORIGIN is unset (laptop builds, web-check): canonical URLs only, no proxy trust. */
export const UNSET_SITE_ORIGIN = 'https://example.invalid' as const;

/** An https origin with no path, query, fragment, credentials or port: 'https://ec2-3-14-15-92.us-east-2.compute.amazonaws.com'. */
export const siteOriginSchema = z
  .url({ protocol: /^https$/, hostname: z.regexes.domain })
  .refine((value) => new URL(value).origin === value.replace(/\/$/, ''), 'must be a bare origin');

export interface SiteConfiguration {
  readonly site: string;
  /** Empty when SITE_ORIGIN is unset: Astro then trusts no forwarded header (M2-09 F2). */
  readonly allowedDomains: readonly { readonly hostname: string; readonly protocol: 'https' }[];
}

/** Pure. Throws SiteOriginInvalidError (WEB_SITE_ORIGIN_INVALID) naming the value's problem; blank → unset. */
export function siteConfiguration(siteOrigin: string | undefined): SiteConfiguration;
```

`astro.config.ts`:

```ts
const siteSettings = siteConfiguration(process.env.SITE_ORIGIN);
export default defineConfig({
  // …unchanged…
  site: siteSettings.site,
  security: { checkOrigin: true, allowedDomains: [...siteSettings.allowedDomains] },
});
```

`allowedDomains` is serialized into the build manifest, so the **build** needs `SITE_ORIGIN`, not the server. A change
of origin is a reason to rebuild (§3.3).

### 3.2 Release manifest and names (`scripts/site-release/*`)

```ts
// release-names.ts
/** '20261219T221500Z-1a2b3c4' (UTC instant, then the first 7 hex digits of the sha): sorts by time. */
export const RELEASE_NAME_PATTERN: RegExp = /^\d{8}T\d{6}Z-[0-9a-f]{7}$/;
export function releaseName(builtAt: Date, gitRevision: string): string;
/** Pure. Names to remove: all but the newest `keep`, never `current`, and never anything that does not match the pattern. */
export function choosePrunableReleases(
  names: readonly string[],
  current: string | undefined,
  keep: number,
): readonly string[];
export const RELEASES_KEPT = 5;

// release-manifest.ts
export const RELEASE_MANIFEST_FILE = 'release.json' as const;
export const releaseManifestSchema = z
  .object({
    formatVersion: z.literal(1),
    releaseName: z.string().regex(RELEASE_NAME_PATTERN),
    builtAt: z.iso.datetime(),
    gitRevision: z.string().regex(/^[0-9a-f]{40}$/),
    siteOrigin: z.string(),
    /** readDataVersion() at decision time; a later ingest can only make the next check rebuild again. */
    dataVersion: z.number().int().nonnegative(),
    htmlPageCount: z.number().int().nonnegative(),
  })
  .strict();
export type ReleaseManifest = Readonly<z.output<typeof releaseManifestSchema>>;
/** undefined when the release has no manifest (none yet); throws ReleaseManifestInvalidError when it is unparsable. */
export function readReleaseManifest(releaseDirectory: string): Promise<ReleaseManifest | undefined>;
```

### 3.3 Rebuild decision (`release-plan.ts`, pure)

```ts
export const REBUILD_REASONS = [
  'forced', 'no-current-release', 'data-changed', 'code-changed', 'origin-changed', 'daily-refresh',
] as const;
export type RebuildReason = (typeof REBUILD_REASONS)[number];

export type RebuildDecision =
  | { readonly kind: 'build'; readonly reason: RebuildReason }
  | { readonly kind: 'skip'; readonly reason: 'held' | 'unchanged' };

export interface RebuildInputs {
  readonly current: ReleaseManifest | undefined;
  readonly held: boolean;            // HOLD file present (after a rollback)
  readonly force: boolean;           // --force (deploy); overrides `held`
  readonly dataVersion: number;
  readonly gitRevision: string;      // JUST_US_GIT_REVISION baked into the jobs image
  readonly siteOrigin: string;
  readonly now: Date;
}

/**
 * Precedence: force → build; held → skip; no current → build; revision, origin, data version (greater) → build;
 * the current release's builtAt falls on an earlier day in America/Indiana/Indianapolis (DISPLAY_TIME_ZONE) than `now`
 * → 'daily-refresh' (keeps "Data last updated" at most a day stale); otherwise skip 'unchanged'.
 */
export function decideRebuild(inputs: RebuildInputs): RebuildDecision;
```

**The data version (`data-version.ts`).** It is the greatest `ingest_runs.id` among succeeded runs whose `counts` show a
write:

```sql
select coalesce(max(id), 0) as data_version from ingest_runs
 where status = 'succeeded'
   and coalesce((counts->>'inserted')::int, 0) + coalesce((counts->>'updated')::int, 0)
     + coalesce((counts->>'restored')::int, 0) + coalesce((counts->>'removed')::int, 0) > 0
```

`IngestRunCounts` documents that these stay 0 on a no-op re-run. So the 23 quiet federal runs a day rebuild nothing and
restart nothing. A scope that writes without counting is caught by the daily refresh at the latest.

### 3.4 Release sanity (`release-sanity.ts`, pure)

```ts
export interface BuiltReleaseListing {
  readonly htmlPaths: readonly string[];      // relative to client/
  readonly hasServerEntry: boolean;           // server/entry.mjs
}
/**
 * Violations (an empty list means acceptable):
 * - client/index.html, client/404.html or client/lookup/index.html missing; server/entry.mjs missing.
 * - a page type of M2-04's page-types.ts with no page (legislator, bill, vote, lookup, home).
 * - fewer than half the previous release's htmlPageCount (an empty or half-loaded database must not replace the site).
 */
export function checkReleaseSanity(
  next: BuiltReleaseListing,
  previous: ReleaseManifest | undefined,
): readonly string[];
```

### 3.5 Release CLI (`scripts/release-site.ts`)

```ts
export const RELEASE_SITE_EXIT_CODES = { ok: 0, failure: 1, invalidUsage: 2 } as const;
export type ReleaseSiteExitCode = (typeof RELEASE_SITE_EXIT_CODES)[keyof typeof RELEASE_SITE_EXIT_CODES];

/** Options, parsed with zod from argv (commander, as the ingest CLI does). */
export interface ReleaseSiteOptions {
  readonly siteRoot: string;   // --site-root, default JUST_US_SITE_ROOT (/app/site in the container)
  readonly force: boolean;     // --force
  readonly keep: number;       // --keep, default RELEASES_KEPT
}

/** Injected edges, so the integration test can fake the build and the clock. */
export interface ReleaseSiteDependencies {
  readonly clock: Clock;                                                    // @just-us/shared
  readonly readDataVersion: () => Promise<number>;
  readonly buildSite: (outDirectory: string, siteOrigin: string) => Promise<void>;  // `npm run -w @just-us/web build -- --outDir <abs>`; throws ReleaseBuildFailedError
  readonly filesystem: ReleaseFilesystem;                                   // release-filesystem.ts
  readonly logger: Logger;
}

export function runReleaseSite(
  options: ReleaseSiteOptions,
  dependencies: ReleaseSiteDependencies,
): Promise<ReleaseSiteExitCode>;
```

It logs one line per run: `site release finished`, with `{ decision, reason, releaseName?, durationMs?, htmlPageCount? }`.

### 3.6 Server wrapper (`scripts/serve-release.ts`)

This file runs in the `web` image as `node /app/serve-release.ts`. Node 24 strips types natively, and the repo is
`erasableSyntaxOnly`. It imports only `node:*` modules, because the image has no workspace sources and no tsx.

```ts
/** > M2-09's 15 s lookup deadline, < compose stop_grace_period (25 s). */
export const DRAIN_TIMEOUT_MS = 20_000;

export interface DrainableServer {
  readonly close: (callback: (error?: Error) => void) => void;   // http.Server#close: stop accepting, wait for active requests
  readonly closeIdleConnections: () => void;
  readonly stop: () => Promise<void>;                            // adapter's previewable.stop(): destroy every socket
}

/**
 * On the first SIGTERM or SIGINT: close() and closeIdleConnections(), then wait for close or DRAIN_TIMEOUT_MS, then
 * stop(), then exit(0). A second signal exits 1 at once. Returns the handler, which tests call directly.
 */
export function createGracefulShutdown(options: {
  readonly server: DrainableServer;
  readonly drainTimeoutMs: number;
  readonly exit: (code: number) => void;
  readonly schedule: (callback: () => void, ms: number) => void;
  readonly log: (record: Readonly<Record<string, string | number>>) => void;   // one JSON line to stderr
}): (signal: NodeJS.Signals) => void;

/**
 * main (only when this file is the entry): realpath(SITE_CURRENT) pins the release, so later swaps never move a running
 * server. Sets ASTRO_NODE_AUTOSTART=disabled, imports <release>/server/entry.mjs, calls startServer(), installs the
 * handler, and exits 1 if `done` rejects.
 */
```

Pinning matters for two reasons. First, `entry.mjs` lazily imports `server/chunks/*`, and the wrapper must not load
them from a newer release. Second, the old release stays on disk until it is pruned, and pruning never removes
`current`. A swap always restarts `web` (§4.3), so the pinned release is the current one, except during a rollback,
which also restarts.

### 3.7 SCRAM verifier (`scripts/scram-verifier.ts`)

```ts
/** Printable ASCII, so SASLprep is the identity and the verifier matches what Postgres computes. */
export const WEB_ROLE_PASSWORD_PATTERN: RegExp = /^[\x21-\x7e]{12,128}$/;
export const SCRAM_ITERATIONS = 4_096;

/**
 * Pure. 'SCRAM-SHA-256$4096:<salt b64>$<StoredKey b64>:<ServerKey b64>' (RFC 5802/7677, as Postgres stores it):
 * SaltedPassword = PBKDF2-HMAC-SHA-256(password, salt, 4096, 32); ClientKey = HMAC(SaltedPassword, 'Client Key');
 * StoredKey = SHA-256(ClientKey); ServerKey = HMAC(SaltedPassword, 'Server Key'). `salt` is 16 bytes.
 */
export function computeScramSha256Verifier(password: string, salt: Uint8Array): string;
```

In `web-login-role.ts`, `formatStatement` binds the verifier, not the password. Postgres stores an already-encrypted
string as-is (R§3.3), so a failed `CREATE ROLE` / `ALTER ROLE` can only write the verifier to the server log.
`parseWebLoginRole` gains the pattern check. On a failure it throws `WebRoleScriptInvalidUrlError` with the text "the
password must be 12–128 printable ASCII characters". The message never includes the password. `.env.example`'s
`justus_web_local` (16 characters) passes. The rule applies everywhere, not only on EC2, so there is a single code path.

### 3.8 Errors (`src/server/errors.ts` delta)

| Code | Class | Thrown by | Carries |
|---|---|---|---|
| `WEB_SITE_ORIGIN_INVALID` | `SiteOriginInvalidError` | `siteConfiguration`, at config load, so the build fails | `problem`; the value, because an origin is not a secret |
| `WEB_RELEASE_MANIFEST_INVALID` | `ReleaseManifestInvalidError` | `readReleaseManifest` | `releaseName`, zod issue paths |
| `WEB_RELEASE_SANITY_FAILED` | `ReleaseSanityError` | `runReleaseSite` after the build | `releaseName`, `violations[]` |
| `WEB_RELEASE_BUILD_FAILED` | `ReleaseBuildFailedError` | `buildSite` | `exitCode`; the build's own stderr has already streamed to the journal |

### 3.9 Host-script contract

- Every script is bash, starts `set -euo pipefail` and sources `just-us-lib.sh`.
- Arguments are positional and are never passed through `eval`.
- Exit codes: 0 ok, 1 failure, 2 usage. Job exit codes (federal 3, Indiana 75) pass through unchanged.
- Scripts must run under macOS's bash 3.2, because `laptop/local-stack.sh`, `just-us-smoke` and
  `just-us-rate-limit-probe` also run on the laptop. So: no associative arrays, no `mapfile`, no `${var,,}`.
  `deploy-scripts.test.ts` greps for these.

`jobs/entrypoint.sh` vocabulary (anything else exits 2 with usage):

| Word | Runs |
|---|---|
| `ingest <args>` | `node --conditions=development --import tsx packages/ingest/src/cli.ts <args>` |
| `qa <args>` | the same CLI with `qa <args>` |
| `migrate` | `npm run -w @just-us/db migrate` |
| `web-role` | `node … packages/web/scripts/create-web-role.ts` |
| `release-site <args>` | `node … packages/web/scripts/release-site.ts <args>` |

## 4. Data flow

### 4.1 Images (`deploy/Dockerfile`, built on the box, native arm64)

1. **Base:** `ARG NODE_IMAGE=node:24.24.0-bookworm-slim`. Bookworm is glibc, which matches the lockfile's
   `linux-arm64-gnu` bindings for rolldown, lightningcss, tailwind oxide and sharp. The implementer pins the digest once
   the tag is confirmed to exist.
2. **`manifests`:** `WORKDIR /app`; copy `package.json`, `package-lock.json` and every `packages/*/package.json`.
3. **`deps-full`:** `RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund`.
4. **`deps-runtime`:** `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` (R§3.4's verified command).
5. **`jobs`:** `deps-full` plus `COPY packages/ packages/`, `tsconfig.base.json` and `deploy/jobs/entrypoint.sh`.
   `ARG JUST_US_GIT_REVISION` becomes an `ENV`. `USER node`. `ENTRYPOINT ["/app/deploy/jobs/entrypoint.sh"]`. No
   `NODE_ENV`: it behaves as the laptop does.
6. **`web`:** `deps-runtime` plus `COPY packages/web/scripts/serve-release.ts /app/serve-release.ts`.
   `ENV NODE_ENV=production`, which enables M2-09's loopback warning. `USER node`.
   `CMD ["node", "/app/serve-release.ts"]`. The workspace symlinks in `node_modules/@just-us/*` dangle harmlessly,
   because the server bundle inlines workspace code (`noExternal`).
7. **Tags:** `just-us-jobs:<sha>` and `just-us-web:<sha>`. `just-us-deploy` keeps the newest three shas of each and
   removes older images (images are build artefacts, not data).

**Release paths are the same in both containers.** The site directory is mounted at `/app/site` in both, so the
absolute `file://` URLs Astro writes into `entry.mjs` agree. The adapter resolves `client/` relative to the running
`entry.mjs` anyway (`shared.js` `resolveClientDir`). Node resolves the bundle's bare imports from the release's real
path upwards: `/app/site/releases/<name>/server` → … → `/app/node_modules`. A release built by `jobs:<sha>` is served
by `web:<sha>`, so both use one lockfile.

### 4.2 First provisioning (operator; the runbook expands each step)

1. **Laptop:** `just deploy-check`. `aws cloudformation deploy` of `deploy/aws/staging-stack.yaml` with
   `SourceBundleKey` empty. This creates the bucket, role, profile and security group, and **no instance**: the
   instance resources are conditional on the key.
2. **Laptop:** `just deploy-publish <sha>` (bundle → `source/<sha>.bundle`). Then
   `aws s3 cp .claude/dumps/<newest>.dump s3://<bucket>/seed/ --sse AES256`.
3. **Laptop:** update the stack with `SourceBundleKey=source/<sha>.bundle`. This launches the instance and Elastic IP.
   `user-data.sh` then:
   - installs the `aws-cli` snap;
   - fetches and verifies the bundle (`git bundle verify`);
   - clones it to `/srv/just-us/src` and checks out `<sha>`;
   - runs `install.sh`, which sets up the apt repos (Docker with buildx/compose plugins, Caddy), the pinned `just`
     tarball (SHA-256 checked), dirs, units, drop-ins, the swapfile and `systemd-analyze verify`. It enables only
     `just-us-imds-guard` and `caddy`;
   - writes `/var/lib/just-us/first-boot.done`.
4. **SSM session:**
   - `sudo just-us-write-secrets`: prompts with `read -s` for the two API keys. It generates the owner and web
     passwords (`openssl rand -hex 24`) and writes `postgres.env`, `jobs.env` and `web.env` with mode 0600 and the
     URLs pointing at `127.0.0.1:5432/$JUST_US_DATABASE`.
   - `sudo just-us-set-site-address` (defaults to the IMDS `public-hostname` of the Elastic IP) writes `SITE_ADDRESS` /
     `SITE_ORIGIN` and reloads Caddy.
5. **SSM session:** `sudo just-us-deploy <sha> --restore-from seed/<dump>`. See 4.4 and 4.6.
6. **Acceptance:** §8.4.

### 4.3 Timer-driven ingest → release (AC2)

```
just-us-ingest-federal.timer (hourly :17, ±2 min)  ─┐
just-us-ingest-indiana.timer (daily 06:30 Indy)    ─┼─► <ingest>.service ── OnSuccess ─► just-us-site-release.service
just-us-ingest-indiana-full.timer (Sun 05:00 Indy) ─┘        │                              │
                                                    OnFailure ─► just-us-unit-failed@<unit>   flock → release-site → restart web iff moved
just-us-site-release.timer (daily 04:00 Indy) ──────────────────────────────────────────────►┘
```

1. **The ingest service runs** `/srv/just-us/bin/just-us-job ingest federal --rate 2000` (or `ingest indiana`, or
   `ingest indiana --full`). `--congress` and `--session` default to the current ones, so the January cutovers (M2-12)
   need no unit edit. Federal's `SuccessExitStatus=3` treats item failures as success: their holds retry on the next
   run. Indiana's 75 (quota stop) stays a failure, so it is visible.
2. **`just-us-site-release` (host)** does the following:
   - takes `flock -n /run/just-us/site-release.lock`. If another run holds it, it logs `site release already running`
     and exits 0;
   - reads `readlink /srv/just-us/site/current`;
   - runs `just-us-job release-site`;
   - reads the link again.
3. **`release-site` (container)** does the following:
   - reads the current manifest, `HOLD`, `readDataVersion()`, `JUST_US_GIT_REVISION` and `SITE_ORIGIN`, then calls
     `decideRebuild`;
   - on `skip`, logs and exits 0;
   - on `build`, runs `astro build --outDir /app/site/releases/<name>.partial`. The partial suffix means a crash never
     leaves a release-shaped directory;
   - checks sanity. On violations, it removes the partial directory and throws `WEB_RELEASE_SANITY_FAILED`, so the
     current release stays;
   - writes `release.json`, then renames `<name>.partial` to `<name>`;
   - swaps the link: `symlink('releases/<name>', 'current.<pid>')` followed by `rename('current.<pid>', 'current')`.
     The rename is atomic on one filesystem;
   - prunes to `--keep` releases.
4. **The host restarts the web service if the link moved:** `compose restart web`. Compose sends SIGTERM,
   `serve-release` drains for up to 20 s, and the grace period is 25 s. The script then waits for the compose
   healthcheck (`fetch('http://127.0.0.1:4321/')` with status < 500) for up to 60 s. While Node restarts, Caddy holds
   `/lookup/results` requests with `lb_try_duration 10s`. That covers dial failures, which are the restart window. Caddy
   serves the static pages from the new `current` without a reload: `root` follows the link on each request.
5. **Order of operations.** `qa` is not chained, so it never blocks the site. It runs at 08:00 Indianapolis, after the
   06:30 Indiana run. A failing check (exit 3) fails `just-us-qa.service`, which goes through `OnFailure`.

### 4.4 Restore from a `dump-production` file (`just-us-restore <s3-key|path>`)

1. Resolve the source. A path is used as is. An S3 key (`seed/…` or `dumps/…`) is copied with `aws s3 cp` into
   `/var/lib/just-us/dumps/restore-<stamp>.dump` (mode 0600).
2. Run `compose up -d --wait postgres`.
3. **Refuse** if `$JUST_US_DATABASE` exists: `psql -tAc "select 1 from pg_database where datname = …"`. The script
   never drops or overwrites a database. Exit 1, naming the database.
4. **Create the reader role first** (R§3.3). Roles are cluster-wide and the dump's 15 GRANTs need it:
   `docker exec … psql -U justus -d postgres -v ON_ERROR_STOP=1` with migration 0004's guarded `DO $$ … CREATE ROLE
   justus_web_reader NOLOGIN … $$`.
5. Run `docker exec … createdb -U justus "$JUST_US_DATABASE"`.
6. Run `docker exec -i … pg_restore -U justus --no-owner --exit-on-error --single-transaction -d "$JUST_US_DATABASE" <
   file`. With `--single-transaction`, a failure leaves an empty database. The script then prints the `dropdb` command
   for the operator and exits 1. It never drops the database itself (CLAUDE.md "Deletion").
7. Run `just-us-job migrate`. Migrations already in the dump's journal are skipped, and newer ones apply.
8. Run `just-us-job web-role`. It creates `justus_web` from `WEB_DATABASE_URL` through the SCRAM verifier and grants
   the reader group.
9. Run `just-us-job qa`. Exit 0 or 3 is reported. Exit 3 does not fail the restore: the laptop's data has the same
   findings.
10. Print the counts of `bills` and `votes`, and `pg_size_pretty(pg_database_size(…))`. The research saw 3,928 / 2,280
    / 79 MB.

### 4.5 Nightly dump to S3 (AC2)

`just-us-dump.timer` (03:15 Indianapolis) runs `just-us-dump --prefix daily`:

1. Run `just --justfile /srv/just-us/src/justfile --working-directory /srv/just-us/src --set production_database
   "$JUST_US_DATABASE" --set dumps_directory /var/lib/just-us/dumps dump-production`. This is M1-13's tested recipe
   unchanged: `-Fc` through `docker exec just_us_postgres`, mode 0600, a table-of-contents check, and a hard-link
   claim. The compose file keeps `container_name: just_us_postgres` and the user `justus` for this reason.
2. Take the file name from the recipe's `Wrote <path>` line.
3. Run `aws s3 cp <file> s3://$DUMPS_BUCKET/dumps/daily/<name> --sse AES256 --only-show-errors`. On the first day of
   the month, also copy it to `dumps/monthly/`.
4. Run `aws s3api head-object` and compare `ContentLength` with the local size. On a mismatch, exit 1. On a match,
   `touch <file>.uploaded`.
5. Remove local dumps beyond the newest 7, but only those with an `.uploaded` marker. A dump that never reached S3 is
   never removed.

`just-us-deploy` calls `just-us-dump --prefix predeploy` before migrating.

### 4.6 Deploy a new revision (`just-us-deploy <sha> [--restore-from <src>]`)

1. If `/srv/just-us/src` lacks `<sha>`, fetch `source/<sha>.bundle`, run `git bundle verify`,
   `git fetch <bundle> <sha>`, then `git checkout --detach <sha>`.
2. Run `install.sh` (converge). It re-copies `deploy/` files, runs `systemd-analyze verify` and `caddy validate`,
   `daemon-reload`, and reloads Caddy only if the Caddyfile changed.
3. Run `docker build --target jobs` and `--target web` with `--build-arg JUST_US_GIT_REVISION=<sha>`, then write
   `state/image-tag`. The previous tag is kept in `state/image-tag.previous`.
4. Run `compose up -d --wait postgres`.
5. Handle a missing database. If `$JUST_US_DATABASE` is missing and `--restore-from` was given, restore (4.4). If it is
   missing and the flag was not given, stop with "run with --restore-from". If the database exists and the flag was
   given, refuse.
6. Run `just-us-dump --prefix predeploy`. Skip it right after a restore of the same file.
7. Run `just-us-job migrate`, then `just-us-job web-role`.
8. Remove `HOLD` and run `just-us-site-release --force`. On the new image tag, the site release restarts `web`, or
   starts it the first time with `compose up -d --wait web`.
9. Run `just-us-smoke "$SITE_ORIGIN" /srv/just-us/site/current`. Under `CADDY_TLS=internal` it uses `curl -k`.
10. Run `systemctl enable --now` for the six timers (idempotent).

Between steps 7 and 8 the old `web` reads the migrated schema. That is safe because migrations are additive within a
milestone (working-methods §5).

### 4.7 Rollback (`just-us-site-rollback [<release>]`)

1. Choose the target: by default the newest release older than `current`.
2. Read the target's `release.json`. Refuse unless the image `just-us-web:<gitRevision>` exists locally.
3. Write `HOLD`, so timers skip until the next deploy (`decideRebuild` → `skip 'held'`).
4. Swap the link to the target (same atomic pattern). Write `state/image-tag` from the target's revision, if it
   differs.
5. Run `compose up -d --wait web`. This recreates the container on a tag change, and restarts it otherwise.
6. Run the smoke check.

Database migrations are not rolled back (they are additive). To undo data, restore the predeploy dump into a new
database name, which is a runbook procedure. `just-us-deploy` of a fixed revision clears `HOLD`.

### 4.8 Logs: where a human reads them

| Stream | journald selector | Read with |
|---|---|---|
| Ingest, qa, release, dump, deploy | `_SYSTEMD_UNIT=just-us-*.service` | `just-us-logs --unit ingest-federal --since -1d` (pipes `journalctl -o cat` through `jq -R 'fromjson? // .'`) |
| Web server (M2-09's one line per lookup, the loopback warning) | `SYSLOG_IDENTIFIER=just-us-web` | `just-us-logs --web` |
| Postgres | `SYSLOG_IDENTIFIER=just-us-postgres` | `just-us-logs --postgres` |
| Caddy (runtime only, filtered; §6.2) | `_SYSTEMD_UNIT=caddy.service` | `journalctl -u caddy` |
| **Operational events** (M1-12 `msg: "operational event"`, plus unit failures) | all of the above | `just-us-logs --events --since -7d` and the "last 24 h" section of `just-us-status` |

`just-us-unit-failed@.service` runs `systemd-cat -t just-us-alert -p err` with one JSON line in M1-12's shape:

```json
{"level":50,"msg":"operational event","operationalEvent":{"kind":"unit-failed","severity":"critical","source":"systemd","subject":"just-us-ingest-indiana.service","summary":"just-us-ingest-indiana.service failed (exit-code 75); see just-us-logs --unit ingest-indiana","context":{"result":"exit-code","status":"75"}}}
```

As a result, `--events` shows source-invariant events and unit failures in one list. journald is persistent, capped at
1 GiB, and keeps three months. `just-us-status` is the one command a human runs. It shows `systemctl list-timers
'just-us-*'`, `systemctl --failed`, operational events in the last 24 h, the current release manifest, `HOLD`, the
newest S3 dump (`aws s3 ls`), the last ten `ingest_runs` (scope, status, finished_at, through `docker exec … psql`),
`df -h /` and swap use. Push delivery is Q3.

## 5. Error taxonomy

| Situation | Model | Where it surfaces |
|---|---|---|
| Nothing changed since the current release | typed `RebuildDecision { skip, 'unchanged' }` | one info line, exit 0, no restart |
| Release is held after a rollback | typed `skip 'held'` | info line, exit 0 |
| `SITE_ORIGIN` malformed | thrown `WEB_SITE_ORIGIN_INVALID` at config load | the build fails, `release-site` exits 1, the unit fails, `OnFailure` |
| Current `release.json` unparsable | thrown `WEB_RELEASE_MANIFEST_INVALID` | exit 1 until an operator runs a forced release or a deploy. A corrupt manifest is not expected, so it is loud |
| `astro build` fails | thrown `WEB_RELEASE_BUILD_FAILED` | the partial directory is removed, current stays, exit 1 |
| Built release fails sanity (empty database, missing page type) | thrown `WEB_RELEASE_SANITY_FAILED` with violations | the partial directory is removed, current stays, exit 1 |
| Read-only role check fails during the build | existing `WEB_DATABASE_ROLE_NOT_READ_ONLY` | as M2-04 |
| Web password not printable ASCII 12–128 | thrown `WEB_ROLE_SCRIPT_INVALID_URL` | `web-role` exits 1; deploy and restore stop |
| Ingest exit codes | federal 0/1/2/3, Indiana 0/1/75, qa 0/1/2/3 (unchanged) | unit result. `SuccessExitStatus=3` on federal only |
| Restore target exists | script refusal, exit 1 | the message names the database and the `--restore-from` rule |
| `pg_restore` error | exit 1 after `--single-transaction` rollback | the message prints the `dropdb` command; nothing is dropped |
| S3 upload or size mismatch | exit 1, local file kept (no `.uploaded`) | `OnFailure` |
| Site release lock held | exit 0, info line | a manual run finds the timer's run in progress |
| Web not healthy 60 s after restart | exit 1 from `just-us-site-release` | `OnFailure`; Caddy serves the 5xx page on `/lookup/results`, and the static pages keep working |
| Second SIGTERM during drain | `serve-release` exits 1 | Docker would SIGKILL at 25 s anyway |
| Programmer errors (unknown entrypoint word, missing `host.env` key) | exit 2 with usage, or `: "${VAR:?…}"` | immediate, before any side effect |

No address, IP, key or password appears in any message. The scripts never echo env file contents, and
`just-us-write-secrets` uses `read -s` and never runs with `set -x`.

## 6. Idempotency, rate limits, and retries

### 6.1 Idempotency

- `install.sh` converges. Every step is "ensure": apt repos by file, `install -m` copies, `systemctl enable`, an
  iptables rule inserted only if `iptables -C` fails. Running it twice changes nothing.
- `just-us-deploy <sha>` on the deployed sha:
  - rebuilds the images from cache;
  - takes a predeploy dump (a new file, never an overwrite);
  - applies no migrations and re-runs `web-role` (idempotent per M2-04);
  - force-builds a release (a new directory, prune keeps 5);
  - restarts `web` once.

  The site content is byte-identical except the release name.
- `just-us-restore` refuses an existing database, so a second run is a no-op with a message.
- `release-site` is a pure decision plus a build into a fresh directory. A re-run with unchanged data skips. A crash
  leaves only a `.partial` directory, which the next run removes before building.
- Ingest idempotency is the existing design. Timers never start a oneshot that is still active, and the CLI's advisory
  lock refuses a second run of the same family.
- Dumps have timestamped names and are never overwritten (the recipe's hard-link claim). S3 keys carry the same name.

### 6.2 Rate limits and quotas

| Resource | Limit | How this design respects it |
|---|---|---|
| Congress.gov key | 5,000/hour, shared with the laptop | `--rate 2000` on the box. An incremental federal run uses about 120 requests (D§2.4) |
| Open States key | 10/min, 250/day, shared | One daily incremental (tens of requests) and one weekly `--full` (≈ 50, M1-06). M1-13's 61 s minute-window wait still applies. Times are spread: 05:00 Sunday full, 06:30 daily. The laptop must not also run scheduled Indiana ingests on the same key (Q1) |
| Census Geocoder | 2 req/s per process (M2-09) | unchanged. One `web` process means one limiter |
| Let's Encrypt | 50 certificates per registered domain per week. Production limits can lock out a name "for up to a week" | **every first attempt on a new name uses the staging CA** (`ACME_CA=…acme-staging-v02…`), then switches to production. The EC2 name is its own registered domain (PSL, R§3.6) |
| CPU credits (t4g) | baseline ≈ 20% per vCPU | daily builds plus a few data-change builds and seconds-long federal runs. `CreditSpecification: standard` on staging caps the bill (Q6) |

### 6.3 Retries

- **Units.** Units have no `Restart=`: the next timer tick is the retry. Ingest handles its own HTTP retries (M1-03,
  M1-13).
- **Web restarts.** `web` has `restart: unless-stopped` (Docker restarts a crashed server). Caddy has
  `lb_try_duration 10s` / `lb_try_interval 250ms` for dial errors during a restart.
- **Downloads.** `aws s3 cp` uses the CLI's standard retry mode. `install.sh` retries apt once on a lock (`apt-get -o
  DPkg::Lock::Timeout=120`).

## 7. Configuration

### 7.1 Env files on the box

| File | Mode | Keys | Read by |
|---|---|---|---|
| `/etc/just-us/host.env` | 0644 | `JUST_US_ENVIRONMENT=staging`, `SITE_ADDRESS`, `SITE_ORIGIN` (`https://$SITE_ADDRESS`), `ACME_EMAIL`, `ACME_CA` (default LE production; staging URL for first attempts), `CADDY_TLS` (`internal` or the ACME e-mail), `HSTS_MAX_AGE` (86400 on staging), `WEB_PORT=4321`, `JUST_US_DATABASE=justus_production`, `DUMPS_BUCKET`, `AWS_REGION`, `FEDERAL_RATE=2000` | Caddy (drop-in), every host script, compose interpolation |
| `/etc/just-us/jobs.env` | 0600 | `DATABASE_URL` (owner, `127.0.0.1:5432`), `WEB_DATABASE_URL`, `CONGRESS_API_KEY`, `OPENSTATES_API_KEY`, `ANTHROPIC_API_KEY=` (blank), `LOG_LEVEL=info` | `jobs` container |
| `/etc/just-us/web.env` | 0600 | `WEB_DATABASE_URL`, `LOG_LEVEL=info` | `web` container. It never sees an API key or the owner URL |
| `/etc/just-us/postgres.env` | 0600 | `POSTGRES_PASSWORD` (= the owner password in `jobs.env`) | `postgres` container. Kept separate so Postgres sees no API key |

These are three secret files where the research recommended two. The third keeps the API keys out of the Postgres
container's environment. Compose reads all of them as root. SSM Parameter Store replaces them at M5.

### 7.2 Compose (essentials)

`compose.yml` (common):

```yaml
name: just-us
services:
  postgres:
    image: postgres:17.12-alpine          # minor pinned on the box; the laptop's 17-alpine floats
    container_name: ${POSTGRES_CONTAINER_NAME:-just_us_postgres}
    env_file: ${JUST_US_CONFIG_DIR:-/etc/just-us}/postgres.env
    environment: { POSTGRES_USER: justus, POSTGRES_DB: justus }
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck: { test: ["CMD-SHELL", "pg_isready -U justus -d justus"], interval: 3s, timeout: 3s, retries: 20 }
    restart: unless-stopped
    mem_limit: 1g
    logging: { driver: journald, options: { tag: just-us-postgres } }
  web:
    image: just-us-web:${JUST_US_IMAGE_TAG:?image tag}
    env_file: ${JUST_US_CONFIG_DIR:-/etc/just-us}/web.env
    environment: { PORT: "${WEB_PORT:-4321}", SITE_CURRENT: /app/site/current }
    volumes: ["${JUST_US_SITE_DIR:-/srv/just-us/site}:/app/site:ro"]
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    init: true
    stop_grace_period: 25s
    restart: unless-stopped
    depends_on: { postgres: { condition: service_healthy } }
    healthcheck: { test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"], interval: 10s, timeout: 5s, retries: 6 }
    mem_limit: 512m
    logging: { driver: journald, options: { tag: just-us-web } }
  jobs:
    image: just-us-jobs:${JUST_US_IMAGE_TAG:?image tag}
    profiles: [jobs]
    env_file: ${JUST_US_CONFIG_DIR:-/etc/just-us}/jobs.env
    environment: { SITE_ORIGIN: "${SITE_ORIGIN:?site origin}", JUST_US_SITE_ROOT: /app/site, NODE_OPTIONS: --max-old-space-size=1024 }
    volumes: ["${JUST_US_SITE_DIR:-/srv/just-us/site}:/app/site"]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    init: true
    mem_limit: 1536m
    logging: { driver: none }
volumes:
  pgdata: { name: "${PGDATA_VOLUME:-just-us-pgdata}" }
```

`compose.staging.yml` adds:
- `web`: `network_mode: host` and `environment: { HOST: 127.0.0.1 }`.
- `jobs`: `network_mode: host`.
- `postgres`: `ports: ["127.0.0.1:5432:5432"]`.

`compose.local.yml` adds:
- `web`: `HOST: 0.0.0.0` on the project network, plus `ports: ["127.0.0.1:4322:4321"]`.
- `postgres`: `ports: ["127.0.0.1:5434:5432"]`, `POSTGRES_CONTAINER_NAME=just_us_local_postgres` and
  `PGDATA_VOLUME=just-us-local-pgdata`. These never collide with the dev `just_us_postgres` or its volume.
- a `caddy` service (`caddy:2.11.9-alpine`) mounting the same Caddyfile, with `SITE_ADDRESS=localhost`,
  `CADDY_TLS=internal`, `WEB_UPSTREAM=web:4321` and `ports: ["127.0.0.1:8443:443"]`.
- `JUST_US_CONFIG_DIR=./.deploy-local/env` and `JUST_US_SITE_DIR=./.deploy-local/site`.

### 7.3 Caddyfile (`deploy/caddy/Caddyfile`)

```caddyfile
{
	email {$ACME_EMAIL:}
	acme_ca {$ACME_CA:https://acme-v02.api.letsencrypt.org/directory}
	servers {
		# No trusted_proxies: Caddy replaces any incoming X-Forwarded-For with the TCP peer (R§3.1), so the first
		# value Astro reads is the visitor. Add trusted_proxies + trusted_proxies_strict only behind CloudFront.
		protocols h1 h2
	}
	log default {
		output stderr
		# Never store a visitor IP or request URI (CLAUDE.md privacy). http.stdlib's TLS-handshake lines embed the IP in text.
		exclude http.stdlib
		format filter {
			request>remote_ip delete
			request>remote_port delete
			request>client_ip delete
			request>headers delete
			request>uri delete
		}
	}
}

{$SITE_ADDRESS} {
	tls {$CADDY_TLS}
	encode zstd gzip
	# No `log` directive: no access log (M2-09 §7.3). [M2-25 replaces this with a filtered log.]
	header {
		Strict-Transport-Security "max-age={$HSTS_MAX_AGE:86400}"
		X-Content-Type-Options nosniff
		Referrer-Policy same-origin  # M2-30: no-referrer made Origin null on same-site POSTs; headers live in the (security_headers) snippet, imported by every handle_errors block
		X-Frame-Options DENY
		Content-Security-Policy "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'"
		Permissions-Policy "geolocation=(), camera=(), microphone=(), payment=(), usb=(), browsing-topics=()"
		Cross-Origin-Opener-Policy same-origin
		-Server
	}
	@staging expression `{env.JUST_US_ENVIRONMENT} == "staging"`
	# Since M2-24 (2026-12-22) the gate is adapt-time: `"{$JUST_US_ENVIRONMENT}" == "staging"`. `{env.*}` resolved in
	# Caddy's main process, which never had host.env (reloads re-adapt in ExecReload; the process env is set at start).
	header @staging X-Robots-Tag "noindex, nofollow"

	# The address travels only in a POST body; a query on the results route never reaches Node (M2-09 F4), same 303 as the app.
	@resultsWithQuery {
		path /lookup/results
		expression `{query} != ""`
	}
	redir @resultsWithQuery /lookup 303

	# trailingSlash: 'never' — one canonical URL per page; 308 keeps a POST a POST.
	@trailingSlash path_regexp trailing ^(.+)/$
	redir @trailingSlash {re.trailing.1} 308

	handle /lookup/results {
		reverse_proxy {$WEB_UPSTREAM:127.0.0.1:4321} {
			lb_try_duration 10s
			lb_try_interval 250ms
		}
	}

	handle {
		root * {$SITE_DIR:/srv/just-us/site}/current/client
		@hashedAsset path /_astro/*
		header @hashedAsset Cache-Control "public, max-age=31536000, immutable"
		@page not path /_astro/*
		header @page Cache-Control "no-cache"
		# build.format 'directory': /bills/us/119/hr/1 → bills/us/119/hr/1/index.html, rewritten internally (no slash redirect).
		try_files {path} {path}/index.html
		file_server
	}

	handle_errors 404 {
		root * {$SITE_DIR:/srv/just-us/site}/current/client
		rewrite * /404.html
		file_server
	}
	handle_errors 502 503 504 {
		header Content-Type "text/html; charset=utf-8"
		header Retry-After 60
		respond `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Address lookup is restarting</title><h1>Address lookup is restarting</h1><p>Please try again in a minute. Every legislator, bill and vote page still works.</p><p><a href="/lookup">Back to the address form</a></p></html>` 503
	}
}
```

These items are not run yet and are verified in §8: the `try_files` and directory-redirect interaction, the filter
field names, the `exclude` logger name, and `header` placement inside `handle`. `tools/deploy/caddyfile.test.ts` pins
the invariants (no `trusted_proxies`, no site-level `log`, `reverse_proxy` only inside `handle /lookup/results`, the
query redirect present). `caddy validate` in `deploy-check` pins the syntax.

### 7.4 Timers and services

| Unit | Schedule (`OnCalendar`, timezone suffix `America/Indiana/Indianapolis` unless UTC) | ExecStart | Extras |
|---|---|---|---|
| ingest-federal | `*-*-* *:17:00` UTC, `RandomizedDelaySec=120` | `just-us-job ingest federal --rate ${FEDERAL_RATE}` | `SuccessExitStatus=3`, `OnSuccess=just-us-site-release.service`, `TimeoutStartSec=2h` |
| ingest-indiana | `*-*-* 06:30:00 America/Indiana/Indianapolis` | `just-us-job ingest indiana` | `OnSuccess=just-us-site-release.service`, `TimeoutStartSec=1h` |
| ingest-indiana-full | `Sun *-*-* 05:00:00 America/Indiana/Indianapolis` | `just-us-job ingest indiana --full` | as above |
| qa | `*-*-* 08:00:00 America/Indiana/Indianapolis` | `just-us-job qa` | — |
| site-release | `*-*-* 04:00:00 America/Indiana/Indianapolis` | `just-us-site-release` | `TimeoutStartSec=30min` |
| dump | `*-*-* 03:15:00 America/Indiana/Indianapolis` | `just-us-dump --prefix daily` | `TimeoutStartSec=15min` |

Every service has:
- `Type=oneshot`;
- `EnvironmentFile=/etc/just-us/host.env`;
- `After=docker.service network-online.target` and `Requires=docker.service`;
- `OnFailure=just-us-unit-failed@%n.service`;
- `TimeoutStopSec=90`.

Every timer has `Persistent=true`. Ubuntu 24.04 ships systemd 255, which is newer than the 249 that `OnSuccess=` needs.

### 7.5 CLI flags

| Command | Flag | Default |
|---|---|---|
| `release-site` | `--site-root <dir>` / `--force` / `--keep <n>` | `$JUST_US_SITE_ROOT` / off / 5 |
| `just-us-deploy` | `<sha>` (40 hex digits, required), `--restore-from <s3-key\|path>` | — |
| `just-us-dump` | `--prefix daily\|monthly\|predeploy` | `daily` |
| `just-us-site-rollback` | `[<release-name>]` | the previous release |
| `just-us-rate-limit-probe` | `<base-url>`, `--count <n>`, `--spoof <ip>`, `--insecure` | 11, none, off |
| `just-us-smoke` | `<base-url> <site-dir>`, `--insecure` | — |

### 7.6 `justfile` additions (laptop)

```just
# Lint the deploy files: compose config, caddy validate, shellcheck, cfn-lint (Docker images only; no host installs)
deploy-check:
    deploy/laptop/deploy-check.sh
# Build the jobs and web images locally (native arm64 on Apple silicon), tagged with HEAD's sha
deploy-images:
    docker build -f deploy/Dockerfile --target jobs --build-arg JUST_US_GIT_REVISION="$(git rev-parse HEAD)" -t just-us-jobs:local .
    docker build -f deploy/Dockerfile --target web -t just-us-web:local .
# Staging stack on this laptop from the newest .claude/dumps file (or the one given); https://localhost:8443
deploy-local-up *ARGS:
    deploy/laptop/local-stack.sh up "$@"
# Stop the local staging stack (keeps its volume; `--volumes` drops it)
deploy-local-down *ARGS:
    deploy/laptop/local-stack.sh down "$@"
# Bundle a commit and upload it as s3://$DEPLOY_BUCKET/source/<sha>.bundle (needs aws CLI credentials)
deploy-publish REF:
    deploy/laptop/publish-source.sh "$1"
```

`deploy-check` stays out of `just check` (Q7): it pulls images on first run, and the deploy files are pinned in
`check` by `tools/deploy/*.test.ts` anyway.

### 7.7 CloudFormation parameters (`deploy/aws/staging-stack.yaml`)

| Parameter | Default |
|---|---|
| `BucketName` | `just-us-staging-<account-id>` (via `!Sub`) |
| `InstanceType` | `t4g.medium` |
| `VolumeSizeGiB` | 30 (gp3, encrypted, `DeleteOnTermination: true`: recovery is restore-from-S3) |
| `ImageId` | `{{resolve:ssm:/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id}}` |
| `SourceBundleKey` | empty (no instance) |
| `KeyPairName`, `SshCidr` | empty (no key, no port 22) |
| `CpuCredits` | `standard` |
| `BudgetEmail` | empty (no budget). Otherwise an AWS Budget at $40/month with 80% and 100% e-mail notifications |

**Resources:**
- **Bucket:** all four Block Public Access flags, SSE-S3 default, `BucketOwnerEnforced`. Lifecycle rules:
  `dumps/daily/` 35 d, `dumps/predeploy/` 35 d, `dumps/monthly/` 400 d, `seed/` 30 d, `source/` 90 d, and abort
  incomplete multipart uploads after 7 d.
- **Role:** with `AmazonSSMManagedInstanceCore`, plus an inline policy:
  - `s3:PutObject` on `dumps/*`;
  - `s3:GetObject` on `dumps/*`, `seed/*`, `source/*`;
  - `s3:ListBucket` with a `s3:prefix` condition on those three prefixes.

  There is no `DeleteObject`: lifecycle rules expire objects without it.
- **Instance profile.**
- **Security group:** TCP 80 and 443 from `0.0.0.0/0` and `::/0`. Port 22 only when `SshCidr` is set.
- **Instance:** `MetadataOptions: { HttpTokens: required, HttpPutResponseHopLimit: 1, HttpEndpoint: enabled }`,
  `CreditSpecification`, and `UserData` (the parameters plus `install/user-data.sh`, which holds no secrets: user data
  is readable through IMDS and `DescribeInstanceAttribute`).
- **EIP** and its association.
- **Outputs:** `PublicDnsName`, `InstanceId`, `BucketName`.

## 8. Test plan

### 8.1 Acceptance criteria → tests

| AC | Test | Kind | File / procedure |
|---|---|---|---|
| **AC1** a staging URL serves the four page types from live data | `checkReleaseSanity`: every page type present; missing `entry.mjs`, `404.html` or `lookup/index.html`; a less-than-half page count against the previous manifest; first release (no previous) | unit | `scripts/site-release/release-sanity.test.ts` |
| AC1 | `siteConfiguration`: unset or blank → `example.invalid` and `[]`; `https://ec2-3-14-15-92.us-east-2.compute.amazonaws.com` → that site and `[{hostname, protocol:'https'}]`; `http://…`, a path, a port, a query, credentials or a trailing garbage host → `WEB_SITE_ORIGIN_INVALID` | unit | `src/server/site-origin.test.ts` |
| AC1 | **A real release end to end:** a test database with M2-05's page fixtures, `runReleaseSite` with the real `buildSite` into a temp `siteRoot` (`SITE_ORIGIN=https://staging.example.org`). Asserts: `current` → `releases/<name>`; `release.json` parses with the right `dataVersion` and `gitRevision`; the four page types are present; the canonical links use the origin. A second run → skip `unchanged`, link unmoved. An inserted counted `ingest_runs` row → build, link moved, previous kept | integration | `scripts/release-site.integration.test.ts` |
| AC1 | **Drain on SIGTERM:** build with `astro.lookup-fixture.config.ts` (M2-09's) into a temp release, start `node scripts/serve-release.ts` (`SITE_CURRENT` → a temp symlink, free `PORT`). POST the `census-slow` scenario, send SIGTERM 200 ms later. The response completes with a full page, a new connection after the signal is refused, and the process exits 0 within `DRAIN_TIMEOUT_MS`. A second run: two signals → exit 1 | integration | `scripts/serve-release.integration.test.ts` |
| AC1 | `createGracefulShutdown` with a fake server and a recording scheduler: close then idle close; timeout → `stop()` → exit 0; close before timeout → exit 0 without waiting; second signal → exit 1; the log records have no request data | unit | `scripts/serve-release.test.ts` |
| AC1 | **Local stack:** `just deploy-local-up` with the newest `.claude/dumps` file, then `just-us-smoke https://localhost:8443 .deploy-local/site/current --insecure` passes (checks in §8.4 rows S1–S6) | operator (tester runs it and records the output) | `deploy/laptop/local-stack.sh`, `deploy/bin/just-us-smoke` |
| AC1 | **Staging:** §8.4 checklist S1–S12 | operator | runbook |
| **AC2** timer-driven ingest runs and rebuilds | `decideRebuild`: each precedence rule; `daily-refresh` across Indianapolis midnight (fake clock at 04:59Z vs 05:01Z in winter; DST day); held + force → build; held alone → skip; data version equal or lower → skip | unit | `scripts/site-release/release-plan.test.ts` |
| AC2 | `readDataVersion`: no runs → 0; succeeded with all-zero counts ignored; failed runs ignored; `updated`, `restored` or `removed` alone count; returns the max id | integration | `scripts/site-release/data-version.integration.test.ts` |
| AC2 | `choosePrunableReleases`, `releaseName`, `RELEASE_NAME_PATTERN`: keep 5, never current, ignore `.partial` and foreign names | unit | `scripts/site-release/release-names.test.ts` |
| AC2 | Atomic swap and partial cleanup in a temp directory: swap with a reader repeatedly `readlink`ing never sees a missing link; a leftover `.partial` is removed before the next build; a sanity failure leaves `current` untouched | integration (filesystem only, no database) | `scripts/site-release/release-filesystem.integration.test.ts` |
| AC2 | Unit files: every timer has a service; every service is `Type=oneshot` with `OnFailure=just-us-unit-failed@%n.service` and `EnvironmentFile=/etc/just-us/host.env`; the three ingest services have `OnSuccess=just-us-site-release.service`; only federal has `SuccessExitStatus=3`; timers are `Persistent=true`; Indianapolis-zoned calendars on the daily ones; every `ExecStart` names a script in `deploy/bin` | unit | `tools/deploy/systemd-units.test.ts` |
| AC2 | **A dump lands in S3:** the recipe itself is M1-13's (already tested). `deploy-scripts.test.ts` checks that `just-us-dump` calls `dump-production` with both `--set`s, uses `--sse AES256`, compares sizes with `head-object` and deletes only files with an `.uploaded` marker | unit + staging S9 | `tools/deploy/deploy-scripts.test.ts`; runbook |
| AC2 | **Staging:** `systemctl start just-us-ingest-federal.service`, then `just-us-status` shows the run and whether the release built or skipped. Then wait for one natural timer tick of each ingest. An Indiana run with data writes rebuilds the site and restarts `web` once. `aws s3 ls s3://<bucket>/dumps/daily/` lists the night's dump with a matching size | operator | runbook S8–S9 |
| **AC3** a runbook in `docs/research/` says how to redo it from nothing | Every `just-us-*` command, `just deploy-*` recipe and `deploy/…` path named in the runbook exists. Every blocking input of §0 appears in it | unit | `tools/deploy/runbook-commands.test.ts` |
| AC3 | The tester follows the runbook's "from nothing" section against the local stack (`deploy-local-down --volumes`, then up). The operator follows it on AWS on the first provisioning and records deviations into the runbook | operator | runbook |

### 8.2 Further unit tests (behaviour this design specifies)

| Behaviour | File |
|---|---|
| `computeScramSha256Verifier`: format; deterministic for a fixed salt; known vector, where the implementer computes the expected value from RFC 7677's `pencil` / salt `W22ZaJ0SNY7soEsUEjb6gQ==` with an independent `node:crypto` derivation written in the test, not by calling the function | `scripts/scram-verifier.test.ts` |
| The role is created from a verifier: `ensureWebLoginRole` and then a real login with the password succeeds; `pg_authid.rolpassword` starts `SCRAM-SHA-256$4096:`; the statement sent never contains the password (recording client) | `scripts/web-login-role.integration.test.ts` Δ, `web-login-role.test.ts` Δ |
| `parseWebLoginRole` rejects passwords outside `WEB_ROLE_PASSWORD_PATTERN`, and the message excludes the password | `scripts/web-login-role.test.ts` Δ |
| Compose: no `ports` entry without `127.0.0.1:`; `web` and `jobs` have `network_mode: host` in the staging override; `web` has `HOST: 127.0.0.1`; `jobs` has profile `jobs` and `logging.driver: none`; every `env_file` sits under `${JUST_US_CONFIG_DIR…}`; `web` mounts the site read-only; `container_name` defaults to `just_us_postgres` (recipe contract); no literal password | `tools/deploy/compose-files.test.ts` (parses with `yaml`, already a root devDependency) |
| Caddyfile invariants listed in §7.3 | `tools/deploy/caddyfile.test.ts` |
| `.dockerignore` excludes `.env`, `.env.*`, `.claude`, `**/node_modules`, `**/dist`, `.git`, `.deploy-local` | `tools/deploy/dockerignore.test.ts` |
| Scripts: shebang `#!/usr/bin/env bash`, `set -euo pipefail`, sourcing of the lib, none of the bash-4 constructs, no `set -x`, no `eval`; `jobs/entrypoint.sh` uses `exec` for each word and exits 2 otherwise | `tools/deploy/deploy-scripts.test.ts` |
| Stack template: no `s3:DeleteObject`; hop limit 1 and `HttpTokens: required`; no port 22 rule unless the condition holds; Block Public Access fully on; every lifecycle prefix the scripts write is covered | `tools/deploy/stack-template.test.ts` (parses YAML with a schema for the CloudFormation `!Ref`/`!Sub` tags) |

### 8.3 Fixtures

No new recorded HTTP fixtures. Inputs reused:
- M2-09's lookup fixture build and scenarios (`census-slow`) for the drain test;
- M2-05's page fixtures on the test database for the release integration test;
- the newest `.claude/dumps/*.dump` (production stand-in, never committed) for the local stack.

Local commands the implementer runs before handing back:
- `just deploy-check`, made up of:
  - `docker compose … config -q` for both overrides, with `deploy/env/*.example`;
  - `caddy validate` in `caddy:2.11.9-alpine`;
  - `shellcheck` on `deploy/bin/*`, `deploy/install/*.sh`, `deploy/jobs/*.sh` and `deploy/laptop/*.sh`;
  - `cfn-lint deploy/aws/staging-stack.yaml` in the check image.
- `just deploy-images`: both images build on arm64, and `docker run --rm just-us-web:local node --version` reports
  v24.
- `just deploy-local-up` plus the smoke check.
- `just check`.

### 8.4 Staging acceptance checklist (operator; recorded in the runbook with outputs)

| # | Check | Pass |
|---|---|---|
| S1 | `just-us-smoke "$SITE_ORIGIN" /srv/just-us/site/current`. It takes the first `legislators/*`, `bills/**` and `votes/**` page from the release directory, plus `/` and `/lookup` | each 200, `text/html`, `Cache-Control: no-cache`; `/_astro/*` immutable |
| S2 | Trailing slash and `try_files`: `curl -sI $O/legislators/<slug>/` and `curl -sI $O/legislators/<slug>` | 308 to the slashless URL; slashless gives 200 with no redirect |
| S3 | 404: `curl -s -o /dev/null -w '%{http_code}' $O/no-such-page`, and the body is the site's `404.html` | 404 with the site's page |
| S4 | Query never reaches Node: `curl -si -X POST "$O/lookup/results?address=1%20Nonexistent%20Fixture%20Way" -d x=` | 303 `Location: /lookup`; `just-us-logs --web --since -5min` shows no new line |
| S5 | Headers: HSTS, nosniff, `Referrer-Policy`, `X-Frame-Options`, the CSP header, `X-Robots-Tag: noindex, nofollow`, no `Server` | all present |
| S6 | One lookup with the invented no-match address (M2-09 fixture), using `just-us-rate-limit-probe --count 1` | 200 and `Cache-Control: no-store`; one `address lookup request finished` line with `outcome` and no address |
| S7 | **Shared-bucket test (M2-09 §6.1):** source A = the laptop, source B = the instance itself (curl to its own public name: hairpin through the internet gateway, source = the Elastic IP) or CloudShell. `just-us-rate-limit-probe $O --count 11` from A, then `--count 1` from B. Then from A, `--count 1 --spoof <B's public IP>` | A: ten 200s then 429; B's first request 200; A's spoofed request 429 (counted against A); `just-us-logs --web` has no loopback warning |
| S8 | Timer-driven ingest: S1 plus `systemctl start just-us-ingest-indiana.service`, then wait for natural ticks (federal hourly, Indiana 06:30) | `just-us-status`: runs succeeded; `site release finished` with `decision` build or skip as data dictates; `web` restarted only on build |
| S9 | Dump: `systemctl start just-us-dump.service`, then `aws s3 ls s3://$DUMPS_BUCKET/dumps/daily/` | the object is listed, its size equals the local file, `.uploaded` marker present |
| S10 | **TLS, before a domain:** set `ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory`, `CADDY_TLS=$ACME_EMAIL`, `SITE_ADDRESS=<EC2 name>`; `systemctl reload caddy`; `journalctl -u caddy \| grep -E 'certificate obtained\|could not get certificate'`; `curl -kvI $O 2>&1 \| grep issuer` | Either the staging issuer appears ("(STAGING)"), in which case switch `ACME_CA` to production, reload, confirm a trusted issuer and record "EC2 name issues" in the runbook. Or the order is refused, in which case record the error verbatim and set `CADDY_TLS=internal` until a domain exists. `allowedDomains` matches either way, because the origin is https |
| S11 | Caddy log privacy: from A, `docker compose stop web` (as root), POST `/lookup/results`, restart `web`; open a raw TLS connection and close it mid-handshake (`openssl s_client -connect <host>:443 </dev/null`) | `journalctl -u caddy --since -10min` contains neither A's IP nor `/lookup/results`; the 503 page was served with `Retry-After` |
| S12 | Rollback: `just-us-site-rollback` then `just-us-site-release` | the previous release is served; the timer run logs `skip held`; `just-us-deploy <same sha>` clears it |
| S13 | Measurements for M2-02's open sizing question: `release-site`'s `durationMs`; `docker stats --no-stream` peak during a forced build; `free -m` swap use | recorded in the runbook (decides t4g.small vs medium for production) |
| S14 | IMDS guard: `docker compose run --rm --entrypoint node jobs -e "fetch('http://169.254.169.254/latest/api/token',{method:'PUT'}).then(()=>process.exit(1),()=>process.exit(0))"`; as root on the host, `aws sts get-caller-identity` | the container is refused; the host call succeeds |

### 8.5 Runbook outline (`docs/research/ec2-staging-runbook.md`, AC3)

1. **What this is:** one-paragraph shape and the §0 inputs table, with the values actually used.
2. **Laptop prerequisites:** AWS CLI v2 and the Session Manager plugin (operator only), Docker, `just deploy-check`.
3. **From nothing:** stack (no instance) → publish the source → upload the seed dump → update the stack (instance) →
   wait for `first-boot.done` → `just-us-write-secrets` → `just-us-set-site-address` →
   `just-us-deploy <sha> --restore-from seed/<file>`.
4. **TLS:** the S10 procedure and its recorded outcome; adding a domain later (A record → EIP, `SITE_ADDRESS`, staging
   CA first, then `just-us-site-release --force` because the origin changed).
5. **Acceptance:** S1–S14 with the outputs observed.
6. **Daily operation:** `just-us-status`, `just-us-logs --events`, what each unit failure means (exit-code table: 3,
   75, qa 3), and the Open States quota rule.
7. **Deploy a new revision:** `just deploy-publish`, then `just-us-deploy`. **Rollback:** §4.7. **Restore drill:**
   restore the newest daily dump into `justus_restore_check` (an override of `JUST_US_DATABASE` for the one command),
   compare counts with the live database and `qa`, then the operator drops the check database.
8. **Disaster recovery:** terminate, recreate the stack, restore from `dumps/daily/` instead of `seed/`.
9. **Teardown:** empty the bucket (operator decision), delete the stack.
10. **Costs:** §8.6, with the first month's actual bill.

### 8.6 Cost check against M2-02

| Line | Monthly (us-east-2, on-demand) | Source |
|---|---:|---|
| t4g.medium compute (730 h) | $24.53 | D§2.1 (priced 2026-11-14) |
| gp3 30 GiB (images ≈ 2 GiB, swap 2 GiB, data 79 MB) | $2.40 | D§2.1 |
| Elastic IP while attached (same rate as any public IPv4) | $3.65 | D§2.1, R§3.6 |
| S3: 35 daily + 13 monthly dumps × 13 MB ≈ 0.6 GB, source bundles and seed under 0.2 GB with expiry | ≈ $0.02 | D§2.2 |
| SSM Session Manager, journald, IAM | $0 | D§2.5 |
| CPU credits (`standard` mode) | $0 surplus by construction | §6.2 |
| **Total** | **≈ $30.6** (M2-02: $30.6) | |
| Not included | domain ($10–15/year) and Route 53 zone ($0.50) if Dakota uses them; outbound traffic beyond 100 GB/month; the 1-year reservation after launch (≈ $21.5 total) | R§3.9 |

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| **Host processes with only Postgres in Docker** (the research's assumption) | Contradicts M2-02's decision. The later move to ECS would be a rewrite rather than task definitions. |
| One image for everything | Puts the 555 MB full install and the sources into the long-running, internet-facing process. Two images separate the attack surface (`web` has no sources, no tsx, a read-only root filesystem) at no extra build cost (shared stages). |
| Three or more images (ingest, migrate, build separately) | They are the same workspace, sources and tsx. Separate images duplicate layers and multiply tags without isolating anything. The closed entrypoint vocabulary gives the "one process per invocation" property. |
| A separate `migrate` image | See §1. drizzle-orm's migrator needs only what `jobs` has. |
| Bake `dist/` into the web image at `docker build` | The static build reads the database, so a data rebuild would mean an image build (and a database reachable from `docker build`). Releases are data artefacts on a volume, and images are code. |
| Caddy in a container on the bridge network | Published ports go through Docker's NAT or userland proxy. On some paths (IPv6 without ip6tables, hairpin) the peer Caddy sees is the Docker gateway, which collapses every visitor into one rate-limit bucket. Caddy on the host sees real peers. |
| `web` on the bridge network with `127.0.0.1:4321` published | The Node peer becomes the Docker gateway, not `127.0.0.1`, so M2-09's loopback warning would never fire on a missing `allowedDomains`. It does gain IMDS isolation through the hop limit, which the owner-match guard provides instead. |
| Strip the query in Caddy with `rewrite` and proxy anyway | Rewrite semantics for clearing a query are unverified, and the original URI still exists in Caddy's context. A 303 to `/lookup` matches the app's own behaviour and never touches Node. |
| Rebuild after every successful ingest unconditionally | 24+ builds and web restarts a day for hourly federal runs that mostly write nothing (D§4 gap). The data version gate plus a daily floor is about 30 lines of pure code. |
| Restart `web` only when `server/` changed (hash compare) | Saves a few restarts a day at the cost of hashing and a second pinning rule. The drain wrapper plus `lb_try_duration` already makes a restart invisible to static readers and nearly so to lookups. |
| `pg_restore --no-acl` instead of creating the reader role first | Migration 0004 is already recorded in the restored journal, so its GRANTs would never re-run. `justus_web` would then have no read access. |
| nginx + certbot | M2-02 chose Caddy: automatic ACME, a few lines of config. |
| ECR or a registry, images built on the laptop | Adds a pull role, a repository and a push step, for one box that builds natively in a few minutes. Revisit with CI or ECS. |
| GitHub deploy key on the box | A long-lived credential on the instance. The S3 bundle reuses the role the box already has, and it deploys exactly the commit the operator chose. |
| Terraform | A new tool and state file to keep. CloudFormation needs only the AWS CLI the operator already uses, and deleting the stack tears it all down. |
| Imperative `aws` CLI provisioning script | Not idempotent without much code, and a poor "redo from nothing" record. |
| SSM Parameter Store now | The research default defers it to M5. It adds KMS and IAM to the first provisioning. |
| CloudWatch Logs and alarms now | M5 per the plan. journald plus `just-us-status` meets "a human reads". Q3 covers push. |
| A second EBS volume for Postgres | 79 MB of data. Recovery is restore-from-S3, and snapshots of a separate volume are not needed yet. |
| Amazon Linux 2023 | No compose plugin or Caddy package in its repos (R§3.3). |
| Let's Encrypt IP-address certificate | Caddy support for the `shortlived` profile is unconfirmed (R§3.6), and the certificates last 6 days. The EC2 DNS name with a staging-CA trial is the cheaper experiment. |
| `systemd-analyze verify` in `deploy-check` | It needs the referenced executables (docker, the scripts) to exist. It runs inside `install.sh` on the real box instead. The laptop gets structural unit tests. |

## 10. Open questions for Dakota

1. **Once the box runs timers, which copy of `justus_production` is the system of record?** The laptop's stand-in and
   the box would both ingest with the same keys. Open States' 250/day is shared, and the two databases would diverge.
   **Recommendation: the box becomes the system of record. The laptop stops scheduled or production ingests, and pulls
   `dumps/daily/` when it needs production data. Get a second Open States key for the laptop if ad hoc Indiana runs
   continue.**
2. **Astro's script CSP (`security.csp`, stable in 7.4.14).** Caddy's header CSP covers only `frame-ancestors`,
   `base-uri`, `object-src` and `form-action`, so it cannot break islands. Astro's option would add hashed
   `script-src`/`style-src` meta CSP on every page, which changes page bytes (weight budgets) and HTML (html-validate).
   **Recommendation: try it on this card. Keep it if `just check` stays green; otherwise file a follow-up card and ship
   without it.**
3. **Push alerts for unit failures and operational events.** **Recommendation: defer to M5 (CloudWatch metric filter
   or SNS from `just-us-unit-failed@`). For staging, journald plus `just-us-status` is enough, and Dakota runs it after
   each ingest window during the first week.**
4. **S3 retention.** **Recommendation: daily dumps 35 days, monthly 400 days, predeploy 35 days, seed 30 days, source
   bundles 90 days.** From M4 on, dumps hold subscriber e-mail, so the monthly age is a privacy decision as well as a
   recovery one.
5. **Indiana cadence during session.** **Recommendation: once daily plus the weekly `--full` on the shared key. Twice
   daily (06:30 and 18:30) only with a dedicated staging key.**
6. **T4g CPU credits.** **Recommendation: `standard` on staging (a hard $30.6 bill; a long backfill is throttled, not
   billed). `unlimited` on production.**
7. **`deploy-check` in `just check`.** **Recommendation: no.** It pulls three images on first use, and the deploy
   files are already pinned by the `tools/deploy` unit tests that `check` runs.

## 11. Dependencies (each a decision)

- **npm: none.** `yaml`, `zod`, `commander` and `node:crypto` are already present.
- **Container images:**
  - `node:24.24.0-bookworm-slim` (base);
  - `postgres:17.12-alpine` (box);
  - `caddy:2.11.9-alpine` (`deploy-check` and the local stack only);
  - `python:3.13-slim` plus Debian's `shellcheck` and a pinned `cfn-lint` (the local `deploy/check` image).
- **On the box:** docker-ce with buildx and compose plugins, and caddy (vendor apt repos with pinned signing-key
  fingerprints); the `aws-cli` snap; `just` from the GitHub release tarball with a pinned SHA-256.
- **Laptop, operator only:** AWS CLI v2 and the Session Manager plugin.

## 12. To apply on approval (orchestrator edits)

- `CLAUDE.md` repo map: `deploy/ Dockerfile, compose, Caddyfile, systemd units, host scripts, CloudFormation (M2-10)`.
- `CLAUDE.md` Commands: `just deploy-check | deploy-images | deploy-local-up | deploy-local-down | deploy-publish <ref>`.

## Amendments at merge (orchestrator, 2026-12-20)

- Review reversed `DeleteOnTermination: true`: the instance, its Elastic IP and the root volume carry `DeletionPolicy`/`UpdateReplacePolicy: Retain`, the AMI is resolved once at create and pinned, `stack.sh` works through change sets and refuses one that removes or replaces Instance, ElasticIp or Bucket without `--allow-replace`; S3 versioning with 30-day noncurrent expiry.
- The web server entry is M2-09's `scripts/serve-web.ts` (`createWebServer`), wrapped by `serve-release.ts`; the adapter runs in middleware mode.
- Trailing-slash redirects target `https://{hostport}{path}` and never match a path containing a backslash (open-redirect finding); TRACE/TRACK → 405 with `order error before redir`.
- Deploy and rollback wait up to 10 minutes for the release lock, then fail; user data waits for the Elastic IP.
- Data version = count of succeeded runs that wrote anything, including term and deactivation writes.
