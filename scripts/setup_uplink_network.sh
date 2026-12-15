#!/usr/bin/env bash
set -euo pipefail

# Uplink network of the Raspberry Pi: its connection to the router (cable or
# Wi-Fi). The controllers never use it - they talk to the Pi over its own
# hotspot (scripts/setup_wifi.sh), whose address stays the same whatever the
# uplink gets. UPLINK_MODE picks how the uplink gets its address:
#
#   auto    DHCP while it is VALID, otherwise the static address from .env.
#           Valid = the lease gives internet access (the router with mobile
#           data is there and online). A lease without internet - a DHCP
#           server of the site's own network - is left for the static
#           address, so the device is reachable there at its fixed address.
#           A systemd timer checks every CHECK_INTERVAL: on DHCP whether the
#           internet is still reachable, on the static address whether a DHCP
#           server answers and its lease gives internet (then back to DHCP).
#           Without UPLINK_STATIC_IP: DHCP only.
#   dhcp    DHCP only.
#   static  The static address only, DHCP is never used.
#   (empty) auto when UPLINK_STATIC_IP is set, otherwise dhcp.
#
# Whether the interface really holds the static address is tested after the
# setup and every CHECK_INTERVAL by the timer, which also brings a lost
# address back. Every test writes a log file to logs/uplink/ (see --verify).
#
# dhcpcd knows no "lease without internet": there a lease is used as long as
# a DHCP server answers (the validity check needs NetworkManager).
#
# Docker: the setup refuses a static network or DNS server that lies in one of
# Docker's networks, and every test logs such an overlap (WARN). When the
# host's DNS servers change (DHCP <-> static), the setup and the timer restart
# the checkout's running containers - Docker's DNS keeps the servers a
# container started with.
#
# Wi-Fi uplink: UPLINK_INTERFACE=wlan0 plus UPLINK_WIFI_SSID / _PASSWORD
# (NetworkManager only). The hotspot then runs next to it on the same chip -
# run scripts/setup_wifi.sh afterwards.
#
# Supported network stacks: NetworkManager (Raspberry Pi OS Bookworm and
# newer) and dhcpcd (Bullseye and older).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# The timer runs installed copies (install_scripts): the checkout may hold an
# older version, and this one may have run from /tmp (--repo).
INSTALLED_SCRIPT="/usr/local/sbin/progeo-uplink"
INSTALLED_PROBE="/usr/local/sbin/progeo-dhcp-probe"

SERVICE_NAME="progeo-uplink-fallback"
NM_DHCP_PROFILE="progeo-uplink-dhcp"
NM_STATIC_PROFILE="progeo-uplink-static"
DHCPCD_CONF="/etc/dhcpcd.conf"
DHCPCD_BEGIN="# BEGIN progeo-uplink-fallback"
DHCPCD_END="# END progeo-uplink-fallback"
# Seconds to wait for a DHCP lease, and how many attempts, before falling back
# to the static address. A switch port without PortFast forwards nothing for
# ~30 s after link-up (spanning tree): one attempt of 30 s ended in the
# fallback at every boot there.
DHCP_TIMEOUT="60"
DHCP_ATTEMPTS="2"
# NetworkManager probes the static address this long (ms) before using it and
# refuses it when another device answers (duplicate address detection).
DAD_TIMEOUT_MS="3000"
CHECK_INTERVAL="5min"
# DNS servers when UPLINK_STATIC_DNS is empty: the gateway, then these. With
# none the Pi resolves no name on the static address (SSH tunnel, NTP).
PUBLIC_DNS="1.1.1.1 8.8.8.8"
# The name the test resolves (logged only - a site without internet has none).
RESOLVE_TEST_NAME="one.one.one.one"
# The profiles this script took the autoconnect from: --uninstall gives it
# back to these only.
STATE_DIR="/var/lib/progeo-uplink"
DISABLED_PROFILES_FILE="${STATE_DIR}/disabled-profiles"
# Test of the static address (logs/uplink/ of the checkout): one file per
# test, the newest also as latest.log, one line per test in history.log.
KEEP_CHECK_LOGS="50"
HISTORY_LINES="5000"
# Copy on the FAT boot partition: readable on any PC from the SD card.
BOOT_COPY_NAME="uplink_check.txt"
# Mode auto: a DHCP lease is valid only while the internet is reachable
# through it. One of these answering a ping is enough (UPLINK_INTERNET_TARGETS
# in .env replaces the list), else one HTTP request - ICMP may be filtered.
INTERNET_TARGETS="1.1.1.1 8.8.8.8"
INTERNET_HTTP_CHECK="http://connectivitycheck.gstatic.com/generate_204"
# Checks in a row without internet before a lease is left for the static
# address: a mobile router that just booted is not online yet.
INTERNET_FAILS_BEFORE_STATIC="2"
# A DHCP server whose lease gave no internet is tried again after 5, 10, 20,
# 40 and then every DHCP_RETRY_MAX_MIN minutes - each try takes the static
# address away for ~20 s. A server that had internet before (the mobile
# router during an outage) is tried at every check and stays the first choice
# at boot - until it failed TRUSTED_SERVER_TRIES times in a row (a day).
DHCP_RETRY_MAX_MIN="60"
TRUSTED_SERVER_TRIES="288"
# What the checks learned about the DHCP server (load_state).
DHCP_STATE_FILE="${STATE_DIR}/dhcp-state"
# Docker's embedded DNS (127.0.0.11) forwards to the servers the host had
# when the container started, and keeps them: after a change DHCP <-> static,
# or a reboot into another network, the containers kept asking the old
# network's DNS server - the host resolved names, backend and Celery did not.
# This file holds the host's servers the containers started with; when they
# change, the checkout's containers are restarted (sync_docker_dns).
DOCKER_DNS_STATE_FILE="${STATE_DIR}/docker-dns"
# monitoring_net's fixed subnet (docker-compose.yml) when .env sets none.
DEFAULT_MONITORING_SUBNET="172.31.250.0/24"
# Autoconnect priorities: the DHCP profile's, and the static profile's below
# it - or above it while the last DHCP lease was not valid, so a reboot
# starts on the static address right away.
PRIORITY_DHCP="100"
PRIORITY_STATIC_FALLBACK="50"
PRIORITY_STATIC_FIRST="150"

usage() {
  cat <<'EOF'
Usage:
  sudo bash scripts/setup_uplink_network.sh             Configure and apply
  sudo bash scripts/setup_uplink_network.sh --check     Timer: test the static address and bring it back;
                                                        mode auto: DHCP while its lease gives internet,
                                                        else the static address
  sudo bash scripts/setup_uplink_network.sh --verify    Test only: does the interface hold the static address?
  sudo bash scripts/setup_uplink_network.sh --uninstall Remove the configuration (plain DHCP again)
  sudo bash setup_uplink_network.sh --repo DIR ...      Run from outside the checkout (e.g. /tmp)

Every test (setup, --check, --verify) writes logs/uplink/check_<time>.log
(latest.log = newest) and one line to logs/uplink/history.log.
Exit code of --verify: 0 = the static address is active, 1 = requested but
not active, 2 = none requested, or a DHCP lease in mode auto.
Setup and --check restart the checkout's containers when the host's DNS
servers changed; a Docker network overlapping the uplink or its DNS servers
stops the setup and turns a test into WARN.

Values are read from .env (missing keys are added, empty):
  UPLINK_MODE             auto (DHCP while its lease gives internet access,
                          otherwise the static address), dhcp or static;
                          empty = auto when UPLINK_STATIC_IP is set, else dhcp
  UPLINK_INTERNET_TARGETS optional: the hosts whose ping answer means
                          "internet" (default 1.1.1.1 8.8.8.8)
  UPLINK_INTERFACE        eth0 (cable) or wlan0 (Wi-Fi)
  UPLINK_WIFI_SSID        Wi-Fi uplink: the router's network
  UPLINK_WIFI_PASSWORD    Wi-Fi uplink: its WPA2 password (empty = open)
  UPLINK_STATIC_IP        static address (mode static; auto: without valid DHCP).
                          Assigned by the site's admin, one per device; empty in
                          mode auto = no fallback, DHCP only
  UPLINK_STATIC_NETMASK   e.g. 255.255.240.0
  UPLINK_STATIC_GATEWAY   must be inside the fallback subnet
  UPLINK_STATIC_DNS       space separated; empty = the gateway, then public
                          resolvers; "none" = no DNS server
EOF
}

fatal() {
  echo "Error: $1" >&2
  exit 1
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || fatal "run this script as root (use sudo)."
}

# No pipe into `grep -q`: it ends at the first match, the writer then dies of
# SIGPIPE and pipefail turns the match into "not found".
has_service() {
  [[ -n "$(systemctl list-unit-files --type=service --no-legend "$1.service" 2>/dev/null)" ]]
}

