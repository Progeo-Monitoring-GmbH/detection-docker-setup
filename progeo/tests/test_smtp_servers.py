"""Several SMTP servers (helper/smtp_servers.py): the main config and the
white-label owners' logins. Which one sends a mail (default / project /
recipients), the reachability check, the Schnittstelle page's endpoints and
the assignment of the old platform's owners (assign_owner_smtp)."""

import io
import json
import socket

import pytest
from django.core.management import call_command

from progeo.helper import config_secrets, emailhelper, interface_config, smtp_servers
from progeo.tests import factories as f
from progeo.tests.mailfakes import SMTP, fake_smtp  # noqa: F401
from progeo.v1.models import SystemConfig

KEYS = [interface_config.OWNER_SMTP_KEY, smtp_servers.ROUTING_KEY]
SMTP_VIEW = ("module_interface_enabled", "module_interface_smtp_enabled")
SMTP_EDIT = (*SMTP_VIEW, "module_interface_smtp_edit")
PARTNER = {"sender": "partner@progeo.com", "sender_name": "Partnerportal", "reply_to": "", "server": "smtp.partner.test",
           "port": 2525, "username": "login@progeo.com", "password": "partner-pw"}


class RecordingSMTP:
    """Which server a mail went to, with which login and envelope."""

    sent = []

    def __init__(self, server, port, timeout=None):
        self.server, self.port, self.login_as = server, port, None

    def ehlo(self):
        pass

    def starttls(self):
        pass

    def login(self, username, password):
        self.login_as = (username, password)

    def sendmail(self, sender, recipients, message):
        RecordingSMTP.sent.append({"server": self.server, "port": self.port, "login": self.login_as,
                                   "envelope": sender, "message": message})
        return {}

    def quit(self):
        pass

    def close(self):
        pass


@pytest.fixture(autouse=True)
def clean():
    SystemConfig.objects.using(f.DB).filter(key__in=KEYS).delete()
    yield
    SystemConfig.objects.using(f.DB).filter(key__in=KEYS).delete()


@pytest.fixture
def recording(fake_smtp, monkeypatch):  # noqa: F811
    RecordingSMTP.sent = []
    monkeypatch.setattr(emailhelper.smtplib, "SMTP", RecordingSMTP)
    return RecordingSMTP


@pytest.fixture
def partner():
    interface_config.set_owner_smtp_config("partner", PARTNER)
    return "partner"


def _login(api_client, *perms):
    api_client.force_authenticate(user=f.make_user(perms=perms))


# -- routing -----------------------------------------------------------------

def test_without_routing_the_main_server_sends(recording, partner):
    assert emailhelper.send_mail(["kunde@progeo.com"], f.unique("main"), "x", [])

    assert recording.sent[-1]["server"] == SMTP["server"]


def test_an_assigned_project_goes_via_its_owners_server(recording, partner):
    location = f.make_location(f.make_account(), project_id=987654)
    smtp_servers.set_routing(projects={"987654": partner})

    assert emailhelper.send_mail(["kunde@progeo.com"], f.unique("proj"), "x", [], location=location)

    mail = recording.sent[-1]
    assert (mail["server"], mail["port"]) == ("smtp.partner.test", 2525)
    assert mail["login"] == ("login@progeo.com", "partner-pw")
    assert mail["envelope"] == "login@progeo.com"
    assert "From: Partnerportal <partner@progeo.com>" in mail["message"]


def test_recipients_who_are_all_users_of_one_owner(recording, partner):
    user = f.make_user(email="kai.partner@progeo.com")
    other = f.make_user(email="kim.main@progeo.com")
    smtp_servers.set_routing(users={str(user.pk): partner})

    emailhelper.send_mail(["Kai.Partner@progeo.com"], f.unique("u1"), "x", [])
    assert recording.sent[-1]["server"] == "smtp.partner.test"
    # Mixed recipients: the default server.
    emailhelper.send_mail([user.email, other.email], f.unique("u2"), "x", [])
    assert recording.sent[-1]["server"] == SMTP["server"]
    # A recipient who is no user: the default server.
    emailhelper.send_mail([user.email, "fremd@progeo.com"], f.unique("u3"), "x", [])
    assert recording.sent[-1]["server"] == SMTP["server"]


