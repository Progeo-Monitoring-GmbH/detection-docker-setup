#!/usr/bin/env bash
# Kiosk display for a controller with a touchscreen:
#
# - Chromium starts in fullscreen mode at login, so the browser bar is hidden.
# - Holding one finger in each of the four screen corners for 2 seconds leaves
#   fullscreen (browser bar and desktop become reachable); the same gesture
#   switches it on again.
# - While no keyboard is plugged in, an on-screen keyboard (Onboard) appears
#   when a text field gets the focus. It uses the system's keyboard layout
#   (/etc/default/keyboard).
#
#   sudo bash scripts/setup_kiosk.sh                                   # address: FRONTEND_URL from .env
#   sudo bash scripts/setup_kiosk.sh --url https://dashboard.progeo.com
#   sudo bash scripts/setup_kiosk.sh --uninstall
#
# Needs a desktop session on X11 with autologin (Raspberry Pi OS / LXDE) and
# Chromium; installs wmctrl, xdotool and onboard. Takes effect at the next
# login. The address can be changed later in /etc/progeo-kiosk.conf.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/../.env"

CONFIG_FILE="/etc/progeo-kiosk.conf"
SESSION="/usr/local/bin/progeo-kiosk"
GESTURE="/usr/local/bin/progeo-kiosk-gesture"
KEYBOARD="/usr/local/bin/progeo-kiosk-keyboard"
AUTOSTART_DIR="/etc/xdg/autostart"
DCONF_PROFILE="/etc/dconf/profile/user"
DCONF_DEFAULTS="/etc/dconf/db/local.d/50-progeo-kiosk"
# gir1.2-atspi-2.0: without it Onboard cannot see which widget has the focus.
PACKAGES=(wmctrl xdotool curl python3 x11-xkb-utils onboard gir1.2-atspi-2.0 dconf-cli)

log_info() {
  echo "$1"
}

fatal() {
  echo "Error: $1" >&2
  exit 1
}

# Value of KEY in .env, read as plain data (the file is not sourced).
env_value() {
  [[ -f "${ENV_FILE}" ]] || return 0
  sed -n "s/^$1=//p" "${ENV_FILE}" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

default_url() {
  local url
  url="$(env_value FRONTEND_URL)"
  echo "${url//@PROTOCOL/$(env_value PROTOCOL)}"
}

uninstall() {
  rm -f "${AUTOSTART_DIR}"/progeo-kiosk.desktop "${AUTOSTART_DIR}"/progeo-kiosk-gesture.desktop \
    "${AUTOSTART_DIR}"/progeo-kiosk-keyboard.desktop \
    "${SESSION}" "${GESTURE}" "${KEYBOARD}" "${CONFIG_FILE}" "${DCONF_DEFAULTS}"
  if command -v dconf >/dev/null 2>&1; then
    dconf update
  fi
  log_info "Kiosk mode removed (the installed packages stay). It ends with the next login."
}

install_packages() {
  command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 \
    || fatal "Chromium is not installed (apt-get install chromium)."

  local package missing=()
  for package in "${PACKAGES[@]}"; do
    dpkg -s "${package}" >/dev/null 2>&1 || missing+=("${package}")
  done
  if (( ${#missing[@]} > 0 )); then
    log_info "Installing ${missing[*]}..."
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
  fi
}

# One entry of the desktop session's autostart: name, description, command.
install_autostart() {
  mkdir -p "${AUTOSTART_DIR}"
  cat > "${AUTOSTART_DIR}/$1.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$2
Comment=Installed by scripts/setup_kiosk.sh
Exec=$3
NoDisplay=true
EOF
}

# System-wide defaults (dconf), so they hold for whoever logs in.
install_keyboard_settings() {
  mkdir -p "$(dirname "${DCONF_PROFILE}")" "$(dirname "${DCONF_DEFAULTS}")"
  if [[ ! -f "${DCONF_PROFILE}" ]]; then
    printf 'user-db:user\nsystem-db:local\n' > "${DCONF_PROFILE}"
  elif ! grep -qx 'system-db:local' "${DCONF_PROFILE}"; then
    echo 'system-db:local' >> "${DCONF_PROFILE}"
  fi

  # toolkit-accessibility: Chromium tells the keyboard through the
  # accessibility interface that a text field got the focus.
  # force-to-top instead of docking: a docked keyboard stays behind the
  # fullscreen browser. Size and position are set at login (kiosk_session.sh).
  # The three detections stay off: they only work with Onboard's XInput event
  # source, and together they crash Onboard when a keyboard is unplugged -
  # kiosk_session.sh stops Onboard itself while a keyboard is plugged in.
  cat > "${DCONF_DEFAULTS}" <<'EOF'
# Installed by detection-docker-setup/scripts/setup_kiosk.sh
[org/gnome/desktop/interface]
toolkit-accessibility=true

[org/onboard]
layout='/usr/share/onboard/layouts/Phone.onboard'
theme='/usr/share/onboard/themes/Nightshade.theme'
system-theme-tracking-enabled=false
show-status-icon=false
start-minimized=true

[org/onboard/auto-show]
enabled=true
hide-on-key-press=false
tablet-mode-detection-enabled=false
keyboard-device-detection-enabled=false

[org/onboard/window]
docking-enabled=false
force-to-top=true
EOF
  dconf update
}

main() {
  local url=""
  while (( $# > 0 )); do
    case "$1" in
      --url)
        url="${2:-}"
        shift 2 || fatal "--url needs an address."
        ;;
      --uninstall)
        uninstall
        return
        ;;
      *)
        fatal "unknown option $1 (see the header of this script)."
        ;;
    esac
  done

  if [[ -z "${url}" ]]; then
    url="$(default_url)"
  fi
  [[ "${url}" =~ ^https?://[^[:space:]\"\']+$ ]] || fatal "no usable address '${url}'. Pass one with --url."

  install_packages

  printf 'KIOSK_URL=%q\n' "${url}" > "${CONFIG_FILE}"
  install -m 755 "${SCRIPT_DIR}/kiosk_session.sh" "${SESSION}"
  install -m 755 "${SCRIPT_DIR}/kiosk_gesture.py" "${GESTURE}"
  install -m 755 "${SCRIPT_DIR}/kiosk_keyboard.py" "${KEYBOARD}"
  install_keyboard_settings
  install_autostart progeo-kiosk "ProGeo kiosk browser" "${SESSION}"
  install_autostart progeo-kiosk-gesture "ProGeo kiosk gesture" "${SESSION} --gesture"
  install_autostart progeo-kiosk-keyboard "ProGeo kiosk keyboard" "${SESSION} --keyboard"

  # The gesture reads the touchscreen's events, which needs the "input" group.
  local desktop_user="${SUDO_USER:-}"
  if [[ -n "${desktop_user}" ]] && ! id -nG "${desktop_user}" | tr ' ' '\n' | grep -qx input; then
    usermod -aG input "${desktop_user}"
    log_info "Added ${desktop_user} to the group 'input'."
  fi

  log_info "Kiosk mode installed for ${url}."
  log_info "It starts at the next login (reboot, or: sudo systemctl restart lightdm)."
  log_info "Leave or re-enter fullscreen: hold one finger in each screen corner for 2 seconds."
}

if [[ "${EUID}" -ne 0 ]]; then
  fatal "run this script as root (use sudo)."
fi

main "$@"
