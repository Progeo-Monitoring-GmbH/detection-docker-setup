#!/bin/bash

# Controller hotspot of the Raspberry Pi: its own Wi-Fi network for the
# controllers (microBox/smartbox), separate from the uplink to the router.
#
# The hotspot always has the fixed address CONTROLLER_IP (default
# 192.168.161.1) - the controllers send to it, whatever address the Pi gets
# upstream (static, DHCP, cable or Wi-Fi: scripts/setup_uplink_network.sh).
#
# - Uplink by cable (UPLINK_INTERFACE=eth0): the hotspot uses wlan0.
# - Uplink by Wi-Fi (UPLINK_INTERFACE=wlan0): the hotspot runs on a second,
#   virtual interface (HOTSPOT_VIRTUAL_IFACE, default uap0) of the same chip.
#   The chip serves both on ONE channel only, so the hotspot follows the
#   uplink's channel; a timer restarts it when the uplink changes channel.
#   Set up the uplink first.
#
# SSID and password are read from .env when available; values saved from the
# dashboard (media/setup/controller_wifi.env, written by the backend) win.
# The controller-wifi.path unit installed below reruns this script whenever
# that file changes.
#
#   sudo bash scripts/setup_wifi.sh                       # configure and start
#   sudo bash setup_wifi.sh --repo /path/to/checkout      # run from elsewhere
#   sudo bash scripts/setup_wifi.sh --prepare             # boot: virtual interface + channel
#   sudo bash scripts/setup_wifi.sh --check-channel       # timer: follow the uplink's channel

set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: run this script as root (use sudo)."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MODE="setup"
while (( $# > 0 )); do
  case "$1" in
    --repo)
      [[ -n "${2:-}" && -d "$2" ]] || { echo "Error: --repo needs the checkout directory."; exit 1; }
      PROJECT_ROOT="$(cd "$2" && pwd)"
      shift
      ;;
    --prepare) MODE="prepare" ;;
    --check-channel) MODE="check-channel" ;;
    *) echo "Error: unknown argument: $1"; exit 1 ;;
  esac
  shift
done
ENV_FILE="${PROJECT_ROOT}/.env"
# The systemd units run an installed copy of this script (install_script):
# the checkout may hold an older version that knows none of their arguments.
INSTALLED_SCRIPT="/usr/local/sbin/progeo-hotspot"
UNIT_COMMAND="/bin/bash ${INSTALLED_SCRIPT} --repo ${PROJECT_ROOT}"

# env_value <key>: one value of .env, read as data (the same function as in
# setup_uplink_network.sh). The file is docker compose's, not a shell script:
# sourced, a password with a space or a "$" ran as a command or stopped the
# script, and a file saved on Windows left a carriage return at the end of
# every value. The last assignment wins.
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

# Only the keys this script uses, and only those .env holds - one set in the
# environment of the call still counts where .env has none.
if [[ -f "${ENV_FILE}" ]]; then
  for env_key in CONTROLLER_IP CONTROLLER_SSID CONTROLLER_PASSWORD CONTROLLER_COUNTRY_CODE \
    CONTROLLER_DHCP_START CONTROLLER_DHCP_END HOTSPOT_VIRTUAL_IFACE \
    UPLINK_INTERFACE UPLINK_STATIC_IP UPLINK_STATIC_NETMASK; do
    if grep -q "^${env_key}=" "${ENV_FILE}"; then
      printf -v "${env_key}" '%s' "$(env_value "${env_key}")"
    fi
  done
fi

