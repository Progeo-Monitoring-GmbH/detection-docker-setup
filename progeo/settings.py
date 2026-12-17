"""
Django settings for progeo project.
"""
import ipaddress
import os
import sys
from pathlib import Path
from urllib.parse import quote, urlsplit

from corsheaders.defaults import default_headers as cors_default_headers

from progeo import drf_config, oauth2_bcp
from progeo.helper.basics import flog, read_env
from progeo.security import effective_debug
from progeo.v1.helper import parse_boolean, parse_float, parse_int, parse_split_str

BASE_DIR = Path(__file__).resolve(strict=True).parent.parent

ENV_FILE_PATH = os.path.join(BASE_DIR, "django.env")
read_env(ENV_FILE_PATH)

# SECURITY WARNING: keep the secret key used in production secret!
SECRET_KEY = os.getenv("SECRET_KEY")

# DEBUG only on a developer's machine: SERVER_ENV=local (django.env). On a
# server - SERVER_ENV unset, staging, live - DEBUG=1 is ignored (2026-11-26:
# DEBUG=1 on staging leaked data through the debug toolbar and error pages).
SERVER_ENV = (os.getenv("SERVER_ENV") or "").strip().lower()
DEBUG = effective_debug(os.getenv("DEBUG"), SERVER_ENV)
if parse_boolean(os.getenv("DEBUG")) and not DEBUG:
    # print, not a log helper: LOGGING is not configured while the settings are imported.
    print("DEBUG=1 ignored: only with SERVER_ENV=local (developer machines).", file=sys.stderr)

_raw_allowed_hosts = parse_split_str(os.getenv("DJANGO_ALLOWED_HOSTS", ""), ",")
ALLOWED_HOSTS = [host.strip() for host in _raw_allowed_hosts if host.strip()]

# Hosts the legacy GPRS controllers send to (GET /gprs_<project>.php, see
# progeo/v1/legacy/gprs.py). Their firmware is fixed, so they are always allowed.
LEGACY_GPRS_HOSTS = parse_split_str(os.getenv("LEGACY_GPRS_HOSTS", "data-progeo.net,www.data-progeo.net"), ",")
# Requests from inside the compose network / the container itself: prometheus
# scrapes http://progeo-backend:8383/metrics, tools in the container call
# localhost:8383. So DJANGO_ALLOWED_HOSTS only needs the public names.
INTERNAL_HOSTS = ["progeo-backend", "localhost", "127.0.0.1"]
if ALLOWED_HOSTS and "*" not in ALLOWED_HOSTS:
    ALLOWED_HOSTS += [host.strip() for host in LEGACY_GPRS_HOSTS if host.strip()]
    ALLOWED_HOSTS += [host for host in INTERNAL_HOSTS if host not in ALLOWED_HOSTS]

# The fixed uplink address of a node (.env, scripts/setup_uplink_network.sh):
# where no DNS name points to the device, its portal is opened by that address
# - Django answered it with 400 as long as only the DNS names were allowed.
UPLINK_STATIC_IP = (os.getenv("UPLINK_STATIC_IP") or "").strip()
try:
    ipaddress.ip_address(UPLINK_STATIC_IP)
except ValueError:
    # Empty, or a placeholder like 192.168.XX.XX: no host to allow.
    UPLINK_STATIC_IP = ""
if UPLINK_STATIC_IP and ALLOWED_HOSTS and "*" not in ALLOWED_HOSTS and UPLINK_STATIC_IP not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(UPLINK_STATIC_IP)

# ########################################################################
# Server role / feature flags (see django.env.template)
#
# A deployment can act as a ROOT server (full system), a NODE server
# (subordinate, reports to a root server) or both/neither. Mailing and
# measurement evaluation can be switched off per server.
# ########################################################################
# Whether this server is configured as a root server.
PROGEO_CONFIG_IS_ROOT_SERVER = parse_boolean(os.getenv("PROGEO_CONFIG_IS_ROOT_SERVER"))
# Whether this server is configured as a node server.
PROGEO_CONFIG_IS_NODE_SERVER = parse_boolean(os.getenv("PROGEO_CONFIG_IS_NODE_SERVER"))
# IP/hostname of the root server this node reports to; empty when unset.
PROGEO_CONFIG_HAS_ROOT_SERVER = (os.getenv("PROGEO_CONFIG_HAS_ROOT_SERVER") or "").strip()
# Whether mails may be sent (daily reports, disconnect notifications, ...).
PROGEO_CONFIG_ENABLE_MAILING = parse_boolean(os.getenv("PROGEO_CONFIG_ENABLE_MAILING"))
# Whether celery evaluates measurements / raises alarms on this server.
PROGEO_CONFIG_ENABLE_MEASUREMENTS = parse_boolean(os.getenv("PROGEO_CONFIG_ENABLE_MEASUREMENTS"))
# Evaluate every measurement for alarms as soon as it is stored instead of the
# hourly evaluate_measurements beat task (meant for low-traffic servers).
PROGEO_CONFIG_EVALUATE_INSTANTLY = parse_boolean(os.getenv("PROGEO_CONFIG_EVALUATE_INSTANTLY"))
# Periodic celery tasks celery beat must not start (progeo/celery.py), comma
# separated: schedule names ("check-existing-alarms-quarter-hourly"), task
# names ("check_existing_alarms") or "all" - e.g. while split_project_dbs runs.
CELERY_DISABLED_TASKS = [name.strip() for name in os.getenv("CELERY_DISABLED_TASKS", "").split(",") if name.strip()]
# progeo-docker-agent (progeo/docker_agent/): the only container with the
# Docker socket. Empty URL = the backend talks to the local Docker directly
# (development without the agent). The token is DOCKER_AGENT_TOKEN or, as the
# agent creates it, the shared file.
DOCKER_AGENT_URL = (os.getenv("DOCKER_AGENT_URL") or "").strip()
DOCKER_AGENT_TOKEN = (os.getenv("DOCKER_AGENT_TOKEN") or "").strip()
DOCKER_AGENT_TOKEN_FILE = (os.getenv("DOCKER_AGENT_TOKEN_FILE") or "").strip() or "/run/progeo-docker-agent/token"
# Bearer token Prometheus scrapes /metrics with (progeo/metrics.py); empty = /metrics answers 404.
METRICS_TOKEN = (os.getenv("METRICS_TOKEN") or "").strip()

# ########################################################################
# MCP server for AI agents (progeo/mcp/, docs/mcp.md) - staging only, read-only.
# Off unless MCP_ENABLED=1 and MCP_TOKEN_SECRET is set: supervisord's "mcp"
# program then serves /mcp on MCP_PORT (nginx: snippets/mcp.conf).
MCP_TOKEN_SECRET = (os.getenv("MCP_TOKEN_SECRET") or "").strip()
MCP_ENABLED = parse_boolean(os.getenv("MCP_ENABLED", "False")) and bool(MCP_TOKEN_SECRET)
MCP_PORT = parse_int(os.getenv("MCP_PORT", "8400")) or 8400
# Longest lifetime `manage.py mcp_token create --days` may give a token.
MCP_TOKEN_MAX_DAYS = parse_int(os.getenv("MCP_TOKEN_MAX_DAYS", "90")) or 90
# Token ids (`mcp_token list`) that no longer log in - restart "mcp" after a change.
MCP_REVOKED_TOKEN_IDS = set(parse_split_str(os.getenv("MCP_REVOKED_TOKEN_IDS", ""), ","))
# Host headers the MCP endpoint accepts (DNS rebinding protection); empty =
# the plain names of DJANGO_ALLOWED_HOSTS.
MCP_ALLOWED_HOSTS = parse_split_str(os.getenv("MCP_ALLOWED_HOSTS", ""), ",")
# Longest tool answer in characters - agents choke on multi-MB JSON.
MCP_MAX_RESULT_CHARS = parse_int(os.getenv("MCP_MAX_RESULT_CHARS", "200000")) or 200000

