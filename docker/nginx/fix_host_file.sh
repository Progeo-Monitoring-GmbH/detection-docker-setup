#!/bin/sh
set -eu

line="`ip route | awk '/default/ { print $3 }'`   docker.host.internal"

{ echo "";
  echo "${line}";
  for host_name in ${DNS_BACK_NAMES:-} ${DNS_FRONT_NAMES:-}; do
    if [ -n "${host_name}" ] && [ "${host_name}" != "localhost" ]; then
      echo "127.0.0.1       ${host_name}";
    fi
  done
  echo "";
} >> /etc/hosts
echo "Added: ${line}"

# ######################################################################

# TLS (docker/nginx/ssl/README.md): every 443 block loads
# ${CERT_PATH}/${CERT_FILE} and ${CERT_PATH}/${CERT_KEY}. ENABLE_SSL off or
# CERT_MODE=none: HTTP only (below). The file names default to Let's Encrypt's.

CERT_MODE="${CERT_MODE:-existing}"
case "$(echo "${ENABLE_SSL:-false}" | tr 'A-Z' 'a-z')" in
  false|0|no|off|"") ENABLE_SSL=false ;;
  *) ENABLE_SSL=true ;;
esac
CERT_PATH="${CERT_PATH:-/etc/nginx/ssl}"
CERT_FILE="${CERT_FILE:-fullchain.pem}"
CERT_KEY="${CERT_KEY:-privkey.pem}"

# nginx would not start without the files anyway - say which setting is wrong.
if [ "${ENABLE_SSL}" = "true" ] && [ "${CERT_MODE}" != "none" ]; then
  for cert in "${CERT_PATH}/${CERT_FILE}" "${CERT_PATH}/${CERT_KEY}"; do
    if [ ! -f "${cert}" ]; then
      echo "ENABLE_SSL is on, but '${cert}' does not exist." >&2
      echo "Set CERT_PATH, CERT_FILE and CERT_KEY in .env to an existing certificate, or ENABLE_SSL=false for HTTP only (docker/nginx/ssl/README.md)." >&2
      exit 1
    fi
  done
fi

export CERT_MODE CERT_PATH CERT_FILE CERT_KEY ENABLE_SSL

# ######################################################################
# server_name lists of the two 443 blocks. nginx keeps a name listed twice on
# one port only in the FIRST block ("conflicting server name ... ignored") -
# the api block - so a host in both lists never reached the frontend. A name
# in both goes to the frontend block (it proxies the backend paths too), each
# name once, "localhost" always on the frontend.

unique_names() {
  echo "$*" | awk '{ for (i = 1; i <= NF; i++) if (!seen[$i]++) out = out (out == "" ? "" : " ") $i; print out }'
}

DNS_FRONT_SERVER_NAMES="$(unique_names ${DNS_FRONT_NAMES:-} localhost)"
back_names=""
for name in ${DNS_BACK_NAMES:-}; do
  case " ${DNS_FRONT_SERVER_NAMES} " in
    *" ${name} "*) echo "server name ${name} is in DNS_BACK_NAMES and DNS_FRONT_NAMES - served by the frontend block" ;;
    *) back_names="${back_names} ${name}" ;;
  esac
done
DNS_BACK_SERVER_NAMES="$(unique_names ${back_names})"
# server_name needs a value; ".invalid" never matches a request.
DNS_BACK_SERVER_NAMES="${DNS_BACK_SERVER_NAMES:-api.invalid}"
# Matrix homeserver block (compose profile "messenger"); unset = never matches.
MATRIX_SERVER_NAME="${MATRIX_DOMAIN:-matrix.invalid}"
MATRIX_AUTH_SERVER_NAME="${MATRIX_AUTH_DOMAIN:-matrix-auth.invalid}"
# Federation endpoints only with MATRIX_FEDERATION=1 (as progeo-matrix).
if [ "${MATRIX_FEDERATION:-0}" = "1" ]; then MATRIX_FEDERATION_ENABLED=1; else MATRIX_FEDERATION_ENABLED=0; fi
export DNS_FRONT_SERVER_NAMES DNS_BACK_SERVER_NAMES MATRIX_SERVER_NAME MATRIX_AUTH_SERVER_NAME MATRIX_FEDERATION_ENABLED
echo "server names: api block '${DNS_BACK_SERVER_NAMES}', frontend block '${DNS_FRONT_SERVER_NAMES}', matrix block '${MATRIX_SERVER_NAME}'"

if [ -f /etc/nginx/conf.d/progeo.conf.template ]; then
  envsubst '\$DNS_BACK_SERVER_NAMES \$DNS_FRONT_SERVER_NAMES \$MATRIX_SERVER_NAME \$MATRIX_AUTH_SERVER_NAME \$MATRIX_FEDERATION_ENABLED \$CERT_FILE \$CERT_KEY \$CERT_PATH' < /etc/nginx/conf.d/progeo.conf.template > /etc/nginx/conf.d/progeo.conf
  rm /etc/nginx/conf.d/progeo.conf.template
fi

# Public website (progeo.com): GeobaseWEB to the old hosting, the rest to
# Netlify (conf.d/website.conf.template). Only with TLS - its 443 block needs
# the certificate, and HTTP-only mode would give it a second port 80 block.
WEBSITE_SERVER_NAMES="$(unique_names ${WEBSITE_NAMES:-})"
export WEBSITE_SERVER_NAMES
if [ -f /etc/nginx/conf.d/website.conf.template ]; then
  if [ -n "${WEBSITE_SERVER_NAMES}" ] && [ "${ENABLE_SSL}" != "false" ] && [ "${CERT_MODE}" != "none" ]; then
    envsubst '\$WEBSITE_SERVER_NAMES \$CERT_FILE \$CERT_KEY \$CERT_PATH' < /etc/nginx/conf.d/website.conf.template > /etc/nginx/conf.d/website.conf
    echo "website block '${WEBSITE_SERVER_NAMES}': GeobaseWEB -> old hosting, rest -> Netlify"
  elif [ -n "${WEBSITE_SERVER_NAMES}" ]; then
    echo "WEBSITE_NAMES ignored: SSL is disabled"
  fi
  rm /etc/nginx/conf.d/website.conf.template
fi

if [ "${ENABLE_SSL}" = "false" ] || [ "${CERT_MODE}" = "none" ]; then
  if [ -f /etc/nginx/conf.d/progeo.conf ]; then
    # HTTP-only mode: remove TLS directives and listen on 80 only.
    sed -i 's/listen 443 ssl;/listen 80;/g' /etc/nginx/conf.d/progeo.conf
    sed -i 's/listen \[::\]:443 ssl;/listen [::]:80;/g' /etc/nginx/conf.d/progeo.conf
    sed -i '/^\s*ssl_certificate\b/d' /etc/nginx/conf.d/progeo.conf
    sed -i '/^\s*ssl_certificate_key\b/d' /etc/nginx/conf.d/progeo.conf
    sed -i '/^\s*add_header Strict-Transport-Security\b/d' /etc/nginx/conf.d/progeo.conf
    echo "SSL disabled: generated HTTP-only nginx config."
  fi
fi

# ######################################################################

FILE=/etc/nginx/conf.d/default.conf
if [ -f "$FILE" ]; then
    rm "$FILE"
    echo "File '$FILE' deleted."
else
    echo "File '$FILE' does not exist."
fi

# ######################################################################

echo "[DONE]"
