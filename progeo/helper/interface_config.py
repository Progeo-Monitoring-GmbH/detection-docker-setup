"""Runtime interface configuration (SMTP, Modbus, SMS, messengers).

The values live in the ``SystemConfig`` table so they can be edited at
runtime from the UI ("Schnittstelle" tab). Env vars remain the fallback until
a config row is saved, so nothing breaks before a config exists and existing
deployments keep working unchanged.

Secrets (passwords, tokens - SECRET_FIELDS) are stored encrypted
(helper/config_secrets.py); the get_* functions hand them out decrypted.
"""
import os
from typing import Any

from progeo.helper import config_secrets

# Stored shape of the SMTP config (frontend-friendly names).
DEFAULT_SMTP = {
    "sender": "",
    "reply_to": "",
    "server": "",
    "port": 587,
    "username": "",
    "password": "",
}
# Stored shape of the Modbus config.
DEFAULT_MODBUS = {
    "host": "",
    "port": 502,
    "unit_id": 1,
    "timeout": 3,
    "start_address": 0,
}
# Stored shape of the Esendex SMS config.
DEFAULT_ESENDEX = {
    "account_reference": "",
    "username": "",
    "password": "",
    "from": "",
}

# Stored shapes of the messenger gateways (helper/messenger.py).
DEFAULT_SIGNAL = {
    # mautrix-signal (compose profile "messenger"); its provisioning API
    # opens the chats, the Matrix bot sends into them.
    "bridge_url": "http://progeo-signal-bridge:29328",
    # = MATRIX_SIGNAL_PROVISIONING_SECRET of .env (the bridge's shared secret)
    "provisioning_secret": "",
}
DEFAULT_WHATSAPP = {
    "phone_number_id": "",
    "access_token": "",
    # Approved template with two body parameters ({{1}} headline, {{2}}
    # details - messenger.template_parameters); empty = free text (only
    # delivered within 24h after the user wrote to the business).
    "template": "",
    # Meta codes the template is approved in, comma separated ("de,en,nl"):
    # each recipient gets their language if it is listed ...
    "template_languages": "de",
    # ... otherwise this one.
    "template_language": "de",
    "api_version": "v21.0",
}
DEFAULT_MATRIX = {
    # Our own homeserver (compose profile "messenger"); the backend talks to
    # the container directly.
    "homeserver": "http://progeo-matrix:8008",
    "access_token": "",
}

_SMTP_ENV = {
    "sender": "MAIL_SENDER",
    "reply_to": "MAIL_REPLY_TO",
    "server": "MAIL_SERVER",
    "port": "MAIL_PORT",
    "username": "MAIL_USER",
    "password": "MAIL_PW",
}
_MODBUS_ENV = {
    "host": "MODBUS_TCP_HOST",
    "port": "MODBUS_TCP_PORT",
    "unit_id": "MODBUS_TCP_UNIT_ID",
    "timeout": "MODBUS_TCP_TIMEOUT",
    "start_address": "MODBUS_TCP_START_ADDRESS",
}
_ESENDEX_ENV = {
    "account_reference": "ESENDEX_ACCOUNT_REFERENCE",
    "username": "ESENDEX_USERNAME",
    "password": "ESENDEX_PASSWORD",
    "from": "ESENDEX_FROM",
}
_SIGNAL_ENV = {
    "bridge_url": "SIGNAL_BRIDGE_URL",
    "provisioning_secret": "MATRIX_SIGNAL_PROVISIONING_SECRET",
}
_WHATSAPP_ENV = {
    "phone_number_id": "WHATSAPP_PHONE_NUMBER_ID",
    "access_token": "WHATSAPP_ACCESS_TOKEN",
    "template": "WHATSAPP_TEMPLATE",
    "template_languages": "WHATSAPP_TEMPLATE_LANGUAGES",
    "template_language": "WHATSAPP_TEMPLATE_LANGUAGE",
    "api_version": "WHATSAPP_API_VERSION",
}
_MATRIX_ENV = {
    "homeserver": "MATRIX_HOMESERVER",
    "access_token": "MATRIX_ACCESS_TOKEN",
}
# SystemConfig key -> its field stored encrypted.
SECRET_FIELDS = {
    "smtp": "password",
    "esendex": "password",
    "signal": "provisioning_secret",
    "whatsapp": "access_token",
    "matrix": "access_token",
    # A node server's secret at its root (helper/node_link.py) - no interface
    # setting, but stored the same way and re-encrypted with the others.
    "node_link": "secret",
}
# The white-label owners' own SMTP logins and sender data (the old platform's
# owner table, imported by manage.py import_owner_smtp): one SystemConfig row,
# {owner: config}; each config's password stored encrypted.
OWNER_SMTP_KEY = "smtp_owners"
DEFAULT_OWNER_SMTP = {
    "sender": "",
    "sender_name": "",
    "reply_to": "",
    "bcc": "",
    "server": "",
    "port": 587,
    "username": "",
    "password": "",
    "domain": "",
    "company": "",
    "street": "",
    "postal_code": "",
    "city": "",
    "phone": "",
}
# Messenger service -> (SystemConfig key, default, env map, secret field,
# fields the stored secret is bound to).
MESSENGER_CONFIGS = {
    "signal": ("signal", DEFAULT_SIGNAL, _SIGNAL_ENV, "provisioning_secret", ("bridge_url",)),
    "whatsapp": ("whatsapp", DEFAULT_WHATSAPP, _WHATSAPP_ENV, "access_token", ("phone_number_id",)),
    "matrix": ("matrix", DEFAULT_MATRIX, _MATRIX_ENV, "access_token", ("homeserver",)),
}