# ########################################################################
# Outbound mail / SMS safety (see django.env.template, helper/outbound.py)
#
# Notifications only leave for locations whose notifications staff switched
# on (ProgeoLocation.notifications_disabled, off by default). Unless
# SMS_DRY_RUN=0 / MESSENGER_DRY_RUN=0, SMS / messenger messages (Signal,
# WhatsApp, Matrix) are only logged.
# ########################################################################
SMS_DRY_RUN = parse_boolean(os.getenv("SMS_DRY_RUN", "1"))
MESSENGER_DRY_RUN = parse_boolean(os.getenv("MESSENGER_DRY_RUN", "1"))
# WhatsApp webhook (helper/whatsapp_webhook.py): the verify token Meta sends
# when the callback URL is registered, and the Meta app's secret its event
# posts are signed with. Without the app secret every post is refused.
WHATSAPP_WEBHOOK_VERIFY_TOKEN = (os.getenv("WHATSAPP_WEBHOOK_VERIFY_TOKEN") or "").strip()
WHATSAPP_APP_SECRET = (os.getenv("WHATSAPP_APP_SECRET") or "").strip()
# Envelope sender (Return-Path) - bounces land in this mailbox. Empty = the
# SMTP login (MAIL_USER) when it is an address, else the From address.
MAIL_ENVELOPE_FROM = (os.getenv("MAIL_ENVELOPE_FROM") or "").strip()
# Hard limits - we never mass send. Hitting a global limit trips the
# circuit breaker: all sending stops until staff reset it.
OUTBOUND_LIMITS = {
    "mail_max_recipients": parse_int(os.getenv("MAIL_MAX_RECIPIENTS"), 5),
    "mail_per_recipient_hour": parse_int(os.getenv("MAIL_LIMIT_PER_RECIPIENT_HOUR"), 20),
    "mail_per_recipient_day": parse_int(os.getenv("MAIL_LIMIT_PER_RECIPIENT_DAY"), 100),
    "mail_global_hour": parse_int(os.getenv("MAIL_LIMIT_GLOBAL_HOUR"), 100),
    "sms_per_recipient_hour": parse_int(os.getenv("SMS_LIMIT_PER_RECIPIENT_HOUR"), 3),
    "sms_per_recipient_day": parse_int(os.getenv("SMS_LIMIT_PER_RECIPIENT_DAY"), 10),
    "sms_global_hour": parse_int(os.getenv("SMS_LIMIT_GLOBAL_HOUR"), 20),
    "sms_global_day": parse_int(os.getenv("SMS_LIMIT_GLOBAL_DAY"), 50),
    # Longer SMS are cut to this many segments (160 GSM-7 chars each).
    "sms_max_segments": parse_int(os.getenv("SMS_MAX_SEGMENTS"), 1),
    # Signal / WhatsApp / Matrix together.
    "messenger_per_recipient_hour": parse_int(os.getenv("MESSENGER_LIMIT_PER_RECIPIENT_HOUR"), 10),
    "messenger_per_recipient_day": parse_int(os.getenv("MESSENGER_LIMIT_PER_RECIPIENT_DAY"), 50),
    "messenger_global_hour": parse_int(os.getenv("MESSENGER_LIMIT_GLOBAL_HOUR"), 50),
    "messenger_global_day": parse_int(os.getenv("MESSENGER_LIMIT_GLOBAL_DAY"), 200),
}
# Mails triggered by requests (alarms of instantly evaluated uploads, access
# requests, login links) are handed to celery so the request never waits on
# SMTP; inside celery tasks they are sent right away.
OUTBOUND_ASYNC = parse_boolean(os.getenv("OUTBOUND_ASYNC", "1"))
# Users/profiles/accounts are copied into every project database after a save
# (helper/project_db_signals.py) - in celery, not in the request.
PROJECT_DB_MIRROR_ASYNC = parse_boolean(os.getenv("PROJECT_DB_MIRROR_ASYNC", "1"))
# Alarms older than MAX_AGE (backfills, re-evaluations) notify nobody.
ALARM_NOTIFY_MAX_AGE_HOURS = parse_int(os.getenv("ALARM_NOTIFY_MAX_AGE_HOURS"), 6)
# Staged notifications (helper/notification_cases.py, docs/notifications.md).
# Offline mails (first notice, reminders, "wieder online") only go out
# between these hours (Europe/Berlin) - alarms at any time.
NOTIFY_WINDOW_START_HOUR = parse_int(os.getenv("NOTIFY_WINDOW_START_HOUR"), 9)
NOTIFY_WINDOW_END_HOUR = parse_int(os.getenv("NOTIFY_WINDOW_END_HOUR"), 22)
# A device counts as offline once its last sign of life is older than two
# send intervals (+ grace) AND at least this many hours.
NOTIFY_OFFLINE_AFTER_HOURS = parse_int(os.getenv("NOTIFY_OFFLINE_AFTER_HOURS"), 6)
# Devices silent for longer than this when first seen offline (dismantled
# systems) open no case.
NOTIFY_OFFLINE_IGNORE_AFTER_DAYS = parse_int(os.getenv("NOTIFY_OFFLINE_IGNORE_AFTER_DAYS"), 60)
# Offline stages: days after the case opened (at the window start) for
# stage 1 (notice), 2 (reminder), 3 (reminder + Objektleitung), 4 (escalation).
NOTIFY_OFFLINE_STAGE_DAYS = [
    parse_int(value, 0) for value in os.getenv("NOTIFY_OFFLINE_STAGE_DAYS", "0,3,7,14").split(",")
]
# Alarm stages: hours after the alarm for stage 1 (now), 2 (reminder) and
# 3 (reminder + Objektleitung + escalation) - until it is acknowledged.
NOTIFY_ALARM_STAGE_HOURS = [
    parse_int(value, 0) for value in os.getenv("NOTIFY_ALARM_STAGE_HOURS", "0,4,24").split(",")
]
# A device must be back this long before a case closes as "wieder online".
NOTIFY_ONLINE_STABLE_HOURS = parse_int(os.getenv("NOTIFY_ONLINE_STABLE_HOURS"), 2)
# Offline again within this many hours after closing: the case is reopened
# at its stage instead of starting over with a first notice.
NOTIFY_REOPEN_HOURS = parse_int(os.getenv("NOTIFY_REOPEN_HOURS"), 48)
# At most one "wieder online" mail per location within this many days.
NOTIFY_ONLINE_MAIL_COOLDOWN_DAYS = parse_int(os.getenv("NOTIFY_ONLINE_MAIL_COOLDOWN_DAYS"), 7)
# Share of OUTBOUND_LIMITS["mail_global_hour"] the offline mails may use -
# the rest stays free for alarms, login links, ... (the breaker must not trip).
NOTIFY_OFFLINE_MAIL_SHARE = float(os.getenv("NOTIFY_OFFLINE_MAIL_SHARE", "0.5"))
# Ack/unsubscribe links in the mails stay valid this many days.
NOTIFY_LINK_DAYS = parse_int(os.getenv("NOTIFY_LINK_DAYS"), 60)
# Daily digest of escalations, unreachable cases and unsubscribes for staff
# (besides the Objektleitung of the locations).
NOTIFY_STAFF_ADDRESS = (os.getenv("NOTIFY_STAFF_ADDRESS") or "kontakt@progeo.com").strip()
# One-time links (helper/login_links.py).
MAGIC_LINK_LOGIN_MINUTES = parse_int(os.getenv("MAGIC_LINK_LOGIN_MINUTES"), 15)
MAGIC_LINK_INVITE_HOURS = parse_int(os.getenv("MAGIC_LINK_INVITE_HOURS"), 72)
# Saving a location with a changed address looks its position up again
# (Nominatim) - LocationViewSet.perform_update.
GEOCODE_ON_SAVE = parse_boolean(os.getenv("GEOCODE_ON_SAVE", "true"))
# Invitations by email from the Rechte tab (LocationViewSet.access_invite):
# at most this many per inviting user and hour.
ACCESS_INVITES_PER_HOUR = parse_int(os.getenv("ACCESS_INVITES_PER_HOUR"), 20)
# One-time migration campaign (helper/migration_invites.py, manage.py
# migration_invites): the info mail with a "set your password" link to the
# users of the old platform. Sending only while ENABLED - switch it off once
# the campaign is done (the links mailed stay valid for MIGRATION_INVITE_DAYS).
MIGRATION_INVITES_ENABLED = parse_boolean(os.getenv("MIGRATION_INVITES_ENABLED", "0"))
MIGRATION_INVITE_DAYS = parse_int(os.getenv("MIGRATION_INVITE_DAYS"), 21)
# Leaves room in the global mail limit (MAIL_LIMIT_GLOBAL_HOUR) for alarms.
MIGRATION_INVITES_PER_HOUR = parse_int(os.getenv("MIGRATION_INVITES_PER_HOUR"), 40)
# The Dragino NB-IoT import (helper/dragino_ingest.py sync, every 10 min):
# reads what the old receiver appended to dragino.txt. Off until the sensors
# are registered (manage.py dragino), so nothing lands in placeholders first.
DRAGINO_IMPORT_ENABLED = parse_boolean(os.getenv("DRAGINO_IMPORT_ENABLED", "0"))
# Their alarms (helper/dragino_alarms.py), from ten months of real data:
# wetness (IDC) above this - dry sensors leak up to 0.5 mA, a wet one sent
# 4-21 mA; the default of sensors without their own (registry
# wet_threshold_ma). Battery low below this (normal 3.45-3.67 V, a failing
# one 3.36 V). They send every 12 h and often skip one or two: shown as
# offline after SILENT_HINT_HOURS, an offline case (mails) after
# SILENT_ALARM_HOURS.
DRAGINO_WET_THRESHOLD_MA = parse_float(os.getenv("DRAGINO_WET_THRESHOLD_MA"), 1.0)
DRAGINO_BATTERY_LOW_V = parse_float(os.getenv("DRAGINO_BATTERY_LOW_V"), 3.40)
DRAGINO_SILENT_HINT_HOURS = parse_int(os.getenv("DRAGINO_SILENT_HINT_HOURS"), 48)
DRAGINO_SILENT_ALARM_HOURS = parse_int(os.getenv("DRAGINO_SILENT_ALARM_HOURS"), 72)
ACCESS_REQUEST_VERIFY_HOURS = parse_int(os.getenv("ACCESS_REQUEST_VERIFY_HOURS"), 48)
# Login links for staff/superusers: off - a mailbox must not be an admin login.
MAGIC_LINK_ALLOW_STAFF = parse_boolean(os.getenv("MAGIC_LINK_ALLOW_STAFF", "0"))
# Login by drawing a pattern (helper/pattern_login.py): off. The pattern alone
# signs a user in - only for installations where security is not the first
# concern (a touch display on site). Never for users with 2FA.
PATTERN_LOGIN_ENABLED = parse_boolean(os.getenv("PATTERN_LOGIN_ENABLED", "0"))
# Patterns for staff/superusers: off - a pattern must not be an admin login.
PATTERN_LOGIN_ALLOW_STAFF = parse_boolean(os.getenv("PATTERN_LOGIN_ALLOW_STAFF", "0"))
# Password reset links (helper/password_reset.py) - only for users with 2FA.
PASSWORD_RESET_MINUTES = parse_int(os.getenv("PASSWORD_RESET_MINUTES"), 30)
# Failed password/2FA checks before a login name / client IP is locked for
# 15 minutes (helper/login_throttle.py).
LOGIN_MAX_FAILURES_PER_NAME = parse_int(os.getenv("LOGIN_MAX_FAILURES_PER_NAME"), 10)
LOGIN_MAX_FAILURES_PER_IP = parse_int(os.getenv("LOGIN_MAX_FAILURES_PER_IP"), 50)
# Before that, per login name: this many failures are free, then the next
# attempt waits BASE seconds since the last failure, doubling per further
# failure up to MAX (2, 4, 8, ... 300 s).
LOGIN_BACKOFF_FREE_FAILURES = parse_int(os.getenv("LOGIN_BACKOFF_FREE_FAILURES"), 3)
LOGIN_BACKOFF_BASE_SECONDS = parse_int(os.getenv("LOGIN_BACKOFF_BASE_SECONDS"), 2)
LOGIN_BACKOFF_MAX_SECONDS = parse_int(os.getenv("LOGIN_BACKOFF_MAX_SECONDS"), 300)
# DRF tokens of /auth/login/ (ExpiringTokenAuthentication); 0 = no expiry.
DRF_TOKEN_MAX_AGE_DAYS = parse_int(os.getenv("DRF_TOKEN_MAX_AGE_DAYS"), 30)
# JWT refresh tokens of /api/token/ (rotated on every refresh): how long a
# client - the mobile app above all - stays logged in without being used.
JWT_REFRESH_TOKEN_DAYS = max(1, parse_int(os.getenv("JWT_REFRESH_TOKEN_DAYS"), 1))
# POST /v1/device/sample/query/: the transfer token belongs in the body (field
# "token") or the Authorization header. Senders that still put it in the URL
# (?token=, lands in access logs) are accepted and logged as such until this
# is 0 - switch off once the log shows none (authentication.BodyTransferTokenAuthentication).
LEGACY_QUERY_URL_TOKEN = parse_boolean(os.getenv("LEGACY_QUERY_URL_TOKEN", "1"))
# Two-factor authentication (helper/two_factor.py): the name authenticator
# apps show, and whether staff/superusers must set it up before they can use
# the portal (TwoFactorRequiredMiddleware) - switch on once staff know.
TWO_FACTOR_ISSUER = os.getenv("TWO_FACTOR_ISSUER", "ProGeo")
# Encrypts the stored 2FA keys; empty = derived from SECRET_KEY. Set it once and
# keep it - changing it (or SECRET_KEY without it) invalidates every 2FA device,
# unless scripts/rotate_secrets.sh changes it (re-encrypts them).
TWO_FACTOR_ENCRYPTION_KEY = os.getenv("TWO_FACTOR_ENCRYPTION_KEY", "")
# The same for the device commands' payloads/results (helper/device_commands.py).
DEVICE_COMMAND_ENCRYPTION_KEY = os.getenv("DEVICE_COMMAND_ENCRYPTION_KEY", "")
# The same for the LUA Flasher's router credentials, device profiles and router
# backups (progeo/flasher/crypto.py).
FLASHER_ENCRYPTION_KEY = os.getenv("FLASHER_ENCRYPTION_KEY", "")
# The same for the secrets of the interface config - SMTP/Esendex passwords,
# messenger tokens, the white-label owners' SMTP logins (helper/config_secrets.py).
INTERFACE_ENCRYPTION_KEY = os.getenv("INTERFACE_ENCRYPTION_KEY", "")
TWO_FACTOR_REQUIRED_FOR_STAFF = parse_boolean(os.getenv("TWO_FACTOR_REQUIRED_FOR_STAFF", "0"))
# Usage analysis of normal users (helper/activity.py, ProgeoActivity): page
# views, their duration, clicks, logins - only with the user's consent
# ("statistics"), never for staff/superusers. Off unless switched on (see
# .env.template); the events are deleted after ACTIVITY_RETENTION_DAYS.
ACTIVITY_TRACKING_ENABLED = parse_boolean(os.getenv("ACTIVITY_TRACKING_ENABLED", "0"))
ACTIVITY_RETENTION_DAYS = max(1, parse_int(os.getenv("ACTIVITY_RETENTION_DAYS"), 180))
# Who is told about new access requests; empty = DJANGO_SUPERUSER_EMAIL.
ACCESS_REQUEST_NOTIFY = (os.getenv("ACCESS_REQUEST_NOTIFY") or os.getenv("DJANGO_SUPERUSER_EMAIL") or "").strip()
# Bounce mailbox (helper/bounces.py); user/password default to the SMTP login.
BOUNCE_IMAP_HOST = (os.getenv("BOUNCE_IMAP_HOST") or "").strip()
BOUNCE_IMAP_PORT = parse_int(os.getenv("BOUNCE_IMAP_PORT"), 993)
BOUNCE_IMAP_USER = (os.getenv("BOUNCE_IMAP_USER") or "").strip()
BOUNCE_IMAP_PASSWORD = os.getenv("BOUNCE_IMAP_PASSWORD") or ""
BOUNCE_IMAP_FOLDER = (os.getenv("BOUNCE_IMAP_FOLDER") or "INBOX").strip()
BOUNCE_IMAP_PROCESSED_FOLDER = (os.getenv("BOUNCE_IMAP_PROCESSED_FOLDER") or "progeo-bounces").strip()

