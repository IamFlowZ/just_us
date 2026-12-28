set dotenv-load := true
# Recipe arguments arrive as shell positionals ("$@"), never spliced into the command line, so an
# address containing ; ` $ # or an apostrophe is passed through verbatim instead of being interpreted.
set positional-arguments := true

# Standalone docker-compose is installed here; fall back to the docker plugin elsewhere.
compose := if `command -v docker-compose >/dev/null 2>&1 && echo yes || echo no` == "yes" { "docker-compose" } else { "docker compose" }
# Run TypeScript sources directly; the `development` export condition points at package sources.
node_ts := "node --conditions=development --import tsx"

# List recipes
default:
    @just --list --unsorted

# Install dependencies exactly as locked
install:
    npm ci

# Start Postgres (dev + test databases) and wait until healthy
up:
    {{compose}} up -d --wait

# Stop Postgres, keep data
down:
    {{compose}} down

# Stop Postgres and delete its data volume
nuke:
    {{compose}} down -v

# Container status
ps:
    {{compose}} ps

# Typecheck every package via project references
typecheck:
    npx tsc -b

# Lint and format check
lint:
    npx biome check .

# Apply lint and format fixes
fix:
    npx biome check --write .

# The test runner; the recipe test swaps it (`--set vitest …`) for a stub that records its runs.
vitest := "npx vitest"
# Playwright's headless Chromium, which the browser tests (table reflow, a11y-browser) launch. A quick
# no-op once downloaded. `test` runs it before any suite (M2-18); the recipe test swaps it for a stub.
playwright_install := "npx -w @just-us/web playwright install --only-shell chromium"

# Run tests (integration tests need `just up`); Chromium is installed first. With arguments: one vitest run over every project.
# Without: `node` first, alone (its lock-timeout integration tests are wall-clock by nature; its cost
# checks are counted or CPU-calibrated since M2-20), then `web` (parallel files) and `web-build` (the
# real-build suites, one file at a time) as two concurrent runs. Vitest starts a single-worker project only after the parallel ones
# finish, so in one process the minutes of builds would be appended to the run instead of overlapping
# `web` (M2-19). web-build's output is buffered and printed after `web`'s; any run failing fails this.
test *ARGS:
    #!/usr/bin/env bash
    set -o pipefail
    {{playwright_install}} || { echo "just test: installing Chromium failed (it needs network access once)" >&2; exit 1; }
    if [ "$#" -gt 0 ]; then
      exec {{vitest}} run --passWithNoTests "$@"
    fi
    build_log="$(mktemp "${TMPDIR:-/tmp}/just-test-web-build.XXXXXX")"
    build_pid=""
    cleanup() {
      if [ -n "$build_pid" ] && kill -0 "$build_pid" 2>/dev/null; then kill "$build_pid" 2>/dev/null; fi
      rm -f "$build_log"
    }
    trap cleanup EXIT
    trap 'exit 130' INT TERM
    echo "===== vitest --project node ====="
    {{vitest}} run --passWithNoTests --project node
    node_status=$?
    {{vitest}} run --passWithNoTests --project web-build >"$build_log" 2>&1 &
    build_pid=$!
    echo
    echo "===== vitest --project web (web-build runs concurrently) ====="
    {{vitest}} run --passWithNoTests --project web
    web_status=$?
    wait "$build_pid"
    build_status=$?
    build_pid=""
    echo
    echo "===== vitest --project web-build ====="
    cat "$build_log"
    echo "just test: node exit ${node_status}, web exit ${web_status}, web-build exit ${build_status}"
    [ "$node_status" -eq 0 ] && [ "$web_status" -eq 0 ] && [ "$build_status" -eq 0 ]

# Typecheck, lint, check migrations, test, web checks, browser checks. main must always pass this.
check: typecheck lint db-check-migrations test web-check a11y-browser

# Wall-clock cost of the log redaction safety net against its former test budgets (M2-20). Not in check:
# the tests assert linear work and calibrated time instead; run this on a quiet machine to see milliseconds.
bench-logging:
    {{node_ts}} packages/shared/scripts/bench-logging.ts