network_stack() {
  if systemctl --quiet is-active NetworkManager 2>/dev/null; then
    echo "networkmanager"
  elif has_service "dhcpcd" && [[ -f "${DHCPCD_CONF}" ]]; then
    echo "dhcpcd"
  else
    echo "unsupported"
  fi
}

# ---------------------------------------------------------------------------
# .env
# ---------------------------------------------------------------------------

ensure_env_defaults() {
  [[ -f "${ENV_FILE}" ]] || fatal "${ENV_FILE} not found (run scripts/setup_system.sh first)."
  local added=0 entry key
  # No address defaults: an invented one would be the same on every device
  # (two of them on one network = duplicate address) and fits no real site.
  for entry in \
    "UPLINK_MODE=" \
    "UPLINK_INTERFACE=eth0" \
    "UPLINK_STATIC_IP=" \
    "UPLINK_STATIC_NETMASK=" \
    "UPLINK_STATIC_GATEWAY=" \
    "UPLINK_STATIC_DNS=" \
    "UPLINK_WIFI_SSID=" \
    "UPLINK_WIFI_PASSWORD="; do
    key="${entry%%=*}"
    if ! grep -q "^${key}=" "${ENV_FILE}"; then
      if (( added == 0 )); then
        printf '\n# Uplink network: UPLINK_MODE auto (DHCP while it gives internet, else the static address), dhcp or static; empty = auto with UPLINK_STATIC_IP, else dhcp (scripts/setup_uplink_network.sh)\n' >>"${ENV_FILE}"
      fi
      echo "${entry}" >>"${ENV_FILE}"
      echo "Added ${entry} to ${ENV_FILE}"
      added=1
    fi
  done
}

# env_value <key>: one value of .env, read as data. The file is docker
# compose's, not a shell script: sourced, a password with a space or a "$"
# ran as a command or stopped the script, and a file saved on Windows left a
# carriage return at the end of every value. The last assignment wins.
env_value() {
  local key="$1" line value=""
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line%$'\r'}"
    [[ "${line}" == "${key}="* ]] || continue
    value="${line#*=}"
  done <"${ENV_FILE}"
  case "${value}" in
    \"*) value="${value#\"}"; value="${value%%\"*}" ;;
    \'*) value="${value#\'}"; value="${value%%\'*}" ;;
    *)
      # Unquoted: up to a " #" comment, without the blanks around it.
      value="${value%%[[:space:]]#*}"
      value="${value#"${value%%[![:space:]]*}"}"
      value="${value%"${value##*[![:space:]]}"}"
      ;;
  esac
  printf '%s' "${value}"
}

load_env() {
  [[ -f "${ENV_FILE}" ]] || fatal "${ENV_FILE} not found (run scripts/setup_system.sh first)."
  IFACE="$(env_value UPLINK_INTERFACE)"
  IFACE="${IFACE:-eth0}"
  CONFIGURED_MODE="$(env_value UPLINK_MODE)"
  WIFI_SSID="$(env_value UPLINK_WIFI_SSID)"
  WIFI_PASSWORD="$(env_value UPLINK_WIFI_PASSWORD)"
  # The hotspot's address (scripts/setup_wifi.sh) - the uplink must stay out of its network.
  HOTSPOT_IP="$(env_value CONTROLLER_IP)"
  HOTSPOT_IP="${HOTSPOT_IP:-192.168.161.1}"
  STATIC_IP="$(env_value UPLINK_STATIC_IP)"
  NETMASK="$(env_value UPLINK_STATIC_NETMASK)"
  GATEWAY="$(env_value UPLINK_STATIC_GATEWAY)"
  DNS="$(env_value UPLINK_STATIC_DNS)"
  PREFIX=""

  NET_MODE="${CONFIGURED_MODE}"
  NO_FALLBACK=0
  if [[ -z "${NET_MODE}" ]]; then
    # No mode chosen: DHCP while it is valid, the static address otherwise.
    if [[ -n "${STATIC_IP}" ]]; then NET_MODE="auto"; else NET_MODE="dhcp"; fi
  elif [[ "${NET_MODE}" == "auto" && -z "${STATIC_IP}" ]]; then
    # auto without a static address: nothing to fall back to, so plain DHCP.
    NET_MODE="dhcp"
    NO_FALLBACK=1
  fi

  local targets
  targets="$(env_value UPLINK_INTERNET_TARGETS)"
  INTERNET_TARGETS="${targets:-${INTERNET_TARGETS}}"

  DNS_DEFAULTED=0
  if [[ "${DNS}" == "none" ]]; then
    DNS=""
  elif [[ -z "${DNS}" && -n "${GATEWAY}" ]]; then
    DNS="${GATEWAY} ${PUBLIC_DNS}"
    DNS_DEFAULTED=1
  fi
}

# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