# Open-Meteo, outdoor climate of the measure-event detector (helper/outdoor_climate.py):
# with an API key (commercial tier) the customer endpoints are asked and every request
# carries the key; the base URLs override the endpoints (empty: the free ones without key,
# customer-api / customer-archive-api.open-meteo.com with one) - see django.env.template.
OPEN_METEO_API_KEY = (os.getenv("OPEN_METEO_API_KEY") or "").strip()
OPEN_METEO_BASE_URL = (os.getenv("OPEN_METEO_BASE_URL") or "").strip()
OPEN_METEO_ARCHIVE_URL = (os.getenv("OPEN_METEO_ARCHIVE_URL") or "").strip()

# Airtable (pyairtable) integration - see django.env.template. The API key is
# a placeholder until a real personal access token is configured.
AIRTABLE_API_KEY = (os.getenv("AIRTABLE_API_KEY") or "").strip()
AIRTABLE_BASE_ID = (os.getenv("AIRTABLE_BASE_ID") or "").strip()
AIRTABLE_PROJECTS_TABLE = (os.getenv("AIRTABLE_PROJECTS_TABLE") or "Projects").strip()
AIRTABLE_DOCUMENTS_TABLE = (os.getenv("AIRTABLE_DOCUMENTS_TABLE") or "Dokumente").strip()
# helper/airtable_device_configs.py: the config of every device confirmed on
# "Gerät hinzufügen" goes as a JSON file into the documents table, linked to
# its project, with this Dokumententyp (0 switches the upload off).
AIRTABLE_DEVICE_CONFIGS = parse_boolean(os.getenv("AIRTABLE_DEVICE_CONFIGS", "1"))
AIRTABLE_DEVICE_CONFIG_TYPE = (os.getenv("AIRTABLE_DEVICE_CONFIG_TYPE") or "Gerätekonfiguration").strip()
# manuSensor (werk/manusensor.py): the factory's sensor table, and the table
# every site measurement is copied to (linked to its "dm Sensoren" row).
AIRTABLE_DM_SENSORS_TABLE = (os.getenv("AIRTABLE_DM_SENSORS_TABLE") or "dm Sensoren").strip()
# The production orders of the dm sensors: the projects the staff page offers
# to import "dm Sensoren" from (werk/airtable_dm_sensors.py).
AIRTABLE_DM_ORDERS_TABLE = (os.getenv("AIRTABLE_DM_ORDERS_TABLE") or "PA: dm").strip()
AIRTABLE_SITE_MEASUREMENTS_TABLE = (os.getenv("AIRTABLE_SITE_MEASUREMENTS_TABLE") or "Baustellenmessungen").strip()
# |ΔR| to R_Werk (percent) up to which a site measurement is "ok".
MANUSENSOR_TOLERANCE_PERCENT = float(os.getenv("MANUSENSOR_TOLERANCE_PERCENT") or 5.0)
# werk/dm_orders.py: how long (s) the answers from AIRTABLE_DM_ORDERS_TABLE
# are cached (Airtable allows 5 requests/s per base; 0 = not cached).
MANUSENSOR_ORDERS_CACHE_SECONDS = int(os.getenv("MANUSENSOR_ORDERS_CACHE_SECONDS") or 60)
# The staff overview /staff/production/ keeps its Airtable reads this long
# (s), never shorter than the value above (dm_orders.overview_cache_seconds).
PRODUCTION_OVERVIEW_CACHE_SECONDS = int(os.getenv("PRODUCTION_OVERVIEW_CACHE_SECONDS") or 300)

