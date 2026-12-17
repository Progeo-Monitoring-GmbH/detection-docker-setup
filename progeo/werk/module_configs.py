"""Display measuring modules (ESP32S3_LCD349_Rx, docs/specs/messmodul_lcd349.md):
the named configurations staff flash them with, and the flash itself.

A configuration (ModuleConfigTemplate) holds the Wi-Fi networks a module
uploads over and its use. Its passwords are stored encrypted (the LUA
Flasher's key, progeo/flasher/crypto.py - rotate_encryption_keys covers the
table) and never handed out again - except inside the one config line of a
flash, which the portal sends to the module over USB right away.

Flashing (the portal, /staff/messmodule/):
1. flash_start: the module (its ID from the chip's MAC) comes into the
   inventory, gets a new upload token (only its hash is kept) and a
   ModuleFlash row; the answer holds the line "config {...}" for the
   module's serial console - server URL, token, networks, use.
2. the portal writes the firmware bundle (firmware_bundles, bundle_file)
   and sends the line.
3. flash_finish: the result. "ok" revokes the module's other tokens, a
   failure revokes the new one. Unfinished, both stay valid - the module
   may hold either.

- GET/POST  /v1/werk/modul-konfig/            (staff) template_rows(), create_template()
- PATCH     /v1/werk/modul-konfig/<id>/       (staff) update_template()
- GET       /v1/werk/lcd349/firmware/         (staff) firmware_bundles()
- GET       /v1/werk/lcd349/firmware/<id>/    (staff) bundle_file()
- POST      /v1/werk/messmodule/<modul>/flash/                 (staff) flash_start()
- POST      /v1/werk/messmodule/<modul>/flash/<id>/ergebnis/   (staff) flash_finish()
- GET       /v1/werk/messmodule/<modul>/verlauf/               (staff) history()
"""

import hashlib
import json
import secrets

from django.db import IntegrityError, transaction
from django.utils import timezone

from progeo.flasher import crypto
from progeo.helper.basics import elog
from progeo.werk import live
from progeo.werk.common import DB, ManuSensorError, integer, invalid, iso, json_object, text
from progeo.werk.models import (
    MeasuringModule,
    ModuleConfigTemplate,
    ModuleFlash,
    ModuleMeasurement,
    ModuleUploadToken,
)
from progeo.werk.modules import USES, register

HARDWARE = "ESP32S3_LCD349_Rx"
# The "device" of the firmware channel files with the display modules' bundles
# (tools/release_bundle.py of ESP32S3_LCD349_Rx, channel "lcdrx").
FIRMWARE_DEVICE = "esp32s3-lcd349"
UPLOAD_PATH = "/v1/werk/messmodule/{device_id}/messungen"
# The module's limits (src/main.cpp config_check_and_apply, src/uplink.cpp MAX_NETS).
MAX_NETWORKS = 5
SSID_BYTES = (1, 32)
PASSWORD_LENGTH = (8, 63)
CONFIG_LINE_MAX = 2047
CONFIG_FORMAT = 1
TOKEN_BYTES = 24
MAX_ERROR_LENGTH = 2000


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _unreadable():
    elog("A module configuration's networks cannot be decrypted (key changed without "
         "rotate_encryption_keys?)", tag="[WERK]")
    return ManuSensorError(500, "konfig_unlesbar",
                           "Die WLAN-Passwörter dieser Konfiguration lassen sich nicht entschlüsseln.")


def _networks(template):
    """The template's networks with their passwords - 500, never "none", if unreadable."""
    try:
        return crypto.decrypt_json(template.secret)["wlan"]
    except (crypto.Unreadable, KeyError, TypeError):
        raise _unreadable() from None


# ---------------------------------------------------------------------------- templates

def template_row(template, modules=None):
    return {
        "id": template.pk,
        "name": template.name,
        "einsatz": template.use,
        "notizen": template.notes,
        # The names only - a password is never handed out.
        "wlan": [{"ssid": ssid} for ssid in template.ssids],
        "version": template.version,
        "archiviert_am": iso(template.archived_at),
        "geaendert_am": iso(template.updated_at),
        "geaendert_von": live.display_name(template.updated_by),
        "module": (modules or {}).get(template.pk, 0),
    }


