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

# Typecheck, lint, test. main must always pass this.
check: typecheck lint test

# Generate a migration from the Drizzle schema
db-generate:
    npm run -w @just-us/db generate

# Apply migrations to DATABASE_URL
db-migrate:
    npm run -w @just-us/db migrate

# Drop and recreate dev + test databases, then migrate both
db-reset:
    npm run -w @just-us/db reset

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