# helper/login_warmup.py: after a login the user's favorite locations are
# loaded in the background (Celery), at most once per interval per user.
LOGIN_WARMUP_ENABLED = parse_boolean(os.getenv("LOGIN_WARMUP_ENABLED", "1"))
LOGIN_WARMUP_INTERVAL_SECONDS = int(os.getenv("LOGIN_WARMUP_INTERVAL_SECONDS") or 600)
# Started this long after the login: the page it opens is answered first.
LOGIN_WARMUP_DELAY_SECONDS = int(os.getenv("LOGIN_WARMUP_DELAY_SECONDS") or 3)
# werk/werk_users.py: the factory workers' table and its "gets an account" box.
AIRTABLE_RESOURCES_TABLE = (os.getenv("AIRTABLE_RESOURCES_TABLE") or "Ressourcen").strip()
AIRTABLE_RESOURCES_WERK_FIELD = (os.getenv("AIRTABLE_RESOURCES_WERK_FIELD") or "Werk-App").strip()
# Field of the projects table that manage.py lageplan_resolution --airtable
# writes the grade of a low-res Lageplan into (a text field, created by hand).
AIRTABLE_LAGEPLAN_RESOLUTION_FIELD = (
    os.getenv("AIRTABLE_LAGEPLAN_RESOLUTION_FIELD") or "Lageplan Auflösung"
).strip()
# Detect the heat limitations (building outlines) of a Lageplan automatically
# after an upload, a CAD import, a placement or an alignment
# (helper/auto_heat_limits.py) - celery task, hand-made areas are kept.
AUTO_HEAT_LIMITATIONS = parse_boolean(os.getenv("AUTO_HEAT_LIMITATIONS", "1"))
# helper/readiness_qa.py: a location a staff member changed is checked again
# a few seconds later (celery) - fixes reach the scoreboard right away.
READINESS_AUTO_RECHECK = parse_boolean(os.getenv("READINESS_AUTO_RECHECK", "1"))

# Origin the provisioned controllers send their samples to (control.url of the
# config, helper/device_provisioning.py) - on a local dev system e.g. the LAN
# address of the backend. A node server's devices send to the node (which
# relays to the root) over its own controller hotspot (scripts/setup_wifi.sh):
# its fixed address CONTROLLER_IP, whatever address the node has upstream.
CONTROLLER_IP = (os.getenv("CONTROLLER_IP") or "").strip() or "192.168.161.1"
_node_sample_url = f"{(os.getenv('PROTOCOL') or '').strip() or 'https'}://{CONTROLLER_IP}"
DEVICE_SAMPLE_BASE_URL = (os.getenv("DEVICE_SAMPLE_BASE_URL") or "").strip().rstrip("/") or (
    _node_sample_url if PROGEO_CONFIG_IS_NODE_SERVER else "https://api.progeo.com"
)
# The devices post to that host - a bare address (https://192.168.161.1) that
# DJANGO_ALLOWED_HOSTS does not list.
_sample_host = urlsplit(DEVICE_SAMPLE_BASE_URL).hostname if DEVICE_SAMPLE_BASE_URL else None
if _sample_host and ALLOWED_HOSTS and "*" not in ALLOWED_HOSTS and _sample_host not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(_sample_host)

PRETTY_DATE_FORMAT = "%d.%m.%Y, %H:%M"
DATETIME_FORMAT = PRETTY_DATE_FORMAT

# Application definition
INSTALLED_APPS = [
    "daphne",

    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    # ArrayField (ProgeoMeasurement.eigenpotenzial / wirkpotenzial).
    "django.contrib.postgres",

    "rest_framework",
    "rest_framework.authtoken",
    "rest_framework_simplejwt",
    "rest_framework_simplejwt.token_blacklist",
    # The portal as OpenID Connect provider for our Matrix server (progeo/oidc.py).
    "oauth2_provider",

    "dbbackup",
    "corsheaders",

    "channels",
    "django_celery_results",

    "colorfield",
    "progeo",
]
# The Werk module (progeo/werk): ProGeo's factory data linked with Airtable -
# manuSensor app, factory values, production record. Off unless django.env
# sets WERK_ENABLED=1: then its models, /v1/werk/ routes, admin pages and
# celery tasks are loaded ("default" only - progeo/router.py).
WERK_ENABLED = parse_boolean(os.getenv("WERK_ENABLED", "0"))
if WERK_ENABLED:
    INSTALLED_APPS.append("progeo.werk")
# The LUA Flasher module (progeo/flasher, docs/specs/lua_flasher.md): the routers and
# device profiles of the Android app "LUA Flasher". Off unless django.env sets
# FLASHER_ENABLED=1: then its models, /v1/flasher/ routes and admin pages are
# loaded ("default" only - progeo/router.py).
FLASHER_ENABLED = parse_boolean(os.getenv("FLASHER_ENABLED", "0"))
if FLASHER_ENABLED:
    INSTALLED_APPS.append("progeo.flasher")
# The password manager (progeo/vault, docs/specs/password_manager.md): vaults of
# credentials, shared by role, encrypted in the users' clients - the server
# stores ciphertext only. Off unless django.env sets VAULT_ENABLED=1: then its
# models, /v1/vault/ routes and admin pages are loaded ("default" only -
# progeo/router.py).
VAULT_ENABLED = parse_boolean(os.getenv("VAULT_ENABLED", "0"))
if VAULT_ENABLED:
    INSTALLED_APPS.append("progeo.vault")
