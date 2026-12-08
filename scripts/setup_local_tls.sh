#!/usr/bin/env bash
# HTTPS for a machine that serves its own portal and cannot get a public
# certificate (a controller with a touch display, a server in a closed
# network): a private CA of this machine signs a certificate for the portal's
# names, and the machine itself trusts that CA.
#
# - CA: /etc/progeo-local-ca (key readable by root only, never in the folder
#   that is mounted into nginx), created once and kept - so the trust stays
#   when the certificate is renewed.
# - Certificate: CERT_LOCAL (.env, docker/nginx/ssl) / progeo-local.crt + .key
#   for DNS_FRONT_NAMES, DNS_BACK_NAMES, localhost, this machine's host name,
#   the controller hotspot's address (CONTROLLER_IP, default 192.168.161.1 -
#   the controllers send to https://<it>) and the names or IP addresses given
#   as arguments.
# - Trust on this machine: the system's CA store (curl, python) and Chromium
#   (policy "CACertificates", every user) - the kiosk display shows the portal
#   without a certificate warning.
# - .env: ENABLE_SSL=true and the CERT_* values; progeo-nginx is recreated.
# - A monthly cron job renews the certificate before it expires.
#
#   sudo bash scripts/setup_local_tls.sh                      # names from .env
#   sudo bash scripts/setup_local_tls.sh rpi-main.lan 192.168.0.16
#   sudo bash scripts/setup_local_tls.sh --renew              # only if due (cron)
#   sudo bash setup_local_tls.sh --repo /path/to/checkout     # run from elsewhere
#   sudo bash scripts/setup_local_tls.sh --uninstall
#
# Other devices (a laptop in the same network) see a certificate warning until
# they import the CA certificate: CERT_LOCAL/progeo-local-ca.crt.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${REPO_DIR}/.env"

CA_DIR="/etc/progeo-local-ca"
CA_KEY="${CA_DIR}/ca.key"
CA_CERT="${CA_DIR}/ca.crt"
CA_DAYS=3650
CERT_NAME="progeo-local"
CERT_DAYS=825
RENEW_BEFORE_DAYS=60
SYSTEM_CA="/usr/local/share/ca-certificates/progeo-local-ca.crt"
POLICY_NAME="progeo-local-ca.json"
CRON_FILE="/etc/cron.d/progeo_local_tls"
NGINX="progeo-nginx"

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
  sed -n "s/^$1=//p" "${ENV_FILE}" | tail -n 1 | tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# KEY=VALUE in .env: the existing line is replaced, a missing one appended.
set_env() {
  if grep -q "^$1=" "${ENV_FILE}"; then
    sed -i "s|^$1=.*|$1=$2|" "${ENV_FILE}"
  else
    echo "$1=$2" >> "${ENV_FILE}"
  fi
}

