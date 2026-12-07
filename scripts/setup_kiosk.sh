#!/usr/bin/env bash
# Kiosk display for a controller with a touchscreen: Chromium starts in
# fullscreen mode at login, so the browser bar is hidden. Holding one finger in
# each of the four screen corners for 2 seconds leaves fullscreen (browser bar
# and desktop become reachable); the same gesture switches it on again.
#
#   sudo bash scripts/setup_kiosk.sh                                   # address: FRONTEND_URL from .env
#   sudo bash scripts/setup_kiosk.sh --url https://dashboard.progeo.com
#   sudo bash scripts/setup_kiosk.sh --uninstall
#
# Needs a desktop session on X11 with autologin (Raspberry Pi OS / LXDE) and
# Chromium; installs wmctrl and xdotool. Takes effect at the next login. The address can be changed later
# in /etc/progeo-kiosk.conf.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/../.env"

CONFIG_FILE="/etc/progeo-kiosk.conf"
LAUNCHER="/usr/local/bin/progeo-kiosk"
GESTURE="/usr/local/bin/progeo-kiosk-gesture"
AUTOSTART_DIR="/etc/xdg/autostart"
AUTOSTART_BROWSER="${AUTOSTART_DIR}/progeo-kiosk.desktop"
AUTOSTART_GESTURE="${AUTOSTART_DIR}/progeo-kiosk-gesture.desktop"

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
  rm -f "${AUTOSTART_BROWSER}" "${AUTOSTART_GESTURE}" "${LAUNCHER}" "${GESTURE}" "${CONFIG_FILE}"
  log_info "Kiosk mode removed. A running browser stays open until the next login."
}

install_launcher() {
  cat > "${LAUNCHER}" <<'EOF'
#!/usr/bin/env bash
# Kiosk browser - installed by detection-docker-setup/scripts/setup_kiosk.sh.
# Change the address in /etc/progeo-kiosk.conf; rerun that script for anything else.
#
#   progeo-kiosk                       start Chromium in fullscreen mode
#   progeo-kiosk --toggle-fullscreen   leave or re-enter fullscreen (four-corner gesture)
set -u

# F11 is Chromium's own fullscreen mode. Fullscreen set by the window manager
# (wmctrl -b toggle,fullscreen) would keep the tabs and the address bar visible.
toggle_fullscreen() {
  wmctrl -x -a chromium || return 0
  sleep 0.2
  xdotool key F11
}

# "none" without a Chromium window. Only in fullscreen mode the window covers
# the whole display - otherwise the title bar and the panel take their share.
fullscreen_state() {
  local window
  window="$(wmctrl -lGx | awk 'tolower($7) ~ /chromium/ {print $5 " " $6; exit}')"
  if [[ -z "${window}" ]]; then
    echo none
  elif [[ "${window}" == "$(xdotool getdisplaygeometry)" ]]; then
    echo on
  else
    echo off
  fi
}

if [[ "${1:-}" == "--toggle-fullscreen" ]]; then
  toggle_fullscreen
  exit 0
fi

KIOSK_URL=""
# shellcheck disable=SC1091
source /etc/progeo-kiosk.conf

browser="$(command -v chromium || command -v chromium-browser)" || exit 1

# The portal's containers need a while after boot; without this wait Chromium
# would stay on its "This site can't be reached" page.
for _ in $(seq 90); do
  curl --silent --insecure --output /dev/null --max-time 3 "${KIOSK_URL}" && break
  sleep 2
done

# After a power cut Chromium would otherwise offer to restore the last session.
preferences="${HOME}/.config/chromium/Default/Preferences"
if [[ -f "${preferences}" ]]; then
  sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[^"]*"/"exit_type":"Normal"/' "${preferences}"
fi

# --password-store=basic: without it Chromium asks for a keyring password at
# every start (the autologin session has no unlocked keyring).
"${browser}" --no-first-run --noerrdialogs --hide-crash-restore-bubble --password-store=basic "${KIOSK_URL}" &

# Chromium ignores --start-fullscreen under openbox (it comes up maximised), so
# press F11 once its window is there. After a key press the window gets 15
# seconds to change, so a slow start cannot make two presses cancel each other.
# At most 3 presses: an odd number ends in fullscreen even if the check is wrong.
presses=0
for _ in $(seq 120); do
  case "$(fullscreen_state)" in
    on)
      exit 0
      ;;
    off)
      (( presses++ < 3 )) || exit 1
      toggle_fullscreen
      for _ in $(seq 15); do
        sleep 1
        [[ "$(fullscreen_state)" == on ]] && exit 0
      done
      ;;
  esac
  sleep 1
done
EOF
  chmod 755 "${LAUNCHER}"
}

install_autostart() {
  mkdir -p "${AUTOSTART_DIR}"
  cat > "${AUTOSTART_BROWSER}" <<EOF
[Desktop Entry]
Type=Application
Name=ProGeo kiosk browser
Comment=Chromium in fullscreen mode (scripts/setup_kiosk.sh)
Exec=${LAUNCHER}
NoDisplay=true
EOF
  cat > "${AUTOSTART_GESTURE}" <<EOF
[Desktop Entry]
Type=Application
Name=ProGeo kiosk gesture
Comment=Four-corner touch hold toggles fullscreen (scripts/setup_kiosk.sh)
Exec=${GESTURE} -- ${LAUNCHER} --toggle-fullscreen
NoDisplay=true
EOF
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

  command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 \
    || fatal "Chromium is not installed (apt-get install chromium)."

  local package missing=()
  for package in wmctrl xdotool curl python3; do
    command -v "${package}" >/dev/null 2>&1 || missing+=("${package}")
  done
  if (( ${#missing[@]} > 0 )); then
    log_info "Installing ${missing[*]}..."
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${missing[@]}"
  fi

  printf 'KIOSK_URL=%q\n' "${url}" > "${CONFIG_FILE}"
  install_launcher
  install -m 755 "${SCRIPT_DIR}/kiosk_gesture.py" "${GESTURE}"
  install_autostart

  # The gesture reads the touchscreen's events, which needs the "input" group.
  local desktop_user="${SUDO_USER:-}"
  if [[ -n "${desktop_user}" ]] && ! id -nG "${desktop_user}" | tr ' ' '\n' | grep -qx input; then
    usermod -aG input "${desktop_user}"
    log_info "Added ${desktop_user} to the group 'input'."
  fi

  log_info "Kiosk mode installed for ${url}."
  log_info "It starts at the next login (reboot, or: sudo systemctl restart lightdm)."
  log_info "Leave fullscreen: hold one finger in each screen corner for 2 seconds."
}

if [[ "${EUID}" -ne 0 ]]; then
  fatal "run this script as root (use sudo)."
fi

main "$@"
