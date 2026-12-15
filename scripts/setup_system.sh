#!/usr/bin/env bash
set -euo pipefail

if [[ -t 1 ]]; then
  COLOR_RED='\033[0;31m'
  COLOR_GREEN='\033[0;32m'
  COLOR_YELLOW='\033[1;33m'
  COLOR_RESET='\033[0m'
else
  COLOR_RED=''
  COLOR_GREEN=''
  COLOR_YELLOW=''
  COLOR_RESET=''
fi

FAILED=0

log_info() {
  echo -e "${COLOR_YELLOW}$1${COLOR_RESET}"
}

log_success() {
  echo -e "${COLOR_GREEN}$1${COLOR_RESET}"
}

log_error() {
  echo -e "${COLOR_RED}$1${COLOR_RESET}" >&2
}

fatal() {
  FAILED=1
  log_error "$1"
  exit 1
}

on_error() {
  FAILED=1
  log_error "Error: command failed at line $1: $2"
}

print_summary() {
  if [[ "${FAILED}" -eq 0 ]]; then
    log_success "Summary: setup completed successfully."
  else
    log_error "Summary: setup failed. Check the error output above."
  fi
}

trap 'on_error ${LINENO} "${BASH_COMMAND}"' ERR
trap print_summary EXIT

if [[ "${EUID}" -ne 0 ]]; then
  fatal "Error: run this script as root (use sudo)."
fi

if [[ ! -f /etc/os-release ]]; then
  fatal "Error: cannot detect operating system."
fi

# shellcheck disable=SC1091
source /etc/os-release
if [[ "${ID:-}" != "ubuntu" && "${ID:-}" != "debian" ]]; then
  fatal "Error: this script is intended for Ubuntu or Debian only."
fi

export DEBIAN_FRONTEND=noninteractive

PROGEO_USER="progeo"
PROGEO_HOME="/home/${PROGEO_USER}"

ensure_progeo_user() {
  if id "${PROGEO_USER}" >/dev/null 2>&1; then
    log_info "User ${PROGEO_USER} already exists"
    return 0
  fi

  local useradd_args=(-s /bin/bash -d "${PROGEO_HOME}")

  # Reuse an existing group of the same name instead of failing on it.
  if getent group "${PROGEO_USER}" >/dev/null 2>&1; then
    useradd_args+=(-g "${PROGEO_USER}")
  else
    useradd_args+=(-U)
  fi

  # The home folder may already exist (e.g. the repository was cloned into it).
  if [[ -d "${PROGEO_HOME}" ]]; then
    useradd_args+=(-M)
  else
    useradd_args+=(-m)
  fi

  useradd "${useradd_args[@]}" "${PROGEO_USER}"
  chown "${PROGEO_USER}:${PROGEO_USER}" "${PROGEO_HOME}"
  log_success "Created user ${PROGEO_USER} (home: ${PROGEO_HOME})"
}

ensure_progeo_user

