"""The GeobaseWEB endpoints (progeo/v1/legacy/geobase/views.py) against the
original PHP scripts.

fixtures/geobase/geobase_oracle.json was recorded by running the unchanged
scripts of the old server (catch.php, live/ack/exec_<st>.php, wdog.php,
reply.php) under PHP 8.3 with the requests of fixtures/geobase/oracle/
cases.json - see oracle/record.sh. Per request it holds the answer, the
files that appeared or changed, the mails (PHPMailer stub, mail()) and
PHP's warnings. Here every site's requests are replayed in the same order
against Django and compared: answers byte for byte (only the random temp
file name differs), stored files by hash, PHP's log lines as GeobaseEvents,
mails by recipients/subject/body/attachment.

Deliberate differences (bugs of the scripts) are listed in DIVERGENCES and
asserted as such. Two more by design: files only the old customer pages
used are answered alike but not kept (sites.Site.keep), and Hollandse
Brug's database mail lost the " - Test" of its subject.
"""

import base64
import hashlib
import io
import json
import re
from datetime import timedelta
from pathlib import Path

import pytest
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.utils import timezone

from progeo.v1.legacy.geobase import views
from progeo.v1.legacy.geobase.sites import SITES
from progeo.v1.models import GeobaseEvent

FIXTURES = Path(__file__).parent / "fixtures" / "geobase"
ORACLE = json.loads((FIXTURES / "geobase_oracle.json").read_text(encoding="utf-8"))
RESULTS = ORACLE["results"]

LOG_FILE = re.compile(r"^(logcatch|loglive_\w+|logwdog)\.txt$")
SMARTEX_FILE = re.compile(r"^files/smartex/s\d+(?:_\d+)?\.txt$")
TEMP_FILE = re.compile(r"Temp file: /tmp/php[A-Za-z0-9]{6}<br />")
DATE = re.compile(r"\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}")

# Case id -> what Django does instead of the PHP (see views.py).
DIVERGENCES = {
    # PHP mailed an empty subject without attachment when lname_nau.txt was missing.
    "afv_exec_nau_without_lname": "no mail without lname file",
}
# PHP compared the client's type exactly; Django lower-cases it, so
# "TEXT/PLAIN" is accepted (no device ever got through with it before).
ACCEPTED_DESPITE_PHP = {"afv_type_upper_case": "files/lname_nau.txt"}
# reply.php mailed the posted text to its recipient list - now to ProGeo only
# (mails.send_reply): of the PHP's mails, the one to the staff address.
STAFF_ONLY_SCRIPTS = {"reply.php"}
STAFF = "geologger-team@progeo.com"


@pytest.fixture(autouse=True)
def _no_mail_throttle_from_other_tests():
    """The mail throttle lives in the cache (Redis) - which outlives a test."""
    cache.clear()


@pytest.fixture
def geobase_dir(settings, tmp_path):
    """The folders as record.sh set them up: invented address lists."""
    settings.GEOBASE_DIR = str(tmp_path)
    settings.GEOBASE_IMPORT_ASYNC = False
    settings.GEOBASE_STAFF_EMAIL = "geologger-team@progeo.com"
    conf = tmp_path / "Afvalzorg" / "conf"
    conf.mkdir(parents=True)
    (conf / "email_hol_mod.txt").write_text("geologger-hol@progeo.com")
    (conf / "email_sch_mod.txt").write_text("geologger-sch@progeo.com")
    (conf / "email_nau.txt").write_text("deponie-nau@progeo.com;labor-nau@progeo.com")
    return tmp_path


@pytest.fixture
def sent_mails(monkeypatch):
    calls = []

    def fake_send_mail(sent_to, subject, message, files, **kwargs):
        calls.append({"to": list(sent_to), "subject": subject, "message": message,
                      "files": list(files), "html": kwargs.get("html")})
        return "sent"

    monkeypatch.setattr("progeo.helper.emailhelper.send_mail", fake_send_mail)
    return calls


def _content(spec) -> bytes:
    if "fill" in spec:
        return spec["fill"].encode() * spec["size"]
    if "b64" in spec:
        return base64.b64decode(spec["b64"])
    return spec["text"].encode("utf-8")