# The folder nginx gets its certificate from (CERT_LOCAL, relative to the repo).
cert_dir() {
  local dir
  dir="$(env_value CERT_LOCAL)"
  dir="${dir:-./docker/nginx/ssl}"
  [[ "${dir}" == /* ]] || dir="${REPO_DIR}/${dir#./}"
  echo "${dir}"
}

is_ip() {
  [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

# The certificate's names as openssl wants them: DNS:a,DNS:b,IP:127.0.0.1 -
# each once, in a fixed order (it is compared with the installed certificate).
subject_alt_names() {
  local name names=() ips=(127.0.0.1) host hotspot
  host="$(hostname)"
  # scripts/setup_wifi.sh: the controllers reach the portal there.
  hotspot="$(env_value CONTROLLER_IP)"
  hotspot="${hotspot:-192.168.161.1}"
  if is_ip "${hotspot}"; then
    ips+=("${hotspot}")
  fi
  for name in $(env_value DNS_FRONT_NAMES) $(env_value DNS_BACK_NAMES) localhost "${host}" "${host}.local" "$@"; do
    if is_ip "${name}"; then
      ips+=("${name}")
    elif [[ "${name}" =~ ^[A-Za-z0-9.-]+$ ]]; then
      names+=("${name,,}")
    else
      fatal "'${name}' is neither a host name nor an IPv4 address."
    fi
  done
  {
    printf 'DNS:%s\n' "${names[@]}" | awk '!seen[$0]++'
    printf 'IP:%s\n' "${ips[@]}" | awk '!seen[$0]++'
  } | paste -sd, -
}

# The names of an existing certificate, in the same form.
certificate_names() {
  openssl x509 -in "$1" -noout -ext subjectAltName 2>/dev/null \
    | tail -n +2 | tr -d ' \n' | sed 's/IPAddress:/IP:/g'
}

create_ca() {
  if [[ -f "${CA_KEY}" && -f "${CA_CERT}" ]]; then
    return 0
  fi
  install -d -m 700 "${CA_DIR}"
  # pathlen 0: this CA signs server certificates only, no further CAs.
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "${CA_KEY}" -out "${CA_CERT}" -days "${CA_DAYS}" \
    -subj "/O=ProGeo/CN=ProGeo local CA ($(hostname))" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  chmod 600 "${CA_KEY}"
  chmod 644 "${CA_CERT}"
  log_info "Created the local CA in ${CA_DIR} (valid ${CA_DAYS} days)."
}

# Is the installed certificate this CA's, for exactly these names, and not
# about to expire?
certificate_current() {
  local dir="$1" names="$2"
  [[ -f "${dir}/${CERT_NAME}.crt" && -f "${dir}/${CERT_NAME}.key" ]] || return 1
  openssl verify -CAfile "${CA_CERT}" "${dir}/${CERT_NAME}.crt" >/dev/null 2>&1 || return 1
  openssl x509 -in "${dir}/${CERT_NAME}.crt" -noout -checkend $((RENEW_BEFORE_DAYS * 86400)) >/dev/null || return 1
  [[ "$(certificate_names "${dir}/${CERT_NAME}.crt")" == "${names}" ]]
}

issue_certificate() {
  local dir="$1" names="$2" work first
  first="${names%%,*}"
  work="$(mktemp -d)"
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out "${work}/key" 2>/dev/null
  openssl req -new -key "${work}/key" -subj "/O=ProGeo/CN=${first#DNS:}" -out "${work}/csr"
  printf '%s\n' \
    "subjectAltName=${names}" \
    "basicConstraints=critical,CA:FALSE" \
    "keyUsage=critical,digitalSignature" \
    "extendedKeyUsage=serverAuth" > "${work}/ext"
  openssl x509 -req -in "${work}/csr" -CA "${CA_CERT}" -CAkey "${CA_KEY}" \
    -set_serial "0x$(openssl rand -hex 16)" -days "${CERT_DAYS}" -sha256 \
    -extfile "${work}/ext" -out "${work}/crt" 2>/dev/null
  install -d -m 755 "${dir}"
  # The key first: nginx must never find a new certificate with the old key.
  install -m 600 "${work}/key" "${dir}/${CERT_NAME}.key"
  install -m 644 "${work}/crt" "${dir}/${CERT_NAME}.crt"
  install -m 644 "${CA_CERT}" "${dir}/${CERT_NAME}-ca.crt"
  rm -rf "${work}"
  log_info "Issued ${dir}/${CERT_NAME}.crt for ${names} (valid ${CERT_DAYS} days)."
}

# Folders Chromium reads its machine-wide policies from (Debian / Raspberry Pi
# OS, older Raspberry Pi OS, Google Chrome) - those whose browser is installed.
policy_dirs() {
  command -v chromium >/dev/null 2>&1 && echo /etc/chromium/policies/managed
  command -v chromium-browser >/dev/null 2>&1 && echo /etc/chromium-browser/policies/managed
  command -v google-chrome >/dev/null 2>&1 && echo /etc/opt/chrome/policies/managed
  return 0
}

install_trust() {
  local dir encoded
  if command -v update-ca-certificates >/dev/null 2>&1; then
    install -D -m 644 "${CA_CERT}" "${SYSTEM_CA}"
    update-ca-certificates >/dev/null 2>&1
    log_info "The system trusts the local CA (${SYSTEM_CA})."
  fi
  # Chromium does not read the system's store. Its policy takes the CA for
  # every user, without a tool for each user's certificate database.
  encoded="$(openssl x509 -in "${CA_CERT}" -outform DER | base64 -w0)"
  for dir in $(policy_dirs); do
    install -d -m 755 "${dir}"
    printf '{\n  "CACertificates": ["%s"]\n}\n' "${encoded}" > "${dir}/${POLICY_NAME}"
    chmod 644 "${dir}/${POLICY_NAME}"
    log_info "Chromium trusts the local CA (${dir}/${POLICY_NAME}) - from its next start."
  done
}

configure_env() {
  [[ -f "${ENV_FILE}" ]] || fatal "${ENV_FILE} does not exist."
  set_env ENABLE_SSL true
  set_env CERT_MODE '"existing"'
  set_env CERT_PATH '"/etc/nginx/ssl"'
  set_env CERT_FILE "\"${CERT_NAME}.crt\""
  set_env CERT_KEY "\"${CERT_NAME}.key\""
  log_info "Set ENABLE_SSL=true and the CERT_* values in ${ENV_FILE}."
  if [[ "$(env_value PROTOCOL)" != "https" ]]; then
    log_info "Note: PROTOCOL in .env is not \"https\" - set it and recreate backend and frontend (their URLs are built from it)."
  fi
}

nginx_exists() {
  command -v docker >/dev/null 2>&1 && docker inspect "${NGINX}" >/dev/null 2>&1
}

install_cron() {
  cat > "${CRON_FILE}" <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

# Renews the portal's local certificate when it is due (scripts/setup_local_tls.sh).
23 4 1 * * root [ -f "${REPO_DIR}/scripts/setup_local_tls.sh" ] && bash "${REPO_DIR}/scripts/setup_local_tls.sh" --renew >> /var/log/progeo-local-tls.log 2>&1
EOF
  chmod 644 "${CRON_FILE}"
}

uninstall() {
  local dir
  rm -f "${CRON_FILE}" "${SYSTEM_CA}"
  command -v update-ca-certificates >/dev/null 2>&1 && update-ca-certificates >/dev/null 2>&1
  for dir in /etc/chromium/policies/managed /etc/chromium-browser/policies/managed /etc/opt/chrome/policies/managed; do
    rm -f "${dir}/${POLICY_NAME}"
  done
  rm -rf "${CA_DIR}"
  log_info "Removed the local CA, its trust and the renewal job."
  log_info "The certificate files stay in $(cert_dir): set ENABLE_SSL=false in .env (or another certificate) and recreate ${NGINX}."
}

main() {
  local renew=false extra=() dir names
  while (( $# > 0 )); do
    case "$1" in
      --renew) renew=true ;;
      --repo)
        [[ -n "${2:-}" && -d "$2" ]] || fatal "--repo needs the portal's checkout."
        REPO_DIR="$(cd "$2" && pwd)"
        ENV_FILE="${REPO_DIR}/.env"
        shift
        ;;
      --uninstall) uninstall; exit 0 ;;
      -h|--help) sed -n '2,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
      -*) fatal "Unknown option $1" ;;
      *) extra+=("$1") ;;
    esac
    shift
  done
  [[ "$(id -u)" -eq 0 ]] || fatal "This script must be run as root."
  command -v openssl >/dev/null 2>&1 || fatal "openssl is not installed (apt-get install openssl)."

  dir="$(cert_dir)"
  if [[ "${renew}" == true ]]; then
    # The cron job: the names the certificate has now, nothing else changes.
    [[ -f "${CA_KEY}" && -f "${dir}/${CERT_NAME}.crt" ]] || exit 0
    names="$(certificate_names "${dir}/${CERT_NAME}.crt")"
    if certificate_current "${dir}" "${names}"; then
      exit 0
    fi
    issue_certificate "${dir}" "${names}"
    if nginx_exists; then
      docker exec "${NGINX}" nginx -s reload
    fi
    exit 0
  fi

  names="$(subject_alt_names "${extra[@]}")"
  create_ca
  if certificate_current "${dir}" "${names}"; then
    log_info "The certificate in ${dir} is current (${names})."
  else
    issue_certificate "${dir}" "${names}"
  fi
  install_trust
  configure_env
  install_cron
  if nginx_exists; then
    # ENABLE_SSL and the CERT_* values are read when the container is created.
    (cd "${REPO_DIR}" && docker compose up -d --force-recreate --no-deps "${NGINX}")
    log_info "Recreated ${NGINX}."
  else
    log_info "${NGINX} does not run yet - it starts with HTTPS (docker compose up -d)."
  fi
  log_info "Other devices trust the portal after importing ${dir}/${CERT_NAME}-ca.crt as a certificate authority."
}

main "$@"
