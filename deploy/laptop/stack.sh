#!/usr/bin/env bash
# deploy/laptop/stack.sh [source/<sha>.bundle] [--allow-replace] (M2-10 §4.2 steps 1 and 3):
# create or update the CloudFormation stack from deploy/inputs.env through a change set.
#
# - Create without a key: bucket, role, security group, no instance. Create or update with
#   source/<sha>.bundle: the instance and its Elastic IP.
# - On an update every parameter not given here keeps its previous value (UsePreviousValue), so a
#   run without a key never removes the instance, and the AMI pinned at create time stays.
# - The AMI is resolved once, from Canonical's SSM parameter, when the stack is created.
# - A change set that removes or replaces the instance, its Elastic IP or the bucket is refused
#   (and deleted) unless --allow-replace is given.
set -euo pipefail
# shellcheck source=../bin/just-us-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)/just-us-lib.sh"

readonly USAGE="[source/<sha>.bundle] [--allow-replace]"
readonly AMI_PARAMETER=/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id
readonly PROTECTED_RESOURCES="Instance ElasticIp Bucket"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../inputs.env
. "$repo/deploy/inputs.env"
require_command aws
require_command jq

key=""
allow_replace=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow-replace) allow_replace=true ;;
    source/*)
      [[ "$1" =~ ^source/[0-9a-f]{40}\.bundle$ ]] || usage_exit "$USAGE"
      key="$1"
      ;;
    *) usage_exit "$USAGE" ;;
  esac
  shift
done

cfn() {
  aws cloudformation --region "$AWS_REGION" "$@"
}

if cfn describe-stacks --stack-name "$STACK_NAME" >/dev/null 2>&1; then
  change_set_type=UPDATE
else
  change_set_type=CREATE
fi

# parameter <name> <value-or-empty> <set-on-create>: an explicit value wins; on an update an
# unset one keeps its previous value; on create the inputs.env value (possibly empty) is used.
parameters='[]'
parameter() {
  local name="$1" value="$2" explicit="$3"
  if [[ "$explicit" == true || "$change_set_type" == CREATE ]]; then
    parameters="$(jq -c --arg k "$name" --arg v "$value" '. + [{ParameterKey: $k, ParameterValue: $v}]' <<<"$parameters")"
  else
    parameters="$(jq -c --arg k "$name" '. + [{ParameterKey: $k, UsePreviousValue: true}]' <<<"$parameters")"
  fi
}

ami=""
if [[ "$change_set_type" == CREATE ]]; then
  ami="$(aws ssm get-parameter --region "$AWS_REGION" --name "$AMI_PARAMETER" --query Parameter.Value --output text)"
  [[ "$ami" =~ ^ami-[0-9a-f]+$ ]] || die "could not resolve the Ubuntu AMI from $AMI_PARAMETER"
  log "pinning AMI $ami"
fi
key_given=false
[[ -n "$key" ]] && key_given=true
parameter BucketName "$DEPLOY_BUCKET" false
parameter ImageId "$ami" false
parameter SourceBundleKey "$key" "$key_given"
parameter KeyPairName "$KEY_PAIR_NAME" false
parameter SshCidr "$SSH_CIDR" false
parameter BudgetEmail "$BUDGET_EMAIL" false

change_set="just-us-$(date -u +%Y%m%dT%H%M%SZ)"
cfn create-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set" \
  --change-set-type "$change_set_type" --capabilities CAPABILITY_IAM \
  --template-body "file://$repo/deploy/aws/staging-stack.yaml" --parameters "$parameters" >/dev/null
if ! cfn wait change-set-create-complete --stack-name "$STACK_NAME" --change-set-name "$change_set"; then
  reason="$(cfn describe-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set" --query StatusReason --output text)"
  cfn delete-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set" || true
  if [[ "$reason" == *"didn't contain changes"* || "$reason" == *"No updates"* ]]; then
    log "no changes"
    exit 0
  fi
  die "change set failed: $reason"
fi

changes="$(cfn describe-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set" --query Changes --output json)"
jq -r '.[].ResourceChange | "\(.Action)\t\(.LogicalResourceId)\treplacement=\(.Replacement // "-")"' <<<"$changes" >&2
dangerous="$(jq -r --arg protected "$PROTECTED_RESOURCES" '
  ($protected | split(" ")) as $names
  | .[].ResourceChange
  | select(.LogicalResourceId as $id | $names | index($id))
  | select(.Action == "Remove" or .Replacement == "True" or .Replacement == "Conditional")
  | "\(.Action) \(.LogicalResourceId) (replacement \(.Replacement // "n/a"))"' <<<"$changes")"
if [[ -n "$dangerous" && "$allow_replace" == false ]]; then
  cfn delete-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set"
  log "refusing a change set that would remove or replace protected resources:"
  printf '  %s\n' "$dangerous" >&2
  die "re-run with --allow-replace only if that is intended (the box is the system of record)"
fi

cfn execute-change-set --stack-name "$STACK_NAME" --change-set-name "$change_set"
if [[ "$change_set_type" == CREATE ]]; then
  cfn wait stack-create-complete --stack-name "$STACK_NAME"
else
  cfn wait stack-update-complete --stack-name "$STACK_NAME"
fi
cfn describe-stacks --stack-name "$STACK_NAME" --query 'Stacks[0].Outputs' --output table
