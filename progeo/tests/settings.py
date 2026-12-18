"""
Django settings for testing project.
"""
import os
from pathlib import Path
from urllib.parse import quote

from corsheaders.defaults import default_headers as cors_default_headers

from progeo import drf_config, oauth2_bcp
from progeo.helper.basics import read_env, save_check_dir
from progeo.v1.helper import parse_boolean, parse_int, parse_split_str

BASE_DIR = Path(__file__).resolve(strict=True).parent.parent.parent

ENV_FILE_PATH = os.path.join(BASE_DIR, "django.env")
read_env(ENV_FILE_PATH)
# CI has no django.env: seed.py (recreate_test_db) creates this account and the
# alarm/legacy views fall back to it ("CONTROLLER_DEFAULT_ACCOUNT is not set").
os.environ.setdefault("CONTROLLER_DEFAULT_ACCOUNT", "unit_tests_controller")

# SECURITY WARNING: keep the secret key used in production secret!
SECRET_KEY = os.getenv("SECRET_KEY")

# SECURITY WARNING: don't run with debug turned on in production!
DEBUG = True

# Logging (see progeo/settings.py). No LOGGING here: pytest captures the records itself
# (log_file in setup.cfg); calc_runtime stays quiet as on the servers.
LOG_LEVEL = "INFO"
REQUEST_RUNTIME_LOG = False

# A comma list, as in progeo/settings.py - one entry per name, never the whole
# list as one (mcp_server.dispatch.internal_host sends the first as Host).
ALLOWED_HOSTS = [host.strip() for host in parse_split_str(os.getenv("DJANGO_ALLOWED_HOSTS", ""), ",") if host.strip()]

PRETTY_DATE_FORMAT = "%d.%m.%Y, %H:%M"
DATETIME_FORMAT = PRETTY_DATE_FORMAT

# Outbound SMS / messenger (see progeo/settings.py) - tests always start in
# the dry runs; tests of the real send path switch them off explicitly.
SMS_DRY_RUN = True
# No Nominatim lookups from tests: the re-geocoding on save is switched on
# (and the lookup mocked) by the tests that cover it.
GEOCODE_ON_SAVE = False
ACCESS_INVITES_PER_HOUR = 20
MESSENGER_DRY_RUN = True
MAIL_ENVELOPE_FROM = ""
OUTBOUND_LIMITS = {
    "mail_max_recipients": 5,
    "mail_per_recipient_hour": 20,
    "mail_per_recipient_day": 100,
    "mail_global_hour": 100,
    "sms_per_recipient_hour": 3,
    "sms_per_recipient_day": 10,
    "sms_global_hour": 20,
    "sms_global_day": 50,
    "sms_max_segments": 1,
    "messenger_per_recipient_hour": 10,
    "messenger_per_recipient_day": 50,
    "messenger_global_hour": 50,
    "messenger_global_day": 200,
}
OUTBOUND_ASYNC = False
PROJECT_DB_MIRROR_ASYNC = False  # mirrored at the commit, as the tests expect
ALARM_NOTIFY_MAX_AGE_HOURS = 6
NOTIFY_WINDOW_START_HOUR = 9
NOTIFY_WINDOW_END_HOUR = 22
NOTIFY_OFFLINE_AFTER_HOURS = 6
NOTIFY_OFFLINE_IGNORE_AFTER_DAYS = 60
NOTIFY_OFFLINE_STAGE_DAYS = [0, 3, 7, 14]
NOTIFY_ALARM_STAGE_HOURS = [0, 4, 24]
NOTIFY_ONLINE_STABLE_HOURS = 2
NOTIFY_REOPEN_HOURS = 48
NOTIFY_ONLINE_MAIL_COOLDOWN_DAYS = 7
NOTIFY_OFFLINE_MAIL_SHARE = 0.5
NOTIFY_LINK_DAYS = 60
NOTIFY_STAFF_ADDRESS = "kontakt@progeo.com"
MAGIC_LINK_LOGIN_MINUTES = 15
MAGIC_LINK_INVITE_HOURS = 72
MIGRATION_INVITES_ENABLED = False
MIGRATION_INVITE_DAYS = 21
MIGRATION_INVITES_PER_HOUR = 40
DRAGINO_IMPORT_ENABLED = False
DRAGINO_WET_THRESHOLD_MA = 1.0
DRAGINO_BATTERY_LOW_V = 3.40
DRAGINO_SILENT_HINT_HOURS = 48
DRAGINO_SILENT_ALARM_HOURS = 72
DRAGINO_RECEIVER_LOG = ""
# helper/auto_heat_limits.py - no celery queueing from the tests; their tests switch it on.
AUTO_HEAT_LIMITATIONS = False
# helper/readiness_qa.py - no celery queueing of readiness checks from the tests.
READINESS_AUTO_RECHECK = False
AIRTABLE_LAGEPLAN_RESOLUTION_FIELD = "Lageplan Auflösung"
# helper/airtable_device_configs.py - no uploads from the tests; their tests switch it on.
AIRTABLE_DEVICE_CONFIGS = False
AIRTABLE_DEVICE_CONFIG_TYPE = "Gerätekonfiguration"
# POST /v1/device/sample/query/ still takes ?token= (logged) - as in production for now.
LEGACY_QUERY_URL_TOKEN = True
ACCESS_REQUEST_VERIFY_HOURS = 48
MAGIC_LINK_ALLOW_STAFF = False
# Pattern login (helper/pattern_login.py) - off, as in production; its tests switch it on.
PATTERN_LOGIN_ENABLED = False
PATTERN_LOGIN_ALLOW_STAFF = False
# Usage analysis (helper/activity.py) - off, as in production; its tests switch it on.
ACTIVITY_TRACKING_ENABLED = False
ACTIVITY_RETENTION_DAYS = 180