is_ipv4() {
  local ip="$1" octet
  [[ "${ip}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  for octet in ${ip//./ }; do
    (( 10#${octet} <= 255 )) || return 1
  done
}

ip_to_int() {
  local a b c d
  IFS=. read -r a b c d <<<"$1"
  echo $(( (10#$a << 24) | (10#$b << 16) | (10#$c << 8) | 10#$d ))
}

int_to_ip() {
  local n="$1"
  echo "$(( (n >> 24) & 255 )).$(( (n >> 16) & 255 )).$(( (n >> 8) & 255 )).$(( n & 255 ))"
}

# Prints the prefix length of a netmask, fails for non-contiguous masks.
netmask_to_prefix() {
  local mask prefix=0
  mask="$(ip_to_int "$1")"
  while (( prefix < 32 && (mask >> (31 - prefix)) & 1 )); do
    prefix=$(( prefix + 1 ))
  done
  (( mask == ((0xFFFFFFFF << (32 - prefix)) & 0xFFFFFFFF) )) || return 1
  echo "${prefix}"
}

is_wifi() {
  [[ -d "/sys/class/net/${IFACE}/wireless" ]]
}

validate_config() {
  [[ -d "/sys/class/net/${IFACE}" ]] || fatal "interface ${IFACE} not found (UPLINK_INTERFACE)."
  case "${NET_MODE}" in
    auto | dhcp | static) ;;
    *) fatal "UPLINK_MODE must be auto, dhcp or static, not '${NET_MODE}'." ;;
  esac
  if is_wifi; then
    [[ "${STACK}" == "networkmanager" ]] || fatal "a Wi-Fi uplink needs NetworkManager."
    [[ -n "${WIFI_SSID}" ]] || fatal "UPLINK_WIFI_SSID is empty - the Wi-Fi uplink needs the router's network."
    if [[ -n "${WIFI_PASSWORD}" ]] && (( ${#WIFI_PASSWORD} < 8 || ${#WIFI_PASSWORD} > 63 )); then
      fatal "UPLINK_WIFI_PASSWORD must be 8-63 characters (WPA2) or empty."
    fi
  fi
  # DHCP only: the static values are not used.
  [[ "${NET_MODE}" != "dhcp" ]] || return 0
  [[ -n "${STATIC_IP}" ]] || fatal "UPLINK_MODE=static needs UPLINK_STATIC_IP, UPLINK_STATIC_NETMASK and UPLINK_STATIC_GATEWAY."
  is_ipv4 "${STATIC_IP}" || fatal "UPLINK_STATIC_IP is not a valid IPv4 address: '${STATIC_IP}' (leave it empty for DHCP only)."
  is_ipv4 "${NETMASK}" || fatal "UPLINK_STATIC_NETMASK is not a valid IPv4 netmask: '${NETMASK}'."
  is_ipv4 "${GATEWAY}" || fatal "UPLINK_STATIC_GATEWAY is not a valid IPv4 address: '${GATEWAY}'."
  PREFIX="$(netmask_to_prefix "${NETMASK}")" || fatal "UPLINK_STATIC_NETMASK is not a contiguous netmask: '${NETMASK}'."

  local dns
  for dns in ${DNS}; do
    is_ipv4 "${dns}" || fatal "UPLINK_STATIC_DNS contains an invalid address: '${dns}'."
  done

  local mask network broadcast gateway
  mask="$(ip_to_int "${NETMASK}")"
  network=$(( $(ip_to_int "${STATIC_IP}") & mask ))
  broadcast=$(( network | (~mask & 0xFFFFFFFF) ))
  gateway="$(ip_to_int "${GATEWAY}")"
  if (( (gateway & mask) != network || gateway == network || gateway == broadcast )); then
    fatal "UPLINK_STATIC_GATEWAY ${GATEWAY} is not reachable from ${STATIC_IP}/${PREFIX} (usable range $(int_to_ip $(( network + 1 ))) - $(int_to_ip $(( broadcast - 1 ))))."
  fi

  # The hotspot's /24: the Pi could not tell the two networks apart.
  local hotspot_mask hotspot_network wider_mask
  if is_ipv4 "${HOTSPOT_IP}"; then
    hotspot_mask=$(( 0xFFFFFF00 ))
    hotspot_network=$(( $(ip_to_int "${HOTSPOT_IP}") & hotspot_mask ))
    # Two networks overlap when they agree under the shorter of the two masks.
    wider_mask=$(( PREFIX < 24 ? mask : hotspot_mask ))
    if (( (network & wider_mask) == (hotspot_network & wider_mask) )); then
      fatal "the uplink ${STATIC_IP}/${PREFIX} overlaps the hotspot network ${HOTSPOT_IP}/24 (CONTROLLER_IP) - choose another address."
    fi
  fi
}

# Prints the answer of another device that uses the static address, nothing
# when none answers. The probe has the sender 0.0.0.0 (RFC 5227), so the Pi's
# own address never answers. Exit 2: not checked - it needs arping of
# iputils-arping; without it (or without a link) only NetworkManager's own
# check is left (DAD_TIMEOUT_MS).
address_conflict() {
  local output
  command -v arping >/dev/null 2>&1 || return 2
  output="$(timeout 10 arping -D -I "${IFACE}" -c 2 -w 3 "${STATIC_IP}" 2>&1 || true)"
  sed -n '/reply from/{s/^ *//;p;q;}' <<<"${output}"
}

# Stops before anything is changed when another device has the static address.
check_address_free() {
  local answer
  [[ "${NET_MODE}" != "dhcp" ]] || return 0
  answer="$(address_conflict)" || return 0
  [[ -z "${answer}" ]] || fatal "UPLINK_STATIC_IP ${STATIC_IP} is already in use on ${IFACE} (${answer}) - every device needs its own address."
}

# ---------------------------------------------------------------------------
# Docker: its networks must stay out of the site network, and its containers
# must follow the host's DNS servers.
# ---------------------------------------------------------------------------

# Reads DOCKER_NETWORKS ("<name> <subnet>..." per line); argv: the addresses or
# networks to test. A subnet already listed is skipped (the configured
# monitoring_net comes last, the existing network has the better name).
DOCKER_OVERLAP_PY='
import ipaddress, os, sys
networks, seen = [], set()
for line in os.environ.get("DOCKER_NETWORKS", "").splitlines():
    parts = line.split()
    for subnet in parts[1:]:
        try:
            network = ipaddress.ip_network(subnet, strict=False)
        except ValueError:
            continue
        if network.version == 4 and network not in seen:
            seen.add(network)
            networks.append((parts[0], network))
for given in sys.argv[1:]:
    try:
        mine = ipaddress.ip_network(given, strict=False)
    except ValueError:
        continue
    for name, network in networks:
        if mine.overlaps(network):
            print(f"{given} overlaps the Docker network {name} ({network})")
'

# docker_overlaps <address or network>...: one line per Docker network one of
# them overlaps - the kernel then routes that traffic into the Docker bridge,
# not to the site. Docker avoids a site network only when it is directly
# connected at the moment the Docker network is created: a network created on
# DHCP, a later static address in another network, or a host behind the
# gateway (a DNS server) is not avoided. monitoring_net has a fixed subnet,
# tested also before it exists.
docker_overlaps() {
  local networks="" monitoring
  (( $# > 0 )) || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  if command -v docker >/dev/null 2>&1; then
    networks="$(docker network ls -q 2>/dev/null \
      | xargs -r docker network inspect -f '{{.Name}}{{range .IPAM.Config}} {{.Subnet}}{{end}}' 2>/dev/null || true)"
  fi
  monitoring="$(env_value MONITORING_SUBNET)"
  networks+=$'\n'"monitoring_net(MONITORING_SUBNET) ${monitoring:-${DEFAULT_MONITORING_SUBNET}}"
  DOCKER_NETWORKS="${networks}" python3 -c "${DOCKER_OVERLAP_PY}" "$@" 2>/dev/null || true
}

DOCKER_OVERLAP_FIX="move Docker to other subnets: sudo bash scripts/setup_system.sh (sets default-address-pools in /etc/docker/daemon.json, or change the pools there), then recreate its networks with docker compose down && docker compose up -d; monitoring_net: MONITORING_SUBNET, MONITORING_GATEWAY and MONITORING_NGINX_IP in .env"

# Stops before anything is changed when the static network or a DNS server
# of the site lies in a Docker network.
check_docker_networks() {
  local overlaps
  [[ "${NET_MODE}" != "dhcp" ]] || return 0
  # shellcheck disable=SC2086 # DNS: a list of addresses
  overlaps="$(docker_overlaps "${STATIC_IP}/${PREFIX}" ${DNS})"
  [[ -z "${overlaps}" ]] || fatal "Docker uses part of the site network - ${overlaps//$'\n'/; }. To fix it, ${DOCKER_OVERLAP_FIX}."
}

# add_action <text>: appends to CHECK_ACTION (logged by verify_uplink).
add_action() {
  if [[ "${CHECK_ACTION}" == "none" ]]; then CHECK_ACTION="$1"; else CHECK_ACTION+="; $1"; fi
}

# The DNS servers Docker gives its containers: those of /etc/resolv.conf, or -
# behind the stub of systemd-resolved (127.0.0.53) - the ones it uses itself.
host_dns_servers() {
  local servers server only_loopback=1
  servers="$(awk '$1 == "nameserver" {printf "%s%s", sep, $2; sep = " "}' /etc/resolv.conf 2>/dev/null || true)"
  for server in ${servers}; do
    [[ "${server}" == 127.* || "${server}" == "::1" ]] || only_loopback=0
  done
  if [[ -n "${servers}" ]] && (( only_loopback )) && [[ -f /run/systemd/resolve/resolv.conf ]]; then
    servers="$(awk '$1 == "nameserver" {printf "%s%s", sep, $2; sep = " "}' /run/systemd/resolve/resolv.conf 2>/dev/null || true)"
  fi
  printf '%s' "${servers}"
}

# The running containers of this checkout (docker compose's working_dir label)
# that use Docker's DNS - not those with network_mode host or none. Fails when
# the Docker daemon does not answer.
docker_dns_containers() {
  local id mode dir root
  docker info >/dev/null 2>&1 || return 1
  root="$(readlink -f "${PROJECT_ROOT}")"
  for id in $(docker ps -q --filter label=com.docker.compose.project 2>/dev/null); do
    read -r mode dir <<<"$(docker inspect -f '{{.HostConfig.NetworkMode}} {{index .Config.Labels "com.docker.compose.project.working_dir"}}' "${id}" 2>/dev/null || true)"
    [[ -n "${dir}" && "$(readlink -f "${dir}")" == "${root}" ]] || continue
    case "${mode}" in host | none | container:*) continue ;; esac
    printf '%s ' "${id}"
  done
}

# Setup, before the network is changed: the servers the running containers
# started with - unless an earlier run already knows them.
remember_docker_dns() {
  local servers
  [[ ! -f "${DOCKER_DNS_STATE_FILE}" ]] || return 0
  servers="$(host_dns_servers)"
  [[ -n "${servers}" ]] || return 0
  mkdir -p "${STATE_DIR}"
  printf '%s\n' "${servers}" >"${DOCKER_DNS_STATE_FILE}"
}

# The host's DNS servers changed since the containers started: restart them,
# they keep the old ones otherwise. Without a server (yet) nothing is done - a
# restart then would leave them with Docker's fallback 8.8.8.8, unreachable
# on a site without internet; the next check does it.
sync_docker_dns() {
  local servers known ids count
  command -v docker >/dev/null 2>&1 || return 0
  servers="$(host_dns_servers)"
  [[ -n "${servers}" ]] || return 0
  known="$(cat "${DOCKER_DNS_STATE_FILE}" 2>/dev/null || true)"
  if [[ -n "${known}" && "${known}" != "${servers}" ]]; then
    # Docker not running: its containers get the new servers when it starts.
    if ids="$(docker_dns_containers)" && [[ -n "${ids}" ]]; then
      count="$(wc -w <<<"${ids}")"
      echo "The DNS servers changed (${known} -> ${servers}): restarting ${count} containers, they keep the old ones otherwise..."
      # shellcheck disable=SC2086 # ids: a list
      if ! docker restart -t 30 ${ids} >/dev/null; then
        add_action "DNS servers changed (${known} -> ${servers}): restarting the containers FAILED - next check again"
        return 0
      fi
      add_action "DNS servers changed (${known} -> ${servers}): restarted ${count} containers"
    fi
  fi
  mkdir -p "${STATE_DIR}"
  printf '%s\n' "${servers}" >"${DOCKER_DNS_STATE_FILE}"
}

# ---------------------------------------------------------------------------
# NetworkManager: two profiles on the interface. The DHCP profile has the
# higher autoconnect priority and gives up after DHCP_ATTEMPTS failed
# attempts, so NM then activates the static profile.
# ---------------------------------------------------------------------------

# grep reads to the end (no -q): see has_service.
nm_profile_exists() {
  nmcli -t -f NAME connection show | grep -x "$1" >/dev/null
}

nm_profile_type() {
  if is_wifi; then echo "802-11-wireless"; else echo "802-3-ethernet"; fi
}

nm_disable_other_profiles() {
  local uuid type name ifname
  while IFS=: read -r uuid type; do
    [[ "${type}" == "$(nm_profile_type)" ]] || continue
    name="$(nmcli -g connection.id connection show "${uuid}")"
    [[ "${name}" == "${NM_DHCP_PROFILE}" || "${name}" == "${NM_STATIC_PROFILE}" ]] && continue
    ifname="$(nmcli -g connection.interface-name connection show "${uuid}")"
    [[ -z "${ifname}" || "${ifname}" == "${IFACE}" ]] || continue
    # Already off: not this script's to switch back on (nm_uninstall).
    [[ "$(nmcli -g connection.autoconnect connection show "${uuid}")" == "yes" ]] || continue
    nmcli connection modify "${uuid}" connection.autoconnect no
    mkdir -p "${STATE_DIR}"
    if ! grep -qxF "${uuid}" "${DISABLED_PROFILES_FILE}" 2>/dev/null; then
      echo "${uuid}" >>"${DISABLED_PROFILES_FILE}"
    fi
    echo "Disabled autoconnect of existing profile '${name}' (replaced by the ${NM_DHCP_PROFILE%-dhcp} profiles)"
  done < <(nmcli -t -f UUID,TYPE connection show)
}

# Creates the profile or updates it in place: nm_upsert <name> <setting value>...
nm_upsert() {
  local name="$1" link=()
  shift
  if is_wifi; then
    link=(802-11-wireless.ssid "${WIFI_SSID}" 802-11-wireless.mode infrastructure)
    if [[ -n "${WIFI_PASSWORD}" ]]; then
      link+=(wifi-sec.key-mgmt wpa-psk wifi-sec.psk "${WIFI_PASSWORD}")
    fi
  fi
  if nm_profile_exists "${name}"; then
    # An open network after a protected one: no security section left behind.
    if is_wifi && [[ -z "${WIFI_PASSWORD}" ]]; then
      nmcli connection modify "${name}" remove wifi-sec >/dev/null 2>&1 || true
    fi
    nmcli connection modify "${name}" "${link[@]}" "$@"
  elif is_wifi; then
    nmcli connection add type wifi con-name "${name}" "${link[@]}" "$@"
  else
    nmcli connection add type ethernet con-name "${name}" "$@"
  fi
}

nm_delete_profile() {
  if nm_profile_exists "$1"; then
    nmcli connection delete "$1" >/dev/null
  fi
}

nm_try_static() {
  nmcli --wait 45 connection up "${NM_STATIC_PROFILE}"
}

# Without the hint nmcli's own message ("IP configuration could not be
# reserved") says nothing about the usual cause.
nm_activate_static() {
  nm_try_static \
    || fatal "could not activate ${STATIC_IP}/${PREFIX} on ${IFACE}: no link, or another device already uses the address (journalctl -u NetworkManager)."
}

nm_configure() {
  if [[ "${NET_MODE}" == "static" ]]; then
    nm_delete_profile "${NM_DHCP_PROFILE}"
  else
    # auto: gives up after DHCP_ATTEMPTS failed attempts, so NM then activates
    # the static profile. dhcp: 0 = keeps trying.
    nm_upsert "${NM_DHCP_PROFILE}" \
      connection.interface-name "${IFACE}" \
      connection.autoconnect yes \
      connection.autoconnect-priority "${PRIORITY_DHCP}" \
      connection.autoconnect-retries "$([[ "${NET_MODE}" == "auto" ]] && echo "${DHCP_ATTEMPTS}" || echo 0)" \
      ipv4.method auto \
      ipv4.dhcp-timeout "${DHCP_TIMEOUT}" \
      ipv4.may-fail no
  fi

  if [[ "${NET_MODE}" == "dhcp" ]]; then
    nm_delete_profile "${NM_STATIC_PROFILE}"
  else
    nm_upsert "${NM_STATIC_PROFILE}" \
      connection.interface-name "${IFACE}" \
      connection.autoconnect yes \
      connection.autoconnect-priority "${PRIORITY_STATIC_FALLBACK}" \
      ipv4.method manual \
      ipv4.addresses "${STATIC_IP}/${PREFIX}" \
      ipv4.gateway "${GATEWAY}" \
      ipv4.dns "${DNS}" \
      ipv4.dad-timeout "${DAD_TIMEOUT_MS}"
  fi

  nm_disable_other_profiles

  if [[ "${NET_MODE}" == "static" ]]; then
    echo "Activating ${NM_STATIC_PROFILE} (${STATIC_IP}/${PREFIX})..."
    nm_activate_static
    return
  fi
  # A new judgement: what earlier checks learned belongs to the old setup.
  rm -f "${DHCP_STATE_FILE}"
  load_state
  echo "Activating ${NM_DHCP_PROFILE} (waiting up to ${DHCP_TIMEOUT}s for DHCP)..."
  if ! nm_try_dhcp; then
    [[ "${NET_MODE}" == "auto" ]] || fatal "no DHCP lease on ${IFACE} and no static fallback (UPLINK_MODE=${CONFIGURED_MODE:-empty}); NetworkManager keeps trying."
    echo "No DHCP lease, activating the static address ${STATIC_IP}/${PREFIX}..."
    nm_activate_static
    return
  fi
  [[ "${NET_MODE}" == "auto" ]] || return 0

  # The lease counts only with internet (valid DHCP).
  ST_SERVER="$(lease_server)"
  if internet_within 4; then
    INTERNET_STATE="yes"
    ST_GOOD_SERVER="${ST_SERVER}"
    DHCP_NOTE="valid: lease from ${ST_SERVER:-an unknown server}, internet reachable (${INTERNET_VIA})"
    echo "Valid DHCP: the internet is reachable through the lease (${INTERNET_VIA}) - ${IFACE} stays on DHCP."
  else
    echo "The DHCP lease gives no internet access (${INTERNET_TARGETS}): not a valid DHCP - activating the static address ${STATIC_IP}/${PREFIX}..."
    ST_INVALID=1
    ST_LAST_TRIAL="$(date +%s)"
    DHCP_NOTE="not valid: the lease from ${ST_SERVER:-an unknown server} gave no internet; next try in $(retry_minutes "${ST_SERVER}") min"
    nm_activate_static
    nm_prefer static
  fi
  save_state
}

nm_try_dhcp() {
  nmcli --wait $(( DHCP_TIMEOUT + 15 )) connection up "${NM_DHCP_PROFILE}"
}

# nm_prefer <dhcp|static>: the profile NetworkManager takes first at boot and
# at link-up. static while the last lease was not valid - a reboot then starts
# on the static address instead of waiting for the next check.
nm_prefer() {
  local priority="${PRIORITY_STATIC_FALLBACK}"
  if [[ "${ST_PREFER}" == "$1" ]]; then return 0; fi
  if [[ "$1" == "static" ]]; then priority="${PRIORITY_STATIC_FIRST}"; fi
  if nmcli connection modify "${NM_STATIC_PROFILE}" connection.autoconnect-priority "${priority}"; then
    ST_PREFER="$1"
  fi
}

nm_uninstall() {
  local profile uuid type ifname
  for profile in "${NM_DHCP_PROFILE}" "${NM_STATIC_PROFILE}"; do
    if nm_profile_exists "${profile}"; then
      nmcli connection delete "${profile}"
    fi
  done
  if [[ -f "${DISABLED_PROFILES_FILE}" ]]; then
    # Only the profiles this script switched off - one that was off before stays off.
    while IFS= read -r uuid; do
      [[ -n "${uuid}" ]] || continue
      nmcli connection modify "${uuid}" connection.autoconnect yes 2>/dev/null || true
    done <"${DISABLED_PROFILES_FILE}"
    rm -f "${DISABLED_PROFILES_FILE}"
  else
    # Set up by an older version, nothing remembered: this interface's profiles.
    while IFS=: read -r uuid type; do
      [[ "${type}" == "$(nm_profile_type)" ]] || continue
      ifname="$(nmcli -g connection.interface-name connection show "${uuid}")"
      if [[ -z "${ifname}" || "${ifname}" == "${IFACE}" ]]; then
        nmcli connection modify "${uuid}" connection.autoconnect yes
      fi
    done < <(nmcli -t -f UUID,TYPE connection show)
  fi
  if ! nmcli -t -f DEVICE,STATE device status | grep -qx "${IFACE}:connected"; then
    nmcli device connect "${IFACE}" || true
  fi
}

# ---------------------------------------------------------------------------
# dhcpcd: native "fallback" profile. dhcpcd stops asking for DHCP once the
# fallback is active, so the timer rebinds when a server shows up.
# ---------------------------------------------------------------------------

dhcpcd_remove_block() {
  sed -i "/^${DHCPCD_BEGIN}\$/,/^${DHCPCD_END}\$/d" "${DHCPCD_CONF}"
}

dhcpcd_configure() {
  [[ -f "${DHCPCD_CONF}.progeo.orig" ]] || cp "${DHCPCD_CONF}" "${DHCPCD_CONF}.progeo.orig"
  dhcpcd_remove_block
  if [[ "${NET_MODE}" == "dhcp" ]]; then
    echo "Restarting dhcpcd (DHCP only)..."
    systemctl restart dhcpcd
    return
  fi
  {
    echo "${DHCPCD_BEGIN}"
    if [[ "${NET_MODE}" == "static" ]]; then
      echo "interface ${IFACE}"
      echo "static ip_address=${STATIC_IP}/${PREFIX}"
      echo "static routers=${GATEWAY}"
      [[ -n "${DNS}" ]] && echo "static domain_name_servers=${DNS}"
    else
      echo "profile progeo_static_${IFACE}"
      echo "static ip_address=${STATIC_IP}/${PREFIX}"
      echo "static routers=${GATEWAY}"
      [[ -n "${DNS}" ]] && echo "static domain_name_servers=${DNS}"
      echo ""
      echo "interface ${IFACE}"
      echo "fallback progeo_static_${IFACE}"
      echo "timeout ${DHCP_TIMEOUT}"
    fi
    echo "${DHCPCD_END}"
  } >>"${DHCPCD_CONF}"

  echo "Restarting dhcpcd (${NET_MODE})..."
  systemctl restart dhcpcd
}

dhcpcd_switch_to_dhcp() {
  dhcpcd --rebind "${IFACE}"
}

dhcpcd_uninstall() {
  dhcpcd_remove_block
  systemctl restart dhcpcd
}

# ---------------------------------------------------------------------------
# Timer that switches back to DHCP when a server appears
# ---------------------------------------------------------------------------

install_scripts() {
  if [[ "$(readlink -f "${BASH_SOURCE[0]}")" != "${INSTALLED_SCRIPT}" ]]; then
    install -m 755 "${BASH_SOURCE[0]}" "${INSTALLED_SCRIPT}"
  fi
  if [[ "$(readlink -f "${PROBE_SCRIPT}")" != "${INSTALLED_PROBE}" ]]; then
    install -m 755 "${PROBE_SCRIPT}" "${INSTALLED_PROBE}"
  fi
}

install_timer() {
  install_scripts
  cat >"/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=ProGeo uplink: DHCP while it gives internet, else the static address - test and log
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash ${INSTALLED_SCRIPT} --repo ${PROJECT_ROOT} --check
EOF

  # First check 2 min after boot: a lease is there by then and can be judged
  # (internet or not). Where no DHCP server answers, the attempts still run -
  # that check finds nothing to do, the next one the static address.
  cat >"/etc/systemd/system/${SERVICE_NAME}.timer" <<EOF
[Unit]
Description=ProGeo uplink: test the static address every ${CHECK_INTERVAL}

[Timer]
OnBootSec=2min
OnUnitActiveSec=${CHECK_INTERVAL}

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${SERVICE_NAME}.timer" >/dev/null
}

uninstall_timer() {
  systemctl disable --now "${SERVICE_NAME}.timer" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}.service" "/etc/systemd/system/${SERVICE_NAME}.timer"
  systemctl daemon-reload
  # Only the timer runs the installed copies; a running copy may stay (bash has it read).
  rm -f "${INSTALLED_SCRIPT}" "${INSTALLED_PROBE}"
}

# ---------------------------------------------------------------------------
# Valid DHCP (mode auto): a lease counts only while the internet is reachable
# through it.
# ---------------------------------------------------------------------------

# Sets INTERNET_VIA. Bound to the uplink: the hotspot must not answer for it.
internet_reachable() {
  local target
  INTERNET_VIA=""
  for target in ${INTERNET_TARGETS}; do
    if ping -c 2 -W 2 -I "${IFACE}" "${target}" >/dev/null 2>&1; then
      INTERNET_VIA="ping ${target}"
      return 0
    fi
  done
  if command -v curl >/dev/null 2>&1 \
    && [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 --interface "${IFACE}" "${INTERNET_HTTP_CHECK}" 2>/dev/null || true)" == "204" ]]; then
    INTERNET_VIA="HTTP"
    return 0
  fi
  return 1
}

# internet_within <tries>: 5 s apart - a lease that is seconds old, or a
# router that is just getting its mobile connection.
internet_within() {
  local i
  for (( i = 0; i < $1; i++ )); do
    if internet_reachable; then return 0; fi
    sleep 5
  done
  return 1
}

# The DHCP server of the current lease (its server identifier), else the gateway.
lease_server() {
  local server=""
  case "${STACK}" in
    networkmanager)
      server="$(nmcli -t -f DHCP4.OPTION device show "${IFACE}" 2>/dev/null | sed -n 's/.*dhcp_server_identifier = //p' || true)"
      ;;
    dhcpcd)
      server="$(dhcpcd -U "${IFACE}" 2>/dev/null | sed -n "s/^dhcp_server_identifier='\{0,1\}\([0-9.]*\).*/\1/p" || true)"
      ;;
  esac
  server="${server%%$'\n'*}"
  if [[ -z "${server}" ]]; then
    server="$(ip -4 route show default dev "${IFACE}" 2>/dev/null | awk 'NR == 1 {print $3}' || true)"
  fi
  printf '%s' "${server}"
}

# What the checks learned (DHCP_STATE_FILE, read as data):
#   ST_SERVER       the DHCP server the counters below belong to
#   ST_INVALID      how often in a row its lease gave no internet
#   ST_LAST_TRIAL   when it was last tried (epoch seconds)
#   ST_LEASE_FAILS  checks in a row on its lease without internet
#   ST_GOOD_SERVER  the last server whose lease had internet
#   ST_PREFER       the profile NetworkManager takes first (nm_prefer)
load_state() {
  local key value
  ST_SERVER=""
  ST_INVALID=0
  ST_LAST_TRIAL=0
  ST_LEASE_FAILS=0
  ST_GOOD_SERVER=""
  ST_PREFER="dhcp"
  [[ -f "${DHCP_STATE_FILE}" ]] || return 0
  while IFS='=' read -r key value; do
    case "${key}" in
      server) ST_SERVER="${value}" ;;
      good_server) ST_GOOD_SERVER="${value}" ;;
      prefer) if [[ "${value}" == "static" ]]; then ST_PREFER="static"; fi ;;
      invalid) if [[ "${value}" =~ ^[0-9]+$ ]]; then ST_INVALID="${value}"; fi ;;
      last_trial) if [[ "${value}" =~ ^[0-9]+$ ]]; then ST_LAST_TRIAL="${value}"; fi ;;
      lease_fails) if [[ "${value}" =~ ^[0-9]+$ ]]; then ST_LEASE_FAILS="${value}"; fi ;;
    esac
  done <"${DHCP_STATE_FILE}"
  return 0
}