# The random characters come from the kernel (/dev/urandom), not from awk's
# rand(): srand() seeds it with the time of day, so the secrets could be
# recomputed from the time of the installation.
# ASCII only: awk (mawk) cuts strings by bytes, so a "§" in the alphabet ended
# up as half a UTF-8 sequence in a secret - and the backend could not read
# django.env (UnicodeDecodeError in read_env).
# URL-safe characters only: the Redis password is part of redis:// URLs
# (settings, Flower's broker URL) - a "?" or "#" in it cut the URL's host
# part off, and cache and channel layer failed on a freshly installed system.
replace_tildes_with_random_chars() {
  local target_file="$1"

  if [[ ! -f "${target_file}" ]]; then
    fatal "Error: file not found: ${target_file}"
  fi

  if ! grep -q '~' "${target_file}"; then
    log_info "No '~' characters found in ${target_file}"
    return 0
  fi

  local count random=""
  count="$(tr -cd '~' <"${target_file}" | wc -c)"
  # tr keeps about a third of the random bytes, so read until there are enough.
  while (( ${#random} < count )); do
    random+="$(head -c $(( count * 4 + 64 )) /dev/urandom | LC_ALL=C tr -dc 'a-zA-Z0-9_.-')"
  done

  local tmp_file
  tmp_file="$(mktemp)"

  RANDOM_CHARS="${random}" awk '
    {
      out = ""
      for (i = 1; i <= length($0); i++) {
        c = substr($0, i, 1)
        if (c == "~") {
          out = out substr(ENVIRON["RANDOM_CHARS"], ++used, 1)
        } else {
          out = out c
        }
      }
      print out
    }
  ' "${target_file}" >"${tmp_file}"

  mv "${tmp_file}" "${target_file}"
  log_success "Replaced all '~' characters in ${target_file} with random characters"
}

ensure_file_from_template() {
  local target_file="$1"
  local template_file="$2"

  if [[ ! -f "${target_file}" ]]; then
    if [[ -f "${template_file}" ]]; then
      cp "${template_file}" "${target_file}"
      log_success "Created ${target_file} from ${template_file}"
      # Only on a fresh copy: on a rerun a '~' may be part of a value someone typed in.
      replace_tildes_with_random_chars "${target_file}"
    else
      fatal "Error: ${template_file} not found, cannot create ${target_file}"
    fi
  else
    log_info "${target_file} already exists, keeping existing file"
  fi
}

ensure_progeo_sudo() {
  if ! command -v sudo >/dev/null 2>&1; then
    apt-get install -y sudo
  fi

  if id -nG "${PROGEO_USER}" | tr ' ' '\n' | grep -qx sudo; then
    log_info "User ${PROGEO_USER} is already in the sudo group"
  else
    usermod -aG sudo "${PROGEO_USER}"
    log_success "Added ${PROGEO_USER} to the sudo group"
  fi

  # sudo asks for the user's own password; a locked account (no password) cannot use it.
  if [[ "$(passwd -S "${PROGEO_USER}" | awk '{print $2}')" != "P" ]]; then
    log_info "${PROGEO_USER} has no password yet. Set one so sudo works: sudo passwd ${PROGEO_USER}"
  fi
}

configure_non_root_docker() {
  local target_users=("${PROGEO_USER}")
  if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" && "${SUDO_USER}" != "${PROGEO_USER}" ]]; then
    target_users+=("${SUDO_USER}")
  fi

  if ! getent group docker >/dev/null 2>&1; then
    groupadd docker
    log_success "Created docker group"
  fi

  local target_user
  for target_user in "${target_users[@]}"; do
    usermod -aG docker "${target_user}"
    log_success "Added ${target_user} to docker group"
  done

  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || true
  fi

  log_info "${target_users[*]} must log out/in (or reboot) before running docker without sudo."
}

# Docker's builder deletes build cache beyond its size limit - by default
# about a tenth of the disk, 3 GB on a 32 GB device. One full build of this
# project needs more (Rust toolchain, node_modules, pip cache, compiled wheels),
# so the intermediate stages were gone before the next deploy, which then
# installed and compiled everything again. Allow a third of the disk (5 to
# 30 GB). An existing daemon.json is left alone.
configure_build_cache() {
  local daemon_json="/etc/docker/daemon.json"
  if [[ -f "${daemon_json}" ]]; then
    if ! grep -q '"builder"' "${daemon_json}"; then
      log_info "${daemon_json} exists and sets no build cache limit (builder.gc.defaultKeepStorage) - not changed"
    fi
    return 0
  fi

  local disk_gb keep_gb
  disk_gb="$(df --output=size -BG /var/lib/docker 2>/dev/null | tail -n 1 | tr -dc '0-9')"
  keep_gb=$(( ${disk_gb:-0} / 3 ))
  if (( keep_gb < 5 )); then
    keep_gb=5
  elif (( keep_gb > 30 )); then
    keep_gb=30
  fi

  mkdir -p "$(dirname "${daemon_json}")"
  cat >"${daemon_json}" <<EOF
{
  "builder": {
    "gc": {
      "enabled": true,
      "defaultKeepStorage": "${keep_gb}GB"
    }
  }
}
EOF
  if ! dockerd --validate --config-file "${daemon_json}" >/dev/null 2>&1; then
    rm -f "${daemon_json}"
    log_info "This Docker version does not accept the build cache limit - left at its default"
    return 0
  fi

  if [[ -z "$(docker ps -q 2>/dev/null)" ]]; then
    systemctl restart docker
    log_success "Build cache limit set to ${keep_gb} GB (${daemon_json})"
  else
    log_info "Build cache limit of ${keep_gb} GB written to ${daemon_json} - active after: sudo systemctl restart docker (restarts the containers)"
  fi
}

# Docker's own networks (docker0 and every compose network) take their
# subnets from 172.17.0.0/16 - 172.31.0.0/16 by default. Docker avoids a site
# network only when it is directly connected at the moment a network is
# created: a device that later moves to a static address in such a network
# (scripts/setup_uplink_network.sh), or reaches a site host there through its
# gateway (a DNS server), sent that traffic into a Docker bridge instead.
# 198.18.0.0/15 (RFC 2544, benchmarking) is not used in site networks and
# still counts as private (Python's ipaddress is_private, which
# progeo/security.py relies on): 512 networks of /24. An existing
# default-address-pools is left alone. Networks that exist keep their subnets
# until they are created again (docker compose down && docker compose up -d).
DOCKER_ADDRESS_POOL="198.18.0.0/15"
DOCKER_ADDRESS_POOL_SIZE="24"

configure_address_pools() {
  local daemon_json="/etc/docker/daemon.json" new_json result networks
  new_json="${daemon_json}.progeo.new"
  if ! command -v python3 >/dev/null 2>&1; then
    log_info "python3 missing - Docker's address pools left at their default (172.17.0.0/16 - 172.31.0.0/16)"
    return 0
  fi
  mkdir -p "$(dirname "${daemon_json}")"
  result="$(python3 - "${daemon_json}" "${new_json}" "${DOCKER_ADDRESS_POOL}" "${DOCKER_ADDRESS_POOL_SIZE}" <<'EOF'
import json, os, sys
path, new_path, base, size = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
config = {}
if os.path.exists(path):
    with open(path) as f:
        text = f.read().strip()
    if text:
        try:
            config = json.loads(text)
        except ValueError:
            config = None
if not isinstance(config, dict):
    print("invalid")
elif "default-address-pools" in config:
    print("present")
else:
    config["default-address-pools"] = [{"base": base, "size": size}]
    with open(new_path, "w") as f:
        json.dump(config, f, indent=2)
        f.write("\n")
    print("written")
EOF
)" || result=""
  case "${result}" in
    present)
      log_info "${daemon_json} already sets default-address-pools - not changed"
      return 0
      ;;
    invalid)
      log_info "${daemon_json} is no valid JSON - Docker's address pools not set"
      return 0
      ;;
    written) ;;
    *)
      rm -f "${new_json}"
      log_info "Could not prepare Docker's address pools - left at their default"
      return 0
      ;;
  esac
  # dockerd --validate exists since Docker 23; older versions skip the test.
  if [[ "$(dockerd --help 2>&1 || true)" == *--validate* ]] \
    && ! dockerd --validate --config-file "${new_json}" >/dev/null 2>&1; then
    rm -f "${new_json}"
    log_info "This Docker version does not accept default-address-pools - left at their default"
    return 0
  fi
  if [[ -f "${daemon_json}" ]]; then
    cp -p "${daemon_json}" "${daemon_json}.progeo.bak"
  fi
  mv "${new_json}" "${daemon_json}"

  networks="$(docker network ls --filter driver=bridge --format '{{.Name}}' 2>/dev/null | grep -vx bridge || true)"
  if [[ -z "$(docker ps -q 2>/dev/null)" ]]; then
    # docker0 keeps the address it has: removed, Docker creates it from the pool.
    systemctl stop docker.socket docker.service >/dev/null 2>&1 || true
    ip link delete docker0 >/dev/null 2>&1 || true
    systemctl start docker
    log_success "Docker's networks take their subnets from ${DOCKER_ADDRESS_POOL} now (${daemon_json})"
  else
    log_info "Docker address pool ${DOCKER_ADDRESS_POOL} written to ${daemon_json} - active after: sudo systemctl restart docker (restarts the containers; docker0 moves at the next reboot)"
  fi
  if [[ -n "${networks}" ]]; then
    log_info "Existing Docker networks keep their subnets (${networks//$'\n'/, }) until created again: docker compose down && docker compose up -d"
  fi
}