def _request(client, case):
    path = f"/GeobaseWEB/{case['site']}/{case['path']}"
    if case.get("query"):
        path += "?" + case["query"]
    extra = {"HTTP_" + name.upper().replace("-", "_"): value for name, value in case.get("headers", {}).items()}
    extra["REMOTE_ADDR"] = "127.0.0.1"
    if case["method"] == "GET":
        return client.get(path, **extra)
    data = dict(case.get("form", {}))
    spec = case.get("file")
    if spec:
        data[spec.get("field", "file")] = SimpleUploadedFile(spec["name"], _content(spec), content_type=spec["type"])
    return client.post(path, data, **extra)


def _php_body(result) -> str:
    body = TEMP_FILE.sub("Temp file: <tmp><br />", result["body"])
    # exec_<st>.php echoed the sender's name last ("Team" in the recording).
    return body.replace("<br><br><br>Team<br>", "<br><br><br><br>")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _php_log_lines(result, prefix):
    """The new lines PHP appended to its log file `prefix`*.txt."""
    lines = []
    for rel, entry in result["changed"].items():
        if Path(rel).name.startswith(prefix):
            lines.extend(entry.get("text", "").splitlines())
    return lines


def _expected_mails(result):
    """[(recipient, subject, body, attachment name or None)] of the PHP run -
    one entry per recipient (PHPMailer ran with SingleTo)."""
    mails = []
    for mail in result["mails"]:
        attachments = [args for name, args in mail["calls"] if name == "AddAttachment"]
        attached = next((Path(args[0]).name for args in attachments if args[2]), None)
        for name, args in mail["calls"]:
            if name in ("addAddress", "addBCC"):
                mails.append((args[0], mail["subject"], mail["body"], attached))
    for block in result["sendmail"].split("----- sendmail")[1:]:
        head, _, body = block.partition("\r\n\r\n")
        to = re.search(r"^To: (.+?)\r?$", head, re.MULTILINE).group(1)
        subject = re.search(r"^Subject: (.+?)\r?$", head, re.MULTILINE).group(1)
        # reply.php's first subject had a stray " t" (sites.REPLY_SUBJECT).
        subject = subject.removesuffix(" t")
        mails.append((to, subject, body.strip(), None))
    # exec_hol.php's subject ended in " - Test" (sites.py: dropped).
    return [(to, subject.removesuffix(" - Test"), body, attached) for to, subject, body, attached in mails]


def _actual_mails(calls):
    """Our send_mail calls, one entry per recipient."""
    mails = []
    for call in calls:
        body = call["html"] if call["html"] is not None else call["message"].strip()
        attached = Path(call["files"][0]).name if call["files"] else None
        mails.extend((recipient, call["subject"], body, attached) for recipient in call["to"])
    return mails


def _normalize_mail(mail):
    recipients, subject, body, attached = mail
    return recipients, subject, DATE.sub("<date>", body), attached


def _as_site(result, site, path=None):
    """A recorded result replayed against another site that runs the same
    PHP script (C2's catch.php/catchc.php/wdog.php are stabi's)."""
    case = {**result["case"], "site": site, "path": path or result["case"]["path"]}
    changed = {f"GeobaseWEB/{site}/{rel.split('/', 2)[2]}": entry for rel, entry in result["changed"].items()}
    return {**result, "case": case, "changed": changed}