# Only for users with a confirmed second factor (helper/two_factor.py).
VAULT_REQUIRE_2FA = parse_boolean(os.getenv("VAULT_REQUIRE_2FA", "1"))
# An unlocked vault locks itself after this many seconds without a request,
# and at the latest after MAX (progeo/vault/keys.py).
VAULT_SESSION_IDLE_SECONDS = parse_int(os.getenv("VAULT_SESSION_IDLE_SECONDS"), 15 * 60)
VAULT_SESSION_MAX_SECONDS = parse_int(os.getenv("VAULT_SESSION_MAX_SECONDS"), 8 * 3600)
# Wrong master passwords: FREE without waiting, then 2, 4, 8, ... seconds
# (at most 300) between tries; after MAX the keyset is locked for LOCK seconds.
VAULT_UNLOCK_FREE_FAILURES = parse_int(os.getenv("VAULT_UNLOCK_FREE_FAILURES"), 3)
VAULT_UNLOCK_MAX_FAILURES = parse_int(os.getenv("VAULT_UNLOCK_MAX_FAILURES"), 10)
VAULT_UNLOCK_LOCK_SECONDS = parse_int(os.getenv("VAULT_UNLOCK_LOCK_SECONDS"), 15 * 60)
# The least a client's Argon2id must cost (progeo/vault/policy.py) - weaker
# parameters are refused. OWASP's floor: 19 MiB, 2 passes.
VAULT_KDF_MIN_MEMORY_KIB = parse_int(os.getenv("VAULT_KDF_MIN_MEMORY_KIB"), 19456)
VAULT_KDF_MIN_ITERATIONS = parse_int(os.getenv("VAULT_KDF_MIN_ITERATIONS"), 2)
VAULT_MAX_ITEMS_PER_VAULT = parse_int(os.getenv("VAULT_MAX_ITEMS_PER_VAULT"), 5000)
# Alarm (progeo/vault/activity.py): one user fetches the secrets of ITEMS
# different items within SECONDS - 0 items = no such alarm. An alarm (this
# one, or a fetched decoy item) ends the user's unlocked sessions unless
# VAULT_ALARM_LOCKS=0.
VAULT_BULK_READ_ITEMS = parse_int(os.getenv("VAULT_BULK_READ_ITEMS"), 20)
VAULT_BULK_READ_SECONDS = parse_int(os.getenv("VAULT_BULK_READ_SECONDS"), 10 * 60)
VAULT_ALARM_LOCKS = parse_boolean(os.getenv("VAULT_ALARM_LOCKS", "1"))
# The HMAC key of the audit log's hash chain (progeo/vault/audit.py); empty =
# derived from SECRET_KEY. Set it once and keep it: after a change the older
# entries verify only with the old value (manage.py vault_audit_verify
# --old-keys-file).
VAULT_AUDIT_KEY = os.getenv("VAULT_AUDIT_KEY", "")

# The debug toolbar shows SQL, settings and headers: only with DEBUG on.
if DEBUG:
    INSTALLED_APPS.append("debug_toolbar")

MIDDLEWARE = [
    # First: the measured duration covers every other middleware, and it
    # answers /metrics before SecurityMiddleware and the host check.
    "progeo.metrics.MetricsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "debug_toolbar.middleware.DebugToolbarMiddleware",
    "progeo.middlewares.AdminGetParamMiddleware",
    "progeo.middlewares.DemoReadOnlyMiddleware",
    "progeo.middlewares.PendingAccessMiddleware",
    "progeo.middlewares.ImpersonationMiddleware",
    "progeo.middlewares.TwoFactorRequiredMiddleware",
    "progeo.middlewares.ReadinessTouchMiddleware",
    "progeo.middlewares.PermissionVersionMiddleware",
]
if not DEBUG:
    MIDDLEWARE.remove("debug_toolbar.middleware.DebugToolbarMiddleware")

DEBUG_TOOLBAR_CONFIG = {
    "SHOW_TOOLBAR_CALLBACK": "progeo.debug.show_toolbar",
    "DISABLE_PANELS": {}
}

DEBUG_TOOLBAR_PANELS = [
    'debug_toolbar.panels.timer.TimerPanel',
    # The toolbar's history panel, without its 500 on an ASGI request whose body is closed.
    'progeo.debug.HistoryPanel',
    #'debug_toolbar.panels.versions.VersionsPanel',
    #'debug_toolbar.panels.settings.SettingsPanel',
    #'debug_toolbar.panels.headers.HeadersPanel',
    'debug_toolbar.panels.request.RequestPanel',
    'debug_toolbar.panels.sql.SQLPanel',
    'debug_toolbar.panels.templates.TemplatesPanel',
    'debug_toolbar.panels.cache.CachePanel',
    'debug_toolbar.panels.signals.SignalsPanel',
    #'debug_toolbar.panels.redirects.RedirectsPanel',
    #'debug_toolbar.panels.profiling.ProfilingPanel',
]

# DRF and simplejwt: one definition for production and tests (progeo/drf_config.py).
REST_FRAMEWORK = drf_config.rest_framework(PRETTY_DATE_FORMAT)
SIMPLE_JWT = drf_config.simple_jwt(
    # Unset: SECRET_KEY, like simplejwt's own default (None would fail on every login).
    signing_key=os.getenv("SIGNING_KEY") or SECRET_KEY,
    verifying_key=os.getenv("VERIFYING_KEY", None),
    refresh_token_days=JWT_REFRESH_TOKEN_DAYS,
)

# ########################################################################
# Our Matrix server (compose profile "messenger", docker/matrix/README.md)
#
# The portal is the OpenID Connect provider of its Matrix Authentication
# Service: users sign in to the chat apps with their portal login. Off
# without a signing key (openssl genrsa -out secrets/oidc/private.pem 4096)
# or issuer.
# ########################################################################
MATRIX_DOMAIN = (os.getenv("MATRIX_DOMAIN") or "").strip()
MATRIX_AUTH_DOMAIN = (os.getenv("MATRIX_AUTH_DOMAIN") or "").strip()
PORTAL_OIDC_ISSUER = (os.getenv("PORTAL_OIDC_ISSUER") or "").strip().rstrip("/")
PORTAL_OIDC_KEY_FILE = (os.getenv("PORTAL_OIDC_KEY_FILE") or "/etc/progeo/oidc/private.pem").strip()
try:
    PORTAL_OIDC_PRIVATE_KEY = Path(PORTAL_OIDC_KEY_FILE).read_text()
except OSError as _oidc_error:
    PORTAL_OIDC_PRIVATE_KEY = ""
    if PORTAL_OIDC_ISSUER:
        # Without the key /auth/oidc/ isn't routed - MAS then only sees a 404.
        # print, not a log helper: LOGGING is not configured while the settings are imported.
        import sys

        print(f"PORTAL_OIDC_ISSUER is set, but the signing key {PORTAL_OIDC_KEY_FILE} can't be read "
              f"({_oidc_error.strerror}) - the chat login is off", file=sys.stderr)
PORTAL_OIDC_ENABLED = bool(PORTAL_OIDC_ISSUER and PORTAL_OIDC_PRIVATE_KEY)
# The portal's client for MAS's admin API: a deleted/deactivated portal user's
# chat account follows (helper/matrix_accounts.py). Empty = it doesn't.
MATRIX_MAS_ADMIN_SECRET = (os.getenv("MATRIX_MAS_ADMIN_SECRET") or "").strip()
# Validity of the chat login QR code in Mein Konto (helper/matrix_accounts.create_qr_login).
MATRIX_QR_LOGIN_MINUTES = parse_int(os.getenv("MATRIX_QR_LOGIN_MINUTES"), 10)
# One definition for production and tests (progeo/oauth2_bcp.py).
OAUTH2_PROVIDER = oauth2_bcp.oauth2_provider(
    enabled=PORTAL_OIDC_ENABLED,
    private_key=PORTAL_OIDC_PRIVATE_KEY,
    issuer=PORTAL_OIDC_ISSUER,
)