def template_rows():
    """Every template with the number of modules whose newest successful flash used it."""
    newest = {}
    for flash in ModuleFlash.objects.using(DB).filter(ok=True).order_by("device_id", "-pk").values(
            "device_id", "template_id"):
        newest.setdefault(flash["device_id"], flash["template_id"])
    counts = {}
    for template_id in newest.values():
        counts[template_id] = counts.get(template_id, 0) + 1
    templates = ModuleConfigTemplate.objects.using(DB).select_related("updated_by")
    return {"konfigurationen": [template_row(template, counts) for template in templates]}


def _clean_networks(value, previous):
    """The networks of a request [{ssid, pwd}] - a missing or null pwd keeps
    the one `previous` ({ssid: pwd}) has for that network."""
    if not isinstance(value, list):
        raise invalid("wlan", "wlan: Liste der WLANs erwartet.")
    if len(value) > MAX_NETWORKS:
        raise invalid("wlan", f"Höchstens {MAX_NETWORKS} WLANs (mehr kann das Messmodul nicht speichern).")
    networks = []
    for index, entry in enumerate(value):
        field = f"wlan.{index}"
        if not isinstance(entry, dict):
            raise invalid(field, "WLAN: Objekt mit ssid und pwd erwartet.")
        ssid = entry.get("ssid")
        if not isinstance(ssid, str) or not SSID_BYTES[0] <= len(ssid.encode()) <= SSID_BYTES[1] \
                or any(ord(char) < 0x20 for char in ssid):
            raise invalid(f"{field}.ssid", "WLAN-Name: 1 bis 32 Byte, ohne Steuerzeichen.")
        if any(network["ssid"] == ssid for network in networks):
            raise invalid(f"{field}.ssid", f"WLAN {ssid} steht doppelt in der Liste.")
        password = entry.get("pwd")
        if password is None:
            if ssid not in previous:
                raise invalid(f"{field}.pwd", f"Passwort für WLAN {ssid} fehlt (leer bei offenem WLAN).")
            password = previous[ssid]
        if not isinstance(password, str) or (
                password and not PASSWORD_LENGTH[0] <= len(password) <= PASSWORD_LENGTH[1]) \
                or any(ord(char) < 0x20 or ord(char) > 0x7E for char in password):
            raise invalid(f"{field}.pwd", "WLAN-Passwort: leer (offenes WLAN) oder 8 bis 63 Zeichen (ASCII).")
        networks.append({"ssid": ssid, "pwd": password})
    return networks


def _use(data):
    use = data.get("einsatz") or ""
    if use not in ("", *USES):
        raise invalid("einsatz", "einsatz: \"werk\", \"baustelle\" oder leer.")
    return use


def _notes(data):
    value = data.get("notizen")
    return "" if value in (None, "") else text(value, "notizen", 2000)


def _name_taken(name, pk=None):
    return ModuleConfigTemplate.objects.using(DB).filter(name__iexact=name).exclude(pk=pk).exists()


def create_template(data, user):
    json_object(data)
    name = text(data.get("name"), "name", 100, required=True)
    if _name_taken(name):
        raise ManuSensorError(409, "konfig_vorhanden", f"Es gibt schon eine Konfiguration {name}.", "name")
    networks = _clean_networks(data.get("wlan", []), {})
    template = ModuleConfigTemplate(
        name=name, use=_use(data), notes=_notes(data),
        ssids=[network["ssid"] for network in networks], secret=crypto.encrypt_json({"wlan": networks}),
        created_by=user, updated_by=user,
    )
    try:
        with transaction.atomic(using=DB):
            template.save(using=DB)
    except IntegrityError:
        raise ManuSensorError(409, "konfig_vorhanden", f"Es gibt schon eine Konfiguration {name}.", "name") from None
    return template_row(template)


def update_template(pk, data, user):
    """The fields present in `data`. A change a module would get (name, use,
    networks) is a new version; notes and archiving are not."""
    json_object(data)
    with transaction.atomic(using=DB):
        template = ModuleConfigTemplate.objects.using(DB).select_for_update().filter(pk=pk).first()
        if template is None:
            raise ManuSensorError(404, "konfig_unbekannt", "Konfiguration nicht gefunden.")
        changed = False
        if "name" in data:
            name = text(data.get("name"), "name", 100, required=True)
            if name != template.name:
                if _name_taken(name, template.pk):
                    raise ManuSensorError(409, "konfig_vorhanden", f"Es gibt schon eine Konfiguration {name}.",
                                          "name")
                template.name, changed = name, True
        if "einsatz" in data:
            use = _use(data)
            changed = changed or use != template.use
            template.use = use
        if "wlan" in data:
            previous = {network["ssid"]: network["pwd"] for network in _networks(template)}
            networks = _clean_networks(data.get("wlan"), previous)
            if networks != [{"ssid": ssid, "pwd": previous.get(ssid)} for ssid in template.ssids]:
                template.ssids = [network["ssid"] for network in networks]
                template.secret = crypto.encrypt_json({"wlan": networks})
                changed = True
        if "notizen" in data:
            template.notes = _notes(data)
        if "archiviert" in data:
            archived = data.get("archiviert")
            if not isinstance(archived, bool):
                raise invalid("archiviert", "archiviert: true oder false.")
            if archived and template.archived_at is None:
                template.archived_at = timezone.now()
            elif not archived:
                template.archived_at = None
        if changed:
            template.version += 1
        template.updated_by = user
        template.save(using=DB)
    return template_row(template)