def _replay(client, geobase_dir, sent_mails, site, results=None):
    problems = []
    for result in results if results is not None else (r for r in RESULTS if r["case"]["site"] == site):
        case = result["case"]
        case_id = case["id"]
        last_event = GeobaseEvent.objects.using("default").order_by("-id").values_list("id", flat=True).first() or 0
        mails_before = len(sent_mails)
        # Every recorded request was the first of its kind: no mail throttling
        # between them (mails.first_within - tested on its own).
        cache.clear()

        response = _request(client, case)

        if response.status_code != result["status"]:
            problems.append(f"{case_id}: status {response.status_code}, PHP {result['status']}")
        if response["Content-Type"] != result["content_type"]:
            problems.append(f"{case_id}: content type {response['Content-Type']!r}, PHP {result['content_type']!r}")
        body = TEMP_FILE.sub("Temp file: <tmp><br />", response.content.decode("utf-8"))
        if case_id in ACCEPTED_DESPITE_PHP:
            if not body.endswith(f"Stored in: {ACCEPTED_DESPITE_PHP[case_id]}"):
                problems.append(f"{case_id}: expected to be accepted, answered {body!r}")
            continue
        if body != _php_body(result):
            problems.append(f"{case_id}: body\n  ours {body!r}\n  PHP  {_php_body(result)!r}")

        # Files: everything PHP wrote except its log files, by hash.
        stored = False
        for rel, entry in result["changed"].items():
            rel = rel.split("/", 2)[2]  # without GeobaseWEB/<site>/
            if LOG_FILE.match(Path(rel).name):
                continue
            stored = True
            if SMARTEX_FILE.match(rel):
                candidates = sorted((geobase_dir / site / "files" / "smartex").glob("s*.txt"))
                if not any(_sha(path) == entry["sha256"] for path in candidates):
                    problems.append(f"{case_id}: no smartex file with the content of {rel}")
                continue
            path = geobase_dir / site / rel
            if not SITES[site].keeps(Path(rel).name):
                if path.exists():
                    problems.append(f"{case_id}: {rel} kept - only the portal's files are")
                continue
            if not path.is_file():
                problems.append(f"{case_id}: {rel} not stored")
            elif _sha(path) != entry["sha256"]:
                problems.append(f"{case_id}: {rel} differs from PHP's")
        if result["removed"]:
            problems.append(f"{case_id}: PHP removed {result['removed']} - not expected by this test")

        # PHP's log line -> our event (the first one of the request).
        event = GeobaseEvent.objects.using("default").filter(id__gt=last_event).order_by("id").first()
        script = Path(case["path"]).name
        if event is None:
            problems.append(f"{case_id}: no event logged")
        elif script in ("catch.php", "catchc.php"):
            line = _php_log_lines(result, "logcatch")[-1]
            php_name = line.split("; ")[2] if len(line.split("; ")) > 2 else ""
            expected_kind = GeobaseEvent.Kind.UPLOAD if stored else GeobaseEvent.Kind.REJECTED
            if event.kind != expected_kind or event.name != php_name:
                problems.append(f"{case_id}: event {event.kind}/{event.name!r}, PHP logged {expected_kind}/{php_name!r}")
        elif script.startswith("live_"):
            php_status = _php_log_lines(result, "loglive")[-1].split("; ")[-1]
            if event.kind != GeobaseEvent.Kind.LIVE or event.name != php_status or event.station != script[5:8]:
                problems.append(f"{case_id}: event {event.kind}/{event.station}/{event.name!r}, PHP {php_status!r}")
        elif script == "wdog.php" and (event.kind != GeobaseEvent.Kind.WDOG or not _php_log_lines(result, "logwdog")):
            problems.append(f"{case_id}: event {event.kind}")

        # Mails.
        expected = sorted(_normalize_mail(mail) for mail in _expected_mails(result)
                          if script not in STAFF_ONLY_SCRIPTS or mail[0] == STAFF)
        actual = sorted(_normalize_mail(mail) for mail in _actual_mails(sent_mails[mails_before:]))
        if case_id in DIVERGENCES:
            if actual:
                problems.append(f"{case_id}: expected no mail ({DIVERGENCES[case_id]}), sent {actual}")
            if event is None or event.kind != GeobaseEvent.Kind.ERROR:
                problems.append(f"{case_id}: the refusal is not logged as an error event")
        elif actual != expected:
            problems.append(f"{case_id}: mails\n  ours {actual}\n  PHP  {expected}")
    return problems


