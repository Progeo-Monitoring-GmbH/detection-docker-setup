"""Router firmware from Teltonika for the field app's router setup
(android-lua-flash, RouterFirmwareStore; docker/nginx/snippets/firmware.conf).

Weekly (tasks.check_router_firmware, `manage.py check_router_firmware`): which
RutOS version Teltonika currently ships for each of our models, and its image
downloaded into FIRMWARE_DIR/routers/ when it is not there yet.

Source: the wiki template Teltonika fills every "<model> Firmware Downloads"
page from (Template:Networking_rutos_device_latest_firmware_downloads), read
as wikitext over the MediaWiki API - one request for all models. Per device it
holds the "Stable" (factory_fw) and the "Latest" (latest_fw) version with its
date and MD5. The images come from firmware.teltonika-networks.com, the same
links the wiki page shows.

This only downloads. The app installs an image only once it is listed in the
signed routers/channel.json, and signing stays a manual step: the key is not on
the server, and which version is approved is a decision ("latest" is not a
policy, DRAFT.md section 6 of the app). Next to every image an <image>.json
holds what its channel entry needs (id, version, family, models, url, size,
sha256); nginx serves only the .bin files and channel.json(.sig), never these
or the hidden temp files.
"""
import contextlib
import hashlib
import json
import logging
import os
import re
import tempfile
from datetime import UTC, datetime

import requests
from django.conf import settings

log = logging.getLogger(__name__)

WIKI_API = "https://wiki.teltonika-networks.com/api.php"
TEMPLATE = "Template:Networking_rutos_device_latest_firmware_downloads"
DOWNLOAD_BASE = "https://firmware.teltonika-networks.com"
SUBDIR = "routers"
# The track's fields in the template: "stable" is what Teltonika ships in
# production and offers as the default update, "latest" the newest release.
TRACKS = {"stable": "factory", "latest": "latest"}

USER_AGENT = "progeo-router-firmware-check/1"
TIMEOUT = (10, 120)
MAX_IMAGE_SIZE = 128 * 1024 * 1024
CHUNK = 1024 * 1024

FW = re.compile(r"\d{2}(?:\.\d{1,3}){1,4}")
FAMILY = re.compile(r"[A-Z0-9]{2,16}")
MD5 = re.compile(r"[0-9a-f]{32}")
DATE = re.compile(r"(\d{4})\.(\d{2})\.(\d{2})")
FIELD = re.compile(r"^\|\s*([a-z0-9_]+)\s*=\s*(.*?)\s*$", re.M)


class RouterFirmwareError(Exception):
    pass


# ---------------------------------------------------------------------------- source


def fetch_template():
    """The template's wikitext (MediaWiki API; the raw page view is closed)."""
    response = requests.get(
        WIKI_API,
        params={"action": "parse", "page": TEMPLATE, "prop": "wikitext", "format": "json", "formatversion": 2},
        headers={"User-Agent": USER_AGENT},
        timeout=TIMEOUT,
    )
    response.raise_for_status()
    try:
        return response.json()["parse"]["wikitext"]
    except (ValueError, KeyError, TypeError) as e:
        raise RouterFirmwareError(f"unexpected answer from the Teltonika wiki: {e}") from e


def short_version(fw):
    """'00.07.24.10' -> '7.24.10' (the folder on the download server)."""
    return ".".join(str(int(part)) for part in fw.split(".")[1:])


def release(wikitext, model, family, track="stable"):
    """The release of `track` for `model` in the template, or None when the
    model or its fields are missing. Raises on values that do not look right."""
    block = re.search(rf"^\|\s*{re.escape(model)}\s*=\s*\{{\{{(.*?)^\}}\}}", wikitext, re.M | re.S)
    if not block:
        return None
    fields = dict(FIELD.findall(block.group(1)))
    prefix = TRACKS[track]
    fw, md5 = fields.get(f"{prefix}_fw", ""), fields.get(f"{prefix}_md5", "").lower()
    if not fw or not md5:
        return None
    if not FW.fullmatch(fw) or not MD5.fullmatch(md5) or not FAMILY.fullmatch(family):
        raise RouterFirmwareError(f"{model}: unreadable {track} release {fw!r} / {md5!r}")
    date = DATE.fullmatch(fields.get(f"{prefix}_date", ""))
    version = f"{family}_R_{fw}"
    name = f"{version}_WEBUI.bin"
    return {
        "model": model,
        "family": family,
        "track": track,
        "version": version,
        "short": short_version(fw),
        "name": name,
        "md5": md5,
        "released": "-".join(date.groups()) if date else None,
        "source": f"{DOWNLOAD_BASE}/{short_version(fw)}/{family}/{name}",
    }