save_state() {
  mkdir -p "${STATE_DIR}"
  printf '%s=%s\n' \
    server "${ST_SERVER}" invalid "${ST_INVALID}" last_trial "${ST_LAST_TRIAL}" \
    lease_fails "${ST_LEASE_FAILS}" good_server "${ST_GOOD_SERVER}" prefer "${ST_PREFER}" >"${DHCP_STATE_FILE}"
}

# Another server than the one the counters belong to: start counting again.
track_server() {
  if [[ "$1" != "${ST_SERVER}" ]]; then
    ST_SERVER="$1"
    ST_INVALID=0
    ST_LAST_TRIAL=0
    ST_LEASE_FAILS=0
  fi
}

# trusted_server <server>: its lease had internet before - an outage of the
# mobile connection, not a DHCP server of another network.
trusted_server() {
  [[ -n "$1" && "$1" == "${ST_GOOD_SERVER}" ]] && (( ST_INVALID < TRUSTED_SERVER_TRIES ))
}

# After a lease without internet: what NetworkManager takes first at boot.
prefer_after_invalid() {
  if trusted_server "$1"; then nm_prefer dhcp; else nm_prefer static; fi
}

# retry_minutes <server>: how long a server that gave no internet rests.
retry_minutes() {
  local steps minutes
  if trusted_server "$1"; then
    echo 0
    return 0
  fi
  steps=$(( ST_INVALID > 5 ? 5 : ST_INVALID ))
  if (( steps < 1 )); then steps=1; fi
  minutes=$(( 5 << (steps - 1) ))
  if (( minutes > DHCP_RETRY_MAX_MIN )); then minutes="${DHCP_RETRY_MAX_MIN}"; fi
  echo "${minutes}"
}

