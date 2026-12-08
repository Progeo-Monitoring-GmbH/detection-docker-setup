#!/usr/bin/env bash
set -euo pipefail

# Uplink network of the Raspberry Pi: its connection to the router (cable or
# Wi-Fi). The controllers never use it - they talk to the Pi over its own
# hotspot (scripts/setup_wifi.sh), whose address stays the same whatever the
# uplink gets. UPLINK_MODE picks how the uplink gets its address:
#
#   auto    DHCP first; when no DHCP server answers, the static address from
#           .env. A systemd timer keeps checking for a DHCP server while the
#           static address is active and switches back to DHCP as soon as one
#           answers (e.g. the router booted after the Pi). The default.
#   dhcp    DHCP only.
#   static  The static address only (a site that assigns the Pi a fixed IP).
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
# Seconds to wait for a DHCP lease before falling back to the static address.
DHCP_TIMEOUT="30"
CHECK_INTERVAL="5min"

usage() {
  cat <<'EOF'
Usage:
  sudo bash scripts/setup_uplink_network.sh             Configure and apply
  sudo bash scripts/setup_uplink_network.sh --check     Switch back to DHCP if a server answers
  sudo bash scripts/setup_uplink_network.sh --uninstall Remove the configuration (plain DHCP again)
  sudo bash setup_uplink_network.sh --repo DIR ...      Run from outside the checkout (e.g. /tmp)

Values are read from .env (missing keys are added with their defaults):
  UPLINK_MODE             auto (DHCP, static fallback), dhcp or static
  UPLINK_INTERFACE        eth0 (cable) or wlan0 (Wi-Fi)
  UPLINK_WIFI_SSID        Wi-Fi uplink: the router's network
  UPLINK_WIFI_PASSWORD    Wi-Fi uplink: its WPA2 password (empty = open)
  UPLINK_STATIC_IP        static address (mode static; auto: when no DHCP server answers)
  UPLINK_STATIC_NETMASK   e.g. 255.255.240.0
  UPLINK_STATIC_GATEWAY   must be inside the fallback subnet
  UPLINK_STATIC_DNS       optional, space separated; empty = no DNS server
EOF
}

fatal() {
  echo "Error: $1" >&2
  exit 1
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || fatal "run this script as root (use sudo)."
}

has_service() {
  systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' | grep -qx "$1.service"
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
  for entry in \
    "UPLINK_MODE=auto" \
    "UPLINK_INTERFACE=eth0" \
    "UPLINK_STATIC_IP=192.168.14.85" \
    "UPLINK_STATIC_NETMASK=255.255.240.0" \
    "UPLINK_STATIC_GATEWAY=192.168.0.1" \
    "UPLINK_STATIC_DNS=" \
    "UPLINK_WIFI_SSID=" \
    "UPLINK_WIFI_PASSWORD="; do
    key="${entry%%=*}"
    if ! grep -q "^${key}=" "${ENV_FILE}"; then
      if (( added == 0 )); then
        printf '\n# Uplink network: UPLINK_MODE auto (DHCP, static fallback), dhcp or static (scripts/setup_uplink_network.sh)\n' >>"${ENV_FILE}"
      fi
      echo "${entry}" >>"${ENV_FILE}"
      echo "Added ${entry} to ${ENV_FILE}"
      added=1
    fi
  done
}