# Generate a migration from the Drizzle schema
db-generate:
    npm run -w @just-us/db generate

# Apply migrations to DATABASE_URL
db-migrate:
    npm run -w @just-us/db migrate

# Drop and recreate dev + test databases, then migrate both. Local servers only unless --i-know-this-is-remote
db-reset *ARGS:
    {{node_ts}} packages/db/src/reset.ts "$@"

# Drop throwaway test databases that killed test runs left behind (idle ones only); --dry-run lists them
db-clean-test *ARGS:
    {{node_ts}} packages/db/src/clean-test-databases.ts "$@"

# The migrations folder db-check-migrations compares with the schema (relative to packages/db)
drizzle_migrations := "drizzle"

# Fail when the Drizzle schema and the committed migrations disagree (drizzle-kit generate would write a migration)
db-check-migrations:
    #!/usr/bin/env bash
    set -euo pipefail
    cd packages/db
    # drizzle-kit prefixes --out with ./, so the scratch copy must be a relative path. The PID keeps
    # concurrent runs in one checkout apart. Git-ignored, and removed on every exit.
    scratch=".drizzle-check-$$"
    log="$(mktemp)"
    trap 'rm -rf "$scratch" "$log"' EXIT
    cp -R "{{drizzle_migrations}}" "$scratch"
    # CLI flags instead of drizzle.config.ts, so the output goes to the scratch copy. stdin is /dev/null,
    # so an ambiguous rename fails instead of waiting for an answer.
    # drizzle-kit exits 0 even when it crashes (an unreadable journal, a schema module that throws),
    # so fail closed: the run counts only if it printed one of its two completion lines.
    if ! npx drizzle-kit generate --dialect postgresql --schema ./src/schema/index.ts --out "./$scratch" </dev/null >"$log" 2>&1 \
      || ! grep -Eq 'No schema changes, nothing to migrate|Your SQL migration file' "$log"; then
      cat "$log" >&2
      echo "db-check-migrations: drizzle-kit generate failed (no completion line in its output); run 'just db-generate' to see it interactively." >&2
      exit 1
    fi
    if ! diff -r "{{drizzle_migrations}}" "$scratch" >/dev/null; then
      echo "db-check-migrations: the Drizzle schema and the committed migrations disagree. drizzle-kit generate would write:" >&2
      diff -r "{{drizzle_migrations}}" "$scratch" >&2 || true
      echo "Run 'just db-generate' and commit the migration, or revert the schema change." >&2
      exit 1
    fi

# Seed Indiana district rows and the tracked legislative sessions into DATABASE_URL (idempotent)
db-seed:
    npm run -w @just-us/db seed

# Production stand-in (M1-08 gate 1, option a) and where its dumps go; `--set` overrides them for the recipe test
production_database := "justus_production"
dumps_directory := ".claude/dumps"
# Tables whose rows a dump leaves out, separated by spaces; none by default (M4-01: the monthly dump on the server)
dump_without_rows_of := ""