# ---------------------------------------------------------------------------
# Test: does the interface hold the requested static address? Every test
# writes a log file, so the answer is on the device afterwards - also when
# nobody could reach it at the time.
# ---------------------------------------------------------------------------

link_up() {
  [[ "$(cat "/sys/class/net/${IFACE}/carrier" 2>/dev/null || true)" == "1" ]]
}

# "<address>/<prefix> (static|DHCP lease), ..." of the interface.
uplink_addresses() {
  ip -4 -o addr show dev "${IFACE}" scope global 2>/dev/null \
    | awk '{printf "%s%s (%s)", sep, $4, ($0 ~ / dynamic /) ? "DHCP lease" : "static"; sep = ", "}'
}

# The static address is on the interface, as a static one or as a DHCP lease.
static_address_present() {
  [[ -n "${STATIC_IP}" ]] || return 1
  ip -4 -o addr show dev "${IFACE}" 2>/dev/null \
    | awk -v ip="${STATIC_IP}" '{split($4, a, "/"); if (a[1] == ip) found = 1} END {exit !found}'
}

# The static address is on the interface - and not as a DHCP lease: the static
# address may be the very one the DHCP server hands out ("dynamic" = it has a
# lease time), and switching "back" to DHCP every check would bounce the link.
static_fallback_active() {
  [[ -n "${STATIC_IP}" ]] || return 1
  ip -4 -o addr show dev "${IFACE}" 2>/dev/null \
    | awk -v ip="${STATIC_IP}" '{split($4, a, "/"); if (a[1] == ip && $0 !~ / dynamic /) found = 1} END {exit !found}'
}