@pytest.mark.parametrize("site", ["Afvalzorg", "krefeld", "stabi"])
def test_replays_the_recorded_php_behaviour(client, geobase_dir, sent_mails, site):
    assert any(result["case"]["site"] == site for result in RESULTS)
    problems = _replay(client, geobase_dir, sent_mails, site)
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize("script", ["catch.php", "catchc.php", "wdog.php"])
def test_c2_answers_like_the_recorded_stabi_scripts(client, geobase_dir, sent_mails, script):
    """C2's catch.php, catchc.php and wdog.php are stabi's, byte for byte."""
    recorded = "wdog.php" if script == "wdog.php" else "catch.php"
    results = [_as_site(r, "C2", script) for r in RESULTS
               if r["case"]["site"] == "stabi" and r["case"]["path"] == recorded]
    assert results
    problems = _replay(client, geobase_dir, sent_mails, "C2", results)
    assert not problems, "\n".join(problems)


def test_the_oracle_covers_every_endpoint():
    scripts = {(r["case"]["site"], re.sub(r"_(hol|sch|nau)", "_<st>", r["case"]["path"])) for r in RESULTS}
    assert scripts >= {
        ("Afvalzorg", "catch.php"), ("Afvalzorg", "wdog.php"),
        ("Afvalzorg", "files/live_<st>.php"), ("Afvalzorg", "files/ack_<st>.php"), ("Afvalzorg", "files/exec_<st>.php"),
        ("krefeld", "catch.php"), ("stabi", "catch.php"), ("stabi", "reply.php"), ("stabi", "wdog.php"),
    }


# ------------------------------------------------------- beyond the oracle

def _upload(client, site, name, content, content_type="text/plain", **extra):
    return client.post(f"/GeobaseWEB/{site}/catch.php",
                       {"file": SimpleUploadedFile(name, content, content_type=content_type)}, **extra)


def test_two_smartex_files_of_the_same_second_are_both_kept(client, geobase_dir, monkeypatch):
    monkeypatch.setattr("progeo.v1.legacy.geobase.storage.time.time", lambda: 1796235038.4)
    _upload(client, "Afvalzorg", "DATA.TXT", b"first")
    _upload(client, "Afvalzorg", "DATA.TXT", b"second")

    folder = geobase_dir / "Afvalzorg" / "files" / "smartex"
    assert sorted(p.name for p in folder.iterdir()) == ["s1796235038.txt", "s1796235038_1.txt"]
    assert (folder / "s1796235038.txt").read_bytes() == b"first"
    assert not (geobase_dir / "Afvalzorg" / "files" / "DATA.TXT").exists()


def test_a_name_django_drops_is_refused_like_php_did(client, geobase_dir):
    # The test client refuses such a name itself - the multipart body by hand.
    body = (b'--B\r\nContent-Disposition: form-data; name="file"; filename=".."\r\n'
            b"Content-Type: text/plain\r\n\r\nx\r\n--B--\r\n")
    response = client.generic("POST", "/GeobaseWEB/Afvalzorg/catch.php", body,
                              content_type="multipart/form-data; boundary=B")
    assert response.content == b""
    assert GeobaseEvent.objects.using("default").order_by("-id").first().kind == GeobaseEvent.Kind.REJECTED


def test_exec_without_the_zip_mails_without_attachment(client, geobase_dir, sent_mails):
    _upload(client, "Afvalzorg", "lname_sch.txt", b"database_20261101_084102.zip\r\n")

    client.get("/GeobaseWEB/Afvalzorg/files/exec_sch.php")

    assert {call["to"][0] for call in sent_mails} == {"geologger-sch@progeo.com", "geologger-team@progeo.com"}
    assert all(call["files"] == [] for call in sent_mails)
    assert all(call["subject"] == "New database Schoteroog" for call in sent_mails)


def test_exec_attaches_the_database_named_in_lname(client, geobase_dir, sent_mails):
    _upload(client, "Afvalzorg", "database_20261101_084102.zip", b"PK\x05\x06" + b"\0" * 18, "application/zip")
    _upload(client, "Afvalzorg", "lname_sch.txt", b"database_20261101_084102.zip\r\n")

    client.get("/GeobaseWEB/Afvalzorg/files/exec_sch.php")

    zip_path = geobase_dir / "Afvalzorg" / "files" / "database_20261101_084102.zip"
    assert [call["files"] for call in sent_mails] == [[str(zip_path)], [str(zip_path)]]
    event = GeobaseEvent.objects.using("default").filter(kind=GeobaseEvent.Kind.EXEC).latest("id")
    assert event.station == "sch" and event.name == "database_20261101_084102.zip" and event.detail["attached"]