# The backend image creates its progeo user with these ids, so files it writes into the
# bind-mounted media/ and logs/ belong to the host's progeo user, and it joins the host's
# docker group (owner of /var/run/docker.sock). Kept if already numeric.
ensure_docker_ids() {
  local env_file="$1"
  local key value
  for key in DOCKER_UID DOCKER_GID DOCKER_SOCKET_GID; do
    case "${key}" in
      DOCKER_UID) value="$(id -u "${PROGEO_USER}")" ;;
      DOCKER_GID) value="$(id -g "${PROGEO_USER}")" ;;
      DOCKER_SOCKET_GID) value="$(getent group docker | cut -d: -f3)" ;;
    esac

    if grep -qE "^${key}=\"?[0-9]+\"?\s*$" "${env_file}"; then
      log_info "${key} already set in ${env_file}, keeping it"
    elif grep -qE "^${key}=" "${env_file}"; then
      sed -i -E "s/^${key}=.*/${key}=${value}/" "${env_file}"
      log_success "Set ${key}=${value} in ${env_file}"
    else
      echo "${key}=${value}" >>"${env_file}"
      log_success "Set ${key}=${value} in ${env_file}"
    fi
  done
}

log_info "Updating package index..."
apt-get update -y
log_success "Package index updated"

ensure_progeo_sudo