def test_the_default_can_be_an_owners_server(recording, partner):
    smtp_servers.set_routing(default=partner)

    emailhelper.send_mail(["kunde@progeo.com"], f.unique("default"), "x", [])

    assert recording.sent[-1]["server"] == "smtp.partner.test"


def test_an_incomplete_owner_server_falls_back_to_the_main_one(recording):
    interface_config.set_owner_smtp_config("broken", {"server": "", "sender": ""})
    smtp_servers.set_routing(default="broken")

    emailhelper.send_mail(["kunde@progeo.com"], f.unique("fallback"), "x", [])

    assert recording.sent[-1]["server"] == SMTP["server"]


def test_routing_to_an_unknown_server_is_refused():
    with pytest.raises(smtp_servers.RoutingError):
        smtp_servers.set_routing(default="nobody")


def test_deleting_a_server_drops_its_assignments(partner):
    smtp_servers.set_routing(default=partner, projects={"1": partner}, users={"2": partner})

    assert interface_config.delete_owner_smtp_config(partner)

    assert smtp_servers.routing() == {"default": "", "projects": {}, "users": {}}
    assert interface_config.get_owner_smtp_config(partner) is None


# -- ping --------------------------------------------------------------------

class FakeSocket:
    greeting = b"220 smtp ready\r\n"

    def __init__(self, *args, **kwargs):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def settimeout(self, timeout):
        pass

    def recv(self, size):
        return FakeSocket.greeting

    def sendall(self, data):
        pass


def test_ping_checks_connect_and_greeting(monkeypatch):
    monkeypatch.setattr(socket, "create_connection", lambda *args, **kwargs: FakeSocket())
    assert smtp_servers.ping("smtp.progeo.com", 587)["ok"] is True

    FakeSocket.greeting = b"HTTP/1.1 400"
    try:
        result = smtp_servers.ping("smtp.progeo.com", 587)
    finally:
        FakeSocket.greeting = b"220 smtp ready\r\n"
    assert result["ok"] is False and "greeting" in result["error"]


def test_ping_reports_an_unreachable_server(monkeypatch):
    def refuse(*args, **kwargs):
        raise ConnectionRefusedError("connection refused")

    monkeypatch.setattr(socket, "create_connection", refuse)
    result = smtp_servers.ping("smtp.progeo.com", 587)

    assert result == {"ok": False, "ms": None, "error": "connection refused"}
    assert smtp_servers.ping("", 587)["ok"] is False


# -- endpoints ---------------------------------------------------------------

def test_servers_endpoint_lists_main_and_owners_masked(api_client, fake_smtp, partner):  # noqa: F811
    smtp_servers.set_routing(projects={"5": partner})
    _login(api_client, *SMTP_VIEW)

    body = api_client.get("/v1/interface/smtp/servers/").json()

    keys = [server["key"] for server in body["servers"]]
    assert keys == ["", "partner"]
    assert all(server["password"] in ("", "********") for server in body["servers"])
    assert "partner-pw" not in json.dumps(body) and "pw\"" not in json.dumps(body["servers"][0])
    assert body["servers"][1]["projects"] == 1
    assert body["routing"]["projects"] == [{"project_id": "5", "server": "partner", "locations": []}]


def test_ping_endpoint_pings_each_server(api_client, fake_smtp, partner, monkeypatch):  # noqa: F811
    seen = []
    monkeypatch.setattr(smtp_servers, "ping", lambda server, port: seen.append((server, int(port))) or
                        {"ok": True, "ms": 1, "error": None})
    _login(api_client, *SMTP_VIEW)

    body = api_client.get("/v1/interface/smtp/ping/").json()

    assert set(body["ping"]) == {"", "partner"}
    assert sorted(seen) == [("smtp.partner.test", 2525), (SMTP["server"], 587)]


def test_editing_servers_needs_smtp_edit(api_client, partner):
    _login(api_client, *SMTP_VIEW)

    assert api_client.post("/v1/interface/smtp/servers/partner/", PARTNER, format="json").status_code == 403
    assert api_client.post("/v1/interface/smtp/servers/partner/delete/", {}, format="json").status_code == 403
    assert api_client.post("/v1/interface/smtp/routing/", {"default": "partner"}, format="json").status_code == 403