# "<gateway> <ping|arp|none>": the interface's default gateway and how it
# answers; nothing without a default route.
gateway_state() {
  local gw
  gw="$(ip -4 route show default dev "${IFACE}" 2>/dev/null | awk 'NR == 1 {print $3}' || true)"
  [[ -n "${gw}" ]] || return 0
  if ping -c 2 -W 2 -I "${IFACE}" "${gw}" >/dev/null 2>&1; then
    echo "${gw} ping"
  elif [[ "$(ip neigh show "${gw}" dev "${IFACE}" 2>/dev/null || true)" == *lladdr* ]]; then
    echo "${gw} arp"
  else
    echo "${gw} none"
  fi
}

# verify_uplink <trigger> [action taken before]: the test. Writes
# logs/uplink/check_<time>.log, latest.log and a line in history.log, and
# sets VERIFY_RESULT:
#   OK    the interface holds the requested static address
#   WARN  it holds it, but the gateway does not answer
#   FAIL  requested and not there (no link, another device has it, ...)
#   DHCP  mode auto with a DHCP lease: the static address is not in use
#   NONE  no static address requested
verify_uplink() {
  local trigger="$1" action="${2:-none}"
  local now link="down" mac addresses profile="" requested="none" mode_text
  local conflict="" conflict_text="-" gateway="" gateway_answer="" gateway_text="no default route on ${IFACE}"
  local dns_servers dns_state dns_text result reason file state boot_dir made_logs=0
  local internet_text dhcp_text="-" docker_overlap docker_text

  VERIFY_STATIC_ACTIVE=0
  now="$(date '+%Y-%m-%d %H:%M:%S %z')"
  mac="$(cat "/sys/class/net/${IFACE}/address" 2>/dev/null || echo "unknown")"
  if link_up; then link="up"; fi
  addresses="$(uplink_addresses || true)"
  if [[ "${STACK}" == "networkmanager" ]]; then
    profile="$(nmcli -g GENERAL.CONNECTION device show "${IFACE}" 2>/dev/null || true)"
  fi
  mode_text="UPLINK_MODE=${CONFIGURED_MODE:-empty}"
  if [[ "${CONFIGURED_MODE}" != "${NET_MODE}" ]]; then mode_text+=", used as ${NET_MODE}"; fi
  if [[ -n "${STATIC_IP}" ]]; then
    requested="${STATIC_IP}${PREFIX:+/${PREFIX}}, gateway ${GATEWAY:-none}, DNS ${DNS:-none}"
  fi

  if [[ -n "${STATIC_IP}" && -z "${CONFIG_ERROR}" && "${NET_MODE}" != "dhcp" ]]; then
    if [[ "${link}" == "down" ]]; then
      conflict_text="not checked (no link)"
    elif conflict="$(address_conflict)"; then
      if [[ -n "${conflict}" ]]; then
        conflict_text="ANOTHER DEVICE ANSWERS for ${STATIC_IP}: ${conflict}"
      else
        conflict_text="no (no other device answers for ${STATIC_IP})"
      fi
    else
      conflict_text="not checked (arping of the package iputils-arping is missing)"
    fi
  fi

  read -r gateway gateway_answer <<<"$(gateway_state || true)"
  case "${gateway_answer}" in
    ping) gateway_text="${gateway} answers ping" ;;
    arp) gateway_text="${gateway} answers ARP but no ping (ICMP filtered?)" ;;
    none) gateway_text="${gateway} does NOT answer" ;;
  esac

  dns_servers="$(awk '$1 == "nameserver" {printf "%s%s", sep, $2; sep = " "}' /etc/resolv.conf 2>/dev/null || true)"
  if timeout 5 getent hosts "${RESOLVE_TEST_NAME}" >/dev/null 2>&1; then
    dns_state="ok"
  else
    dns_state="FAILED"
  fi
  dns_text="${dns_state} (${RESOLVE_TEST_NAME}; servers: ${dns_servers:-none})"

  # The networks the uplink holds now and the DNS servers it uses (and those
  # of the static address while it is not active).
  # shellcheck disable=SC2046,SC2086 # lists
  docker_overlap="$(docker_overlaps \
    $(ip -4 -o addr show dev "${IFACE}" scope global 2>/dev/null | awk '{print $4}' || true) \
    $(host_dns_servers) ${DNS})"
  if [[ -n "${docker_overlap}" ]]; then
    docker_text="OVERLAP - ${docker_overlap//$'\n'/; } (fix: ${DOCKER_OVERLAP_FIX})"
  else
    docker_text="no overlap with the uplink or its DNS servers"
  fi

  # Measured by the check before (run_check) - else now.
  if [[ -z "${INTERNET_STATE}" ]]; then
    if [[ "${link}" == "up" && -n "${addresses}" ]] && internet_reachable; then
      INTERNET_STATE="yes"
    else
      INTERNET_STATE="no"
    fi
  fi
  if [[ "${INTERNET_STATE}" == "yes" ]]; then
    internet_text="reachable (${INTERNET_VIA:-checked before})"
  else
    internet_text="NOT reachable (${INTERNET_TARGETS}, HTTP)"
  fi
  if [[ "${NET_MODE}" == "auto" && -z "${CONFIG_ERROR}" ]]; then
    if [[ -n "${DHCP_NOTE}" ]]; then
      dhcp_text="${DHCP_NOTE}"
    elif static_fallback_active; then
      dhcp_text="not in use, the static address is active"
    elif [[ -z "${addresses}" ]]; then
      dhcp_text="no lease"
    elif [[ "${INTERNET_STATE}" == "yes" ]]; then
      dhcp_text="valid: lease with internet access"
    else
      dhcp_text="not valid: lease without internet access"
    fi
  fi

  if [[ -n "${CONFIG_ERROR}" ]]; then
    result="FAIL"
    reason="the uplink configuration in .env is invalid: ${CONFIG_ERROR}"
  elif [[ "${NET_MODE}" == "dhcp" ]]; then
    result="NONE"
    reason="no static address requested (${mode_text}); ${IFACE} has ${addresses:-no IPv4 address}"
  elif [[ "${link}" == "down" ]]; then
    result="FAIL"
    reason="no link on ${IFACE} (cable unplugged or switch port off) - ${STATIC_IP} cannot be reached"
  elif [[ -n "${conflict}" ]]; then
    result="FAIL"
    reason="another device uses ${STATIC_IP} (${conflict}) - the address is not this device's alone"
  elif static_address_present; then
    VERIFY_STATIC_ACTIVE=1
    if [[ "${gateway_answer}" == "ping" || "${gateway_answer}" == "arp" ]]; then
      result="OK"
      reason="${IFACE} holds the requested static address ${STATIC_IP}/${PREFIX}"
    else
      result="WARN"
      reason="${IFACE} holds the requested ${STATIC_IP}/${PREFIX}, but: ${gateway_text} - address, netmask or gateway may not fit this network"
    fi
    if [[ "${NET_MODE}" == "auto" ]]; then
      reason+=" (no valid DHCP)"
    fi
  elif [[ "${NET_MODE}" == "auto" && -n "${addresses}" ]]; then
    if [[ "${INTERNET_STATE}" == "yes" ]]; then
      result="DHCP"
      reason="valid DHCP: ${IFACE} has ${addresses} and the internet is reachable - DHCP is used, the static address ${STATIC_IP} only without valid DHCP"
    else
      result="WARN"
      reason="${IFACE} has ${addresses}, but the internet is NOT reachable through it: no valid DHCP - the timer changes to the static address ${STATIC_IP} if it stays so"
    fi
  else
    result="FAIL"
    reason="the requested ${STATIC_IP}/${PREFIX} is NOT on ${IFACE} (it has ${addresses:-no IPv4 address})"
  fi
  if [[ -n "${docker_overlap}" ]]; then
    if [[ "${result}" != "FAIL" ]]; then result="WARN"; fi
    reason+="; Docker network overlap: ${docker_overlap//$'\n'/; }"
  fi
  VERIFY_RESULT="${result}"

  [[ -d "${PROJECT_ROOT}/logs" ]] || made_logs=1
  mkdir -p "${LOG_DIR}"
  file="${LOG_DIR}/check_$(date '+%Y%m%d_%H%M%S').log"
  {
    echo "UPLINK STATIC ADDRESS CHECK"
    echo "Time:            ${now} (trigger: ${trigger}; $(uptime -p 2>/dev/null || true))"
    echo "Result:          ${result} - ${reason}"
    echo
    echo "Requested:       ${requested} (${mode_text})"
    echo "Interface:       ${IFACE}, link ${link}, MAC ${mac}, ${STACK}${profile:+, profile '${profile}'}"
    echo "Addresses:       ${addresses:-none}"
    echo "Address in use:  ${conflict_text}"
    echo "Gateway:         ${gateway_text}"
    echo "Name resolution: ${dns_text}"
    echo "Internet:        ${internet_text}"
    echo "Docker networks: ${docker_text}"
    echo "DHCP:            ${dhcp_text}"
    echo "Action before:   ${action}"
    echo
    echo "\$ ip -4 addr show dev ${IFACE}"
    ip -4 addr show dev "${IFACE}" 2>&1 || true
    echo "\$ ip -4 route"
    ip -4 route 2>&1 || true
  } >"${file}"
  cp "${file}" "${LOG_DIR}/latest.log"
  printf '%s %-4s %s | gateway: %s | dns: %s | internet: %s | dhcp: %s | action: %s | trigger: %s\n' \
    "${now}" "${result}" "${reason}" "${gateway_text}" "${dns_state}" "${INTERNET_STATE}" "${dhcp_text}" \
    "${action}" "${trigger}" >>"${LOG_DIR}/history.log"

  ls -1t "${LOG_DIR}"/check_*.log 2>/dev/null | tail -n +$(( KEEP_CHECK_LOGS + 1 )) | xargs -r rm -f || true
  if (( $(wc -l <"${LOG_DIR}/history.log") > HISTORY_LINES + 500 )); then
    tail -n "${HISTORY_LINES}" "${LOG_DIR}/history.log" >"${LOG_DIR}/history.log.tmp" \
      && mv "${LOG_DIR}/history.log.tmp" "${LOG_DIR}/history.log"
  fi

  # On the FAT boot partition too - only when the outcome changed, not every
  # CHECK_INTERVAL: the SD card in any PC shows why the device is not reachable.
  state="${result} ${addresses}"
  if [[ "$(cat "${LOG_DIR}/.last_state" 2>/dev/null || true)" != "${state}" ]]; then
    echo "${state}" >"${LOG_DIR}/.last_state"
    for boot_dir in /boot/firmware /boot; do
      if [[ "$(findmnt -no FSTYPE "${boot_dir}" 2>/dev/null || true)" == "vfat" ]]; then
        cp "${file}" "${boot_dir}/${BOOT_COPY_NAME}" 2>/dev/null || true
        break
      fi
    done
  fi

  # The timer runs as root: the logs belong to the checkout's owner all the same.
  if (( made_logs )); then
    chown --reference="${PROJECT_ROOT}" "${PROJECT_ROOT}/logs" 2>/dev/null || true
  fi
  chown -R --reference="${PROJECT_ROOT}" "${LOG_DIR}" 2>/dev/null || true

  echo "Static address check: ${result} - ${reason}"
  echo "Log: ${file}"
}

