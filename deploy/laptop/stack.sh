#!/usr/bin/env bash
# deploy/laptop/stack.sh [<source-bundle-key>]: create or update the CloudFormation stack from the
# values in deploy/inputs.env (M2-10 §4.2 steps 1 and 3). Without a key: bucket, role, security group,
# no instance. With source/<sha>.bundle: the instance and its Elastic IP.
set -euo pipefail
# shellcheck source=../bin/just-us-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/just-us-lib.sh"

[[ $# -le 1 ]] || usage_exit "[source/<sha>.bundle]"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../inputs.env
. "$repo/deploy/inputs.env"
require_command aws
key="${1:-}"
[[ -z "$key" || "$key" =~ ^source/[0-9a-f]{40}\.bundle$ ]] || usage_exit "[source/<sha>.bundle]"
aws cloudformation deploy --region "$AWS_REGION" --stack-name "$STACK_NAME" \
  --template-file "$repo/deploy/aws/staging-stack.yaml" --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --parameter-overrides "BucketName=$DEPLOY_BUCKET" "SourceBundleKey=$key" \
  "KeyPairName=$KEY_PAIR_NAME" "SshCidr=$SSH_CIDR" "BudgetEmail=$BUDGET_EMAIL"
aws cloudformation describe-stacks --region "$AWS_REGION" --stack-name "$STACK_NAME" \
  --query 'Stacks[0].Outputs' --output table