def test_save_keeps_the_masked_password_encrypted(api_client, partner):
    _login(api_client, *SMTP_EDIT)

    response = api_client.post("/v1/interface/smtp/servers/partner/", {**PARTNER, "password": "********",
                                                                       "sender_name": "Neu"}, format="json")

    assert response.status_code == 200
    stored = SystemConfig.objects.using(f.DB).get(key=interface_config.OWNER_SMTP_KEY).value["partner"]
    assert config_secrets.is_encrypted(stored["password"])
    assert interface_config.get_owner_smtp_config("partner")["password"] == "partner-pw"
    assert interface_config.get_owner_smtp_config("partner")["sender_name"] == "Neu"


def test_invalid_server_key_is_refused(api_client):
    _login(api_client, *SMTP_EDIT)

    assert api_client.post("/v1/interface/smtp/servers/Not%20OK/", {}, format="json").status_code == 400


def test_server_test_uses_its_own_login(api_client, partner, monkeypatch):
    calls = []
    monkeypatch.setattr(emailhelper, "test_smtp_connection", lambda cfg: calls.append(cfg) or {"ok": True})
    _login(api_client, *SMTP_VIEW)

    body = api_client.post("/v1/interface/smtp/servers/partner/test/", {}, format="json").json()

    assert body["test"] == {"ok": True}
    assert (calls[0]["server"], calls[0]["username"], calls[0]["password"]) == \
        ("smtp.partner.test", "login@progeo.com", "partner-pw")
    # The stored password never follows a test to another host.
    _login(api_client, *SMTP_EDIT)
    api_client.post("/v1/interface/smtp/servers/partner/test/", {"server": "evil.test", "password": "********"},
                    format="json")
    assert calls[1]["server"] == "evil.test" and calls[1]["password"] == ""


def test_routing_endpoint_assigns_by_project_and_address(api_client, partner):
    f.make_location(f.make_account(), project_id=424242)
    user = f.make_user(email="lena.partner@progeo.com")
    _login(api_client, *SMTP_EDIT)

    response = api_client.post("/v1/interface/smtp/routing/", {
        "projects": {"424242": "partner"}, "users": {"Lena.Partner@progeo.com": "partner"}}, format="json")

    assert response.status_code == 200, response.content
    assert smtp_servers.routing()["projects"] == {"424242": "partner"}
    assert smtp_servers.routing()["users"] == {str(user.pk): "partner"}
    # Unknown targets / servers are refused, nothing changes.
    assert api_client.post("/v1/interface/smtp/routing/", {"projects": {"1": "partner"}},
                           format="json").status_code == 400
    assert api_client.post("/v1/interface/smtp/routing/", {"default": "nobody"}, format="json").status_code == 400
    # "" removes.
    api_client.post("/v1/interface/smtp/routing/", {"projects": {"424242": ""}}, format="json")
    assert smtp_servers.routing()["projects"] == {}


# -- assign_owner_smtp -------------------------------------------------------

def test_assign_owner_smtp_from_the_old_tables(tmp_path, partner):
    user = f.make_user(email="tom.partner@progeo.com")
    projects = tmp_path / "bad_projects.php.json"
    projects.write_text(json.dumps([
        {"project_ID": "111", "owner": "partner"}, {"project_ID": "112", "owner": "progeo"},
        {"project_ID": "113", "owner": "unknown"}, {"project_ID": "x", "owner": "partner"},
    ]), encoding="utf-8")
    users = tmp_path / "bad_user.php.json"
    users.write_text(json.dumps([
        {"email": "Tom.Partner@progeo.com", "owner": "partner"}, {"email": "gone@progeo.com", "owner": "partner"},
        {"email": "main@progeo.com", "owner": "progeo"},
    ]), encoding="utf-8")
    out = io.StringIO()

    call_command("assign_owner_smtp", "--projects", str(projects), "--users", str(users), "--dry-run", stdout=out)
    assert smtp_servers.routing()["projects"] == {}

    call_command("assign_owner_smtp", "--projects", str(projects), "--users", str(users), stdout=out)
    assert smtp_servers.routing()["projects"] == {"111": "partner"}
    assert smtp_servers.routing()["users"] == {str(user.pk): "partner"}
    assert "'unknown' has no SMTP config" in out.getvalue()