def test_ack_without_staff_address_sends_nothing(client, geobase_dir, sent_mails, settings):
    settings.GEOBASE_STAFF_EMAIL = ""
    response = client.get("/GeobaseWEB/Afvalzorg/files/ack_hol.php")
    assert response.status_code == 200
    assert sent_mails == []


def test_reply_escapes_the_echoed_message(client, geobase_dir, sent_mails):
    response = client.post("/GeobaseWEB/stabi/reply.php", {"Meldung": "<script>x</script>"})
    assert b"<script>" not in response.content
    assert b"&lt;script&gt;x&lt;/script&gt;" in response.content
    # The mail itself is plain text and carries the message as sent.
    assert {call["message"] for call in sent_mails} == {"<script>x</script>"}


def test_config_files_are_served_unchanged(client, geobase_dir):
    plan = b"V1\r\n1\r\n0\r\n14\r\n0\r\n2\r\n1\r\n16"
    (geobase_dir / "Afvalzorg" / "conf" / "confighol.txt").write_bytes(plan)

    response = client.get("/GeobaseWEB/Afvalzorg/confighol.txt")

    assert response.status_code == 200
    assert response.content == plan
    assert GeobaseEvent.objects.using("default").latest("id").kind == GeobaseEvent.Kind.CONFIG


def test_a_missing_config_file_is_404_and_logged(client, geobase_dir):
    response = client.get("/GeobaseWEB/Afvalzorg/configSch.txt")
    assert response.status_code == 404
    event = GeobaseEvent.objects.using("default").latest("id")
    assert event.kind == GeobaseEvent.Kind.ERROR and event.name == "configSch.txt"


@pytest.mark.parametrize("path", [
    "/GeobaseWEB/Afvalzorg/email_hol_mod.txt",     # the address lists are not served
    "/GeobaseWEB/Afvalzorg/conf/confighol.txt",
    "/GeobaseWEB/Afvalzorg/files/live_xyz.php",
    "/GeobaseWEB/afvalzorg/catch.php",             # case-sensitive like Apache
    "/GeobaseWEB/Afvalzorg/edit_hol.php",          # the customer pages were not migrated
])
def test_only_the_device_endpoints_exist(client, geobase_dir, path):
    assert client.get(path).status_code == 404


def test_the_endpoints_are_not_redirected_to_https(client, geobase_dir, settings):
    settings.SECURE_SSL_REDIRECT = True
    response = client.get("/GeobaseWEB/Afvalzorg/files/live_hol.php?E0=x")
    assert response.status_code == 200


@pytest.mark.parametrize(("peer", "real", "expected"), [
    ("172.18.0.5", "203.0.113.7", "203.0.113.7"),   # through nginx (docker network)
    ("127.0.0.1", "203.0.113.7", "203.0.113.7"),
    ("8.8.4.4", "203.0.113.7", "8.8.4.4"),          # a public peer can't pass an address off
    ("172.18.0.5", None, "172.18.0.5"),
    ("172.18.0.5", "not-an-ip", "172.18.0.5"),
])
def test_remote_ip(rf, peer, real, expected):
    meta = {"REMOTE_ADDR": peer}
    if real is not None:
        meta["HTTP_X_REAL_IP"] = real
    assert views.remote_ip(rf.get("/", **meta)) == expected


def test_the_client_behind_nginx_is_logged(client, geobase_dir):
    client.get("/GeobaseWEB/Afvalzorg/files/live_sch.php?E0=26121-08:31--1-1-18-08-messen",
               HTTP_X_REAL_IP="203.0.113.7", REMOTE_ADDR="172.18.0.5")
    event = GeobaseEvent.objects.using("default").latest("id")
    assert (event.station, event.name, event.remote_ip) == ("sch", "26121-08:31--1-1-18-08-messen", "203.0.113.7")


