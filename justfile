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

# Run tests (integration tests need `just up`)
test *ARGS:
    npx vitest run --passWithNoTests "$@"

# Typecheck, lint, check migrations, test. main must always pass this.
check: typecheck lint db-check-migrations test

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
