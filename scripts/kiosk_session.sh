#!/usr/bin/env bash
# The kiosk display's part of the desktop session - installed by
# setup_kiosk.sh as /usr/local/bin/progeo-kiosk and started at login
# (/etc/xdg/autostart/progeo-kiosk*.desktop). Needs X11.
#
#   progeo-kiosk                       start Chromium in fullscreen mode, behind the start-up screen
#   progeo-kiosk --splash              show the start-up screen (logo) - also run from
#                                      /etc/X11/Xsession.d, before the desktop appears
#   progeo-kiosk --gesture             four-corner touch hold toggles fullscreen
#   progeo-kiosk --keyboard            on-screen keyboard while no keyboard is plugged in
#   progeo-kiosk --toggle-fullscreen   leave or re-enter fullscreen (run by the gesture)
#
# The address is in /etc/progeo-kiosk.conf.
set -u

GESTURE="/usr/local/bin/progeo-kiosk-gesture"
KEYBOARD="/usr/local/bin/progeo-kiosk-keyboard"
SPLASH="/usr/local/bin/progeo-kiosk-splash"
LOGO="/usr/local/share/progeo-kiosk/logo.png"

# F11 is Chromium's own fullscreen mode. Fullscreen set by the window manager
# (wmctrl -b toggle,fullscreen) would keep the tabs and the address bar visible.
toggle_fullscreen() {
  wmctrl -x -a chromium || return 0
  sleep 0.2
  xdotool key F11
}

# The start-up screen hides the desktop and the starting browser. It ends by
# itself after 5 minutes (kiosk_splash.py), so it can never block the screen.
# Returns once it is drawn (at the latest after 10 seconds): the session's
# start waits for it, or the desktop would be there first.
start_splash() {
  pgrep -u "$(id -u)" -f "^[^ ]*python3 ${SPLASH} " >/dev/null && return 0
  read -r -t 10 _ < <("${SPLASH}" "${LOGO}" 2>/dev/null)
  return 0
}

stop_splash() {
  stop_previous "python3 ${SPLASH} "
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

# One instance per user: the daemons are no X clients, so those of an earlier
# login survive a restart of the display manager and would react a second time.
stop_previous() { # interpreter, script and arguments of the command line [signal]
  local pid
  for pid in $(pgrep -u "$(id -u)" -f "^[^ ]*$1"); do
    [[ "${pid}" == "$$" ]] || kill -s "${2:-TERM}" "${pid}" 2>/dev/null
  done
}

# Chromium ignores --start-fullscreen under openbox (it comes up maximised), so
# press F11 once its window is there. After a key press the window gets 15
# seconds to change, so a slow start cannot make two presses cancel each other.
# At most 3 presses: an odd number ends in fullscreen even if the check is wrong.
enter_fullscreen() {
  local presses=0
  for _ in $(seq 120); do
    case "$(fullscreen_state)" in
      on)
        return 0
        ;;
      off)
        (( presses++ < 3 )) || return 1
        toggle_fullscreen
        for _ in $(seq 15); do
          sleep 1
          [[ "$(fullscreen_state)" == on ]] && return 0
        done
        ;;
    esac
    sleep 1
  done
  return 1
}

portal_reachable() {
  curl --silent --insecure --output /dev/null --max-time 3 "${KIOSK_URL}"
}

# While a page loads, and on Chromium's "This site can't be reached" page, the
# window title is the address; once the page is there, it is the page's title.
page_loaded() {
  local title host="${KIOSK_URL#*://}"
  host="${host%%[/:]*}"
  title="$(wmctrl -lx | awk 'tolower($3) ~ /chromium/ { $1 = $2 = $3 = $4 = ""; print; exit }')"
  title="${title#"${title%%[![:space:]]*}"}"
  title="${title% - Chromium}"
  [[ -n "${title}" && "${title}" != Untitled && "${title}" != "New Tab" && "${title}" != "${host}"* ]]
}

# Take the start-up screen away once the page is shown - at the latest after
# 30 seconds, should the title never tell (a page titled like its address).
reveal_browser() { # second (SECONDS) at which the browser went fullscreen
  for _ in $(seq 30); do
    page_loaded && break
    sleep 1
  done
  sleep 3 # the portal draws itself a moment after its title is there
  # Chromium's hint "To exit full screen, press and hold Esc" stays for 5 seconds.
  while (( SECONDS - $1 < 7 )); do
    sleep 1
  done
  stop_splash
}

