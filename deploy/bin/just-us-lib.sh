# shellcheck shell=bash
# Sourced by every deploy/bin script (M2-10 §3.9). Defines paths and helpers; performs no side
# effects on its own. Must stay bash 3.2 compatible: smoke, the probe and local-stack.sh run on macOS.
set -euo pipefail

JUST_US_PROGRAM="$(basename "$0")"
JUST_US_ROOT="${JUST_US_ROOT:-/srv/just-us}"
JUST_US_HOST_ENV="${JUST_US_HOST_ENV:-/etc/just-us/host.env}"
JUST_US_CONFIG_DIR="${JUST_US_CONFIG_DIR:-/etc/just-us}"
JUST_US_COMPOSE_DIR="${JUST_US_COMPOSE_DIR:-$JUST_US_ROOT/compose}"
JUST_US_STATE_DIR="${JUST_US_STATE_DIR:-$JUST_US_ROOT/state}"
JUST_US_SITE_DIR="${JUST_US_SITE_DIR:-$JUST_US_ROOT/site}"
JUST_US_DUMPS_DIR="${JUST_US_DUMPS_DIR:-/var/lib/just-us/dumps}"
JUST_US_SRC_DIR="${JUST_US_SRC_DIR:-$JUST_US_ROOT/src}"
JUST_US_BIN_DIR="${JUST_US_BIN_DIR:-$JUST_US_ROOT/bin}"
JUST_US_RUN_DIR="${JUST_US_RUN_DIR:-/run/just-us}"
# M2-25: where Caddy writes and rolls the filtered access log, and where rolled files wait for the fold.
JUST_US_CADDY_LOG_DIR="${JUST_US_CADDY_LOG_DIR:-/var/log/caddy}"
JUST_US_PAGE_VIEW_LOGS_DIR="${JUST_US_PAGE_VIEW_LOGS_DIR:-$JUST_US_STATE_DIR/page-view-logs}"
# The only names the fold reads: ROLLED_LOG_FILE_NAME in packages/ingest/src/page-views/rolled-log-directory.ts
# (a test compares the two).
# shellcheck disable=SC2034 # read by just-us-fold-page-views
ROLLED_LOG_NAME_PATTERN='^access-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}\.[0-9]{3}-[a-z]+\.log$'
# staging on the box, local on a laptop (deploy/laptop/local-stack.sh).
JUST_US_COMPOSE_OVERRIDE="${JUST_US_COMPOSE_OVERRIDE:-staging}"
POSTGRES_CONTAINER_NAME="${POSTGRES_CONTAINER_NAME:-just_us_postgres}"
export JUST_US_CONFIG_DIR JUST_US_SITE_DIR JUST_US_PAGE_VIEW_LOGS_DIR POSTGRES_CONTAINER_NAME

log() {
  printf '%s: %s\n' "$JUST_US_PROGRAM" "$*" >&2
}

die() {
  log "$*"
  exit 1
}

usage_exit() {
  printf 'usage: %s %s\n' "$JUST_US_PROGRAM" "$*" >&2
  exit 2
}

require_root() {
  [[ "$(id -u)" -eq 0 ]] || die "run as root (sudo $JUST_US_PROGRAM ...)"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "needs $1 on PATH"
}

# Loads host.env (no secrets) into the environment, exported for compose interpolation.
load_host_env() {
  [[ -r "$JUST_US_HOST_ENV" ]] || die "$JUST_US_HOST_ENV is missing; run install.sh first"
  set -a
  # shellcheck disable=SC1090
  . "$JUST_US_HOST_ENV"
  set +a
  : "${JUST_US_DATABASE:?JUST_US_DATABASE must be set in host.env}"
}

# The deployed sha, which compose interpolates as the image tag.
load_image_tag() {
  local tag_file="$JUST_US_STATE_DIR/image-tag"
  [[ -r "$tag_file" ]] || die "$tag_file is missing; run just-us-deploy first"
  JUST_US_IMAGE_TAG="$(cat "$tag_file")"
  [[ "$JUST_US_IMAGE_TAG" =~ ^([0-9a-f]{40}|local)$ ]] || die "$tag_file does not hold a git sha"
  export JUST_US_IMAGE_TAG
}

# docker compose with the common file and the override; the plugin on the box, standalone on laptops.
compose() {
  local files=(-f "$JUST_US_COMPOSE_DIR/compose.yml" -f "$JUST_US_COMPOSE_DIR/compose.$JUST_US_COMPOSE_OVERRIDE.yml")
  if docker compose version >/dev/null 2>&1; then
    docker compose --project-directory "$JUST_US_COMPOSE_DIR" "${files[@]}" "$@"
  else
    docker-compose --project-directory "$JUST_US_COMPOSE_DIR" "${files[@]}" "$@"
  fi
}

# psql as the owner over the container's local socket; extra args pass through (-d, -v, -tA).
postgres_psql() {
  docker exec -i "$POSTGRES_CONTAINER_NAME" psql -U justus -v ON_ERROR_STOP=1 "$@"
}

# True when jobs.env names a login for the subscriber tables, so mail is set up on this box (M4-02).
subscribe_role_is_configured() {
  grep -q '^SUBSCRIBE_DATABASE_URL=.' "$JUST_US_CONFIG_DIR/jobs.env"
}

valid_database_name() {
  [[ "$1" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]
}

database_exists() {
  local found
  found="$(printf "select 1 from pg_database where datname = :'target';\n" |
    postgres_psql -d postgres -tA -v target="$1")"
  [[ "$found" == "1" ]]
}