# Written by the backend container, so it is read as plain KEY=value data and
# never sourced (nothing in it may be executed as root).
WIFI_OVERRIDE_FILE="${PROJECT_ROOT}/media/setup/controller_wifi.env"
if [[ -f "${WIFI_OVERRIDE_FILE}" ]]; then
  override_ssid=""
  override_password=""
  while IFS= read -r line || [[ -n "${line}" ]]; do
    case "${line%%=*}" in
      CONTROLLER_SSID) override_ssid="${line#*=}" ;;
      CONTROLLER_PASSWORD) override_password="${line#*=}" ;;
    esac
  done < "${WIFI_OVERRIDE_FILE}"
  if [[ -n "${override_ssid}" ]]; then
    [[ "${MODE}" == "setup" ]] && echo "Using Wi-Fi credentials from ${WIFI_OVERRIDE_FILE}"
    CONTROLLER_SSID="${override_ssid}"
    CONTROLLER_PASSWORD="${override_password}"
  fi
fi

CONTROLLER_IP="${CONTROLLER_IP:-192.168.161.1}"
SSID="${CONTROLLER_SSID:-"ProGeoController"}"
PASSWORD="${CONTROLLER_PASSWORD:-}"
WIFI_COUNTRY="${CONTROLLER_COUNTRY_CODE:-DE}"
WIFI_COUNTRY="$(printf '%s' "${WIFI_COUNTRY}" | tr '[:lower:]' '[:upper:]')"
CONTROLLER_NET_PREFIX="${CONTROLLER_IP%.*}"
CONTROLLER_DHCP_START="${CONTROLLER_DHCP_START:-${CONTROLLER_NET_PREFIX}.10}"
CONTROLLER_DHCP_END="${CONTROLLER_DHCP_END:-${CONTROLLER_NET_PREFIX}.200}"

# The Wi-Fi chip, and the interface the hotspot runs on.
WIFI_IFACE="wlan0"
UPLINK_IFACE="${UPLINK_INTERFACE:-eth0}"
if [[ "${UPLINK_IFACE}" == "${WIFI_IFACE}" ]]; then
  AP_IFACE="${HOTSPOT_VIRTUAL_IFACE:-uap0}"
else
  AP_IFACE="${WIFI_IFACE}"
fi
# Channel without a Wi-Fi uplink (2.4 GHz).
DEFAULT_CHANNEL=6
HOSTAPD_CONF="/etc/hostapd/hostapd.conf"
NM_UNMANAGED_CONF="/etc/NetworkManager/conf.d/99-progeo-hotspot.conf"
PREPARE_UNIT="progeo-hotspot-prepare"
CHANNEL_UNIT="progeo-hotspot-channel"

# No pipe into `grep -q`: it ends at the first match, the writer then dies of
# SIGPIPE and pipefail turns the match into "not found".
has_service() {
  [[ -n "$(systemctl list-unit-files --type=service --no-legend "$1.service" 2>/dev/null)" ]]
}

stop_service_if_exists() {
  systemctl stop "$1" >/dev/null 2>&1 || true
}

# ---------------------------------------------------------------------------
# Wi-Fi uplink: virtual interface and channel
# ---------------------------------------------------------------------------

# Frequency (MHz) the uplink is connected on, empty while it is not.
uplink_frequency() {
  iw dev "${WIFI_IFACE}" link 2>/dev/null | awk '/freq:/ {print int($2); exit}'
}

# "<hw_mode> <channel>" for hostapd: the uplink's channel, or the default.
hotspot_channel() {
  local freq="$1"
  if [[ -z "${freq}" ]]; then
    echo "g ${DEFAULT_CHANNEL}"
  elif (( freq == 2484 )); then
    echo "g 14"
  elif (( freq < 3000 )); then
    echo "g $(( (freq - 2407) / 5 ))"
  else
    echo "a $(( (freq - 5000) / 5 ))"
  fi
}

# The hotspot's interface: wlan0 itself, or the virtual one next to the uplink.
create_ap_interface() {
  [[ "${AP_IFACE}" != "${WIFI_IFACE}" ]] || return 0
  if [[ ! -d "/sys/class/net/${AP_IFACE}" ]]; then
    iw dev "${WIFI_IFACE}" interface add "${AP_IFACE}" type __ap
  fi
  # hostapd's, not NetworkManager's (also 99-progeo-hotspot.conf).
  nmcli device set "${AP_IFACE}" managed no >/dev/null 2>&1 || true
  ip link set "${AP_IFACE}" up 2>/dev/null || true
}