# Dump justus_production (pg_dump -Fc, via the container) into .claude/dumps/, then copy it off this laptop
dump-production:
    #!/usr/bin/env bash
    set -euo pipefail
    # Owner-only from the start: from M4 on a dump holds subscriber e-mail addresses.
    umask 077
    database={{quote(production_database)}}
    directory={{quote(dumps_directory)}}
    read -r -a tables_without_rows <<< {{quote(dump_without_rows_of)}}
    exclusions=()
    # The + expansions below: bash 3.2 (macOS) calls an empty array unset under `set -u`.
    for table in ${tables_without_rows[@]+"${tables_without_rows[@]}"}; do
        exclusions+=("--exclude-table-data=public.$table")
    done
    target="$directory/$database-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
    # The process id makes the partial name unique per run: two runs in the same second never share it.
    partial="$target.$$.partial"
    if [[ -e "$target" ]]; then echo "dump-production: $target already exists; not overwriting it" >&2; exit 1; fi
    mkdir -p "$directory"
    # Claim the partial file exclusively (noclobber) before registering the cleanup trap, so the trap
    # can only ever remove a file this process created.
    set -o noclobber
    : > "$partial"
    trap 'rm -f "$partial"' EXIT
    # The container's pg_dump is the server's own version (Postgres 17); the host needs none. It
    # connects over the container's local socket, so no connection string or password is involved.
    # `>|` writes into the partial file this process just claimed.
    docker exec just_us_postgres pg_dump --username=justus --format=custom --dbname="$database" ${exclusions[@]+"${exclusions[@]}"} >| "$partial"
    # Read the archive's table of contents back: an empty or garbled file fails here, not at restore time.
    contents=$(docker exec -i just_us_postgres pg_restore --list < "$partial")
    # pg_dump ignores an exclusion that names no table, so a renamed table would end up in the dump unnoticed.
    for table in ${tables_without_rows[@]+"${tables_without_rows[@]}"}; do
        if [[ "$contents" != *" TABLE public $table "* || "$contents" == *" TABLE DATA public $table "* ]]; then
            echo "dump-production: $table is missing from the dump, or its rows are in it; no dump written" >&2
            exit 1
        fi
    done
    # A hard link never replaces an existing file, so the final name is claimed atomically. A run that
    # loses the race for the name says so in the recipe's own words; the EXIT trap removes its partial.
    if ! link_error=$(ln "$partial" "$target" 2>&1); then
        if [[ -e "$target" ]]; then
            echo "dump-production: $target already exists; not overwriting it" >&2
        else
            echo "dump-production: could not create $target: $link_error" >&2
        fi
        exit 1
    fi
    rm -f "$partial"
    trap - EXIT
    echo "Wrote $target ($(du -h "$target" | cut -f1))"
    echo "Restore: docker exec just_us_postgres createdb -U justus <name> && docker exec -i just_us_postgres pg_restore -U justus --no-owner -d <name> < $target"
    echo "REMINDER: copy $target off this laptop now (the Docker volume and this dump share one disk)."

# Ingest CLI, e.g. `just ingest federal --congress 119 --since 2026-09-01`
ingest *ARGS:
    {{node_ts}} packages/ingest/src/cli.ts "$@"

# Address lookup CLI, e.g. `just lookup "200 W Washington St, Indianapolis, IN 46204"`
# The leading @ stops just from echoing the command line, which would print the address to stderr.
lookup *ARGS:
    @{{node_ts}} packages/geo/src/cli.ts "$@"

# Data-quality report over the ingested data
qa *ARGS:
    {{node_ts}} packages/ingest/src/cli.ts qa "$@"

# Render the kanban board
board *ARGS:
    {{node_ts}} tools/board.ts "$@"

# Print one card, e.g. `just card M1-04`
card ID:
    {{node_ts}} tools/board.ts card "$1"

# Astro dev server for packages/web (needs `just up`, `just db-migrate` and `just web-role`)
web-dev *ARGS:
    npm run -w @just-us/web dev -- "$@"

# Static build of packages/web into packages/web/dist (reads WEB_DATABASE_URL, read-only)
web-build:
    npm run -w @just-us/web build

# Create or update the read-only login role named in WEB_DATABASE_URL (runs as DATABASE_URL's owner)
web-role:
    {{node_ts}} packages/web/scripts/create-web-role.ts

# Create or update the login role named in SUBSCRIBE_DATABASE_URL and check its rights (runs as DATABASE_URL's owner)
subscribe-role:
    {{node_ts}} packages/web/scripts/create-subscribe-role.ts

# Regenerate packages/web/src/styles/tokens.css from design-tokens.ts
web-tokens:
    {{node_ts}} packages/web/scripts/write-tokens-css.ts

# Rewrite packages/web/public (favicon set, web manifest) from the site's font; a test compares the committed files
web-icons:
    {{node_ts}} packages/web/scripts/write-site-icons.ts

