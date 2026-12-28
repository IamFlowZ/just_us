#!/usr/bin/env bash
# deploy/install/install.sh: idempotent converge of an Ubuntu 24.04 arm64 host from a checkout
# (M2-10 §4.2, §6.1). Every step is "ensure": running it twice changes nothing. Run as root from
# /srv/just-us/src (user-data.sh on first boot, just-us-deploy on every deploy).
#
# Environment (first boot only): JUST_US_DUMPS_BUCKET, the stack's bucket, seeded into host.env.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly SRC
readonly DEPLOY="$SRC/deploy"
readonly ROOT=/srv/just-us
readonly CONFIG=/etc/just-us
readonly CADDY_LOG_DIR=/var/log/caddy
readonly SITE_UID=1000
readonly APT=(apt-get -o DPkg::Lock::Timeout=120 -y -q)

# Vendor apt signing keys, pinned by fingerprint (checked before the key is trusted).
readonly DOCKER_KEY_URL=https://download.docker.com/linux/ubuntu/gpg
readonly DOCKER_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
readonly CADDY_KEY_URL=https://dl.cloudsmith.io/public/caddy/stable/gpg.key
readonly CADDY_KEY_FINGERPRINT=65760C51EDEA2017CEA2CA15155B6D79CA56EA34
# just from the GitHub release tarball, checksummed (the laptop runs the same version).
readonly JUST_VERSION=1.58.0
readonly JUST_SHA256=748237128c4c40cbdabc65e841d05ceba13cc23a91eaba395495894c1d9764df
readonly SWAP_FILE=/swapfile
readonly SWAP_SIZE=2G

log() { printf 'install.sh: %s\n' "$*" >&2; }
die() {
  log "$*"
  exit 1
}

[[ "$(id -u)" -eq 0 ]] || die "run as root"
[[ "$(dpkg --print-architecture)" == "arm64" ]] || log "warning: not arm64; the images build natively for this architecture"

# --- packages -------------------------------------------------------------------------------
ensure_apt_key() {
  local name="$1" url="$2" fingerprint="$3" keyring="/etc/apt/keyrings/$1.gpg" scratch actual
  [[ -s "$keyring" ]] && return 0
  install -d -m 0755 /etc/apt/keyrings
  scratch="$(mktemp)"
  curl -fsSL "$url" | gpg --dearmor >"$scratch"
  # Small producer (one key's colon listing, far under the 64 KiB pipe buffer), so awk's early exit cannot SIGPIPE gpg.
  actual="$(gpg --show-keys --with-colons "$scratch" | awk -F: '/^fpr/ { print $10; exit }')"
  [[ "$actual" == "$fingerprint" ]] || die "$name signing key fingerprint is $actual, expected $fingerprint"
  install -m 0644 "$scratch" "$keyring"
  rm -f -- "${scratch:?}"
}

ensure_packages() {
  local codename
  codename="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  "${APT[@]}" install ca-certificates curl gnupg jq git >/dev/null
  ensure_apt_key docker "$DOCKER_KEY_URL" "$DOCKER_KEY_FINGERPRINT"
  ensure_apt_key caddy "$CADDY_KEY_URL" "$CADDY_KEY_FINGERPRINT"
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu %s stable\n' \
    "$(dpkg --print-architecture)" "$codename" >/etc/apt/sources.list.d/docker.list.new
  printf 'deb [signed-by=/etc/apt/keyrings/caddy.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n' \
    >/etc/apt/sources.list.d/caddy-stable.list.new
  local changed=false file
  for file in docker caddy-stable; do
    if ! cmp -s "/etc/apt/sources.list.d/$file.list.new" "/etc/apt/sources.list.d/$file.list"; then
      mv "/etc/apt/sources.list.d/$file.list.new" "/etc/apt/sources.list.d/$file.list"
      changed=true
    else
      rm -f -- "/etc/apt/sources.list.d/${file:?}.list.new"
    fi
  done
  if [[ "$changed" == true ]] || ! command -v docker >/dev/null || ! command -v caddy >/dev/null; then
    "${APT[@]}" update >/dev/null
    "${APT[@]}" install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin caddy >/dev/null
  fi
  command -v aws >/dev/null || snap install aws-cli --classic
}