# restore_static <why>: the interface should hold the static address and does
# not - activate it, unless another device answers for it. Sets CHECK_ACTION
# and RESTORE_OK.
restore_static() {
  local why="$1" answer
  RESTORE_OK=0
  answer="$(address_conflict)" || answer=""
  if [[ -n "${answer}" ]]; then
    CHECK_ACTION="${why}: ${STATIC_IP} not activated, another device uses it"
    return 0
  fi
  echo "${why}: activating ${STATIC_IP} on ${IFACE}..."
  case "${STACK}" in
    networkmanager)
      if nm_try_static; then
        RESTORE_OK=1
        CHECK_ACTION="${why}: activated ${NM_STATIC_PROFILE}"
      else
        CHECK_ACTION="${why}: activating ${NM_STATIC_PROFILE} FAILED (journalctl -u NetworkManager)"
      fi
      ;;
    dhcpcd)
      if dhcpcd -n "${IFACE}"; then
        RESTORE_OK=1
        CHECK_ACTION="${why}: dhcpcd told to configure ${IFACE} again"
        # dhcpcd probes the address before it sets it.
        sleep 8
      else
        CHECK_ACTION="${why}: dhcpcd -n ${IFACE} FAILED"
      fi
      ;;
  esac
}

# Mode auto, a DHCP lease on the interface: is it (still) valid?
check_lease() {
  local server
  server="$(lease_server)"
  track_server "${server}"
  if internet_within 2; then
    INTERNET_STATE="yes"
    ST_INVALID=0
    ST_LEASE_FAILS=0
    ST_GOOD_SERVER="${server}"
    if [[ "${STACK}" == "networkmanager" ]]; then nm_prefer dhcp; fi
    DHCP_NOTE="valid: lease from ${server:-an unknown server}, internet reachable (${INTERNET_VIA})"
    return 0
  fi
  INTERNET_STATE="no"
  ST_LEASE_FAILS=$(( ST_LEASE_FAILS + 1 ))
  if [[ "${STACK}" != "networkmanager" ]]; then
    DHCP_NOTE="lease from ${server:-an unknown server} without internet - dhcpcd keeps a lease as long as the server answers"
    return 0
  fi
  # A server known to give no internet is left at once, an unknown one or the
  # router that worked before after INTERNET_FAILS_BEFORE_STATIC checks.
  if (( ST_LEASE_FAILS < INTERNET_FAILS_BEFORE_STATIC )) && { (( ST_INVALID == 0 )) || trusted_server "${server}"; }; then
    DHCP_NOTE="lease from ${server:-an unknown server}, internet NOT reachable (check ${ST_LEASE_FAILS} of ${INTERNET_FAILS_BEFORE_STATIC}) - still on DHCP"
    return 0
  fi
  restore_static "the DHCP lease from ${server:-an unknown server} gives no internet"
  if (( RESTORE_OK )); then
    ST_INVALID=$(( ST_INVALID + 1 ))
    ST_LEASE_FAILS=0
    ST_LAST_TRIAL="$(date +%s)"
    prefer_after_invalid "${server}"
    DHCP_NOTE="not valid: the lease from ${server:-an unknown server} gave no internet; next try in $(retry_minutes "${server}") min"
    # Measured on the lease - the test measures again on the static address.
    INTERNET_STATE=""
  else
    DHCP_NOTE="not valid: the lease from ${server:-an unknown server} gives no internet, but the static address could not be activated"
  fi
}

