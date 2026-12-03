"""Weekly Teltonika firmware check (helper/router_firmware.py): reading the wiki
template, downloading with the MD5 check, the .json next to the image, pruning."""
import hashlib
import json
import os

import pytest
import requests
from django.test import override_settings

from progeo.helper import router_firmware as rf

IMAGE = b"RutOS image bytes " * 1000
IMAGE_MD5 = hashlib.md5(IMAGE).hexdigest()


def _block(model, latest, factory, md5=IMAGE_MD5, latest_md5=None):
    return f"""<!---{model}_START--->
| {model} = {{{{Template: Networking_rutos_latest_firmware_download
| name         = {{{{{{name}}}}}}
| series       = {{{{{{series}}}}}}
| latest_fw = {latest}
| latest_date = 2026.12.01
| latest_md5 = {latest_md5 or md5}
| latest_size = 13
| factory_fw = {factory}
| factory_date = 2026.11.30
| factory_md5 = {md5}
| factory_size = 13
| all_fw       = {{{{#if:{{{{{{all_fw|}}}}}}|{{{{{{all_fw}}}}}}|0}}}}
}}}}
<!---{model}_END--->
"""


WIKITEXT = "{{#switch:{{{name}}}\n" + _block("RUT901", "00.07.25", "00.07.24.10") + _block(
    "RUT906", "00.07.25", "00.07.24.10"
) + "}}"


class FakeResponse:
    def __init__(self, body, status=200):
        self.body, self.status_code = body, status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}")

    def iter_content(self, size):
        for i in range(0, len(self.body), size):
            yield self.body[i:i + size]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def firmware_dir(tmp_path):
    with override_settings(
        FIRMWARE_DIR=str(tmp_path),
        ROUTER_FIRMWARE_MODELS={"RUT901": "RUT9M"},
        ROUTER_FIRMWARE_TRACK="stable",
        ROUTER_FIRMWARE_KEEP=3,
        ROUTER_FIRMWARE_NOTIFY=[],
    ):
        yield tmp_path / "routers"


@pytest.fixture
def downloads(monkeypatch):
    calls = []

    def fake_get(url, **kwargs):
        calls.append(url)
        return FakeResponse(IMAGE)

    monkeypatch.setattr(rf.requests, "get", fake_get)
    return calls


def test_release_reads_stable_and_latest():
    stable = rf.release(WIKITEXT, "RUT901", "RUT9M", "stable")
    assert stable["version"] == "RUT9M_R_00.07.24.10"
    assert stable["released"] == "2026-11-30"
    assert stable["source"] == (
        "https://firmware.teltonika-networks.com/7.24.10/RUT9M/RUT9M_R_00.07.24.10_WEBUI.bin"
    )
    latest = rf.release(WIKITEXT, "RUT901", "RUT9M", "latest")
    assert latest["source"] == "https://firmware.teltonika-networks.com/7.25/RUT9M/RUT9M_R_00.07.25_WEBUI.bin"
    assert rf.release(WIKITEXT, "RUT241", "RUT2M") is None


def test_release_refuses_odd_values():
    with pytest.raises(rf.RouterFirmwareError):
        rf.release(_block("RUT901", "7.25/../x", "00.07.24.10"), "RUT901", "RUT9M", "latest")


def test_downloads_new_image_with_channel_entry(firmware_dir, downloads):
    result = rf.check(wikitext=WIKITEXT)

    assert result["new"] == ["RUT9M_R_00.07.24.10_WEBUI.bin"] and not result["failed"]
    assert (firmware_dir / "RUT9M_R_00.07.24.10_WEBUI.bin").read_bytes() == IMAGE
    entry = json.loads((firmware_dir / "RUT9M_R_00.07.24.10_WEBUI.bin.json").read_text())
    assert entry["id"] == entry["version"] == "RUT9M_R_00.07.24.10"
    assert entry["family"] == "RUT9M" and entry["models"] == ["RUT901"]
    assert entry["url"] == "routers/RUT9M_R_00.07.24.10_WEBUI.bin"
    assert entry["size"] == len(IMAGE)
    assert entry["sha256"] == hashlib.sha256(IMAGE).hexdigest()
    assert not [n for n in os.listdir(firmware_dir) if n.startswith(".")]

    again = rf.check(wikitext=WIKITEXT)
    assert again["present"] == ["RUT9M_R_00.07.24.10_WEBUI.bin"] and not again["new"]
    assert len(downloads) == 1