# Takes an exclusive, non-blocking lock named $1; returns 1 when another run holds it. flock on the
# box; a lock directory where flock is missing (macOS). Released when the shell exits.
take_lock() {
  local name="$1"
  mkdir -p "$JUST_US_RUN_DIR"
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$JUST_US_RUN_DIR/$name.lock"
    flock -n 9
  else
    mkdir "$JUST_US_RUN_DIR/$name.lockdir" 2>/dev/null || return 1
    # shellcheck disable=SC2064
    trap "rmdir '$JUST_US_RUN_DIR/$name.lockdir'" EXIT
  fi
}

# How long a deploy or rollback waits for a timer's release to finish.
RELEASE_LOCK_WAIT_SECONDS=600

# Waits up to $2 seconds (default RELEASE_LOCK_WAIT_SECONDS) for the lock named $1 (same lock as take_lock); returns 1 on time-out.
# Deploys and rollbacks wait: a timer's release finishing first must not turn theirs into a no-op.
wait_for_lock() {
  local name="$1" seconds="${2:-$RELEASE_LOCK_WAIT_SECONDS}" deadline
  mkdir -p "$JUST_US_RUN_DIR"
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$JUST_US_RUN_DIR/$name.lock"
    flock -w "$seconds" 9
  else
    deadline=$((SECONDS + seconds))
    until take_lock "$name"; do
      ((SECONDS < deadline)) || return 1
      sleep 2
    done
  fi
}

current_release() {
  local link
  link="$(readlink "$JUST_US_SITE_DIR/current" 2>/dev/null || true)"
  printf '%s' "${link##*/}"
}

# Waits until the web container reports healthy (up to $1 seconds).
wait_for_healthy_web() {
  local deadline=$((SECONDS + $1)) container status
  while ((SECONDS < deadline)); do
    container="$(compose ps -q web 2>/dev/null || true)"
    if [[ -n "$container" ]]; then
      status="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)"
      [[ "$status" == "healthy" ]] && return 0
    fi
    sleep 2
  done
  return 1
}

# Points $JUST_US_SITE_DIR/current at releases/$1 atomically (symlink + rename, as release-site does).
# GNU mv -T renames onto the link itself instead of moving into the directory it points at (box only).
swap_current_release() {
  local temporary="$JUST_US_SITE_DIR/current.$$"
  ln -sfn "releases/$1" "$temporary"
  mv -fT "$temporary" "$JUST_US_SITE_DIR/current"
}

# first_built_page <client_dir> <type>: the first index.html under <client_dir>/<type> in sorted
# order, or nothing (status 0) when that directory is missing. The sorted listing goes to a scratch
# file and head reads the file. Never `find | sort | head -n 1`: head exits after one line, sort is
# killed by SIGPIPE (141) once its output passes the pipe buffer (64 KiB; 4,009 bill pages did), and
# pipefail + set -e end the caller (M2-22). Errors are checked explicitly because a $( ) caller runs
# this without errexit. LC_ALL=C: byte order, so the box and a laptop pick the same page.
first_built_page() {
  local client_dir="$1" type="$2" listing status=0
  [[ -d "$client_dir/$type" ]] || return 0
  listing="$(mktemp)"
  { find "$client_dir/$type" -name index.html -type f | LC_ALL=C sort >"$listing"; } || status=$?
  if [[ "$status" -eq 0 ]]; then
    head -n 1 "$listing" || status=$?
  fi
  rm -f -- "${listing:?}"
  return "$status"
}

# record_synthetic_lookups <status>...: one journal line under just-us-synthetic naming how our own lookup
# requests were answered, so just-us-digest can subtract them from the visitors' (M2-26). Statuses only. Skips
# anything but three digits (curl's 000 twice). Does nothing where systemd-cat is missing (a laptop); a
# journal that refuses the line never fails the caller's checks.
record_synthetic_lookups() {
  local status statuses=""
  command -v systemd-cat >/dev/null 2>&1 || return 0
  for status in "$@"; do
    if [[ "$status" =~ ^[0-9]{3}$ ]]; then
      statuses="${statuses:+$statuses }$status"
    fi
  done
  [[ -n "$statuses" ]] || return 0
  printf '{"msg":"synthetic lookups finished","statuses":"%s"}\n' "$statuses" | systemd-cat -t just-us-synthetic ||
    log "warning: could not record our own lookups; the weekly digest will count them as visitors"
}

# EC2 public DNS names (the Elastic IP's hostname before a domain exists) end in this suffix.
readonly EC2_HOSTNAME_SUFFIX=".amazonaws.com"

# www_site_address <host>: the Caddyfile's WWW_SITE_ADDRESS for SITE_ADDRESS=<host> (M2-22). Prints
# www.<host> only for a registrable apex (exactly one dot, no colon, not all digits), where the www
# CNAME exists. Prints nothing for a subdomain (staging.just-us.fyi has no www. record), an IP literal,
# localhost or an EC2 hostname: Caddy would retry a certificate for a www. name with no DNS forever.
# An empty value adds no second site address.
www_site_address() {
  local host="$1" without_dots
  # The named cases document the hosts we meet; the one-dot rule below excludes most of them anyway.
  case "$host" in
    "" | localhost | *.localhost | www.* | *"$EC2_HOSTNAME_SUFFIX" | *:*) return 0 ;;
    *[!0-9.]*) ;;
    *) return 0 ;; # digits and dots only: an IPv4 literal
  esac
  without_dots="${host//./}"
  [[ $((${#host} - ${#without_dots})) -eq 1 ]] || return 0
  printf 'www.%s' "$host"
}
