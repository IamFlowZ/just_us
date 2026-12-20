#!/usr/bin/env bash
# just deploy-publish <ref> (M2-10 §4.2): git bundle of one commit → s3://<bucket>/source/<sha>.bundle.
# The box holds no GitHub credential; it fetches exactly this commit with its instance role.
set -euo pipefail
# shellcheck source=../bin/just-us-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/just-us-lib.sh"

[[ $# -eq 1 ]] || usage_exit "<git ref>"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../inputs.env
. "$repo/deploy/inputs.env"
require_command aws
sha="$(git -C "$repo" rev-parse --verify "$1^{commit}")"
bucket="${DEPLOY_BUCKET:-just-us-staging-$(aws sts get-caller-identity --query Account --output text)}"
scratch="$(mktemp -d)"
# The bundle advertises one ref, refs/just-us/source, at exactly this commit (with its history);
# the box fetches that ref and checks out the sha (user-data.sh, just-us-deploy).
# The temporary ref is removed on every exit, including a failed bundle or upload.
trap 'git -C "$repo" update-ref -d refs/just-us/source 2>/dev/null; rm -rf -- "${scratch:?}"' EXIT
git -C "$repo" update-ref refs/just-us/source "$sha"
git -C "$repo" bundle create --quiet "$scratch/$sha.bundle" refs/just-us/source
git -C "$repo" update-ref -d refs/just-us/source
git -C "$repo" bundle verify "$scratch/$sha.bundle" >/dev/null
aws s3 cp "$scratch/$sha.bundle" "s3://$bucket/source/$sha.bundle" --sse AES256 --only-show-errors --region "$AWS_REGION"
log "published s3://$bucket/source/$sha.bundle"
echo "$sha"