def test_models_of_one_family_share_the_image(firmware_dir, downloads):
    with override_settings(ROUTER_FIRMWARE_MODELS={"RUT901": "RUT9M", "RUT906": "RUT9M"}):
        result = rf.check(wikitext=WIKITEXT)
    assert result["new"] == ["RUT9M_R_00.07.24.10_WEBUI.bin"] and len(downloads) == 1
    entry = json.loads((firmware_dir / "RUT9M_R_00.07.24.10_WEBUI.bin.json").read_text())
    assert entry["models"] == ["RUT901", "RUT906"]


def test_md5_mismatch_keeps_nothing(firmware_dir, monkeypatch):
    monkeypatch.setattr(rf.requests, "get", lambda url, **kw: FakeResponse(b"something else"))
    result = rf.check(wikitext=WIKITEXT)
    assert not result["new"] and "MD5" in result["failed"][0]["error"]
    assert os.listdir(firmware_dir) == []


def test_http_error_is_reported(firmware_dir, monkeypatch):
    monkeypatch.setattr(rf.requests, "get", lambda url, **kw: FakeResponse(b"", status=404))
    result = rf.check(wikitext=WIKITEXT)
    assert "404" in result["failed"][0]["error"] and os.listdir(firmware_dir) == []


def test_unreachable_wiki_is_reported(firmware_dir, monkeypatch):
    def down(url, **kwargs):
        raise requests.ConnectionError("no route")

    monkeypatch.setattr(rf.requests, "get", down)
    result = rf.check()
    assert result["failed"] == [{"source": rf.WIKI_API, "error": "no route"}] and not result["releases"]


def test_dry_run_downloads_nothing(firmware_dir, downloads):
    result = rf.check(dry_run=True, wikitext=WIKITEXT)
    assert result["new"] == ["RUT9M_R_00.07.24.10_WEBUI.bin"]
    assert downloads == [] and os.listdir(firmware_dir) == []


def test_image_copied_by_hand_gets_its_json(firmware_dir, downloads):
    firmware_dir.mkdir()
    (firmware_dir / "RUT9M_R_00.07.24.10_WEBUI.bin").write_bytes(IMAGE)
    result = rf.check(wikitext=WIKITEXT)
    assert result["present"] == ["RUT9M_R_00.07.24.10_WEBUI.bin"] and downloads == []
    assert json.loads((firmware_dir / "RUT9M_R_00.07.24.10_WEBUI.bin.json").read_text())["downloaded_at"] is None


def test_prune_keeps_newest_and_channel_images(firmware_dir):
    firmware_dir.mkdir()
    for v in ("00.07.22", "00.07.23.7", "00.07.24", "00.07.24.8", "00.07.24.10"):
        (firmware_dir / f"RUT9M_R_{v}_WEBUI.bin").write_bytes(b"x")
        (firmware_dir / f"RUT9M_R_{v}_WEBUI.bin.json").write_text("{}")
    (firmware_dir / "RUT2M_R_00.07.01_WEBUI.bin").write_bytes(b"x")  # not a configured family
    (firmware_dir / "channel.json").write_text(json.dumps({"images": [{"url": "routers/RUT9M_R_00.07.22_WEBUI.bin"}]}))

    with override_settings(ROUTER_FIRMWARE_KEEP=2):
        assert rf.prune({"RUT9M"}, 2) == ["RUT9M_R_00.07.24_WEBUI.bin", "RUT9M_R_00.07.23.7_WEBUI.bin"]
    left = sorted(n for n in os.listdir(firmware_dir) if n.endswith(".bin"))
    assert left == [
        "RUT2M_R_00.07.01_WEBUI.bin",
        "RUT9M_R_00.07.22_WEBUI.bin",
        "RUT9M_R_00.07.24.10_WEBUI.bin",
        "RUT9M_R_00.07.24.8_WEBUI.bin",
    ]
    assert not (firmware_dir / "RUT9M_R_00.07.24_WEBUI.bin.json").exists()


def test_notify_mails_new_images(firmware_dir, downloads, monkeypatch):
    sent = []
    monkeypatch.setattr(
        "progeo.helper.emailhelper.send_mail",
        lambda to, subject, message, files, **kw: sent.append((to, subject, message)) or "hash",
    )
    result = rf.check(wikitext=WIKITEXT)
    assert rf.notify(result) is False  # no recipients configured
    with override_settings(ROUTER_FIRMWARE_NOTIFY=["ops@example.com"]):
        assert rf.notify(result) is True
        assert rf.notify(rf.check(wikitext=WIKITEXT)) is False  # nothing new, nothing failed
    (to, subject, message), = sent
    assert to == ["ops@example.com"] and "RUT9M_R_00.07.24.10_WEBUI.bin" in subject
    assert hashlib.sha256(IMAGE).hexdigest() in message and "channel.json" in message