# Our Matrix server and the portal's OpenID Connect provider (progeo/settings.py)
# - always on in tests, with a throwaway signing key.
def _test_oidc_key():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()


MATRIX_DOMAIN = "matrix.progeo.com"
MATRIX_AUTH_DOMAIN = "auth.matrix.progeo.com"
PORTAL_OIDC_ISSUER = "https://dashboard.progeo.com/auth/oidc"
PORTAL_OIDC_PRIVATE_KEY = _test_oidc_key()
PORTAL_OIDC_ENABLED = True
# Off by default - tests of the account sync switch it on.
MATRIX_MAS_ADMIN_SECRET = ""
MATRIX_QR_LOGIN_MINUTES = 10
# The same definition as production (progeo/oauth2_bcp.py).
OAUTH2_PROVIDER = oauth2_bcp.oauth2_provider(
    enabled=PORTAL_OIDC_ENABLED,
    private_key=PORTAL_OIDC_PRIVATE_KEY,
    issuer=PORTAL_OIDC_ISSUER,
)
ACCESS_REQUEST_NOTIFY = "kontakt@progeo.com"
PASSWORD_RESET_MINUTES = 30
# High: the suite shares one cache and one client IP - tests of the lockout
# lower them with override_settings.
LOGIN_MAX_FAILURES_PER_NAME = 1000
LOGIN_MAX_FAILURES_PER_IP = 100000
# No backoff either - its tests switch it on (test_login_throttle.py).
LOGIN_BACKOFF_FREE_FAILURES = 100000
LOGIN_BACKOFF_BASE_SECONDS = 2
LOGIN_BACKOFF_MAX_SECONDS = 300
DRF_TOKEN_MAX_AGE_DAYS = 30
TWO_FACTOR_ISSUER = "ProGeo"
TWO_FACTOR_ENCRYPTION_KEY = ""
TWO_FACTOR_REQUIRED_FOR_STAFF = False
# Tests only: the default PBKDF2 (1.5M iterations, ~0.5 s per password) made
# every set_password/login of the suite slow. MD5 is Django's recommended
# hasher for tests - never for real passwords. PBKDF2 stays second: hashes
# already in a seeded test database still verify.
PASSWORD_HASHERS = [
    "django.contrib.auth.hashers.MD5PasswordHasher",
    "django.contrib.auth.hashers.PBKDF2PasswordHasher",
]
BOUNCE_IMAP_HOST = ""
BOUNCE_IMAP_PORT = 993
BOUNCE_IMAP_USER = ""
BOUNCE_IMAP_PASSWORD = ""
BOUNCE_IMAP_FOLDER = "INBOX"
BOUNCE_IMAP_PROCESSED_FOLDER = "progeo-bounces"
PROGEO_CONFIG_ENABLE_MAILING = False
# Read through django.conf.settings (scan_devices) - production's defaults.
PROGEO_CONFIG_ENABLE_MEASUREMENTS = False
PROGEO_CONFIG_HAS_ROOT_SERVER = ""
# Neither root nor node: the node sync endpoints answer 404 (test_node_sync.py switches them on).
PROGEO_CONFIG_IS_ROOT_SERVER = False
PROGEO_CONFIG_IS_NODE_SERVER = False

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
    "oauth2_provider",

    "dbbackup",
    "corsheaders",

    "channels",

    "debug_toolbar",
    # "django_extensions",

    "colorfield",
    "progeo",
    # The tests cover the Werk module - on here (off by default: settings.WERK_ENABLED).
    "progeo.werk",
    # ... and the LUA Flasher module (off by default: settings.FLASHER_ENABLED).
    "progeo.flasher",
    # ... and the password manager (off by default: settings.VAULT_ENABLED).
    "progeo.vault",
]
WERK_ENABLED = True
FLASHER_ENABLED = True
VAULT_ENABLED = True
# The password manager's policy as in production (progeo/settings.py).
VAULT_REQUIRE_2FA = True
VAULT_SESSION_IDLE_SECONDS = 15 * 60
VAULT_SESSION_MAX_SECONDS = 8 * 3600
VAULT_UNLOCK_FREE_FAILURES = 3
VAULT_UNLOCK_MAX_FAILURES = 10
VAULT_UNLOCK_LOCK_SECONDS = 15 * 60
VAULT_KDF_MIN_MEMORY_KIB = 19456
VAULT_KDF_MIN_ITERATIONS = 2
VAULT_MAX_ITEMS_PER_VAULT = 5000
VAULT_BULK_READ_ITEMS = 20
VAULT_BULK_READ_SECONDS = 10 * 60
VAULT_ALARM_LOCKS = True
VAULT_AUDIT_KEY = ""
# No background warm-up after the logins of the tests (test_login_warmup.py switches it on).
LOGIN_WARMUP_ENABLED = False