start_browser() {
  local KIOSK_URL="" browser preferences reachable=true fullscreen_since
  # shellcheck disable=SC1091
  source /etc/progeo-kiosk.conf
  browser="$(command -v chromium || command -v chromium-browser)" || exit 1
  start_splash
  portal_reachable || reachable=false

  # After a power cut Chromium would otherwise offer to restore the last session.
  preferences="${HOME}/.config/chromium/Default/Preferences"
  if [[ -f "${preferences}" ]]; then
    sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[^"]*"/"exit_type":"Normal"/' "${preferences}"
  fi

  # --password-store=basic: without it Chromium asks for a keyring password at
  # every start (the autologin session has no unlocked keyring).
  # --force-renderer-accessibility: the on-screen keyboard learns from the
  # accessibility interface that a text field of a page got the focus.
  "${browser}" --no-first-run --noerrdialogs --hide-crash-restore-bubble --password-store=basic \
    --force-renderer-accessibility "${KIOSK_URL}" &
  enter_fullscreen
  fullscreen_since="${SECONDS}"

  # After boot the portal's containers come up later than the desktop: the
  # browser is on Chromium's "This site can't be reached" page then - hidden
  # by the start-up screen for its 5 minutes - and is reloaded as soon as the
  # portal answers (checked for half an hour).
  if ! "${reachable}"; then
    for _ in $(seq 600); do
      sleep 3
      if [[ "$(fullscreen_state)" == none ]]; then # the browser was closed
        stop_splash
        return 0
      fi
      if portal_reachable; then
        wmctrl -x -a chromium && sleep 0.2 && xdotool key F5
        sleep 1 # the title is the old page's until the reload starts
        break
      fi
    done
  fi
  reveal_browser "${fullscreen_since}"
}

# True while a real keyboard is plugged in. udev sets ID_INPUT_KEYBOARD only for
# those - not for the few keys of the touchscreen or the HDMI ports.
keyboard_plugged() {
  local device
  for device in /sys/class/input/event*; do
    udevadm info --query=property --path="${device}" 2>/dev/null | grep -qx 'ID_INPUT_KEYBOARD=1' && return 0
  done
  return 1
}

keyboard_pid=""

stop_keyboard() {
  [[ -n "${keyboard_pid}" ]] || return 0
  kill "${keyboard_pid}" 2>/dev/null
  sleep 1
  kill -KILL "${keyboard_pid}" 2>/dev/null # Onboard does not always end on SIGTERM
  wait "${keyboard_pid}" 2>/dev/null
  keyboard_pid=""
}

# Onboard's own keyboard detection is not used: it only works with its XInput
# event source, and with both Onboard 1.4.1 crashes (SIGSEGV) a few seconds
# after a keyboard is unplugged. So Onboard runs only while no keyboard is
# plugged in - and is started again should it end.
run_keyboard() {
  local width height keyboard_height orientation devices="" now plugged=false
  local XKBMODEL="" XKBLAYOUT="" XKBVARIANT="" XKBOPTIONS=""

  stop_previous "bash $0 --keyboard\$"
  stop_previous "python3 ${KEYBOARD}" KILL # Onboard does not always end on SIGTERM

  # The on-screen keyboard types through the X server's test keyboard, which
  # has the US layout unless the system's layout is set for all devices.
  # shellcheck disable=SC1091
  [[ -f /etc/default/keyboard ]] && source /etc/default/keyboard
  if [[ -n "${XKBLAYOUT}" ]]; then
    setxkbmap -model "${XKBMODEL:-pc105}" -layout "${XKBLAYOUT}" -variant "${XKBVARIANT}" -option "${XKBOPTIONS}"
  fi

  # Across the bottom of the screen, 3/8 of its shorter side high.
  read -r width height < <(xdotool getdisplaygeometry)
  keyboard_height=$(( (width < height ? width : height) * 3 / 8 ))
  for orientation in landscape portrait; do
    gsettings set "org.onboard.window.${orientation}" x 0
    gsettings set "org.onboard.window.${orientation}" y $(( height - keyboard_height ))
    gsettings set "org.onboard.window.${orientation}" width "${width}"
    gsettings set "org.onboard.window.${orientation}" height "${keyboard_height}"
  done

  trap stop_keyboard EXIT
  trap 'exit 0' TERM INT HUP
  while true; do
    now="$(echo /sys/class/input/event*)"
    if [[ "${now}" != "${devices}" ]]; then
      devices="${now}"
      sleep 1 # udev sets the properties a moment after the device appears
      if keyboard_plugged; then plugged=true; else plugged=false; fi
    fi

    if "${plugged}"; then
      stop_keyboard
    elif [[ -z "${keyboard_pid}" ]] || ! kill -0 "${keyboard_pid}" 2>/dev/null; then
      xdotool getdisplaygeometry >/dev/null 2>&1 || exit 0 # the session is over
      "${KEYBOARD}" &
      keyboard_pid=$!
    fi
    sleep 2
  done
}

case "${1:-}" in
  --toggle-fullscreen)
    stop_splash # the gesture also gets a technician past the start-up screen
    toggle_fullscreen
    ;;
  --splash)
    start_splash
    ;;
  --gesture)
    stop_previous "python3 ${GESTURE} "
    exec "${GESTURE}" -- "$0" --toggle-fullscreen
    ;;
  --keyboard)
    run_keyboard
    ;;
  "")
    start_browser
    ;;
  *)
    echo "progeo-kiosk: unknown option $1" >&2
    exit 2
    ;;
esac
