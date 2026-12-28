#!/usr/bin/env bash
# just deploy-local-up [<dump>] | deploy-local-down [--volumes] (M2-10 §7.6, §8.1):
# the staging stack on this laptop, driven by the same host scripts as the box: images, restore of
# the newest .claude/dumps file (or the one given), a forced release, web, caddy, then the smoke
# check against https://localhost:8443. Never touches the dev just_us_postgres or its volume.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
local_dir="$repo/.deploy-local"
export JUST_US_HOST_ENV="$local_dir/host.env"
export JUST_US_CONFIG_DIR="$local_dir/env"
export JUST_US_SITE_DIR="$local_dir/site"
export JUST_US_STATE_DIR="$local_dir/state"
export JUST_US_RUN_DIR="$local_dir/run"
export JUST_US_COMPOSE_DIR="$repo/deploy"
export JUST_US_COMPOSE_OVERRIDE=local
export JUST_US_BIN_DIR="$repo/deploy/bin"
export POSTGRES_CONTAINER_NAME=just_us_local_postgres
export PGDATA_VOLUME=just-us-local-pgdata
export COMPOSE_PROJECT_NAME=just-us-local

# shellcheck source=../bin/just-us-lib.sh
. "$repo/deploy/bin/just-us-lib.sh"

readonly LOCAL_ORIGIN=https://localhost:8443

write_local_config() {
  mkdir -p "$JUST_US_CONFIG_DIR" "$JUST_US_SITE_DIR/releases" "$JUST_US_STATE_DIR" "$JUST_US_RUN_DIR"
  chmod 0700 "$JUST_US_CONFIG_DIR"
  if [[ ! -f "$JUST_US_HOST_ENV" ]]; then
    # example.invalid: the build trusts no forwarded header locally (Caddy's peer is a container).
    printf '%s\n' JUST_US_ENVIRONMENT=staging JUST_US_DATABASE=justus_production \
      SITE_ORIGIN=https://example.invalid DUMPS_BUCKET= >"$JUST_US_HOST_ENV"
  fi
  if [[ ! -f "$JUST_US_CONFIG_DIR/jobs.env" ]]; then
    local owner_password web_password subscribe_password
    owner_password="$(openssl rand -hex 24)"
    web_password="$(openssl rand -hex 24)"
    subscribe_password="$(openssl rand -hex 24)"
    (
      umask 077
      printf 'POSTGRES_PASSWORD=%s\n' "$owner_password" >"$JUST_US_CONFIG_DIR/postgres.env"
      printf 'DATABASE_URL=postgres://justus:%s@postgres:5432/justus_production\nWEB_DATABASE_URL=postgres://justus_web:%s@postgres:5432/justus_production\nCONGRESS_API_KEY=\nOPENSTATES_API_KEY=\nANTHROPIC_API_KEY=\nLOG_LEVEL=info\nSUBSCRIBE_DATABASE_URL=postgres://justus_subscriber:%s@postgres:5432/justus_production\n' \
        "$owner_password" "$web_password" "$subscribe_password" >"$JUST_US_CONFIG_DIR/jobs.env"
      printf 'WEB_DATABASE_URL=postgres://justus_web:%s@postgres:5432/justus_production\nLOG_LEVEL=info\n' \
        "$web_password" >"$JUST_US_CONFIG_DIR/web.env"
    )
  fi
  printf 'local\n' >"$JUST_US_STATE_DIR/image-tag"
}

# The newest dump in the main checkout's .claude/dumps (from a worktree) or this checkout's. Only
# existing directories are searched: find exits non-zero on a missing one, which pipefail would turn
# into a silent exit of the whole script.
newest_dump() {
  local directory directories=()
  for directory in "$repo/../../dumps" "$repo/.claude/dumps"; do
    [[ -d "$directory" ]] && directories+=("$directory")
  done
  [[ ${#directories[@]} -gt 0 ]] || return 0
  find "${directories[@]}" -maxdepth 1 -name 'justus_production-*.dump' | sort | tail -n 1
}

up() {
  local dump="${1:-}" started=$SECONDS
  [[ -n "$dump" ]] || dump="$(newest_dump)"
  [[ -f "$dump" ]] || die "no dump found; pass one: just deploy-local-up <path>"
  write_local_config
  load_host_env
  load_image_tag
  for image in just-us-web:local just-us-jobs:local; do
    docker image inspect "$image" >/dev/null 2>&1 || die "$image is missing; run just deploy-images first"
  done

  compose up -d --wait postgres
  if database_exists "$JUST_US_DATABASE"; then
    log "$JUST_US_DATABASE exists in the local volume; skipping the restore (deploy-local-down --volumes to start over)"
    "$JUST_US_BIN_DIR/just-us-job" migrate
    "$JUST_US_BIN_DIR/just-us-job" web-role
  else
    "$JUST_US_BIN_DIR/just-us-restore" "$dump"
  fi
  # The login only, as a rehearsal: without a Postmark token mail stays off here. A jobs.env from before M4-02
  # has no URL for it.
  if subscribe_role_is_configured; then
    "$JUST_US_BIN_DIR/just-us-job" subscribe-role
  fi
  local restore_done=$SECONDS
  # The laptop has no public origin (host.env sets SITE_ORIGIN to the example.invalid fallback).
  "$JUST_US_BIN_DIR/just-us-site-release" --force --allow-fallback-origin
  local release_done=$SECONDS
  compose up -d --wait caddy
  log "timings: restore $((restore_done - started))s, release $((release_done - restore_done))s, total $((SECONDS - started))s"
  "$JUST_US_BIN_DIR/just-us-smoke" "$LOCAL_ORIGIN" "$JUST_US_SITE_DIR/current" --insecure
}

down() {
  case "${1:-}" in
    "") compose --profile jobs down ;;
    --volumes) compose --profile jobs down --volumes ;;
    *) usage_exit "down [--volumes]" ;;
  esac
}

case "${1:-}" in
  up)
    shift
    [[ $# -le 1 ]] || usage_exit "up [<dump>]"
    up "$@"
    ;;
  down)
    shift
    down "$@"
    ;;
  *) usage_exit "up [<dump>] | down [--volumes]" ;;
esac