ROOT_URLCONF = "progeo.urls"
ASGI_APPLICATION = "progeo.routing.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        # Before the apps' templates: progeo comes after django.contrib.admin in
        # INSTALLED_APPS, so its admin/base_site.html (database dropdown) would lose.
        "DIRS": [BASE_DIR / "progeo" / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

# Database
# https://docs.djangoproject.com/en/6.1/ref/settings/#databases
DJANGO_DATABASES = parse_split_str(os.getenv("DJANGO_DATABASES", ""), ";")
if len(DJANGO_DATABASES) == 0:
    flog("DJANGO_DATABASES is empty")

# Names the process in pg_stat_activity / ps on the database server (e.g.
# "progeo manage.py split_project_dbs", "progeo celery worker"), so it shows
# who holds the connections. Project databases copy it from "default".
_process_words = [os.path.basename(sys.argv[0]), *(arg for arg in sys.argv[1:] if not arg.startswith("-"))]
DB_APPLICATION_NAME = " ".join(["progeo", *_process_words[:3]])[:63]  # Postgres keeps 63 bytes

dyn_dbs = {}
for db in DJANGO_DATABASES:
    dyn_dbs.update({db: {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": db,
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST"),
        "PORT": os.getenv("POSTGRES_PORT"),
        "OPTIONS": {"application_name": DB_APPLICATION_NAME},
    }})

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.getenv("POSTGRES_DB"),
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST"),
        "PORT": os.getenv("POSTGRES_PORT"),
        "OPTIONS": {"application_name": DB_APPLICATION_NAME},
    },
    **dyn_dbs
}

# Own database of the public demo (demo_account command, /v1/demo/): the demo
# account, its locations and generated data live there completely, so demo
# rows never show up between customer data. Same server and credentials as
# "default". Not listed in DATABASES on purpose: like the project databases
# it is registered only once it exists (helper/project_dbs.py:
# register_demo_db), so commands looping over DATABASES don't fail on a
# system where it was never created. prepare_databases, adv_migrate and
# demo_account create and migrate it.
DEMO_DATABASE = os.getenv("DEMO_DATABASE", "demo")

# Per-project databases (progeo/helper/project_dbs.py): one database per
# project, named "<PROJECT_DB_PREFIX><project_id>" or "<PROJECT_DB_PREFIX>unknown"
# (locations without project_id). The prefix is empty by default.
# PROJECT_DB_SPLIT routes the project models there - only switch it on after
# `split_project_dbs` copied the data. PROJECT_DB_STRICT raises on project-model
# queries without a project instead of falling back to default.
PROJECT_DB_PREFIX = os.getenv("PROJECT_DB_PREFIX", "")
PROJECT_DB_SPLIT = parse_boolean(os.getenv("PROJECT_DB_SPLIT", "False"))
PROJECT_DB_STRICT = parse_boolean(os.getenv("PROJECT_DB_STRICT", "False"))
# Threads for views spanning many project databases (project_dbs.map_databases);
# each holds its own connection while it runs.
PROJECT_DB_WORKERS = parse_int(os.getenv("PROJECT_DB_WORKERS"), 8)
# Processes migrating the databases in parallel (prepare_databases on every
# deploy/start, adv_migrate); unset = the CPU count, at most 8. Each holds a
# connection to its database (+ "default") and is a full Django process (RAM).
PROJECT_DB_MIGRATE_WORKERS = parse_int(os.getenv("PROJECT_DB_MIGRATE_WORKERS"), None)

DATABASE_ROUTERS = [
    "progeo.router.DemoRouter",
    "progeo.router.ProjectRouter",
    "progeo.router.AccountRouter",
]

AUTHENTICATION_BACKENDS = [
    # Login with the email address only. No plain ModelBackend behind it:
    # it would let the username in again (its permission checks are inherited).
    "progeo.authentication.CaseInsensitiveEmailBackend",
]

# Password validation
# https://docs.djangoproject.com/en/6.1/ref/settings/#auth-password-validators

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

PROTOCOL = os.getenv("PROTOCOL", "http")

_raw_allowed_origins = parse_split_str(os.getenv("ALLOWED_ORIGINS", ""), ",")
CORS_ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in _raw_allowed_origins
    if origin.strip() and "@" not in origin
]
# Any origin on this machine or the LAN may send credentialed requests - for
# the Vite dev server (another port than the backend). The docker frontend
# calls the backend same-origin and needs none of this, so it is off unless
# DEBUG; CORS_ALLOW_LOCAL_ORIGINS=1 forces it on.
CORS_ALLOW_LOCAL_ORIGINS = parse_boolean(os.getenv("CORS_ALLOW_LOCAL_ORIGINS", str(DEBUG)))
CORS_ALLOWED_ORIGIN_REGEXES = [
    r"^https?://localhost(?::\d+)?$",
    r"^https?://127\.0\.0\.1(?::\d+)?$",
    r"^https?://0\.0\.0\.0(?::\d+)?$",
    r"^https?://192\.168\.\d{1,3}\.\d{1,3}(?::\d+)?$"
] if CORS_ALLOW_LOCAL_ORIGINS else []

CSRF_COOKIE_NAME = "csrftoken"
# Exact origins only: Django compares these as strings, regexes never match.
CSRF_TRUSTED_ORIGINS = list(CORS_ALLOWED_ORIGINS)
CORS_ALLOW_CREDENTIALS = True
# The frontend reads it from every answer (helper/permission_version.py).
CORS_EXPOSE_HEADERS = ["X-Permissions-Version"]
# What a page of an allowed origin may send besides the usual headers: the
# token of an unlocked vault (progeo/vault/keys.py) - without it the browser
# refuses every request of the password manager from the frontend's origin.
CORS_ALLOW_HEADERS = (*cors_default_headers, "x-vault-session")
# CSRF_USE_SESSIONS = True

DEFAULT_AUTO_FIELD = "django.db.models.AutoField"

REDIS_HOST = os.getenv("REDIS_HOST", "localhost")
REDIS_PORT = os.getenv("REDIS_PORT", "6379")
REDIS_PASSWORD = os.getenv("REDIS_PASSWORD", "")
# Percent-encoded (as in progeo/celery.py): a "?", "#", "/" or "@" in the
# password otherwise ends the URL's host part early - cache and channel layer
# then fail with "Port could not be cast to integer value".
REDIS_AUTH = f":{quote(REDIS_PASSWORD, safe='')}@" if REDIS_PASSWORD else ""
# Redis databases: 0 Celery broker, 1 the Django cache, 2 the channel layer,
# 3 Celery results (progeo/celery.py). cache.clear() (manage.py clear_cache)
# is FLUSHDB of database 1 and must drop nothing but cached answers.
REDIS_URL = f"redis://{REDIS_AUTH}{REDIS_HOST}:{REDIS_PORT}/1"
CHANNEL_LAYER_REDIS_URL = f"redis://{REDIS_AUTH}{REDIS_HOST}:{REDIS_PORT}/2"

# The channel layer's connections wait for messages with a blocking read of
# up to 5 s (channels_redis RedisChannelLayer.brpop_timeout); redis-py 8
# gives every connection a 5 s read timeout by default - an idle websocket
# then dies with "TimeoutError: Timeout reading from progeo-redis:6379".
# The read timeout must stay well above that wait.
CHANNEL_LAYER_SOCKET_TIMEOUT = 30
CHANNEL_LAYER_HOST = {
    "address": CHANNEL_LAYER_REDIS_URL,
    "socket_timeout": CHANNEL_LAYER_SOCKET_TIMEOUT,
    "socket_connect_timeout": 5,
}

CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_redis.core.RedisChannelLayer",
        "CONFIG": {
            "hosts": [CHANNEL_LAYER_HOST],
            # Default: a day. A member whose process died without leaving the
            # group (restart, killed worker) is dropped after an hour; live
            # consumers join again every GROUP_REFRESH_SECONDS (consumer.py).
            "group_expiry": 60 * 60,
        },
    },
}

CACHES = {
    "default": {
        "BACKEND": "django_redis.cache.RedisCache",
        "LOCATION": REDIS_URL,
        "OPTIONS": {
            "CLIENT_CLASS": "django_redis.client.DefaultClient",
        }
    }
}

# Internationalization
# https://docs.djangoproject.com/en/6.1/topics/i18n/

LANGUAGE_CODE = "de-DE"
TIME_ZONE = "Europe/Berlin"
USE_TZ = False
USE_I18N = False

# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/6.1/howto/static-files/

STATIC_ROOT = os.path.join(BASE_DIR, "static")
STATIC_URL = "/static/"

MEDIA_ROOT = os.path.join(BASE_DIR, "media")
MEDIA_HIDDEN = os.path.join(BASE_DIR, "media", "hidden")
MEDIA_URL = "/media/"

# When set (e.g. "/protected-media"), AuthenticatedMediaView hands file
# downloads to nginx via X-Accel-Redirect instead of streaming them through
# Python - required for very large files (backups > 1GB). The nginx location
# must be `internal` so authentication stays enforced. Empty = serve through
# Django (dev / non-nginx deployments).
MEDIA_X_ACCEL = os.getenv("MEDIA_X_ACCEL", "").strip()