load_env() {
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
  IFACE="${UPLINK_INTERFACE:-eth0}"
  NET_MODE="${UPLINK_MODE:-auto}"
  WIFI_SSID="${UPLINK_WIFI_SSID:-}"
  WIFI_PASSWORD="${UPLINK_WIFI_PASSWORD:-}"
  # The hotspot's address (scripts/setup_wifi.sh) - the uplink must stay out of its network.
  HOTSPOT_IP="${CONTROLLER_IP:-192.168.161.1}"
  STATIC_IP="${UPLINK_STATIC_IP:-}"
  NETMASK="${UPLINK_STATIC_NETMASK:-}"
  GATEWAY="${UPLINK_STATIC_GATEWAY:-}"
  DNS="${UPLINK_STATIC_DNS:-}"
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
  is_ipv4 "${STATIC_IP}" || fatal "UPLINK_STATIC_IP is not a valid IPv4 address: '${STATIC_IP}'."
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

# ---------------------------------------------------------------------------
# NetworkManager: two profiles on the interface. The DHCP profile has the
# higher autoconnect priority and gives up after one failed attempt, so NM
# then activates the static profile.
# ---------------------------------------------------------------------------

nm_profile_exists() {
  nmcli -t -f NAME connection show | grep -qx "$1"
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
    if [[ -z "${ifname}" || "${ifname}" == "${IFACE}" ]]; then
      nmcli connection modify "${uuid}" connection.autoconnect no
      echo "Disabled autoconnect of existing profile '${name}' (replaced by ${NM_DHCP_PROFILE})"
    fi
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

nm_configure() {
  if [[ "${NET_MODE}" == "static" ]]; then
    nm_delete_profile "${NM_DHCP_PROFILE}"
  else
    # auto: gives up after one failed attempt, so NM then activates the static profile.
    nm_upsert "${NM_DHCP_PROFILE}" \
      connection.interface-name "${IFACE}" \
      connection.autoconnect yes \
      connection.autoconnect-priority 100 \
      connection.autoconnect-retries "$([[ "${NET_MODE}" == "auto" ]] && echo 1 || echo 0)" \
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
      connection.autoconnect-priority 50 \
      ipv4.method manual \
      ipv4.addresses "${STATIC_IP}/${PREFIX}" \
      ipv4.gateway "${GATEWAY}" \
      ipv4.dns "${DNS}"
  fi

  nm_disable_other_profiles

  if [[ "${NET_MODE}" == "static" ]]; then
    echo "Activating ${NM_STATIC_PROFILE} (${STATIC_IP}/${PREFIX})..."
    nmcli --wait 45 connection up "${NM_STATIC_PROFILE}"
    return
  fi
  echo "Activating ${NM_DHCP_PROFILE} (waiting up to ${DHCP_TIMEOUT}s for DHCP)..."
  if ! nmcli --wait $(( DHCP_TIMEOUT + 15 )) connection up "${NM_DHCP_PROFILE}"; then
    [[ "${NET_MODE}" == "auto" ]] || fatal "no DHCP lease on ${IFACE} (UPLINK_MODE=dhcp)."
    echo "No DHCP lease, activating static fallback ${STATIC_IP}/${PREFIX}..."
    nmcli connection up "${NM_STATIC_PROFILE}"
  fi
}

nm_switch_to_dhcp() {
  if ! nmcli --wait $(( DHCP_TIMEOUT + 15 )) connection up "${NM_DHCP_PROFILE}"; then
    echo "DHCP activation failed, staying on the static fallback."
    nmcli connection up "${NM_STATIC_PROFILE}"
    return 1
  fi
}

nm_uninstall() {
  local profile uuid type
  for profile in "${NM_DHCP_PROFILE}" "${NM_STATIC_PROFILE}"; do
    if nm_profile_exists "${profile}"; then
      nmcli connection delete "${profile}"
    fi
  done
  while IFS=: read -r uuid type; do
    [[ "${type}" == "$(nm_profile_type)" ]] && nmcli connection modify "${uuid}" connection.autoconnect yes
  done < <(nmcli -t -f UUID,TYPE connection show)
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
Description=ProGeo uplink: switch from static fallback back to DHCP when available
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash ${INSTALLED_SCRIPT} --repo ${PROJECT_ROOT} --check
EOF

  cat >"/etc/systemd/system/${SERVICE_NAME}.timer" <<EOF
[Unit]
Description=Periodically look for a DHCP server while the static fallback is active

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

# The static address is on the interface - and not as a DHCP lease: the static
# address may be the very one the DHCP server hands out ("dynamic" = it has a
# lease time), and switching "back" to DHCP every check would bounce the link.
static_fallback_active() {
  ip -4 -o addr show dev "${IFACE}" | grep " inet ${STATIC_IP}/" | grep -qv " dynamic "
}

run_check() {
  if [[ "${NET_MODE}" != "auto" ]]; then
    echo "UPLINK_MODE=${NET_MODE}: no fallback to leave."
    return 0
  fi
  if ! static_fallback_active; then
    echo "${IFACE} is not on the static fallback, nothing to do."
    return 0
  fi
  if ! python3 "${PROBE_SCRIPT}" "${IFACE}" 5; then
    echo "Staying on static fallback ${STATIC_IP}."
    return 0
  fi
  echo "DHCP server found, switching ${IFACE} back to DHCP..."
  case "$1" in
    networkmanager) nm_switch_to_dhcp ;;
    dhcpcd) dhcpcd_switch_to_dhcp ;;
  esac
}

print_state() {
  echo ""
  ip -4 -o addr show dev "${IFACE}" | awk '{print "Current address on " $2 ": " $4}' || true
  if [[ "${NET_MODE}" == "static" ]]; then
    echo "Mode: static"
  elif static_fallback_active; then
    echo "Mode: static fallback (no DHCP server answered)"
  else
    echo "Mode: DHCP"
  fi
}

MODE="setup"
while (( $# > 0 )); do
  case "$1" in
    --check) MODE="check" ;;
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
    case "${NET_MODE}" in
      auto) echo "Configuring ${IFACE} via ${STACK}: DHCP first, fallback ${STATIC_IP}/${PREFIX} gw ${GATEWAY}${DNS:+ dns ${DNS}}" ;;
      dhcp) echo "Configuring ${IFACE} via ${STACK}: DHCP only" ;;
      static) echo "Configuring ${IFACE} via ${STACK}: static ${STATIC_IP}/${PREFIX} gw ${GATEWAY}${DNS:+ dns ${DNS}}" ;;
    esac
    is_wifi && echo "Wi-Fi uplink: ${WIFI_SSID}"
    case "${STACK}" in
      networkmanager) nm_configure ;;
      dhcpcd) dhcpcd_configure ;;
    esac
    if [[ "${NET_MODE}" == "auto" ]]; then
      install_timer
    else
      uninstall_timer
    fi
    print_state
    if [[ "${NET_MODE}" == "auto" ]]; then
      echo "A DHCP server is checked for every ${CHECK_INTERVAL} while the fallback is active (${SERVICE_NAME}.timer)."
    fi
    if is_wifi; then
      echo "Wi-Fi uplink: run scripts/setup_wifi.sh again - the hotspot has to share its channel."
    fi
    ;;
  check)
    load_env
    run_check "${STACK}"
    ;;
  uninstall)
    load_env
    uninstall_timer
    case "${STACK}" in
      networkmanager) nm_uninstall ;;
      dhcpcd) dhcpcd_uninstall ;;
    esac
    echo "Removed static fallback; ${IFACE} uses plain DHCP again."
    ;;
esac
