"""The production settings (progeo/settings.py) and the deployment checks
(progeo/checks.py).

progeo/tests/settings.py is a separate copy, so the suite never runs the
real settings: the subprocess tests load them with chosen env values, the
parity tests keep the copy from drifting away where it matters."""
import json
import logging
import os
import subprocess
import sys
from datetime import timedelta
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pytest
from django.conf import settings as active_settings
from django.core.checks import INFO, registry
from django.test import override_settings

import progeo.settings as production
from progeo import checks
from progeo.helper.basics import read_env

ROOT = Path(__file__).resolve().parents[2]
GOOD_KEY = "k" * 64


def _production_settings(**env):
    """Settings of progeo/settings.py, loaded in a fresh interpreter with `env`
    (it wins over django.env: read_env only sets missing variables)."""
    script = (
        "import json, progeo.settings as s; print(json.dumps({"
        "'apps': s.INSTALLED_APPS, 'middleware': s.MIDDLEWARE,"
        "'cors_regexes': s.CORS_ALLOWED_ORIGIN_REGEXES, 'csrf': s.CSRF_TRUSTED_ORIGINS,"
        "'signing_is_secret': s.SIMPLE_JWT['SIGNING_KEY'] == s.SECRET_KEY,"
        "'hosts': s.ALLOWED_HOSTS, 'staging_keys': s.STAGING_IMPORT_GPG_KEY_FILES,"
        "'sample_base_url': s.DEVICE_SAMPLE_BASE_URL,"
        "'redis_urls': [s.CACHES['default']['LOCATION'], s.CHANNEL_LAYERS['default']['CONFIG']['hosts'][0]['address']]}))"
    )
    result = subprocess.run(
        [sys.executable, "-c", script], cwd=ROOT, capture_output=True, text=True, timeout=120, check=True,
        # No error reports from a settings import.
        env={**os.environ, "SENTRY_DSN": "", **env},
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


# -- production settings ---------------------------------------------------------

def test_the_debug_toolbar_is_only_loaded_with_debug():
    off = _production_settings(DEBUG="0", SERVER_ENV="local")
    on = _production_settings(DEBUG="1", SERVER_ENV="local")

    assert "debug_toolbar" not in off["apps"]
    assert "debug_toolbar.middleware.DebugToolbarMiddleware" not in off["middleware"]
    assert "debug_toolbar" in on["apps"]
    assert "debug_toolbar.middleware.DebugToolbarMiddleware" in on["middleware"]


def test_a_redis_password_with_url_characters_keeps_host_and_port():
    """Generated passwords hold "?", "#", ":" ... - unencoded, a "?" ended the
    URL's host part: cache and channel layer failed with "Port could not be
    cast to integer value"."""
    password = "a?b#c/d@e:f%g+h"

    loaded = _production_settings(REDIS_PASSWORD=password, REDIS_HOST="progeo-redis", REDIS_PORT="6379")

    assert len(loaded["redis_urls"]) == 2
    for url in loaded["redis_urls"]:
        parts = urlsplit(url)
        assert (parts.hostname, parts.port) == ("progeo-redis", 6379)
        assert unquote(parts.password) == password


def test_the_devices_address_is_an_allowed_host():
    """Devices on a node post to its LAN address (https://192.168.0.16) - Django
    refused that host with 400 as long as only the DNS names were allowed."""
    loaded = _production_settings(
        DJANGO_ALLOWED_HOSTS="api.progeo.local", DEVICE_SAMPLE_BASE_URL="https://192.168.0.16:8443/",
    )

    assert loaded["sample_base_url"] == "https://192.168.0.16:8443"
    assert "192.168.0.16" in loaded["hosts"]


@pytest.mark.parametrize(("address", "allowed"), [
    ("192.168.14.85", True),
    # The old template's placeholder, and no static address at all.
    ("192.168.XX.XX", False),
    ("", False),
])
def test_the_static_uplink_address_is_an_allowed_host(address, allowed):
    """A node with a fixed uplink address (UPLINK_STATIC_IP, .env) is opened as
    http://<address> - Django refused that host with 400."""
    hosts = _production_settings(DJANGO_ALLOWED_HOSTS="api.progeo.local", UPLINK_STATIC_IP=address)["hosts"]

    assert (address in hosts) is allowed
    assert "" not in hosts
    if allowed:
        assert _production_settings(DJANGO_ALLOWED_HOSTS="*", UPLINK_STATIC_IP=address)["hosts"] == ["*"]


@pytest.mark.parametrize(("env", "expected"), [
    ({"PROGEO_CONFIG_IS_NODE_SERVER": "0"}, "https://api.progeo.com"),
    # The hotspot's address, the same whatever address the node has upstream.
    ({"PROGEO_CONFIG_IS_NODE_SERVER": "1"}, "https://192.168.161.1"),
    ({"PROGEO_CONFIG_IS_NODE_SERVER": "1", "CONTROLLER_IP": "10.42.0.1", "PROTOCOL": "http"}, "http://10.42.0.1"),
])
def test_a_node_servers_devices_send_to_its_hotspot_not_to_the_root(env, expected):
    loaded = _production_settings(**{
        "DEVICE_SAMPLE_BASE_URL": "", "CONTROLLER_IP": "", "PROTOCOL": "https",
        "DJANGO_ALLOWED_HOSTS": "api.progeo.local", **env,
    })

    assert loaded["sample_base_url"] == expected
    if env["PROGEO_CONFIG_IS_NODE_SERVER"] == "1":
        assert expected.split("://")[1] in loaded["hosts"]


@pytest.mark.parametrize("server_env", ["", "staging", "live"])
def test_debug_is_ignored_on_a_server(server_env):
    """2026-11-26: DEBUG=1 on staging leaked data - only SERVER_ENV=local allows it."""
    on_server = _production_settings(DEBUG="1", SERVER_ENV=server_env)

    assert "debug_toolbar" not in on_server["apps"]
    assert "debug_toolbar.middleware.DebugToolbarMiddleware" not in on_server["middleware"]
    assert not on_server["cors_regexes"]


@pytest.mark.parametrize("env, allowed", [
    ({"DEBUG": "0"}, False),
    ({"DEBUG": "0", "CORS_ALLOW_LOCAL_ORIGINS": "1"}, True),
    ({"DEBUG": "1", "SERVER_ENV": "local"}, True),
    ({"DEBUG": "1", "SERVER_ENV": "local", "CORS_ALLOW_LOCAL_ORIGINS": "0"}, False),
])
def test_lan_origins_are_only_allowed_with_debug_or_when_switched_on(env, allowed):
    assert bool(_production_settings(**env)["cors_regexes"]) is allowed


def test_csrf_trusts_the_listed_origins_only():
    trusted = _production_settings(DEBUG="1", ALLOWED_ORIGINS="https://dashboard.progeo.com")["csrf"]

    # No regexes: Django compares CSRF_TRUSTED_ORIGINS as plain strings.
    assert trusted == ["https://dashboard.progeo.com"]


def test_listed_hosts_get_the_internal_and_legacy_names():
    # prometheus scrapes progeo-backend:8383 - a list of the public names alone
    # answered it with 400 (DisallowedHost).
    hosts = _production_settings(DJANGO_ALLOWED_HOSTS="dashboard.progeo.com, localhost")["hosts"]

    assert hosts[0] == "dashboard.progeo.com"
    assert {"progeo-backend", "localhost", "127.0.0.1", "data-progeo.net"} <= set(hosts)
    assert hosts.count("localhost") == 1
    assert _production_settings(DJANGO_ALLOWED_HOSTS="*")["hosts"] == ["*"]


def test_staging_loads_only_its_own_private_key_by_default():
    # The backup private key opens every bundle on the backup server - admin machine only.
    assert _production_settings(STAGING_IMPORT_GPG_KEY_FILE="")["staging_keys"] == \
        ["/etc/progeo/backup/staging-private-key.asc"]


def test_the_jwt_signing_key_falls_back_to_the_secret_key():
    assert _production_settings(SIGNING_KEY="", SECRET_KEY=GOOD_KEY)["signing_is_secret"] is True
    assert _production_settings(SIGNING_KEY="s" * 64, SECRET_KEY=GOOD_KEY)["signing_is_secret"] is False


# -- deployment checks -----------------------------------------------------------

def test_the_key_check_is_registered():
    assert checks.check_secret_keys in registry.registry.registered_checks


def _check_ids(settings):
    return [warning.id for warning in checks.check_secret_keys(None)]


def test_placeholder_short_and_empty_keys_warn(settings):
    settings.DEBUG = False
    settings.ALLOWED_HOSTS = ["api.progeo.com"]
    settings.SECRET_KEY = "~" * 50
    settings.SIMPLE_JWT = {**settings.SIMPLE_JWT, "SIGNING_KEY": "short"}
    assert _check_ids(settings) == ["progeo.W001", "progeo.W002"]

    settings.SIMPLE_JWT = {**settings.SIMPLE_JWT, "SIGNING_KEY": ""}
    messages = [warning.msg for warning in checks.check_secret_keys(None)]
    assert messages == [
        "SECRET_KEY is still the placeholder of django.env.template.",
        "SIGNING_KEY is empty.",
    ]


def test_good_keys_and_named_hosts_pass(settings):
    settings.DEBUG = False
    settings.ALLOWED_HOSTS = ["api.progeo.com"]
    settings.SECRET_KEY = GOOD_KEY
    settings.SIMPLE_JWT = {**settings.SIMPLE_JWT, "SIGNING_KEY": "s" * 64}

    assert _check_ids(settings) == []


def test_any_host_warns(settings):
    settings.DEBUG = False
    settings.ALLOWED_HOSTS = ["*"]
    settings.SECRET_KEY = GOOD_KEY
    settings.SIMPLE_JWT = {**settings.SIMPLE_JWT, "SIGNING_KEY": "s" * 64}

    assert _check_ids(settings) == ["progeo.W010"]


def test_a_development_system_is_not_checked(settings):
    settings.DEBUG = True
    settings.SECRET_KEY = "~" * 50

    assert _check_ids(settings) == []


# -- test settings vs. production settings ---------------------------------------
# Differences that are on purpose: environment-specific values (paths, hosts,
# credentials), the project-database names, the login lockout limits (tests
# log in far more often), metrics (no Prometheus in tests), the celery result
# tables and the debug toolbar.

def _without(values, *excluded):
    return [value for value in values if value not in excluded]


def test_the_test_settings_authenticate_like_production():
    assert active_settings.REST_FRAMEWORK == production.REST_FRAMEWORK
    assert active_settings.AUTHENTICATION_BACKENDS == production.AUTHENTICATION_BACKENDS
    assert active_settings.AUTH_PASSWORD_VALIDATORS == production.AUTH_PASSWORD_VALIDATORS
    # Keys and the refresh lifetime come from the environment.
    per_server = ("SIGNING_KEY", "VERIFYING_KEY", "REFRESH_TOKEN_LIFETIME")
    assert {k: v for k, v in active_settings.SIMPLE_JWT.items() if k not in per_server} == \
        {k: v for k, v in production.SIMPLE_JWT.items() if k not in per_server}
    assert active_settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"] >= timedelta(days=1)
    # The OIDC provider: only the switch, the signing key and the issuer differ.
    per_server = ("OIDC_ENABLED", "OIDC_RSA_PRIVATE_KEY", "OIDC_ISS_ENDPOINT")
    assert {k: v for k, v in active_settings.OAUTH2_PROVIDER.items() if k not in per_server} == \
        {k: v for k, v in production.OAUTH2_PROVIDER.items() if k not in per_server}


def test_the_test_settings_keep_the_production_time_zone():
    """The suite runs with the servers' naive local times - with USE_TZ = True
    it missed crashes that only the servers hit (localtime() on a naive now())."""
    assert active_settings.USE_TZ == production.USE_TZ
    assert active_settings.TIME_ZONE == production.TIME_ZONE


def test_the_test_settings_run_the_production_middleware_and_apps():
    toolbar = "debug_toolbar.middleware.DebugToolbarMiddleware"
    assert _without(active_settings.MIDDLEWARE, toolbar) == \
        _without(production.MIDDLEWARE, toolbar, "progeo.metrics.MetricsMiddleware")
    # The tests switch the Werk and LUA Flasher modules and the password
    # manager on (WERK_ENABLED, FLASHER_ENABLED, VAULT_ENABLED, off by default
    # in production) - at the end, in this order, whichever of them the local
    # django.env switches on as well (FLASHER_ENABLED=1 alone put
    # progeo.flasher before progeo.werk).
    modules = ["progeo.werk", "progeo.flasher", "progeo.vault"]
    assert active_settings.WERK_ENABLED
    assert active_settings.FLASHER_ENABLED
    assert active_settings.VAULT_ENABLED
    assert _without(active_settings.INSTALLED_APPS, "debug_toolbar") == \
        _without(production.INSTALLED_APPS, "debug_toolbar", "django_celery_results", *modules) + modules
    assert active_settings.DATABASE_ROUTERS == production.DATABASE_ROUTERS


def test_the_test_settings_protect_like_production():
    for name in ("X_FRAME_OPTIONS", "SECURE_PROXY_SSL_HEADER", "SECURE_CONTENT_TYPE_NOSNIFF",
                 "SECURE_REDIRECT_EXEMPT", "DATA_UPLOAD_MAX_MEMORY_SIZE", "DATA_UPLOAD_MAX_NUMBER_FIELDS"):
        assert getattr(active_settings, name) == getattr(production, name), name

# -- https settings and key placement (checks.py) --------------------------------

HTTPS_SERVER = {"PROTOCOL": "https", "SERVER_ENV": "live", "SESSION_COOKIE_SECURE": True,
                "CSRF_COOKIE_SECURE": True, "SECURE_HSTS_SECONDS": 31536000}


def _https_ids():
    return [message.id for message in checks.check_https_settings(None)]


def test_the_https_and_key_checks_are_registered():
    assert checks.check_https_settings in registry.registry.registered_checks
    assert checks.check_backup_private_key in registry.registry.registered_checks


def test_a_safe_https_server_passes():
    with override_settings(**HTTPS_SERVER):
        assert _https_ids() == []


def test_cookies_without_secure_on_https_warn():
    with override_settings(**{**HTTPS_SERVER, "SESSION_COOKIE_SECURE": False, "CSRF_COOKIE_SECURE": False}):
        assert _https_ids() == ["progeo.W011", "progeo.W012"]


def test_no_django_hsts_is_only_a_hint_pointing_to_nginx():
    with override_settings(**{**HTTPS_SERVER, "SECURE_HSTS_SECONDS": 0}):
        [message] = checks.check_https_settings(None)
    assert message.id == "progeo.I013"
    assert message.level == INFO
    assert "nginx" in message.hint
    # nginx really sends it - otherwise the hint would be wrong.
    template = (ROOT / "docker" / "nginx" / "conf.d" / "progeo.conf.template").read_text(encoding="utf-8")
    assert 'add_header Strict-Transport-Security "max-age=' in template


@pytest.mark.parametrize("overrides", [{"PROTOCOL": "http"}, {"SERVER_ENV": "local"}])
def test_http_and_developer_machines_are_not_checked_for_https(overrides):
    insecure = {"SESSION_COOKIE_SECURE": False, "CSRF_COOKIE_SECURE": False, "SECURE_HSTS_SECONDS": 0}
    with override_settings(**{**HTTPS_SERVER, **insecure, **overrides}):
        assert _https_ids() == []


def test_basic_authentication_in_the_api_defaults_warns():
    basic = "rest_framework.authentication.BasicAuthentication"
    rest = {**active_settings.REST_FRAMEWORK, "DEFAULT_AUTHENTICATION_CLASSES": [
        *active_settings.REST_FRAMEWORK["DEFAULT_AUTHENTICATION_CLASSES"], basic]}
    with override_settings(**HTTPS_SERVER, REST_FRAMEWORK=rest):
        assert _https_ids() == ["progeo.W014"]
    with override_settings(**{**HTTPS_SERVER, "PROTOCOL": "http"}, REST_FRAMEWORK=rest):
        assert _https_ids() == ["progeo.W014"]  # on plain http even more so
    with override_settings(**{**HTTPS_SERVER, "SERVER_ENV": "local"}, REST_FRAMEWORK=rest):
        assert _https_ids() == []


def test_the_production_api_defaults_have_no_basic_authentication():
    with override_settings(**HTTPS_SERVER, REST_FRAMEWORK=production.REST_FRAMEWORK):
        assert "progeo.W014" not in _https_ids()


def _key_dir(tmp_path, *names):
    """A stand-in for /etc/progeo/backup - empty files, never real keys."""
    for name in names:
        (tmp_path / name).write_text("not a key")
    return {"BACKUP_REMOTE_GPG_KEY_FILE": str(tmp_path / "backup-public-key.asc"),
            "STAGING_IMPORT_GPG_KEY_FILES": [str(tmp_path / "staging-private-key.asc")]}


@pytest.mark.parametrize("role", [{"STAGING_REMOTE_HOST": "staging.api.progeo.com"}, {"STAGING_AUTO_IMPORT": True}])
def test_the_backup_private_key_on_live_or_staging_warns(tmp_path, role):
    keys = _key_dir(tmp_path, "backup-public-key.asc", "staging-private-key.asc", "backup-private-key.asc")
    off = {"STAGING_REMOTE_HOST": "", "STAGING_AUTO_IMPORT": False}

    with override_settings(**keys, **{**off, **role}):
        [warning] = checks.check_backup_private_key(None)
    assert warning.id == "progeo.W020"
    assert str(tmp_path / "backup-private-key.asc") in warning.msg


def test_the_backup_private_key_check_passes_without_the_file_or_a_role(tmp_path):
    keys = _key_dir(tmp_path, "backup-public-key.asc", "staging-private-key.asc")
    with override_settings(**keys, STAGING_REMOTE_HOST="live", STAGING_AUTO_IMPORT=True):
        assert checks.check_backup_private_key(None) == []

    (tmp_path / "backup-private-key.asc").write_text("not a key")
    # Neither live nor staging (e.g. the admin's own machine): not checked.
    with override_settings(**keys, STAGING_REMOTE_HOST="", STAGING_AUTO_IMPORT=False):
        assert checks.check_backup_private_key(None) == []


def test_the_import_logs_a_backup_private_key_next_to_its_keys(tmp_path, caplog):
    from progeo.helper import backup_import

    staging_key = str(tmp_path / "staging-private-key.asc")
    _key_dir(tmp_path, "staging-private-key.asc")
    with caplog.at_level(logging.WARNING, logger=backup_import.__name__):
        assert backup_import.warn_about_backup_private_keys(staging_key) == []
    assert not caplog.records

    _key_dir(tmp_path, "backup-private-key.asc")
    with caplog.at_level(logging.WARNING, logger=backup_import.__name__):
        assert backup_import.warn_about_backup_private_keys([staging_key]) == \
            [str(tmp_path / "backup-private-key.asc")]
    assert "backup-private-key.asc is on this server" in caplog.text


# -- read_env --------------------------------------------------------------------

def test_read_env_names_the_variable_with_a_broken_character(tmp_path, monkeypatch):
    """2026-12-07: half a UTF-8 sequence in a generated SIGNING_KEY (setup_system.sh)
    stopped the backend with a bare UnicodeDecodeError and a byte position."""
    monkeypatch.delenv("READ_ENV_TEST_FIRST", raising=False)
    env_file = tmp_path / "django.env"
    env_file.write_bytes(b'READ_ENV_TEST_FIRST="ok"\n' b'READ_ENV_TEST_BROKEN="ab\xc2cd"\n' b'READ_ENV_TEST_LAST="ok"\n')

    with pytest.raises(SystemExit) as stopped:
        read_env(str(env_file))

    assert "READ_ENV_TEST_BROKEN" in str(stopped.value)
    assert "READ_ENV_TEST_FIRST" not in str(stopped.value)
    assert "READ_ENV_TEST_FIRST" not in os.environ  # nothing is taken from a broken file