# Read every page's data once (readSitePages, read-only role) and check page counts against the tables
web-enumeration:
    {{node_ts}} packages/web/scripts/measure-site-enumeration.ts

# Re-record the read models' fixtures from the dev database `justus` (read-only role; refuses any other database)
web-record-read-model-fixtures:
    {{node_ts}} packages/web/scripts/record-read-model-fixtures.ts

# Re-record the bill page's BillPageView fixtures from the dev database `justus` (read-only role; refuses any other database)
web-record-bill-fixtures:
    {{node_ts}} packages/web/scripts/record-bill-page-fixtures.ts

# Re-record the legislator page's view fixtures from the dev database `justus` (read-only role; refuses any other database)
web-record-legislator-fixtures:
    {{node_ts}} packages/web/scripts/record-legislator-fixtures.ts

# Re-record the vote page's fixtures from the dev database `justus` (read-only role; refuses any other database)
web-record-vote-fixtures:
    {{node_ts}} packages/web/scripts/record-vote-fixtures.ts

# Render the marketing copy kit into docs/marketing/dist/review (sources under the text); --publish writes paste-ready text
marketing *ARGS:
    {{node_ts}} packages/web/scripts/render-marketing.ts "$@"

# Browser-less accessibility, HTML and weight checks over the built site
web-check: web-build
    npm run -w @just-us/web typecheck:templates
    # html-validate: valid-autocomplete is off site-wide by decision (M2-09 gate 1, Q4): the one-line
    # address field uses autocomplete="street-address", which the HTML spec lists for multi-line
    # controls only; a <textarea> would stop Enter from submitting. .htmlvalidate.json allows no comments.
    {{node_ts}} packages/web/scripts/validate-html.ts packages/web/dist/client
    {{node_ts}} packages/web/scripts/audit-dist.ts packages/web/dist/client
    {{node_ts}} packages/web/scripts/check-sitemap.ts packages/web/dist/client
    # M2-29: link-preview tags per page type, card images, icons and the web manifest.
    {{node_ts}} packages/web/scripts/check-share-assets.ts packages/web/dist/client
    {{node_ts}} packages/web/scripts/check-page-weight.ts packages/web/dist/client
    # M2-03: fails while any built page still shows a "PLACEHOLDER:" mark (facts only Dakota can supply).
    {{node_ts}} packages/web/scripts/check-placeholders.ts packages/web/dist/client

# Part of `check` (M2-06): axe with contrast, 320px reflow and reduced motion in headless Chromium, first and largest page per type
a11y-browser: web-build
    {{playwright_install}}
    {{node_ts}} packages/web/scripts/a11y-browser.ts packages/web/dist/client

# Lint the deploy files: compose config, caddy validate, shellcheck, cfn-lint (Docker images only; no host installs)
deploy-check:
    deploy/laptop/deploy-check.sh

# Build the jobs and web images locally (native arm64 on Apple silicon), tagged :local
deploy-images:
    docker build -f deploy/Dockerfile --target web -t just-us-web:local .
    docker build -f deploy/Dockerfile --target jobs --build-arg JUST_US_GIT_REVISION="$(git rev-parse HEAD)" -t just-us-jobs:local .

# Staging stack on this laptop from the newest .claude/dumps file (or the one given); https://localhost:8443
deploy-local-up *ARGS:
    deploy/laptop/local-stack.sh up "$@"

# Stop the local staging stack (keeps its volume; `--volumes` drops it)
deploy-local-down *ARGS:
    deploy/laptop/local-stack.sh down "$@"

# Bundle a commit and upload it as s3://<bucket>/source/<sha>.bundle (needs aws CLI credentials)
deploy-publish REF:
    deploy/laptop/publish-source.sh "$1"

# The operator's weekly digest from S3 (needs aws CLI credentials): `just digest` lists the weeks and prints the newest, `just digest 2026-W52` prints that one
digest *WEEK:
    @deploy/laptop/digest.sh "$@"