ensure_just() {
  if command -v just >/dev/null && [[ "$(just --version)" == "just $JUST_VERSION" ]]; then
    return 0
  fi
  local scratch tarball
  scratch="$(mktemp -d)"
  tarball="$scratch/just.tar.gz"
  curl -fsSL -o "$tarball" \
    "https://github.com/casey/just/releases/download/$JUST_VERSION/just-$JUST_VERSION-aarch64-unknown-linux-musl.tar.gz"
  echo "$JUST_SHA256  $tarball" | sha256sum -c --quiet - || die "just tarball checksum mismatch"
  tar -xzf "$tarball" -C "$scratch" just
  install -m 0755 "$scratch/just" /usr/local/bin/just
  rm -rf -- "${scratch:?}"
}

# --- files ----------------------------------------------------------------------------------
# install_if_changed <mode> <source> <target>: prints "changed" when the target was replaced.
install_if_changed() {
  if ! cmp -s "$2" "$3"; then
    install -D -m "$1" "$2" "$3"
    echo changed
  fi
}

ensure_directories() {
  install -d -m 0755 "$ROOT" "$ROOT/bin" "$ROOT/compose" "$ROOT/state"
  install -d -m 0755 -o "$SITE_UID" -g "$SITE_UID" "$ROOT/site" "$ROOT/site/releases"
  install -d -m 0700 /var/lib/just-us/dumps
  install -d -m 0750 "$CONFIG"
  # M2-25: the filtered access log (the caddy package, installed above, created the user), and the rolled
  # files waiting for the fold, which the jobs container (uid 1000) reads and deletes.
  install -d -m 0750 -o caddy -g caddy "$CADDY_LOG_DIR"
  # `sudo caddy validate` by hand would create this as root, and Caddy could then not open it.
  # caddy owns the directory, so a symlink there could point this root chown anywhere: regular files only.
  if [[ -f "$CADDY_LOG_DIR/access.log" && ! -L "$CADDY_LOG_DIR/access.log" ]]; then
    chown -h caddy:caddy "$CADDY_LOG_DIR/access.log"
  fi
  install -d -m 0700 -o "$SITE_UID" -g "$SITE_UID" "$ROOT/state/page-view-logs"
}

ensure_host_env() {
  local host_env="$CONFIG/host.env"
  [[ -e "$host_env" ]] && return 0
  {
    echo "# Seeded by install.sh from deploy/inputs.env and deploy/env/host.env.example; edit in place."
    grep -v '^#' "$DEPLOY/inputs.env" | grep -v '^$'
    grep -v '^#' "$DEPLOY/env/host.env.example" | grep -v '^$' | grep -v '^DUMPS_BUCKET='
    echo "DUMPS_BUCKET=${JUST_US_DUMPS_BUCKET:-}"
  } >"$host_env"
  chmod 0644 "$host_env"
  log "seeded $host_env"
}

# An empty SITE_ADDRESS (input 3 not answered) becomes the instance's public DNS name, so Caddy has
# a site to serve on first boot. just-us-set-site-address changes it later.
ensure_site_address() {
  local host_env="$CONFIG/host.env" token host
  grep -q '^SITE_ADDRESS=.\+' "$host_env" && return 0
  token="$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')" ||
    die "SITE_ADDRESS is empty and IMDS is unreachable; set it in $host_env"
  host="$(curl -fsS -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/public-hostname)" ||
    die "SITE_ADDRESS is empty and the instance has no public hostname yet; set it in $host_env"
  sed -i -e "s|^SITE_ADDRESS=.*|SITE_ADDRESS=$host|" -e "s|^SITE_ORIGIN=.*|SITE_ORIGIN=https://$host|" "$host_env"
  log "SITE_ADDRESS set to the instance's public hostname $host"
}