# Waits up to $1 seconds for the uplink, then writes its channel into hostapd.conf.
# Exit 0: the channel changed (hostapd must restart), 1: unchanged.
sync_channel() {
  local wait_seconds="$1" freq="" mode channel
  [[ "${AP_IFACE}" != "${WIFI_IFACE}" && -f "${HOSTAPD_CONF}" ]] || return 1
  for (( i = 0; i <= wait_seconds; i += 2 )); do
    freq="$(uplink_frequency)"
    [[ -n "${freq}" ]] && break
    (( wait_seconds > 0 )) && sleep 2
  done
  read -r mode channel <<<"$(hotspot_channel "${freq}")"
  if grep -qx "channel=${channel}" "${HOSTAPD_CONF}" && grep -qx "hw_mode=${mode}" "${HOSTAPD_CONF}"; then
    return 1
  fi
  sed -i -e "s/^channel=.*/channel=${channel}/" -e "s/^hw_mode=.*/hw_mode=${mode}/" "${HOSTAPD_CONF}"
  echo "Hotspot channel ${channel} (${mode}) - ${freq:+uplink on ${freq} MHz}${freq:-no uplink connected}"
  return 0
}

# The hotspot's address - idempotent; where NetworkManager runs the uplink,
# nothing else keeps an address on the unmanaged interface.
assign_address() {
  ip link set "${AP_IFACE}" up 2>/dev/null || true
  ip addr replace "${CONTROLLER_IP}/24" dev "${AP_IFACE}"
}

if [[ "${MODE}" == "prepare" ]]; then
  # Before hostapd at boot (progeo-hotspot-prepare.service).
  create_ap_interface
  assign_address
  sync_channel 30 || true
  exit 0
fi

if [[ "${MODE}" == "check-channel" ]]; then
  # progeo-hotspot-channel.timer: the uplink roamed to another channel.
  create_ap_interface
  if sync_channel 0; then
    systemctl restart hostapd
  fi
  exit 0
fi

# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

if [[ -z "${SSID}" ]]; then
  echo "Error: CONTROLLER_SSID cannot be empty."
  exit 1
fi