MIDDLEWARE = [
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


# Never shown in tests: with DEBUG on (env) it instrumented every request of
# the test client (127.0.0.1) - all default panels, the profiler (cProfile)
# and a stack trace per SQL query included. That made query-heavy tests
# minutes slow (the demo measurement import: 150 s instead of a few).
DEBUG_TOOLBAR_CONFIG = {
    "SHOW_TOOLBAR_CALLBACK": "progeo.debug.hide_toolbar",
}

# The same definition as production (progeo/drf_config.py).
REST_FRAMEWORK = drf_config.rest_framework(PRETTY_DATE_FORMAT)
SIMPLE_JWT = drf_config.simple_jwt(
    # As progeo/settings.py: CI has no django.env, so no SIGNING_KEY
    # ("HMAC key must not be empty" on every token that is issued).
    signing_key=os.getenv("SIGNING_KEY") or SECRET_KEY,
    verifying_key=os.getenv("VERIFYING_KEY", None),
    refresh_token_days=1,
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
DJANGO_DATABASES = ["default", "unit_tests"]
dyn_dbs = {}
for db in DJANGO_DATABASES:
    dyn_dbs.update({db: {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": db,
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST"),
        "PORT": os.getenv("POSTGRES_PORT"),
        "TEST": {"NAME": db}
    }})

DATABASES = {
    **dyn_dbs
}

# Own database of the public demo (demo_account command), see progeo/settings.py.
DEMO_DATABASE = "demo"
DATABASES[DEMO_DATABASE] = {
    **DATABASES["unit_tests"],
    "NAME": "unit_tests_demo",
    "TEST": {"NAME": "unit_tests_demo"},
}

# Force all default ORM operations during pytest to hit the unit test database.
# This keeps read/write activity isolated from the real default database.
DATABASES["default"] = {
    **DATABASES["unit_tests"],
    "TEST": {"NAME": "unit_tests"},
}

# Own prefix, so test project databases never show up as real projects on a
# shared Postgres server (see progeo/helper/project_dbs.py).
PROJECT_DB_PREFIX = "unit_tests_project_"
PROJECT_DB_TEMPLATE = "unit_tests_project_template"
PROJECT_DB_SPLIT = False
PROJECT_DB_STRICT = False
# The test rows only exist inside this thread's test transaction.
PROJECT_DB_WORKERS = 1
PROJECT_DB_MIGRATE_WORKERS = 1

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
CORS_ALLOWED_ORIGINS = parse_split_str(os.getenv("ALLOWED_ORIGINS", ""), ",")
CSRF_COOKIE_NAME = "csrftoken"
CSRF_TRUSTED_ORIGINS = CORS_ALLOWED_ORIGINS
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOW_HEADERS = (*cors_default_headers, "x-vault-session")
#CSRF_USE_SESSIONS = True

DEFAULT_AUTO_FIELD = "django.db.models.AutoField"

REDIS_HOST = os.getenv("REDIS_HOST", "localhost")
REDIS_PORT = os.getenv("REDIS_PORT", "6379")
REDIS_PASSWORD = os.getenv("REDIS_PASSWORD", "")
REDIS_AUTH = f":{quote(REDIS_PASSWORD, safe='')}@" if REDIS_PASSWORD else ""
REDIS_URL = f"redis://{REDIS_AUTH}{REDIS_HOST}:{REDIS_PORT}/1"
# Like progeo/settings.py: the channel layer in its own Redis database.
CHANNEL_LAYER_REDIS_URL = f"redis://{REDIS_AUTH}{REDIS_HOST}:{REDIS_PORT}/2"

CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_redis.core.RedisChannelLayer",
        "CONFIG": {
            # As in progeo/settings.py: a read timeout above channels_redis' blocking wait.
            "hosts": [{"address": CHANNEL_LAYER_REDIS_URL, "socket_timeout": 30, "socket_connect_timeout": 5}],
        },
    },
}

