#!/usr/bin/env bash
# just deploy-check (M2-10 §7.6, §8.3): shellcheck + cfn-lint (the local check image), caddy validate
# (caddy:2.11.9-alpine), and docker compose config for both overrides against the example env files.
# Not part of `just check` (Q7): it pulls images; tools/deploy/*.test.ts pin the files in `check`.
set -euo pipefail
# shellcheck source=../bin/just-us-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/just-us-lib.sh"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly CHECK_IMAGE=just-us-deploy-check:local
readonly CADDY_IMAGE=caddy:2.11.9-alpine
failures=0
step() {
  printf '\n== %s\n' "$1"
}
run_step() {
  local name="$1"
  shift
  step "$name"
  if "$@"; then
    echo "ok: $name"
  else
    echo "FAILED: $name"
    failures=$((failures + 1))
  fi
}

docker image inspect "$CHECK_IMAGE" >/dev/null 2>&1 || docker build -q -t "$CHECK_IMAGE" "$repo/deploy/check" >/dev/null

shell_files() {
  (cd "$repo" && ls deploy/bin/* deploy/install/*.sh deploy/jobs/*.sh deploy/laptop/*.sh)
}
# shellcheck disable=SC2046
run_step shellcheck docker run --rm -v "$repo:/work:ro" "$CHECK_IMAGE" shellcheck -x -P deploy/bin $(shell_files)
run_step cfn-lint docker run --rm -v "$repo:/work:ro" "$CHECK_IMAGE" cfn-lint deploy/aws/staging-stack.yaml

run_step "caddy validate" docker run --rm -v "$repo/deploy/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -e SITE_ADDRESS=staging.example.org -e CADDY_TLS=internal -e JUST_US_ENVIRONMENT=staging \
  "$CADDY_IMAGE" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

compose_config() {
  local override="$1"
  JUST_US_CONFIG_DIR="$repo/deploy/env/examples-as-files" JUST_US_IMAGE_TAG=0000000000000000000000000000000000000000 \
    SITE_ORIGIN=https://staging.example.org JUST_US_SITE_DIR=/srv/just-us/site \
    JUST_US_COMPOSE_DIR="$repo/deploy" JUST_US_COMPOSE_OVERRIDE="$override" compose --profile jobs config -q
}
# env_file paths must exist for `config`; link the examples under their real names in a scratch dir.
examples="$repo/deploy/env/examples-as-files"
mkdir -p "$examples"
trap 'rm -rf -- "${examples:?}"' EXIT
for name in jobs web postgres; do
  cp "$repo/deploy/env/$name.env.example" "$examples/$name.env"
done
run_step "compose config (staging)" compose_config staging
run_step "compose config (local)" compose_config local

if [[ "$failures" -gt 0 ]]; then
  die "$failures step(s) failed"
fi
log "all deploy checks passed"