if [[ -n "${PASSWORD}" ]] && (( ${#PASSWORD} < 8 || ${#PASSWORD} > 63 )); then
  echo "Error: CONTROLLER_PASSWORD must be 8-63 characters for WPA2."
  exit 1
fi

if (( $(printf '%s' "${SSID}" | wc -c) > 32 )); then
  echo "Error: CONTROLLER_SSID must be at most 32 bytes."
  exit 1
fi

if [[ ! "${WIFI_COUNTRY}" =~ ^[A-Z]{2}$ ]]; then
  echo "Error: CONTROLLER_COUNTRY_CODE must be a 2-letter ISO country code (for example: DE, US, FR)."
  exit 1
fi

if [[ ! "${CONTROLLER_IP}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
  echo "Error: CONTROLLER_IP must be a valid IPv4 address."
  exit 1
fi

# The hotspot's /24 must not overlap the uplink's network - the Pi could not
# tell the two apart.
overlaps_hotspot() {
  python3 - "$1" "${CONTROLLER_IP}/24" <<'EOF'
import ipaddress, sys
uplink = ipaddress.ip_interface(sys.argv[1]).network
hotspot = ipaddress.ip_interface(sys.argv[2]).network
sys.exit(0 if uplink.overlaps(hotspot) else 1)
EOF
}

netmask_bits() {
  python3 -c 'import ipaddress, sys; print(ipaddress.ip_network("0.0.0.0/" + sys.argv[1]).prefixlen)' "$1" 2>/dev/null \
    || echo 24
}

# The static uplink address is in use (scripts/setup_uplink_network.sh installed it).
uplink_static_installed() {
  nmcli -t -f NAME connection show 2>/dev/null | grep -qx "progeo-uplink-static" \
    || grep -q "^# BEGIN progeo-uplink-fallback" /etc/dhcpcd.conf 2>/dev/null
}

check_networks_apart() {
  local address
  for address in $(ip -4 -o addr show dev "${UPLINK_IFACE}" 2>/dev/null | awk '{print $4}'); do
    if overlaps_hotspot "${address}"; then
      echo "Error: the hotspot network ${CONTROLLER_IP}/24 overlaps the uplink ${address} (${UPLINK_IFACE})."
      echo "Choose another CONTROLLER_IP in ${ENV_FILE}."
      exit 1
    fi
  done
  [[ -n "${UPLINK_STATIC_IP:-}" ]] || return 0
  address="${UPLINK_STATIC_IP}/$(netmask_bits "${UPLINK_STATIC_NETMASK:-255.255.255.0}")"
  if overlaps_hotspot "${address}"; then
    if uplink_static_installed; then
      echo "Error: the hotspot network ${CONTROLLER_IP}/24 overlaps the static uplink address ${address}."
      echo "Change UPLINK_STATIC_IP or CONTROLLER_IP in ${ENV_FILE}."
      exit 1
    fi
    echo "Warning: UPLINK_STATIC_IP ${address} overlaps the hotspot ${CONTROLLER_IP}/24 -"
    echo "         setup_uplink_network.sh will refuse it; correct it before using a static uplink."
  fi
}

check_networks_apart

if [[ "${AP_IFACE}" != "${WIFI_IFACE}" ]] && ! systemctl --quiet is-active NetworkManager 2>/dev/null; then
  echo "Error: a Wi-Fi uplink (UPLINK_INTERFACE=${WIFI_IFACE}) needs NetworkManager next to the hotspot."
  exit 1
fi

# ---------------------------------------------------------------------------
# System configuration
# ---------------------------------------------------------------------------

allow_hotspot_firewall() {
  if command -v ufw >/dev/null 2>&1; then
    ufw allow in on "${AP_IFACE}" to any port 53 proto tcp >/dev/null 2>&1 || true
    ufw allow in on "${AP_IFACE}" to any port 53 proto udp >/dev/null 2>&1 || true
    ufw allow in on "${AP_IFACE}" to any port 67 proto udp >/dev/null 2>&1 || true
  fi
}

configure_manager_conflicts() {
  stop_service_if_exists hostapd
  stop_service_if_exists dnsmasq

  if [[ "${AP_IFACE}" == "${WIFI_IFACE}" ]]; then
    # wlan0 is the hotspot: no client on it.
    stop_service_if_exists wpa_supplicant
    stop_service_if_exists wpa_supplicant@wlan0
    systemctl disable wpa_supplicant >/dev/null 2>&1 || true
    systemctl disable wpa_supplicant@wlan0 >/dev/null 2>&1 || true
  else
    # NetworkManager runs the Wi-Fi uplink through wpa_supplicant.
    systemctl enable wpa_supplicant >/dev/null 2>&1 || true
  fi

  if has_service "NetworkManager"; then
    mkdir -p /etc/NetworkManager/conf.d
    # Only the hotspot's interface - with a Wi-Fi uplink NetworkManager keeps wlan0.
    rm -f /etc/NetworkManager/conf.d/99-unmanaged-wlan0.conf
    cat > "${NM_UNMANAGED_CONF}" <<EOF
[keyfile]
unmanaged-devices=interface-name:${AP_IFACE}
EOF
    # No NetworkManager restart: it would take the uplink (and SSH) down for a moment.
    nmcli general reload conf >/dev/null 2>&1 || systemctl reload NetworkManager >/dev/null 2>&1 || true
    release_from_network_manager
  fi
}

# At once, besides the conf file (that one counts from the next start).
release_from_network_manager() {
  if [[ -d "/sys/class/net/${AP_IFACE}" ]] && command -v nmcli >/dev/null 2>&1; then
    nmcli device set "${AP_IFACE}" managed no >/dev/null 2>&1 || true
  fi
}

configure_service_restart_policy() {
  mkdir -p /etc/systemd/system/hostapd.service.d /etc/systemd/system/dnsmasq.service.d

  cat > /etc/systemd/system/hostapd.service.d/override.conf <<EOF
[Unit]
After=${PREPARE_UNIT}.service
Wants=${PREPARE_UNIT}.service

[Service]
Restart=always
RestartSec=2
EOF

  cat > /etc/systemd/system/dnsmasq.service.d/override.conf <<'EOF'
[Service]
Restart=always
RestartSec=2
EOF

  systemctl daemon-reload
}

install_script() {
  if [[ "$(readlink -f "${BASH_SOURCE[0]}")" != "${INSTALLED_SCRIPT}" ]]; then
    install -m 755 "${BASH_SOURCE[0]}" "${INSTALLED_SCRIPT}"
  fi
}

# Boot, before hostapd: the hotspot's address (with a Wi-Fi uplink also the
# virtual interface and the uplink's channel). With a Wi-Fi uplink a timer
# follows the uplink's channel changes.
install_boot_units() {
  cat > "/etc/systemd/system/${PREPARE_UNIT}.service" <<EOF
[Unit]
Description=ProGeo hotspot: address ${CONTROLLER_IP} on ${AP_IFACE}
After=NetworkManager.service
Wants=NetworkManager.service
Before=hostapd.service dnsmasq.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=${UNIT_COMMAND} --prepare

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "${PREPARE_UNIT}.service" >/dev/null

  if [[ "${AP_IFACE}" == "${WIFI_IFACE}" ]]; then
    systemctl disable --now "${CHANNEL_UNIT}.timer" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/${CHANNEL_UNIT}.service" "/etc/systemd/system/${CHANNEL_UNIT}.timer"
    systemctl daemon-reload
    return
  fi

  cat > "/etc/systemd/system/${CHANNEL_UNIT}.service" <<EOF
[Unit]
Description=ProGeo hotspot: follow the Wi-Fi uplink's channel

[Service]
Type=oneshot
ExecStart=${UNIT_COMMAND} --check-channel
EOF

  cat > "/etc/systemd/system/${CHANNEL_UNIT}.timer" <<EOF
[Unit]
Description=ProGeo hotspot: check the Wi-Fi uplink's channel

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${CHANNEL_UNIT}.timer" >/dev/null
}

disable_wifi_power_save() {
  if command -v iw >/dev/null 2>&1; then
    mkdir -p /etc/systemd/system
    cat > /etc/systemd/system/wlan0-power-save-off.service <<'EOF'
[Unit]
Description=Disable Wi-Fi power saving on wlan0
After=network-pre.target
Before=hostapd.service
Wants=network-pre.target

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'command -v iw >/dev/null 2>&1 && iw dev wlan0 set power_save off || true'
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

    systemctl enable wlan0-power-save-off.service >/dev/null 2>&1 || true
    iw dev wlan0 set power_save off >/dev/null 2>&1 || true
  fi
}

configure_static_ip() {
  echo "Configuring static IP ${CONTROLLER_IP} for ${AP_IFACE}..."

  if has_service "dhcpcd" && systemctl --quiet is-active dhcpcd 2>/dev/null && [[ -f /etc/dhcpcd.conf ]]; then
    if ! grep -q "^interface ${AP_IFACE}$" /etc/dhcpcd.conf; then
        cat >> /etc/dhcpcd.conf <<EOF

interface ${AP_IFACE}
    static ip_address=${CONTROLLER_IP}/24
    nohook wpa_supplicant
EOF
    fi

    systemctl restart dhcpcd
    return
  fi

  if systemctl --quiet is-active NetworkManager 2>/dev/null; then
    # No second network manager next to it: progeo-hotspot-prepare.service
    # sets the address at every boot (install_boot_units).
    rm -f /etc/systemd/network/08-wlan0.network /etc/systemd/network/08-progeo-hotspot.network
    assign_address
    return
  fi

  if has_service "systemd-networkd"; then
    mkdir -p /etc/systemd/network
    # The file of an earlier hotspot interface would keep its address.
    rm -f /etc/systemd/network/08-wlan0.network /etc/systemd/network/08-progeo-hotspot.network
    cat > /etc/systemd/network/08-progeo-hotspot.network <<EOF
[Match]
Name=${AP_IFACE}

[Network]
Address=${CONTROLLER_IP}/24
ConfigureWithoutCarrier=yes
EOF

    systemctl enable systemd-networkd >/dev/null 2>&1 || true
    systemctl restart systemd-networkd
    return
  fi

  echo "Warning: no supported network management service was found."
  echo "Applying a temporary IP address to ${AP_IFACE} for this session only."
  ip addr flush dev "${AP_IFACE}" || true
  ip addr add "${CONTROLLER_IP}/24" dev "${AP_IFACE}"
  ip link set "${AP_IFACE}" up
}

install_watcher() {
  # Reruns this script (as root) when the backend saves new credentials.
  # The delay lets the backend answer the request before the hotspot drops.
  cat > /etc/systemd/system/controller-wifi.service <<EOF
[Unit]
Description=Reapply controller Wi-Fi hotspot after a credential change

[Service]
Type=oneshot
ExecStartPre=/bin/sleep 5
ExecStart=${UNIT_COMMAND}
EOF

  cat > /etc/systemd/system/controller-wifi.path <<EOF
[Unit]
Description=Watch for controller Wi-Fi credential changes

[Path]
PathChanged=${WIFI_OVERRIDE_FILE}
Unit=controller-wifi.service

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable --now controller-wifi.path >/dev/null
}

# Reruns happen on a controller that may be offline - only hit apt when needed.
missing_packages=()
for package in hostapd dnsmasq iw; do
  dpkg -s "${package}" >/dev/null 2>&1 || missing_packages+=("${package}")
done
if (( ${#missing_packages[@]} > 0 )); then
  echo "Installing packages: ${missing_packages[*]}..."
  apt update
  apt install -y "${missing_packages[@]}"
fi

echo "Hotspot on ${AP_IFACE} (uplink: ${UPLINK_IFACE})."
echo "Stopping services for configuration..."
configure_service_restart_policy
configure_manager_conflicts
disable_wifi_power_save

if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock wlan || true
fi

if [[ "${AP_IFACE}" == "${WIFI_IFACE}" ]]; then
  ip link set wlan0 down || true
  ip addr flush dev wlan0 || true
  ip link set wlan0 up || true
else
  create_ap_interface
  ip addr flush dev "${AP_IFACE}" || true
fi

configure_static_ip
allow_hotspot_firewall

echo "Configuring dnsmasq..."
if [[ -f /etc/dnsmasq.conf ]] && [[ ! -f /etc/dnsmasq.conf.orig ]]; then
  mv /etc/dnsmasq.conf /etc/dnsmasq.conf.orig
fi

# dnsmasq serves the hotspot only. Debian's dnsmasq unit would register it as
# the Pi's own name server (resolvconf/openresolv: "nameserver 127.0.0.1") -
# it does not listen there, so the Pi and every container started afterwards
# resolved no name at all (no sync with the root server).
keep_pi_name_servers() {
  local defaults=/etc/default/dnsmasq
  touch "${defaults}"
  if grep -q '^DNSMASQ_EXCEPT=' "${defaults}"; then
    sed -i 's/^DNSMASQ_EXCEPT=.*/DNSMASQ_EXCEPT="lo"/' "${defaults}"
  else
    printf '\n# ProGeo hotspot (scripts/setup_wifi.sh): not the Pi'"'"'s own name server\nDNSMASQ_EXCEPT="lo"\n' >> "${defaults}"
  fi
  if [[ -x /sbin/resolvconf ]]; then
    /sbin/resolvconf -d lo.dnsmasq >/dev/null 2>&1 || true
  fi
}
keep_pi_name_servers

cat > /etc/dnsmasq.conf <<EOF
interface=${AP_IFACE}
bind-dynamic
listen-address=${CONTROLLER_IP}
domain-needed
bogus-priv
dhcp-authoritative
clear-on-reload
dhcp-leasefile=/var/lib/misc/dnsmasq.leases
dhcp-range=${CONTROLLER_DHCP_START},${CONTROLLER_DHCP_END},255.255.255.0,24h
dhcp-option=3,${CONTROLLER_IP}
dhcp-option=6,${CONTROLLER_IP}
EOF

mkdir -p /var/lib/misc
if ! dnsmasq --test; then
  echo "Error: dnsmasq configuration is invalid."
  exit 1
fi

echo "Configuring hostapd..."
cat > "${HOSTAPD_CONF}" <<EOF
interface=${AP_IFACE}
driver=nl80211
ssid=${SSID}
hw_mode=g
channel=${DEFAULT_CHANNEL}
country_code=${WIFI_COUNTRY}
ieee80211d=1
ieee80211n=1
ieee80211w=0
wmm_enabled=1
ap_max_inactivity=60
skip_inactivity_poll=1
disassoc_low_ack=1
max_num_sta=32
macaddr_acl=0
auth_algs=1
ignore_broadcast_ssid=0
EOF

if [[ -n "${PASSWORD}" ]]; then
  cat >> "${HOSTAPD_CONF}" <<EOF
wpa=2
wpa_passphrase=${PASSWORD}
wpa_key_mgmt=WPA-PSK
wpa_pairwise=TKIP
rsn_pairwise=CCMP
EOF
fi
# It holds the hotspot password.
chmod 600 "${HOSTAPD_CONF}"

# With a Wi-Fi uplink: its channel (the chip has one for both).
sync_channel 30 || true

if [[ -f /etc/default/hostapd ]]; then
  if grep -q '^#\?DAEMON_CONF=' /etc/default/hostapd; then
    sed -i 's|^#\?DAEMON_CONF=.*|DAEMON_CONF="/etc/hostapd/hostapd.conf"|' /etc/default/hostapd
  else
    echo 'DAEMON_CONF="/etc/hostapd/hostapd.conf"' >> /etc/default/hostapd
  fi
else
  echo 'DAEMON_CONF="/etc/hostapd/hostapd.conf"' > /etc/default/hostapd
fi

install_script
install_boot_units

echo "Enabling services..."
systemctl unmask hostapd
systemctl enable hostapd
systemctl enable dnsmasq

systemctl restart dnsmasq
systemctl restart hostapd

if ! systemctl --quiet is-active dnsmasq; then
  echo "Error: dnsmasq failed to start. Recent logs:"
  journalctl -u dnsmasq -n 50 --no-pager || true
  exit 1
fi

if ! systemctl --quiet is-active hostapd; then
  echo "Error: hostapd failed to start. Recent logs:"
  journalctl -u hostapd -n 50 --no-pager || true
  exit 1
fi

install_watcher

echo "Hotspot setup complete!"
if [[ -n "${PASSWORD}" ]]; then
  echo "SSID: ${SSID} (password protected)"
else
  echo "SSID: ${SSID} (open, no password)"
fi
echo "Hotspot IP: ${CONTROLLER_IP} on ${AP_IFACE} - the controllers send to it (DEVICE_SAMPLE_BASE_URL)."
