#!/usr/bin/env bash
# First boot (M2-10 §4.2 step 3). deploy/aws/staging-stack.yaml embeds everything below the
# BEGIN marker verbatim (tools/deploy/stack-template.test.ts keeps the copies equal) after a header
# that exports JUST_US_DUMPS_BUCKET, JUST_US_SOURCE_KEY, JUST_US_ELASTIC_IP and AWS_REGION. No
# secrets: user data is readable through IMDS and DescribeInstanceAttribute.
# --- BEGIN user-data body ---
set -euo pipefail
exec > >(tee -a /var/log/just-us-first-boot.log) 2>&1
: "$JUST_US_DUMPS_BUCKET" "$JUST_US_SOURCE_KEY" "$JUST_US_ELASTIC_IP" "$AWS_REGION"
export AWS_DEFAULT_REGION="$AWS_REGION"
marker=/var/lib/just-us/first-boot.done
if [ -e "$marker" ]; then
  echo "first boot already done"
  exit 0
fi
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=300 -y -q update
apt-get -o DPkg::Lock::Timeout=300 -y -q install git ca-certificates curl gnupg jq
command -v aws >/dev/null || snap install aws-cli --classic
export PATH="$PATH:/snap/bin"
scratch="$(mktemp -d)"
bundle="$scratch/source.bundle"
aws s3 cp "s3://$JUST_US_DUMPS_BUCKET/$JUST_US_SOURCE_KEY" "$bundle" --only-show-errors
sha="$(basename "$JUST_US_SOURCE_KEY" .bundle)"
case "$sha" in
  *[!0-9a-f]*) echo "source key does not name a sha: $JUST_US_SOURCE_KEY"; exit 1 ;;
esac
[ "${#sha}" -eq 40 ] || { echo "source key does not name a 40-digit sha"; exit 1; }
install -d -m 0755 /srv/just-us
if [ ! -d /srv/just-us/src/.git ]; then
  git init --quiet /srv/just-us/src
fi
git -C /srv/just-us/src bundle verify "$bundle" >/dev/null
git -C /srv/just-us/src fetch --quiet "$bundle" refs/just-us/source
git -C /srv/just-us/src checkout --quiet --detach "$sha"
# The Elastic IP is associated after the instance starts. install.sh seeds SITE_ADDRESS from the
# instance's public hostname, so wait (up to 10 minutes) until that hostname is the Elastic IP's.
imds_token() {
  curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'
}
waited=0
until [ "$(curl -fsS -H "X-aws-ec2-metadata-token: $(imds_token)" http://169.254.169.254/latest/meta-data/public-ipv4 || true)" = "$JUST_US_ELASTIC_IP" ]; do
  if [ "$waited" -ge 600 ]; then
    echo "the Elastic IP $JUST_US_ELASTIC_IP is not associated after 600 s; run install.sh again once it is"
    exit 1
  fi
  sleep 10
  waited=$((waited + 10))
done
/srv/just-us/src/deploy/install/install.sh
install -d -m 0755 /var/lib/just-us
date -u +%Y-%m-%dT%H:%M:%SZ >"$marker"
echo "first boot done at $sha; next: sudo just-us-write-secrets"