def _stored(key: str) -> dict | None:
    """The stored config dict for ``key``, or None when unset/unreadable."""
    try:
        from progeo.v1.models import SystemConfig

        row = SystemConfig.objects.filter(key=key).first()
        if row and isinstance(row.value, dict):
            return row.value
    except Exception as exc:  # noqa: BLE001 - DB not ready / router issue: no stored config, the defaults apply
        from progeo.helper.basics import wlog

        wlog(f"stored config {key!r} not readable, using the defaults: {exc!r}", tag="[CONFIG]")
    return None


def _decrypted(key: str, field: str, stored) -> str | None:
    """The plain secret of a stored value; None when the current key cannot
    decrypt it (logged - the secret then counts as unset)."""
    try:
        return config_secrets.decrypt(stored)
    except config_secrets.Unreadable:
        from progeo.helper.basics import elog

        elog(f"stored {key}.{field} can't be decrypted - INTERFACE_ENCRYPTION_KEY/SECRET_KEY changed?",
             tag="[CONFIG]")
        return None


def _merged(key: str, default: dict, env_map: dict) -> dict:
    stored = _stored(key) or {}
    secret_field = SECRET_FIELDS.get(key)
    result = dict(default)
    for field, env_name in env_map.items():
        value = stored.get(field)
        if field == secret_field and value not in (None, ""):
            value = _decrypted(key, field, value)
            if value is None:
                # Unreadable: no env fallback - the env's secret belongs to
                # the env's login, not necessarily to the stored one.
                result[field] = ""
                continue
        if value in (None, ""):
            value = os.getenv(env_name)
        if value is not None:
            result[field] = value
    return result


def get_smtp_config() -> dict[str, Any]:
    """SMTP settings: stored SystemConfig row merged over env defaults."""
    return _merged("smtp", DEFAULT_SMTP, _SMTP_ENV)


def get_modbus_config() -> dict[str, Any]:
    """Modbus settings: stored SystemConfig row merged over env defaults."""
    return _merged("modbus", DEFAULT_MODBUS, _MODBUS_ENV)


def get_esendex_config() -> dict[str, Any]:
    """Esendex SMS settings: stored SystemConfig row merged over env defaults."""
    return _merged("esendex", DEFAULT_ESENDEX, _ESENDEX_ENV)


def get_messenger_config(service: str) -> dict[str, Any]:
    """Settings of the messenger gateway `service` (signal/whatsapp/matrix):
    stored SystemConfig row merged over env defaults."""
    key, default, env_map, _secret, _bound = MESSENGER_CONFIGS[service]
    return _merged(key, default, env_map)


def set_smtp_config(values: dict) -> dict[str, Any]:
    """Persist the SMTP config. ``password`` may be a mask (empty or
    '********') to keep the previously stored password unchanged - as long
    as server and username stay: the stored password never follows a login
    to another server."""
    return _save("smtp", values, DEFAULT_SMTP, "password", bound_fields=("server", "username"))


def owner_smtp_configs() -> dict[str, dict[str, Any]]:
    """Every white-label owner's SMTP config by owner name, the password
    decrypted ("" when the current key cannot decrypt it)."""
    stored = _stored(OWNER_SMTP_KEY) or {}
    result = {}
    for owner, values in stored.items():
        if not isinstance(values, dict):
            continue
        cfg = {**DEFAULT_OWNER_SMTP, **{k: v for k, v in values.items() if k in DEFAULT_OWNER_SMTP}}
        cfg["password"] = _decrypted(f"{OWNER_SMTP_KEY}[{owner}]", "password", cfg["password"]) or ""
        result[owner] = cfg
    return result


def get_owner_smtp_config(owner: str) -> dict[str, Any] | None:
    """The SMTP config of white-label owner `owner` (password decrypted), or None."""
    return owner_smtp_configs().get(str(owner or "").strip())


def set_owner_smtp_config(owner: str, values: dict) -> dict[str, Any]:
    """Persist the SMTP config of white-label owner `owner`, its password
    encrypted. A masked/empty password keeps the stored one while server and
    username stay (as set_smtp_config). Returns the stored form."""
    from django.db import transaction

    from progeo.v1.models import SystemConfig

    owner = str(owner or "").strip()
    if not owner:
        raise ValueError("owner is empty")
    with transaction.atomic():
        SystemConfig.objects.get_or_create(key=OWNER_SMTP_KEY, defaults={"value": {}})
        row = SystemConfig.objects.select_for_update().get(key=OWNER_SMTP_KEY)
        owners = row.value if isinstance(row.value, dict) else {}
        current = owners.get(owner) if isinstance(owners.get(owner), dict) else {}
        owners[owner] = _merge_values(current, values, DEFAULT_OWNER_SMTP, "password", ("server", "username"))
        row.value = owners
        row.save(update_fields=["value"])
    return owners[owner]


