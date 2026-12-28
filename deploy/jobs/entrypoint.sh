#!/usr/bin/env bash
# The jobs image's closed vocabulary (M2-10 §3.9). Anything else exits 2 with usage.
set -euo pipefail

readonly NODE_TS=(node --conditions=development --import tsx)

usage() {
  echo "usage: entrypoint.sh ingest <args> | qa <args> | migrate | web-role | subscribe-role | release-site <args> | fold-page-views <directory> | digest <args> | sends-reconcile | subscriber-purge | subscriber-delete" >&2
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
  subscribe-role)
    [[ $# -eq 0 ]] || usage
    exec "${NODE_TS[@]}" packages/web/scripts/create-subscribe-role.ts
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
  # No arguments: subscriber-delete reads the address from standard input, so that it is in no process list
  # or shell history (M4-01 §4.5).
  sends-reconcile | subscriber-purge | subscriber-delete)
    [[ $# -eq 0 ]] || usage
    exec "${NODE_TS[@]}" packages/mail/src/cli.ts "$word"
    ;;
  *)
    usage
    ;;
esac