log_info "Installing Git and Docker Compose..."

if command -v docker >/dev/null 2>&1; then
  log_info "Docker already installed ($(docker --version)), skipping installation"
else
  curl -fsSL https://get.docker.com | sh
fi
systemctl start docker
systemctl enable docker

if docker compose version >/dev/null 2>&1 || command -v docker-compose >/dev/null 2>&1; then
  log_info "Docker Compose already installed, skipping installation"
  apt-get install -y git
elif apt-cache show docker-compose >/dev/null 2>&1; then
  apt-get install -y git docker-compose
else
  apt-get install -y git docker-compose-plugin

  # Optional compatibility wrapper for environments that expect `docker-compose`.
  if ! command -v docker-compose >/dev/null 2>&1 && command -v docker >/dev/null 2>&1; then
    cat >/usr/local/bin/docker-compose <<'EOF'
#!/usr/bin/env bash
exec docker compose "$@"
EOF
    chmod +x /usr/local/bin/docker-compose
  fi
fi

chmod 660 /var/run/docker.sock
log_success "Git and Docker Compose installed"

configure_non_root_docker
configure_build_cache
# After the build cache: that one only writes a daemon.json that does not exist.
configure_address_pools


log_info "Installing and configuring UFW..."
apt-get install -y ufw
# No `ufw reset`: on a rerun it would delete rules added later (e.g. 5353/udp for mDNS).
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
log_success "UFW enabled with allowed ports: 22, 80, 443"


SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_TEMPLATE="${PROJECT_ROOT}/.env.template"
ENV_FILE="${PROJECT_ROOT}/.env"

DJANGO_ENV_TEMPLATE="${PROJECT_ROOT}/django.env.template"
DJANGO_ENV_FILE="${PROJECT_ROOT}/django.env"

ensure_file_from_template "${ENV_FILE}" "${ENV_TEMPLATE}"
ensure_file_from_template "${DJANGO_ENV_FILE}" "${DJANGO_ENV_TEMPLATE}"

ensure_docker_ids "${ENV_FILE}"

chown "${PROGEO_USER}:${PROGEO_USER}" "${ENV_FILE}" "${DJANGO_ENV_FILE}"

log_success "Done. Installed Git, Docker Compose, configured non-root Docker access, and set UFW (22, 80, 443)."