# Legacy live updates at once, no timer thread outliving the test (v1/legacy/live_events.py).
LEGACY_LIVE_BATCH_SECONDS = 0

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
# As the servers (progeo/settings.py): naive local times in Berlin. The suite
# ran with USE_TZ = True / Istanbul before and missed the crashes of naive
# datetimes (localtime() on a naive now()) that only the servers hit. Tests
# of the aware code paths switch USE_TZ on with override_settings.
TIME_ZONE = "Europe/Berlin"
USE_I18N = False
USE_TZ = False

# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/6.1/howto/static-files/

STATIC_ROOT = os.path.join(BASE_DIR, "static")
STATIC_URL = "/static/"

MEDIA_ROOT = os.path.join(BASE_DIR, "media")
MEDIA_HIDDEN = os.path.join(BASE_DIR, "media", "hidden")
MEDIA_URL = "/media/"

BACKUP_DIR = os.path.join(MEDIA_ROOT, os.getenv("BACKUP_DIR", "backup"))
SETUP_DIR = os.path.join(MEDIA_ROOT, os.getenv("SETUP_DIR", "setup"))
UPLOAD_DIR = os.path.join(MEDIA_ROOT, os.getenv("UPLOAD_DIR", "uploads"))
UPLOAD_REL_DIR = os.path.join(MEDIA_URL, os.getenv("UPLOAD_DIR", "uploads"))[1:]
EXPORT_DIR = os.path.join(MEDIA_ROOT, os.getenv("EXPORT_DIR", "export"))
# Tests point it at tmp_path (test_firmware_upload.py).
FIRMWARE_DIR = os.path.join(MEDIA_ROOT, "firmware")
FIRMWARE_UPLOAD_TOKEN = ""
# Read through django.conf.settings (base_viewsets, handle_all_dbs) - production's defaults.
MEDIA_X_ACCEL = ""
DBBACKUP_CLEANUP_KEEP = 10
# No agent in tests: helper/docker_access.py calls progeo/docker_agent/ops.py directly.
DOCKER_AGENT_URL = ""
DOCKER_AGENT_TOKEN = ""
DOCKER_AGENT_TOKEN_FILE = ""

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