# Mode auto on the static address: does a DHCP server answer, and is its
# lease valid? Trying it takes the static address away for a moment, so a
# server that gave no internet rests (retry_minutes).
check_fallback() {
  local output server now minutes wait reason
  now="$(date +%s)"
  if ! output="$(python3 "${PROBE_SCRIPT}" "${IFACE}" 5 2>&1)"; then
    DHCP_NOTE="no DHCP server answers"
    echo "No DHCP server answers, staying on the static address ${STATIC_IP}."
    return 0
  fi
  server="$(sed -n 's/.* from server \([0-9.]*\).*/\1/p' <<<"${output}")"
  track_server "${server}"

  if [[ "${STACK}" != "networkmanager" ]]; then
    echo "DHCP server ${server} answers, switching ${IFACE} back to DHCP..."
    if dhcpcd_switch_to_dhcp; then
      CHECK_ACTION="DHCP server ${server} answers: dhcpcd rebinds"
    else
      CHECK_ACTION="DHCP server ${server} answers, dhcpcd --rebind FAILED"
    fi
    return 0
  fi

  if (( ST_INVALID > 0 )); then
    minutes="$(retry_minutes "${server}")"
    wait=$(( ST_LAST_TRIAL + minutes * 60 - now ))
    # 60 s slack: the timer does not fire to the second. A wait longer than
    # the rest itself means the clock was set (no RTC) - then it is due.
    if (( wait > 60 && wait <= minutes * 60 )); then
      DHCP_NOTE="not valid: server ${server} gave no internet ${ST_INVALID}x, next try in $(( (wait + 59) / 60 )) min"
      echo "DHCP server ${server} answers, but gave no internet ${ST_INVALID}x - next try in $(( (wait + 59) / 60 )) min."
      return 0
    fi
  fi

  echo "DHCP server ${server} answers, trying its lease..."
  ST_LAST_TRIAL="${now}"
  if nm_try_dhcp; then
    if internet_within 4; then
      INTERNET_STATE="yes"
      ST_INVALID=0
      ST_LEASE_FAILS=0
      ST_GOOD_SERVER="${server}"
      nm_prefer dhcp
      CHECK_ACTION="valid DHCP from ${server} (internet reachable): changed from the static address to DHCP"
      DHCP_NOTE="valid: lease from ${server}, internet reachable (${INTERNET_VIA})"
      return 0
    fi
    reason="its lease gave no internet"
  else
    reason="it gave no lease"
  fi
  ST_INVALID=$(( ST_INVALID + 1 ))
  echo "DHCP server ${server}: ${reason} - back to the static address ${STATIC_IP}."
  if nm_try_static; then
    prefer_after_invalid "${server}"
    CHECK_ACTION="tried DHCP server ${server}: ${reason} - back on the static address"
  else
    CHECK_ACTION="tried DHCP server ${server}: ${reason} - activating ${NM_STATIC_PROFILE} again FAILED (journalctl -u NetworkManager)"
  fi
  DHCP_NOTE="not valid: server ${server}, ${reason}; next try in $(retry_minutes "${server}") min"
}

# The timer: puts things right where it can, then tests and logs.
run_check() {
  CHECK_ACTION="none"
  if [[ -z "${CONFIG_ERROR}" ]]; then
    case "${NET_MODE}" in
      static)
        if link_up && ! static_address_present; then
          restore_static "${STATIC_IP} was missing"
        fi
        ;;
      auto)
        load_state
        if static_fallback_active; then
          check_fallback
        elif link_up && [[ -n "$(uplink_addresses || true)" ]]; then
          check_lease
        fi
        save_state
        ;;
    esac
  fi
  sync_docker_dns
  verify_uplink "timer" "${CHECK_ACTION}"
}

MODE="setup"
while (( $# > 0 )); do
  case "$1" in
    --check) MODE="check" ;;
    --verify) MODE="verify" ;;
    --uninstall) MODE="uninstall" ;;
    --repo)
      [[ -n "${2:-}" && -d "$2" ]] || fatal "--repo needs the checkout directory."
      PROJECT_ROOT="$(cd "$2" && pwd)"
      shift
      ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; fatal "unknown argument: $1" ;;
  esac
  shift
done
ENV_FILE="${PROJECT_ROOT}/.env"
LOG_DIR="${PROJECT_ROOT}/logs/uplink"
# Set by --check / --verify instead of stopping: an invalid .env is a test result too.
CONFIG_ERROR=""
# What a check found before the test (verify_uplink logs it): "yes"/"no" once
# the internet was tried, how, the verdict on DHCP, and what was changed.
INTERNET_STATE=""
INTERNET_VIA=""
DHCP_NOTE=""
CHECK_ACTION="none"
# The installed copy (the timer) uses the installed probe.
if [[ "$(readlink -f "${BASH_SOURCE[0]}")" == "${INSTALLED_SCRIPT}" && -f "${INSTALLED_PROBE}" ]]; then
  PROBE_SCRIPT="${INSTALLED_PROBE}"
else
  PROBE_SCRIPT="${SCRIPT_DIR}/dhcp_probe.py"
  [[ -f "${PROBE_SCRIPT}" ]] || PROBE_SCRIPT="${PROJECT_ROOT}/scripts/dhcp_probe.py"
fi

require_root
STACK="$(network_stack)"
[[ "${STACK}" != "unsupported" ]] || fatal "neither NetworkManager nor dhcpcd is in use, cannot configure ${IFACE:-the uplink}."

case "${MODE}" in
  setup)
    ensure_env_defaults
    load_env
    validate_config
    check_address_free
    check_docker_networks
    if (( NO_FALLBACK )); then
      echo "UPLINK_STATIC_IP is empty: no static fallback, ${IFACE} uses DHCP only."
    fi
    if [[ -z "${CONFIGURED_MODE}" ]]; then
      echo "UPLINK_MODE is empty: ${NET_MODE} (UPLINK_STATIC_IP is ${STATIC_IP:-not set})."
    fi
    if [[ "${NET_MODE}" == "auto" ]]; then
      echo "Mode auto: DHCP while its lease gives internet access (${INTERNET_TARGETS}), otherwise the static address ${STATIC_IP}."
      if [[ "${STACK}" != "networkmanager" ]]; then
        echo "Note: with dhcpcd a lease is used as long as a DHCP server answers, with or without internet."
      fi
    fi
    if (( DNS_DEFAULTED )) && [[ "${NET_MODE}" != "dhcp" ]]; then
      echo "UPLINK_STATIC_DNS is empty: using the gateway and public resolvers (${DNS}) - better set the site's DNS servers."
    fi
    case "${NET_MODE}" in
      auto) echo "Configuring ${IFACE} via ${STACK}: DHCP while valid, else static ${STATIC_IP}/${PREFIX} gw ${GATEWAY}${DNS:+ dns ${DNS}}" ;;
      dhcp) echo "Configuring ${IFACE} via ${STACK}: DHCP only" ;;
      static) echo "Configuring ${IFACE} via ${STACK}: static ${STATIC_IP}/${PREFIX} gw ${GATEWAY}${DNS:+ dns ${DNS}}" ;;
    esac
    is_wifi && echo "Wi-Fi uplink: ${WIFI_SSID}"
    remember_docker_dns
    case "${STACK}" in
      networkmanager) nm_configure ;;
      dhcpcd) dhcpcd_configure ;;
    esac
    if [[ "${NET_MODE}" != "dhcp" ]]; then
      install_timer
    else
      uninstall_timer
    fi
    if [[ "${STACK}" == "dhcpcd" && "${NET_MODE}" == "static" ]]; then
      # dhcpcd sets the address a few seconds after its restart (it probes it first).
      for (( i = 0; i < 15; i++ )); do
        if static_address_present; then break; fi
        sleep 1
      done
    fi
    sync_docker_dns
    echo ""
    verify_uplink "setup" "${CHECK_ACTION}"
    case "${NET_MODE}" in
      static) echo "Every ${CHECK_INTERVAL} the address is tested and brought back when it got lost (${SERVICE_NAME}.timer, logs/uplink/)." ;;
      auto) echo "Every ${CHECK_INTERVAL}: on DHCP, is the internet still reachable (else the static address); on the static address, does a DHCP server give internet (then DHCP) - ${SERVICE_NAME}.timer, logs/uplink/." ;;
    esac
    if is_wifi; then
      echo "Wi-Fi uplink: run scripts/setup_wifi.sh again - the hotspot has to share its channel."
    fi
    if [[ "${VERIFY_RESULT}" == "FAIL" ]]; then
      exit 1
    fi
    ;;
  check | verify)
    load_env
    if CONFIG_ERROR="$( (validate_config) 2>&1)"; then
      # Again in this shell: it sets PREFIX.
      validate_config
    else
      CONFIG_ERROR="${CONFIG_ERROR#Error: }"
    fi
    if [[ "${MODE}" == "check" ]]; then
      run_check
    else
      verify_uplink "manual"
    fi
    case "${VERIFY_RESULT}" in
      FAIL) exit 1 ;;
      *)
        if (( VERIFY_STATIC_ACTIVE )); then exit 0; fi
        # No static address in use, as configured: nothing wrong for the timer.
        if [[ "${MODE}" == "check" ]]; then exit 0; fi
        exit 2
        ;;
    esac
    ;;
  uninstall)
    load_env
    uninstall_timer
    rm -f "${DHCP_STATE_FILE}" "${DOCKER_DNS_STATE_FILE}"
    case "${STACK}" in
      networkmanager) nm_uninstall ;;
      dhcpcd) dhcpcd_uninstall ;;
    esac
    echo "Removed static fallback; ${IFACE} uses plain DHCP again."
    ;;
esac