ensure_files() {
  local script name changes=""
  for script in "$DEPLOY"/bin/*; do
    name="$(basename "$script")"
    if [[ "$name" == *.sh ]]; then
      install -m 0644 "$script" "$ROOT/bin/$name"
    else
      install -m 0755 "$script" "$ROOT/bin/$name"
      ln -sfn "$ROOT/bin/$name" "/usr/local/sbin/$name"
    fi
  done
  install -m 0644 "$DEPLOY/compose.yml" "$DEPLOY/compose.staging.yml" "$ROOT/compose/"
  for name in "$DEPLOY"/systemd/just-us-*; do
    changes+="$(install_if_changed 0644 "$name" "/etc/systemd/system/$(basename "$name")")"
  done
  CADDY_DROPIN_CHANGED="$(install_if_changed 0644 "$DEPLOY/systemd/caddy-just-us.conf" /etc/systemd/system/caddy.service.d/just-us.conf)"
  if [[ -n "$(install_if_changed 0644 "$DEPLOY/systemd/journald-just-us.conf" /etc/systemd/journald.conf.d/just-us.conf)" ]]; then
    systemctl restart systemd-journald
  fi
  if [[ -n "$(install_if_changed 0644 "$DEPLOY/docker/daemon.json" /etc/docker/daemon.json)" ]]; then
    # live-restore keeps running containers up across the daemon restart.
    systemctl restart docker
  fi
  CADDYFILE_CHANGED="$(install_if_changed 0644 "$DEPLOY/caddy/Caddyfile" /etc/caddy/Caddyfile)"
  UNITS_CHANGED="$changes"
}

ensure_swap() {
  # Small producer (a few swap device names), so grep -q's early exit cannot SIGPIPE swapon.
  if ! swapon --show=NAME --noheadings | grep -qx "$SWAP_FILE"; then
    if [[ ! -f "$SWAP_FILE" ]]; then
      fallocate -l "$SWAP_SIZE" "$SWAP_FILE"
      chmod 0600 "$SWAP_FILE"
      mkswap "$SWAP_FILE" >/dev/null
    fi
    swapon "$SWAP_FILE"
  fi
  grep -q "^$SWAP_FILE " /etc/fstab || echo "$SWAP_FILE none swap sw 0 0" >>/etc/fstab
}

verify_and_reload() {
  # systemd-analyze needs the executables the units name, which exist only here (not on laptops).
  systemd-analyze verify /etc/systemd/system/just-us-*.service /etc/systemd/system/just-us-*.timer
  # The Caddyfile's noindex gate fails open: any value but exactly `staging` serves an indexable
  # site without an error. Checked on every converge, not only when host.env is seeded (M2-24).
  local environment
  # shellcheck source=/dev/null
  environment="$(unset JUST_US_ENVIRONMENT && . "$CONFIG/host.env" && printf '%s' "${JUST_US_ENVIRONMENT:-}")"
  [[ "$environment" =~ ^(staging|production)$ ]] ||
    die "JUST_US_ENVIRONMENT in $CONFIG/host.env is '$environment'; allowed values: staging, production"
  # `caddy validate` creates the access-log file as root, which Caddy (user caddy) could not open; point it
  # at a scratch file (M2-25).
  local validate_dir
  validate_dir="$(mktemp -d)"
  # host.env exists only on the box (seeded above), so shellcheck cannot follow it.
  # shellcheck source=/dev/null
  (set -a && . "$CONFIG/host.env" && set +a &&
    ACCESS_LOG_FILE="$validate_dir/access.log" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null)
  rm -rf -- "${validate_dir:?}"
  [[ -z "$UNITS_CHANGED$CADDY_DROPIN_CHANGED" ]] || systemctl daemon-reload
  systemctl enable --now just-us-imds-guard.service caddy.service >/dev/null
  if [[ -n "$CADDY_DROPIN_CHANGED" ]]; then
    # The drop-in adds EnvironmentFile=host.env, which only a new main process receives. A reload
    # re-adapts the Caddyfile in a separate ExecReload process and never changes the running main
    # process's environment, so on first boot (the caddy package starts Caddy before the drop-in
    # exists) a reload would leave Caddy without host.env for good (M2-24, found 2026-12-22).
    systemctl restart caddy
  elif [[ -n "$CADDYFILE_CHANGED" ]]; then
    # Caddyfile only: a graceful reload is enough, since every host.env value is an adapt-time {$VAR}.
    systemctl reload-or-restart caddy
  fi
}

ensure_packages
ensure_just
ensure_directories
ensure_host_env
ensure_site_address
ensure_files
ensure_swap
verify_and_reload
log "converged from $(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo "$SRC")"