def test_the_stations_credentials_are_not_checked(client, geobase_dir):
    """The geologgers still send the old Basic Auth - it changes nothing."""
    response = client.get("/GeobaseWEB/Afvalzorg/files/live_hol.php?E0=x",
                          HTTP_AUTHORIZATION="Basic dGVzdGt1bmRlOmdlaGVpbQ==")
    assert (response.status_code, response.content) == (200, b"\r\n")


def test_portal_files_are_answered_but_not_kept(client, geobase_dir):
    response = _upload(client, "Afvalzorg", "Hol_A.svg", b"<svg/>", content_type="image/svg+xml")

    assert response.content.endswith(b"Stored in: files/Hol_A.svg")
    assert not (geobase_dir / "Afvalzorg" / "files" / "Hol_A.svg").exists()
    event = GeobaseEvent.objects.using("default").latest("id")
    assert (event.kind, event.name, event.detail["stored"]) == (GeobaseEvent.Kind.UPLOAD, "Hol_A.svg", None)


@pytest.mark.parametrize("name", ["COM.BAT", "DATES.TXT", "TIME.TXT", "MEA1.DAT", "com.bin"])
def test_c2_downloads_are_served_unchanged(client, geobase_dir, name):
    conf = geobase_dir / "C2" / "conf"
    conf.mkdir(parents=True)
    (conf / name).write_bytes(b"01-01-o\r\n01-02-o\r\n")

    response = client.get(f"/GeobaseWEB/C2/{name}")

    assert response.status_code == 200
    assert response.content == b"01-01-o\r\n01-02-o\r\n"
    event = GeobaseEvent.objects.using("default").latest("id")
    assert (event.site, event.kind, event.name) == ("C2", GeobaseEvent.Kind.CONFIG, name)


def test_a_missing_c2_download_is_404_and_logged(client, geobase_dir):
    assert client.get("/GeobaseWEB/C2/TIME.TXT").status_code == 404
    event = GeobaseEvent.objects.using("default").latest("id")
    assert (event.kind, event.name) == (GeobaseEvent.Kind.ERROR, "TIME.TXT")


@pytest.mark.parametrize("path", [
    "/GeobaseWEB/C2/logcatch.txt",
    "/GeobaseWEB/C2/26K303F8.tmd",
    "/GeobaseWEB/C2/conf/TIME.TXT",
    "/GeobaseWEB/C2/time.txt",
    "/GeobaseWEB/stabi/catchc.php",
])
def test_c2_serves_only_the_logger_files(client, geobase_dir, path):
    assert client.get(path).status_code == 404


def test_c2_keeps_its_day_files_only(client, geobase_dir):
    for name in ("26A023FB.ack", "lfname.txt", "26E033F9.tld"):
        response = _upload(client, "C2", name, b"x", content_type="application/octet-stream")
        assert response.content.endswith(f"Stored in: {name}".encode())

    assert sorted(p.name for p in (geobase_dir / "C2").iterdir() if p.is_file()) == ["26E033F9.tld"]


# ------------------------------------------------------- attacks

@pytest.mark.parametrize("named", ["../conf/email_hol_mod.txt", "/etc/passwd", "../../../../.env",
                                   "database_20261116_144900.zip/../../conf/email_hol_mod.txt"])
def test_exec_never_mails_a_file_lname_points_out_of_the_folder(client, geobase_dir, sent_mails, named):
    """lname_<st>.txt is an upload like any other - its name must not pick the attachment."""
    _upload(client, "Afvalzorg", "lname_hol.txt", f"{named}\r\n".encode())

    client.get("/GeobaseWEB/Afvalzorg/files/exec_hol.php")

    assert sent_mails == []
    event = GeobaseEvent.objects.using("default").filter(station="hol").latest("id")
    assert event.kind == GeobaseEvent.Kind.ERROR and "no database zip" in event.detail["reason"]