# ---------------------------------------------------------------------------- firmware

def firmware_bundles():
    """The display modules' firmware bundles on the server, newest first,
    with the one to preselect (the latest of a channel, else the newest)."""
    from progeo.helper.firmware import list_device_bundles

    bundles = list_device_bundles(FIRMWARE_DEVICE)
    preferred = next((bundle for bundle in bundles if bundle["latest_in"]), None) or next(iter(bundles), None)
    return {
        "bundles": [{key: bundle[key] for key in ("id", "release", "firmware", "created", "channels", "latest_in",
                                                  "size", "sha256", "sig")} for bundle in bundles],
        "vorgabe": preferred["id"] if preferred else None,
    }


def _bundle(bundle_id):
    from progeo.helper.firmware import list_device_bundles

    bundle = next((entry for entry in list_device_bundles(FIRMWARE_DEVICE) if entry["id"] == bundle_id), None)
    if bundle is None:
        raise ManuSensorError(404, "firmware_unbekannt", f"Firmware-Paket {bundle_id} ist nicht auf dem Server.",
                              "bundle")
    return bundle


def bundle_file(bundle_id):
    """(path, file name) of a display module bundle - the portal loads it
    through the API (same origin, no CORS for /firmware/)."""
    from progeo.helper.firmware import bundle_path

    bundle = _bundle(bundle_id)
    return bundle_path(bundle["file"]), bundle["file"]


# ---------------------------------------------------------------------------- flashing

def upload_url(device_id):
    from progeo.helper.device_provisioning import ProvisionError, device_base_url

    try:
        return device_base_url() + UPLOAD_PATH.format(device_id=device_id)
    except ProvisionError as error:
        raise ManuSensorError(503, "server_url_fehlt", str(error)) from None


def config_line(device_id, template, networks, token):
    """The line the module takes over USB (src/main.cpp config_command)."""
    config = {
        "v": CONFIG_FORMAT,
        "server": upload_url(device_id),
        "token": token,
        "wlan": networks,
        **({"mode": template.use} if template.use else {}),
        "cfg": {"name": template.name, "version": template.version},
    }
    return "config " + json.dumps(config, ensure_ascii=False, separators=(",", ":"))


def flash_start(device_id, data, user):
    """A module is about to be flashed with template `konfig` and bundle
    `bundle`: the module in the inventory, a new token, the flash row - and
    the config line (with the token and the passwords: shown only here)."""
    json_object(data)
    template_id = integer(data.get("konfig"), "konfig", 1)
    bundle_id = text(data.get("bundle"), "bundle", 100, required=True)
    template = ModuleConfigTemplate.objects.using(DB).filter(pk=template_id).first()
    if template is None:
        raise ManuSensorError(404, "konfig_unbekannt", "Konfiguration nicht gefunden.", "konfig")
    if template.archived_at is not None:
        raise ManuSensorError(409, "konfig_archiviert", f"Konfiguration {template.name} ist archiviert.", "konfig")
    bundle = _bundle(bundle_id)
    networks = _networks(template)
    token = secrets.token_urlsafe(TOKEN_BYTES)
    line = config_line(device_id, template, networks, token)
    if len(line.encode()) > CONFIG_LINE_MAX:
        raise invalid("konfig", "Die Konfiguration ist zu lang für das Messmodul (WLAN-Namen/Passwörter kürzen).")

    module = register(device_id)
    if module.retired_at is not None:
        raise ManuSensorError(409, "modul_ausgemustert", f"Messmodul {device_id} ist ausgemustert.", "modul")
    with transaction.atomic(using=DB):
        module = MeasuringModule.objects.using(DB).select_for_update().get(pk=module.pk)
        fields = ["hardware"]
        module.hardware = HARDWARE
        if template.use:
            module.use = template.use
            fields.append("use")
        module.save(using=DB, update_fields=fields)
        flash = ModuleFlash.objects.using(DB).create(
            device=module, template=template, template_name=template.name, template_version=template.version,
            bundle=bundle["id"], firmware=str(bundle.get("firmware") or "")[:32], started_by=user,
        )
        ModuleUploadToken.objects.using(DB).create(
            device=module, token_hash=hash_token(token), flash=flash, created_by=user)
    return {"flash": flash.pk, "modul": device_id, "config_line": line, "server": upload_url(device_id)}