BACKUP_DIR = os.path.join(MEDIA_ROOT, os.getenv("BACKUP_DIR", "backup"))
# Daily copy of the dumps to a backup server over SFTP (helper/backup_transfer.py,
# run by the cron job daily.sh right after the dumps). Empty host = off.
BACKUP_REMOTE_HOST = os.getenv("BACKUP_REMOTE_HOST", "").strip()
BACKUP_REMOTE_PORT = int(os.getenv("BACKUP_REMOTE_PORT", "") or 22)
BACKUP_REMOTE_USER = os.getenv("BACKUP_REMOTE_USER", "").strip()
BACKUP_REMOTE_PASSWORD = os.getenv("BACKUP_REMOTE_PASSWORD", "")
BACKUP_REMOTE_KEY_FILE = os.getenv("BACKUP_REMOTE_KEY_FILE", "").strip() or "/etc/progeo/backup/id_ed25519"
BACKUP_REMOTE_HOST_KEY = os.getenv("BACKUP_REMOTE_HOST_KEY", "").strip()
BACKUP_REMOTE_PATH = os.getenv("BACKUP_REMOTE_PATH", "").strip() or "progeo-backups"
BACKUP_REMOTE_KEEP = int(os.getenv("BACKUP_REMOTE_KEEP", "") or 14)
# OpenPGP public key(s) every bundle is encrypted for - required, nothing is sent
# unencrypted. The private key never belongs on this host.
BACKUP_REMOTE_GPG_KEY_FILE = (os.getenv("BACKUP_REMOTE_GPG_KEY_FILE", "").strip()
                              or "/etc/progeo/backup/backup-public-key.asc")
# LIVE server: the same bundle, encrypted for the staging server's own key, to the
# staging server (`transfer_backups --target staging`, daily.sh). Empty host = off.
STAGING_REMOTE_HOST = os.getenv("STAGING_REMOTE_HOST", "").strip()
STAGING_REMOTE_PORT = int(os.getenv("STAGING_REMOTE_PORT", "") or 22)
STAGING_REMOTE_USER = os.getenv("STAGING_REMOTE_USER", "").strip()
STAGING_REMOTE_PASSWORD = os.getenv("STAGING_REMOTE_PASSWORD", "")
STAGING_REMOTE_KEY_FILE = os.getenv("STAGING_REMOTE_KEY_FILE", "").strip() or BACKUP_REMOTE_KEY_FILE
STAGING_REMOTE_HOST_KEY = os.getenv("STAGING_REMOTE_HOST_KEY", "").strip()
STAGING_REMOTE_PATH = os.getenv("STAGING_REMOTE_PATH", "").strip() or "detection-docker-setup/media/staging"
STAGING_REMOTE_KEEP = int(os.getenv("STAGING_REMOTE_KEEP", "") or 2)
# The screen review's runs on the staging server (helper/screen_review_fetch.py):
# relative to the SFTP login's home (/home/progeo) - the staging checkout is
# /home/progeo/detection-docker-setup (the live one is /home/progeo itself).
STAGING_SCREENS_REMOTE_PATH = (os.getenv("STAGING_SCREENS_REMOTE_PATH", "").strip()
                               or "detection-docker-setup/media/uploads/e2e")
# The compose profiles of this host (.env): with "e2e_screens" it takes its own
# screenshots, without it the screen review fetches them from staging.
COMPOSE_PROFILES = os.getenv("COMPOSE_PROFILES", "")
STAGING_REMOTE_GPG_KEY_FILE = (os.getenv("STAGING_REMOTE_GPG_KEY_FILE", "").strip()
                               or "/etc/progeo/backup/staging-public-key.asc")
# STAGING server: where the live server's bundles arrive (`import_live_backup`) and
# the private keys that may open them (comma-separated): every one of them that
# exists is loaded, gpg takes the one the bundle is encrypted for. By default only
# the staging key pair's private key (./secrets/backup). The backup key pair's
# private key opens every bundle on the backup server: it belongs on the admin
# machine only, never on a server (checks.py warns, backup_import.py logs it).
STAGING_IMPORT_DIR = os.path.join(MEDIA_ROOT, os.getenv("STAGING_IMPORT_DIR", "staging"))
STAGING_IMPORT_GPG_KEY_FILES = [
    path.strip()
    for path in (
        os.getenv("STAGING_IMPORT_GPG_KEY_FILE", "").strip()
        or "/etc/progeo/backup/staging-private-key.asc"
    ).split(",")
    if path.strip()
]
STAGING_IMPORT_GPG_PASSPHRASE = os.getenv("STAGING_IMPORT_GPG_PASSPHRASE", "")
# STAGING server: cronjobs/staging-import.sh restores each new bundle at night. Off by default.
STAGING_AUTO_IMPORT = parse_boolean(os.getenv("STAGING_AUTO_IMPORT"))
# STAGING server: password of the UI tests' demo people (helper/e2e.py,
# `demo_account --e2e`) - empty = they can't log in and the /v1/e2e/ endpoints
# are off. Ignored where STAGING_REMOTE_HOST is set (the live server).
E2E_DEMO_PASSWORD = os.getenv("E2E_DEMO_PASSWORD", "")
SETUP_DIR = os.path.join(MEDIA_ROOT, os.getenv("SETUP_DIR", "setup"))
UPLOAD_DIR = os.path.join(MEDIA_ROOT, os.getenv("UPLOAD_DIR", "uploads"))
UPLOAD_REL_DIR = os.path.join(MEDIA_URL, os.getenv("UPLOAD_DIR", "uploads"))[1:]
EXPORT_DIR = os.path.join(MEDIA_ROOT, os.getenv("EXPORT_DIR", "export"))
# Threshold proposals of fine_tune_thresholds (and their applied/revert records).
FINE_TUNE_DIR = os.path.join(MEDIA_ROOT, os.getenv("FINE_TUNE_DIR", "fine-tune"))
# Flash bundles for the field app (helper/firmware.py). nginx serves this
# directory publicly at /firmware/ (docker/nginx/snippets/firmware.conf), so
# the name is fixed.
FIRMWARE_DIR = os.path.join(MEDIA_ROOT, "firmware")
# Bearer token of the upload API /v1/firmware/ (release.sh); empty = API off (404).
FIRMWARE_UPLOAD_TOKEN = (os.getenv("FIRMWARE_UPLOAD_TOKEN") or "").strip()
# Weekly check for new Teltonika router firmware (helper/router_firmware.py,
# task check_router_firmware, only with FLASHER_ENABLED): downloads into
# FIRMWARE_DIR/routers/; the signed routers/channel.json comes from router_channel.sh
# of the Lua repo through the upload API (FIRMWARE_UPLOAD_TOKEN).
# Models as "<model>:<firmware family>,...". Track: "stable" (what Teltonika
# ships and updates to by default) or "latest". KEEP: newest images per family
# that stay besides those the channel lists. NOTIFY: mail addresses, empty = log only.
ROUTER_FIRMWARE_MODELS = dict(
    item.split(":", 1) for item in (
        part.strip() for part in os.getenv("ROUTER_FIRMWARE_MODELS", "RUT241:RUT2M,RUT901:RUT9M,RUT986:RUTE").split(",")
    ) if ":" in item
)
ROUTER_FIRMWARE_TRACK = os.getenv("ROUTER_FIRMWARE_TRACK", "stable").strip().lower()
ROUTER_FIRMWARE_KEEP = parse_int(os.getenv("ROUTER_FIRMWARE_KEEP"), 3)
ROUTER_FIRMWARE_NOTIFY = [a.strip() for a in os.getenv("ROUTER_FIRMWARE_NOTIFY", "").split(",") if a.strip()]

dyn_backups = {}
for db in DJANGO_DATABASES:
    dyn_backups.update({db: {
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST"),
        "CONNECTOR": "progeo.dbbackup_connector.RestrictSafePgDumpConnector"
    }})


STORAGES = {
    "default": {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
    },
    "dbbackup": {
        "BACKEND": "django.core.files.storage.FileSystemStorage",
        "OPTIONS": {
            "location": BACKUP_DIR,
        },
    },
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
}

# Dumps kept per database (handle_all_dbs / backup_transfer.clean_old_dumps).
DBBACKUP_CLEANUP_KEEP = int(os.getenv("DBBACKUP_CLEANUP_KEEP", "") or 10)

DBBACKUP_CONNECTORS = {
    "default": {
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST"),
        "CONNECTOR": "progeo.dbbackup_connector.RestrictSafePgDumpConnector"
    },
    **dyn_backups
}