def test_exec_escapes_the_name_from_lname(client, geobase_dir, sent_mails):
    _upload(client, "Afvalzorg", "lname_hol.txt", b"<script>alert(1)</script>\r\n")

    response = client.get("/GeobaseWEB/Afvalzorg/files/exec_hol.php")

    assert b"<script>" not in response.content
    assert b"&lt;script&gt;" in response.content


def test_the_upload_answer_escapes_name_and_type(client, geobase_dir):
    response = _upload(client, "stabi", "<img src=x onerror=alert(1)>.txt", b"x",
                       content_type="text/plain")

    assert b"<img" not in response.content
    assert b"Upload: &lt;img src=x onerror=alert(1)&gt;.txt<br />" in response.content


@pytest.mark.parametrize("path", ["/GeobaseWEB/stabi/wdog.php", "/GeobaseWEB/Afvalzorg/files/live_hol.php?E0=x"])
def test_the_answers_are_sandboxed_from_the_portal(client, geobase_dir, path):
    response = client.get(path)
    assert response["Content-Security-Policy"] == "sandbox"
    assert response["X-Content-Type-Options"] == "nosniff"


# ------------------------------------------------------- throttling, sender log

def test_a_flood_of_exec_calls_mails_a_database_once(client, geobase_dir, sent_mails):
    _upload(client, "Afvalzorg", "lname_sch.txt", b"database_20261101_084102.zip\r\n")

    for _ in range(5):
        response = client.get("/GeobaseWEB/Afvalzorg/files/exec_sch.php")
        assert response.status_code == 200

    assert sorted(call["to"][0] for call in sent_mails) == ["geologger-sch@progeo.com", STAFF]
    last = GeobaseEvent.objects.using("default").filter(station="sch").latest("id")
    assert (last.kind, last.detail["throttled"]) == (GeobaseEvent.Kind.EXEC, True)

    # The next database is news: mailed again.
    _upload(client, "Afvalzorg", "lname_sch.txt", b"database_20261102_084102.zip\r\n")
    client.get("/GeobaseWEB/Afvalzorg/files/exec_sch.php")
    assert len(sent_mails) == 4


def test_ack_mails_once_per_station_in_ten_minutes(client, geobase_dir, sent_mails):
    for _ in range(3):
        client.get("/GeobaseWEB/Afvalzorg/files/ack_hol.php")
    client.get("/GeobaseWEB/Afvalzorg/files/ack_sch.php")

    assert [call["subject"] for call in sent_mails] == [
        "Geologger Hollandse Brug, Auto-Messung wird gestartet.",
        "Geologger Schoteroog, Auto-Messung wird gestartet.",
    ]
    mailed = list(GeobaseEvent.objects.using("default").filter(kind=GeobaseEvent.Kind.ACK, station="hol")
                  .order_by("id").values_list("detail__mailed", flat=True))
    assert mailed == [1, 0, 0]


def test_reply_goes_to_progeo_only_and_is_throttled(client, geobase_dir, sent_mails):
    client.post("/GeobaseWEB/stabi/reply.php", {"Meldung": "Bitte rufen Sie https://example.invalid an"})
    client.post("/GeobaseWEB/stabi/reply.php", {"Meldung": "noch einmal"})

    assert [(call["to"], call["message"]) for call in sent_mails] == [
        ([STAFF], "Bitte rufen Sie https://example.invalid an"),
    ]
    # Both messages are kept in the log.
    logged = list(GeobaseEvent.objects.using("default").filter(kind=GeobaseEvent.Kind.REPLY)
                  .order_by("id").values_list("detail__message", flat=True))
    assert logged == ["Bitte rufen Sie https://example.invalid an", "noch einmal"]


@pytest.mark.parametrize(("header", "expected"), [
    (None, None),
    ("Basic " + base64.b64encode(b"geologger:geheim").decode(), "geologger"),
    ("Basic " + base64.b64encode(b"nur-name").decode(), "nur-name"),
    ("Basic !!kein-base64!!", ""),
    ("Bearer abc", ""),
])
def test_the_basic_auth_user_is_logged_never_the_password(client, geobase_dir, header, expected):
    extra = {"HTTP_AUTHORIZATION": header} if header is not None else {}
    client.get("/GeobaseWEB/stabi/wdog.php", **extra)

    event = GeobaseEvent.objects.using("default").latest("id")
    assert event.detail["auth_user"] == expected
    assert "geheim" not in json.dumps(event.detail)