def flash_finish(device_id, flash_id, data):
    """The flasher's result: ok, fehler (text), fw (as the module reported it)."""
    json_object(data)
    ok = data.get("ok")
    if not isinstance(ok, bool):
        raise invalid("ok", "ok: true oder false.")
    error = data.get("fehler") or ""
    if not isinstance(error, str):
        raise invalid("fehler", "fehler: Text erwartet.")
    reported = data.get("fw") or ""
    if not isinstance(reported, str):
        raise invalid("fw", "fw: Text erwartet.")
    now = timezone.now()
    with transaction.atomic(using=DB):
        flash = ModuleFlash.objects.using(DB).select_for_update().filter(pk=flash_id, device_id=device_id).first()
        if flash is None:
            raise ManuSensorError(404, "flash_unbekannt", "Dieser Flash-Vorgang ist nicht bekannt.")
        if flash.finished_at is not None:
            if flash.ok == ok:
                return flash_row(flash)  # a repeat (the answer got lost)
            raise ManuSensorError(409, "flash_abgeschlossen", "Dieser Flash-Vorgang ist schon abgeschlossen.")
        flash.finished_at, flash.ok = now, ok
        flash.error = error.strip()[:MAX_ERROR_LENGTH]
        flash.reported_firmware = reported.strip()[:32]
        flash.save(using=DB)
        tokens = ModuleUploadToken.objects.using(DB).filter(device_id=device_id, revoked_at__isnull=True)
        if ok:
            tokens.exclude(flash=flash).update(revoked_at=now)
        else:
            tokens.filter(flash=flash).update(revoked_at=now)
    if ok and flash.reported_firmware:
        MeasuringModule.objects.using(DB).filter(device_id=device_id).update(firmware=flash.reported_firmware)
    return flash_row(flash)


def flash_row(flash):
    return {
        "id": flash.pk,
        "konfig": flash.template_id,
        "konfig_name": flash.template_name,
        "konfig_version": flash.template_version,
        "bundle": flash.bundle,
        "firmware": flash.firmware,
        "gemeldete_firmware": flash.reported_firmware or None,
        "gestartet_am": iso(flash.started_at),
        "gestartet_von": live.display_name(flash.started_by),
        "beendet_am": iso(flash.finished_at),
        "ok": flash.ok,
        "fehler": flash.error or None,
    }


def upload_row(measurement):
    return {
        "id": measurement.mess_id,
        "gemessen_am": iso(measurement.measured_at),
        "empfangen_am": iso(measurement.received_at),
        "quelle": measurement.source,
        "r_ohm": measurement.r_ohm,
        "r_status": measurement.r_status,
        "bereich": measurement.r_range,
        "akku_mv": measurement.battery_mv,
        "bestanden": measurement.passed,
        "firmware": measurement.firmware,
    }


HISTORY_UPLOADS = 100
HISTORY_FLASHES = 10


def history(device_id):
    """The staff page's view of a module: its newest uploads, flashes and tokens (no values)."""
    if not MeasuringModule.objects.using(DB).filter(device_id=device_id).exists():
        raise ManuSensorError(404, "modul_unbekannt", f"Messmodul {device_id} ist nicht im Inventar.", "modul")
    uploads = ModuleMeasurement.objects.using(DB).filter(device_id=device_id).order_by("-received_at", "-pk")
    flashes = ModuleFlash.objects.using(DB).filter(device_id=device_id).select_related("started_by")
    tokens = ModuleUploadToken.objects.using(DB).filter(device_id=device_id, revoked_at__isnull=True)
    return {
        "modul": device_id,
        "uploads": [upload_row(row) for row in uploads[:HISTORY_UPLOADS]],
        "uploads_gesamt": uploads.count(),
        "flashes": [flash_row(flash) for flash in flashes[:HISTORY_FLASHES]],
        "tokens": [{"angelegt_am": iso(token.created_at), "zuletzt_benutzt": iso(token.last_used_at),
                    "flash": token.flash_id} for token in tokens],
    }