# Security
# python manage.py check --deploy

# The legacy GPRS controllers speak plain HTTP and follow no redirects, so
# their endpoint must never be redirected to https (SECURE_SSL_REDIRECT).
# Nor the health probe: scripts ask http://127.0.0.1:8383/api/health/ inside
# the container, where nothing answers https (scripts/rotate_secrets.sh).
# Neither do the geologger PCs of the GeobaseWEB folders (progeo/v1/legacy/geobase)
# nor the 1NCE platform posting the Dragino packets (progeo/v1/legacy/dragino.py).
SECURE_REDIRECT_EXEMPT = [r"^(DB/)?gprs_\d+(_h)?\.php$", r"^api/health/$", r"^GeobaseWEB/",
                          r"^dragino/dragino\.php$"]

# The Dragino receiver (progeo/v1/legacy/dragino.py) appends every request
# here, in the format of the old dragino.txt (manage.py dragino sync --source
# imports it again). Empty: not written.
DRAGINO_RECEIVER_LOG = os.getenv("DRAGINO_RECEIVER_LOG", os.path.join(MEDIA_ROOT, "dragino", "dragino.txt"))

# GeobaseWEB (progeo/v1/legacy/geobase): uploads, station config and address
# files (default media/geobase); ProGeo's recipient of the geologger mails
# (ack_<st>.php, BCC of exec_<st>.php); imports in Celery (off: in the request).
GEOBASE_DIR = os.getenv("GEOBASE_DIR") or os.path.join(MEDIA_ROOT, "geobase")
GEOBASE_STAFF_EMAIL = os.getenv("GEOBASE_STAFF_EMAIL", NOTIFY_STAFF_ADDRESS)
GEOBASE_IMPORT_ASYNC = parse_boolean(os.getenv("GEOBASE_IMPORT_ASYNC", "true"))
# Per site folder: beyond these catch.php stores nothing (and mails ProGeo) -
# the endpoints are open. Real use is ~1/10 of this after years.
GEOBASE_MAX_FILES = int(os.getenv("GEOBASE_MAX_FILES", "50000"))
GEOBASE_MAX_MB = int(os.getenv("GEOBASE_MAX_MB", "5000"))
# GeobaseEvent (the endpoints' log, sender IPs included) is deleted after this.
GEOBASE_EVENT_RETENTION_DAYS = int(os.getenv("GEOBASE_EVENT_RETENTION_DAYS", "365"))

SECURE_REFERRER_POLICY = os.getenv("SECURE_REFERRER_POLICY")
# nginx sets X-Forwarded-Proto on every proxied request. Trusting it is only
# safe while the backend port is not reachable around nginx
# (LIMITED_ACCESS=127.0.0.1: in .env).
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
# Secure-only cookies whenever the portal runs on https (PROTOCOL); a value in
# django.env wins - 0 only for a setup served over plain http.
SESSION_COOKIE_SECURE = parse_boolean(os.getenv("SESSION_COOKIE_SECURE", str(PROTOCOL == "https")))
CSRF_COOKIE_SECURE = parse_boolean(os.getenv("CSRF_COOKIE_SECURE", str(PROTOCOL == "https")))
SECURE_HSTS_SECONDS = parse_int(os.getenv("SECURE_HSTS_SECONDS", "0"))
SECURE_HSTS_PRELOAD = parse_boolean(os.getenv("SECURE_HSTS_PRELOAD", "False"))
SECURE_SSL_REDIRECT = parse_boolean(os.getenv("SECURE_SSL_REDIRECT", "False"))
SECURE_SSL_HOST = os.getenv("SECURE_SSL_HOST")
SECURE_HSTS_INCLUDE_SUBDOMAINS = True

X_FRAME_OPTIONS = "DENY"

# Additional security settings
SECURE_CONTENT_TYPE_NOSNIFF = True

DATA_UPLOAD_MAX_MEMORY_SIZE = 25 * 1024 * 1024  # 25MB
DATA_UPLOAD_MAX_NUMBER_FIELDS = 5000

# Log directory shared by all backend processes (bind-mounted to ./logs/backend in docker).
# Falls back to the repo's logs/backend when /var/log/progeo doesn't exist (local dev).
LOG_DIR = os.getenv("LOG_DIR", "/var/log/progeo")
if not (os.path.isdir(LOG_DIR) and os.access(LOG_DIR, os.W_OK)):
    LOG_DIR = os.path.join(BASE_DIR, "logs", "backend")

# Status files written by the cron wrapper (docker/backend/cronjobs/run_job.sh),
# read at scrape time by progeo.metrics.CronJobCollector.
CRON_STATUS_DIR = os.getenv("CRON_STATUS_DIR", os.path.join(LOG_DIR, "cron"))

# Level of the root logger and the stdout handler: DEBUG shows dlog() and the other debug records
# (developers, django.env). django.* stays at INFO either way. Unknown values fall back to INFO.
LOG_LEVEL = (os.getenv("LOG_LEVEL") or "INFO").strip().upper()
if LOG_LEVEL not in ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"):
    # print, not a log helper: LOGGING is not configured while the settings are imported.
    print(f"LOG_LEVEL={LOG_LEVEL!r} unknown - using INFO.", file=sys.stderr)
    LOG_LEVEL = "INFO"

# One "[RUNTIME]" line per request timed by @calc_runtime (progeo/decorator.py). Off: the lines
# are DEBUG records (visible with LOG_LEVEL=DEBUG); on: INFO records in backend.log.
REQUEST_RUNTIME_LOG = parse_boolean(os.getenv("REQUEST_RUNTIME_LOG", "False"))

# stdout -> backend.log (DEBUG/INFO), stderr -> backend.err.log (WARNING+: 4xx/5xx requests,
# exceptions, security, elog/wlog). Supervisor splits the two streams; see docker/backend/supervisord.conf.
# Both use the "[time] [LEVEL] [logger] path message" line of ConsoleFormatter (colours only on a terminal).
# errors.jsonl: WARNING+ of every process (web, celery, cron commands, elog/wlog) as JSON lines,
# size-rotated and kept across container restarts.
# The log helpers (dlog/ilog/wlog/elog/flog in progeo.helper.basics) log on the calling module's
# logger, so their records take the same way as every other record.
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {
        "below_warning": {
            "()": "progeo.logging.BelowWarningFilter",
        },
        "sanitize_url": {
            "()": "progeo.logging.SanitizeURLFilter",
        },
        "skip_client_errors": {
            "()": "progeo.logging.SkipClientErrorsFilter",
        },
    },
    "formatters": {
        "default": {
            "()": "progeo.logging.ConsoleFormatter",
            "fmt": "[%(asctime)s] [%(levelname)s] [%(name)s] %(cleaned_path)s %(message)s",
            "datefmt": "%Y-%m-%d %H:%M:%S",
            "stream": "stdout",
        },
        "default_stderr": {
            "()": "progeo.logging.ConsoleFormatter",
            "fmt": "[%(asctime)s] [%(levelname)s] [%(name)s] %(cleaned_path)s %(message)s",
            "datefmt": "%Y-%m-%d %H:%M:%S",
            "stream": "stderr",
        },
        "json": {
            "()": "progeo.logging.JsonFormatter",
        },
    },
    "handlers": {
        "stdout": {
            "level": LOG_LEVEL,
            "class": "logging.StreamHandler",
            "stream": "ext://sys.stdout",
            "formatter": "default",
            "filters": ["below_warning", "sanitize_url"],
        },
        "stderr": {
            "level": "WARNING",
            "class": "logging.StreamHandler",
            "stream": "ext://sys.stderr",
            "formatter": "default_stderr",
            "filters": ["sanitize_url"],
        },
        "errors_file": {
            "level": "WARNING",
            "class": "progeo.logging.SharedRotatingFileHandler",
            "filename": os.path.join(LOG_DIR, "errors.jsonl"),
            "max_bytes": 10 * 1024 * 1024,
            "backup_count": 5,
            "formatter": "json",
            "filters": ["sanitize_url", "skip_client_errors"],
        },
    },
    "root": {
        "handlers": ["stdout", "stderr", "errors_file"],
        "level": LOG_LEVEL,
    },
    "loggers": {
        # Django's defaults only print to the console when DEBUG=True; route through root instead.
        "django": {
            "handlers": [],
            "level": "INFO",
            "propagate": True,
        },
        "django.server": {
            "handlers": [],
            "level": "INFO",
            "propagate": True,
        },
    },
}