def delete_owner_smtp_config(owner: str) -> bool:
    """Remove white-label owner `owner`'s SMTP config; False when there was none.
    Its assignments go too (smtp_servers.forget_owner)."""
    from django.db import transaction

    from progeo.helper import smtp_servers
    from progeo.v1.models import SystemConfig

    with transaction.atomic():
        row = SystemConfig.objects.select_for_update().filter(key=OWNER_SMTP_KEY).first()
        if row is None or not isinstance(row.value, dict) or owner not in row.value:
            return False
        del row.value[owner]
        row.save(update_fields=["value"])
        smtp_servers.forget_owner(owner)
    return True


def set_modbus_config(values: dict) -> dict[str, Any]:
    return _save("modbus", values, DEFAULT_MODBUS, None)


def set_esendex_config(values: dict) -> dict[str, Any]:
    """Persist the Esendex config. ``password`` may be a mask (empty or
    '********') to keep the previously stored password unchanged."""
    return _save("esendex", values, DEFAULT_ESENDEX, "password")


def set_messenger_config(service: str, values: dict) -> dict[str, Any]:
    """Persist the config of messenger gateway `service`. Its secret (access
    token) may be a mask to keep the stored one - as long as the account it
    belongs to (phone number id / homeserver) stays."""
    key, default, _env, secret, bound = MESSENGER_CONFIGS[service]
    return _save(key, values, default, secret, bound_fields=bound)


def _save(key: str, values: dict, default: dict, secret_field: str | None,
          bound_fields: tuple = ()) -> dict[str, Any]:
    """`bound_fields`: a masked secret is only kept while these stay as stored.
    Returns the stored form (the secret encrypted)."""
    from progeo.v1.models import SystemConfig

    merged = _merge_values(_stored(key) or {}, values, default, secret_field, bound_fields)
    _row, _ = SystemConfig.objects.update_or_create(key=key, defaults={"value": merged})
    return merged


def _merge_values(current: dict, values: dict, default: dict, secret_field: str | None,
                  bound_fields: tuple) -> dict[str, Any]:
    """The stored form of `values`: the secret encrypted. A masked one keeps
    the stored ciphertext as it is (an unreadable one is never replaced by a
    wrong value here); a plain one from before the encryption gets encrypted."""
    moved = any(
        values.get(field) is not None and str(values.get(field)) != str(current.get(field, "") or "")
        for field in bound_fields
    )
    merged = dict(default)
    for field in default:
        value = values.get(field)
        if value is None:
            continue
        if secret_field is not None and field == secret_field:
            if str(value).strip() in ("", "********"):
                value = "" if moved else current.get(field, "")
            value = config_secrets.encrypt(value)
        merged[field] = value
    return merged


def encrypt_stored_secrets(apply: bool = False) -> dict[str, int]:
    """Encrypt the secrets still stored in plain (from before the
    encryption). Counts "encrypted" (plain ones), "current" (already
    encrypted) and "empty". Writes only with `apply`."""
    from django.db import transaction

    from progeo.v1.models import SystemConfig

    counts = {"encrypted": 0, "current": 0, "empty": 0}

    def _one(values: dict, field: str) -> bool:
        value = values.get(field)
        if value in (None, ""):
            counts["empty"] += 1
            return False
        if config_secrets.is_encrypted(value):
            counts["current"] += 1
            return False
        counts["encrypted"] += 1
        values[field] = config_secrets.encrypt(value)
        return True

    with transaction.atomic():
        for row in SystemConfig.objects.select_for_update().filter(key__in=[*SECRET_FIELDS, OWNER_SMTP_KEY]):
            if not isinstance(row.value, dict):
                continue
            if row.key == OWNER_SMTP_KEY:
                changed = [_one(values, "password") for values in row.value.values() if isinstance(values, dict)]
            else:
                changed = [_one(row.value, SECRET_FIELDS[row.key])]
            if any(changed) and apply:
                row.save(update_fields=["value"])
    return counts


def stored_secret_values():
    """(row, path, stored value) of every encrypted-capable secret in the
    SystemConfig rows - for rotate_encryption_keys. `path` is the key into
    row.value: (field,) or (owner, "password")."""
    from progeo.v1.models import SystemConfig

    for row in SystemConfig.objects.select_for_update().filter(key__in=[*SECRET_FIELDS, OWNER_SMTP_KEY]):
        if not isinstance(row.value, dict):
            continue
        if row.key == OWNER_SMTP_KEY:
            for owner, values in row.value.items():
                if isinstance(values, dict):
                    yield row, (owner, "password"), values.get("password")
        else:
            field = SECRET_FIELDS[row.key]
            yield row, (field,), row.value.get(field)