def test_geobase_senders_lists_ips_and_auth_users_per_site(client, geobase_dir):
    auth = "Basic " + base64.b64encode(b"geologger:geheim").decode()
    for _ in range(3):
        client.get("/GeobaseWEB/Afvalzorg/files/live_hol.php?E0=x", HTTP_X_REAL_IP="203.0.113.7",
                   REMOTE_ADDR="172.18.0.5", HTTP_AUTHORIZATION=auth)
    client.get("/GeobaseWEB/C2/wdog.php", HTTP_X_REAL_IP="198.51.100.4", REMOTE_ADDR="172.18.0.5")
    out = io.StringIO()

    call_command("geobase_senders", stdout=out)

    text = out.getvalue()
    assert "Afvalzorg/hol" in text and "C2/-" in text
    hol_line = next(line for line in text.splitlines() if "203.0.113.7" in line)
    assert "3x" in hol_line and "auth: geologger" in hol_line
    c2_line = next(line for line in text.splitlines() if "198.51.100.4" in line)
    assert "auth: -" in c2_line
    assert "geheim" not in text


# ------------------------------------------------------ folder limits, retention

def test_a_full_folder_takes_no_new_file_and_mails_progeo_once(client, geobase_dir, settings, sent_mails):
    settings.GEOBASE_MAX_FILES = 5  # conf/ holds 3 address files
    _upload(client, "Afvalzorg", "lname_hol.txt", b"database_20261101_084102.zip\r\n")
    _upload(client, "Afvalzorg", "DATA.TXT", b"first")

    for content in (b"second", b"third"):
        response = _upload(client, "Afvalzorg", "DATA.TXT", content)
        # Answered like a failed store - as the PHP did.
        assert response.status_code == 200 and response.content.endswith(b"Stored in: files/DATA.TXT")
    # A known file is still replaced: no file more.
    _upload(client, "Afvalzorg", "lname_hol.txt", b"database_20261102_084102.zip\r\n")

    files = geobase_dir / "Afvalzorg" / "files"
    assert [path.read_bytes() for path in (files / "smartex").iterdir()] == [b"first"]
    assert (files / "lname_hol.txt").read_bytes() == b"database_20261102_084102.zip\r\n"
    rejected = GeobaseEvent.objects.using("default").filter(kind=GeobaseEvent.Kind.REJECTED)
    assert list(rejected.values_list("detail__reason", flat=True)) == ["limit: files", "limit: files"]
    assert [call["subject"] for call in sent_mails] == [
        "GeobaseWEB Afvalzorg: Ordner voll (5 Dateien) - Uploads werden verworfen"]


def test_a_folder_at_its_space_limit_takes_nothing(client, geobase_dir, settings, sent_mails):
    settings.GEOBASE_MAX_MB = 0

    _upload(client, "Afvalzorg", "lname_hol.txt", b"database_20261101_084102.zip\r\n")

    assert not (geobase_dir / "Afvalzorg" / "files" / "lname_hol.txt").exists()
    event = GeobaseEvent.objects.using("default").latest("id")
    assert (event.kind, event.detail["reason"]) == (GeobaseEvent.Kind.REJECTED, "limit: space")


def test_geobase_events_are_deleted_after_their_retention(settings):
    from progeo.tasks import cleanup_geobase_events

    settings.GEOBASE_EVENT_RETENTION_DAYS = 30
    events = GeobaseEvent.objects.using("default")
    events.create(site="C2", kind=GeobaseEvent.Kind.WDOG, created=timezone.now() - timedelta(days=31))
    kept = events.create(site="C2", kind=GeobaseEvent.Kind.WDOG, created=timezone.now() - timedelta(days=29))

    assert cleanup_geobase_events() == {"deleted": 1}
    assert list(events.values_list("id", flat=True)) == [kept.pk]