# ---------------------------------------------------------------------------- files


def directory():
    path = os.path.join(settings.FIRMWARE_DIR, SUBDIR)
    os.makedirs(path, exist_ok=True)
    return path


def _hashes(path):
    md5, sha256, size = hashlib.md5(usedforsecurity=False), hashlib.sha256(), 0
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(CHUNK), b""):
            md5.update(chunk)
            sha256.update(chunk)
            size += len(chunk)
    return md5.hexdigest(), sha256.hexdigest(), size


def _write_json(path, data):
    fd, temp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".meta-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(data, out, indent=2)
            out.write("\n")
        os.chmod(temp, 0o644)
        os.replace(temp, path)
    except BaseException:
        os.unlink(temp)
        raise


def _entry(rel, models, size, sha256, downloaded):
    """The <image>.json: the channel entry (FirmwareImage of the app) plus where it came from."""
    return {
        "id": rel["version"],
        "version": rel["version"],
        "family": rel["family"],
        "models": models,
        "url": f"{SUBDIR}/{rel['name']}",
        "size": size,
        "sha256": sha256,
        "md5": rel["md5"],
        "track": rel["track"],
        "released": rel["released"],
        "source": rel["source"],
        "downloaded_at": downloaded,
    }


def _download(rel, target):
    """Downloads the image to a hidden temp file next to `target` and checks the
    MD5 from the wiki -> (temp path, sha256, size). Nothing is left on failure."""
    fd, temp = tempfile.mkstemp(dir=os.path.dirname(target), prefix=".download-")
    md5, sha256, size = hashlib.md5(usedforsecurity=False), hashlib.sha256(), 0
    try:
        with os.fdopen(fd, "wb") as out, requests.get(
            rel["source"], stream=True, headers={"User-Agent": USER_AGENT}, timeout=TIMEOUT
        ) as response:
            response.raise_for_status()
            for chunk in response.iter_content(CHUNK):
                size += len(chunk)
                if size > MAX_IMAGE_SIZE:
                    raise RouterFirmwareError(f"{rel['name']}: larger than {MAX_IMAGE_SIZE} bytes")
                md5.update(chunk)
                sha256.update(chunk)
                out.write(chunk)
        if md5.hexdigest() != rel["md5"]:
            raise RouterFirmwareError(f"{rel['name']}: MD5 {md5.hexdigest()}, the wiki says {rel['md5']}")
        os.chmod(temp, 0o644)
        return temp, sha256.hexdigest(), size
    except BaseException:
        os.unlink(temp)
        raise


def _channel_files(path):
    """The image file names routers/channel.json lists - they are never deleted."""
    try:
        with open(os.path.join(path, "channel.json"), encoding="utf-8") as f:
            return {os.path.basename(image.get("url", "")) for image in json.load(f).get("images", [])}
    except FileNotFoundError:
        return set()
    except (ValueError, AttributeError) as e:
        raise RouterFirmwareError(f"routers/channel.json is unreadable, nothing pruned: {e}") from e


def _version_key(name):
    match = re.search(r"_R_([0-9.]+)_WEBUI\.bin$", name)
    return [int(p) for p in match.group(1).split(".")] if match else []


def prune(families, keep, dry_run=False):
    """Per family the `keep` newest images stay, and every image the channel
    lists; older ones go with their .json. Only Teltonika's own file names of
    the configured families are touched. -> the deleted file names."""
    if keep < 1:
        return []
    path = directory()
    listed = _channel_files(path)
    deleted = []
    for family in sorted(families):
        pattern = re.compile(rf"{re.escape(family)}_R_[0-9.]+_WEBUI\.bin")
        images = sorted((n for n in os.listdir(path) if pattern.fullmatch(n)), key=_version_key, reverse=True)
        for name in images[keep:]:
            if name in listed:
                continue
            if not dry_run:
                os.unlink(os.path.join(path, name))
                with contextlib.suppress(FileNotFoundError):
                    os.unlink(os.path.join(path, name + ".json"))
            deleted.append(name)
    return deleted


# ---------------------------------------------------------------------------- check


