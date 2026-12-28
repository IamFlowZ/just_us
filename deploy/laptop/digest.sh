#!/usr/bin/env bash
# just digest [<ISO week>] (M2-26): prints an operator digest that just-us-digest put in S3.
#   just digest            lists the stored weeks, newest first (stderr), then prints the newest (stdout)
#   just digest 2026-W52   prints that week
# Needs AWS CLI credentials. The bucket is DUMPS_BUCKET if set, else DEPLOY_BUCKET from deploy/inputs.env, else the
# stack's default name.
set -euo pipefail
# shellcheck source=../bin/just-us-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/just-us-lib.sh"

readonly USAGE="[<ISO week, e.g. 2026-W52>]"
week="${1:-}"
[[ $# -eq 0 || ($# -eq 1 && "$week" =~ ^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$) ]] || usage_exit "$USAGE"
# shellcheck source=../inputs.env
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/deploy/inputs.env"
export AWS_DEFAULT_REGION="$AWS_REGION"
require_command aws
bucket="${DUMPS_BUCKET:-${DEPLOY_BUCKET:-}}"
if [[ -z "$bucket" ]]; then
  bucket="just-us-staging-$(aws sts get-caller-identity --query Account --output text)"
fi

if [[ -z "$week" ]]; then
  listing="$(aws s3api list-objects-v2 --bucket "$bucket" --prefix digests/ --query 'Contents[].Key' --output text)"
  # awk reads all of its input, so no early-closing consumer under pipefail. ISO weeks sort by time.
  weeks="$(printf '%s\n' "$listing" | tr '\t' '\n' | sort -r |
    awk '/^digests\/[0-9][0-9][0-9][0-9]-W[0-9][0-9]\.txt$/ { sub(/^digests\//, ""); sub(/\.txt$/, ""); print }')"
  [[ -n "$weeks" ]] || die "no digest in s3://$bucket/digests/ yet"
  printf 'Stored digests, newest first:\n%s\n\n' "$weeks" >&2
  week="${weeks%%$'\n'*}"
fi
aws s3 cp "s3://$bucket/digests/$week.txt" - ||
  die "could not read the digest of $week; if the week is missing, check just-us-digest.service on the box"