DBBACKUP_CONNECTORS = {
    **dyn_backups
}

save_check_dir(BACKUP_DIR)
save_check_dir(SETUP_DIR)
save_check_dir(UPLOAD_DIR)
save_check_dir(EXPORT_DIR)

# Security
# python manage.py check --deploy

if os.getenv("SECURE_PROXY_SSL_HEADER"):
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")

# Same as progeo/settings.py: the legacy GPRS controllers and the health
# probe inside the container speak plain http - and the GeobaseWEB geologgers
# and the 1NCE platform posting the Dragino packets.
SECURE_REDIRECT_EXEMPT = [r"^(DB/)?gprs_\d+(_h)?\.php$", r"^api/health/$", r"^GeobaseWEB/",
                          r"^dragino/dragino\.php$"]

# GeobaseWEB (progeo/v1/legacy/geobase): the tests point GEOBASE_DIR at a tmp
# folder; imports run in the request; the address is the one the oracle
# fixture (geobase_oracle.json) was recorded with.
GEOBASE_DIR = os.path.join(MEDIA_ROOT, "geobase-tests")
GEOBASE_STAFF_EMAIL = "geologger-team@progeo.com"
GEOBASE_IMPORT_ASYNC = False
GEOBASE_MAX_FILES = 50000
GEOBASE_MAX_MB = 5000
GEOBASE_EVENT_RETENTION_DAYS = 365

SECURE_REFERRER_POLICY = os.getenv("SECURE_REFERRER_POLICY")
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_SECURE = parse_boolean(os.getenv("SESSION_COOKIE_SECURE", "False"))
CSRF_COOKIE_SECURE = parse_boolean(os.getenv("CSRF_COOKIE_SECURE", "False"))
SECURE_HSTS_SECONDS = parse_int(os.getenv("SECURE_HSTS_SECONDS", "0"))
SECURE_HSTS_PRELOAD = parse_boolean(os.getenv("SECURE_HSTS_PRELOAD", "False"))
SECURE_SSL_REDIRECT = parse_boolean(os.getenv("SECURE_SSL_REDIRECT", "False"))
SECURE_SSL_HOST = os.getenv("SECURE_SSL_HOST")
SECURE_HSTS_INCLUDE_SUBDOMAINS = True

X_FRAME_OPTIONS = "DENY"

# Additional security settings
SECURE_CONTENT_TYPE_NOSNIFF = True


TELEGRAM_TOKEN = os.getenv("TELEGRAM_TOKEN")
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID")

DATA_UPLOAD_MAX_MEMORY_SIZE = 25 * 1024 * 1024  # 25MB
DATA_UPLOAD_MAX_NUMBER_FIELDS = 5000