def check(dry_run=False, models=None, track=None, wikitext=None):
    """Compares Teltonika's current release of every model with FIRMWARE_DIR/routers/
    and downloads what is missing (not with `dry_run`). Models of one family
    share an image. -> {"track", "releases": [...], "new": [...], "present":
    [...], "failed": [...], "pruned": [...]} with the image names."""
    models = models or settings.ROUTER_FIRMWARE_MODELS
    track = track or settings.ROUTER_FIRMWARE_TRACK
    if track not in TRACKS:
        raise RouterFirmwareError(f"unknown track {track!r} (stable or latest)")
    result = {"track": track, "releases": [], "new": [], "present": [], "failed": [], "pruned": []}
    if wikitext is None:
        try:
            wikitext = fetch_template()
        except (requests.RequestException, RouterFirmwareError) as e:
            log.warning("router firmware: Teltonika wiki not readable: %s", e)
            result["failed"].append({"source": WIKI_API, "error": str(e)})
            return result

    images = {}
    for model, family in models.items():
        try:
            rel = release(wikitext, model, family, track)
        except RouterFirmwareError as e:
            result["failed"].append({"model": model, "error": str(e)})
            continue
        if rel is None:
            result["failed"].append({"model": model, "error": "not in the Teltonika template"})
            continue
        result["releases"].append(rel)
        image = images.setdefault(rel["name"], {**rel, "models": []})
        if image["md5"] != rel["md5"]:
            result["failed"].append({"model": model, "error": f"{rel['name']}: other MD5 than for {image['models']}"})
            continue
        image["models"].append(model)

    path = directory()
    for name, rel in sorted(images.items()):
        target, meta = os.path.join(path, name), os.path.join(path, name + ".json")
        try:
            if os.path.exists(target):
                if not os.path.exists(meta) and not dry_run:
                    # Copied by hand: check it against the wiki, then describe it.
                    md5, sha256, size = _hashes(target)
                    if md5 != rel["md5"]:
                        raise RouterFirmwareError(f"{name} is here, but its MD5 {md5} is not the wiki's {rel['md5']}")
                    _write_json(meta, _entry(rel, rel["models"], size, sha256, None))
                result["present"].append(name)
                continue
            if dry_run:
                result["new"].append(name)
                continue
            temp, sha256, size = _download(rel, target)
            try:
                _write_json(meta, _entry(rel, rel["models"], size, sha256, datetime.now(UTC).isoformat()))
                os.replace(temp, target)
            except BaseException:
                os.unlink(temp)
                raise
            log.info("router firmware %s downloaded (%s bytes, sha256 %s)", name, size, sha256)
            result["new"].append(name)
        except (requests.RequestException, OSError, RouterFirmwareError) as e:
            log.warning("router firmware %s: %s", name, e)
            result["failed"].append({"image": name, "error": str(e)})

    try:
        families = set(models.values())
        result["pruned"] = prune(families, settings.ROUTER_FIRMWARE_KEEP, dry_run=dry_run)
    except (OSError, RouterFirmwareError) as e:
        result["failed"].append({"prune": True, "error": str(e)})
    return result


def notify(result):
    """Mail to ROUTER_FIRMWARE_NOTIFY when something new was downloaded or a
    check failed. -> True when a mail went out."""
    recipients = settings.ROUTER_FIRMWARE_NOTIFY
    if not recipients or not (result["new"] or result["failed"]):
        return False
    from progeo.helper.emailhelper import send_mail

    path = directory()
    lines = []
    if result["new"]:
        lines.append(f"New router firmware from Teltonika ({result['track']}), stored in media/firmware/{SUBDIR}/:")
        for name in result["new"]:
            lines.append("")
            lines.append(f"  {name}")
            try:
                with open(os.path.join(path, name + ".json"), encoding="utf-8") as f:
                    entry = json.load(f)
                lines.append(f"    models {', '.join(entry['models'])}, released {entry['released']}")
                lines.append(f"    size {entry['size']}, sha256 {entry['sha256']}")
                lines.append(f"    changelog: https://wiki.teltonika-networks.com/view/{entry['models'][0]}_Firmware_Downloads")
            except (OSError, ValueError, KeyError, IndexError):
                pass
        lines += [
            "",
            "The app does not offer it yet: add the entry from the image's .json to",
            f"{SUBDIR}/channel.json, approve it for the models, and sign the channel.",
        ]
    if result["failed"]:
        lines += ["", "Problems:"] + [f"  {item}" for item in result["failed"]]
    if result["pruned"]:
        lines += ["", "Deleted (older than the newest kept): " + ", ".join(result["pruned"])]
    subject = (
        f"Router firmware: {', '.join(result['new'])}" if result["new"] else "Router firmware: check failed"
    )
    return send_mail(recipients, subject, "\n".join(lines), [], category="system") is not None
