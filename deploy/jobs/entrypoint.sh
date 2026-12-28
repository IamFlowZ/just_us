#!/usr/bin/env bash
# The jobs image's closed vocabulary (M2-10 §3.9). Anything else exits 2 with usage.
set -euo pipefail

readonly NODE_TS=(node --conditions=development --import tsx)

usage() {
  echo "usage: entrypoint.sh ingest <args> | qa <args> | migrate | web-role | release-site <args> | fold-page-views <directory> | digest <args>" >&2
  exit 2
}

[[ $# -ge 1 ]] || usage
word="$1"
shift

cd /app
case "$word" in
  ingest)
    exec "${NODE_TS[@]}" packages/ingest/src/cli.ts "$@"
    ;;
  qa)
    exec "${NODE_TS[@]}" packages/ingest/src/cli.ts qa "$@"
    ;;
  migrate)
    [[ $# -eq 0 ]] || usage
    exec npm run --silent -w @just-us/db migrate
    ;;
  web-role)
    [[ $# -eq 0 ]] || usage
    exec "${NODE_TS[@]}" packages/web/scripts/create-web-role.ts
    ;;
  release-site)
    exec "${NODE_TS[@]}" packages/web/scripts/release-site.ts "$@"
    ;;
  fold-page-views)
    exec "${NODE_TS[@]}" packages/ingest/src/cli.ts fold-page-views "$@"
    ;;
  digest)
    exec "${NODE_TS[@]}" packages/ingest/src/cli.ts digest "$@"
    ;;
  *)
    usage
    ;;
esac
