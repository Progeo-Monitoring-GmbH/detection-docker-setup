"""What tells a user that someone else uses their vault (progeo/vault/activity.py,
docs/specs/password_manager.md "Aktivität und Alarme"): known devices and the
mail about a new one, the user's own activity, and the alarms - many secrets
fetched in a short time, the secret of a decoy."""

import hashlib

import pytest
from django.test import override_settings

from progeo.helper import emailhelper, outbound
from progeo.vault import activity, keys
from progeo.vault.models import VaultAudit, VaultDevice, VaultItem, VaultSession
from progeo.vault.protocol import b64u_bytes
from progeo.vault.tests import helpers as h
from progeo.vault.tests.reference_client import Client

pytestmark = pytest.mark.django_db

Action = VaultAudit.Action
FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
META = {"name": "Kundenportal", "username": "technik@progeo.com", "urls": ["https://portal.progeo.com/login"]}
SECRET = {"password": "Portal-Passwort-geheim-0815"}


def code(response):
    return response.status_code, response.json().get("code")


def entries(**filters):
    return list(VaultAudit.objects.using(h.DB).filter(**filters).order_by("id"))


@pytest.fixture
def mails(monkeypatch):
    """The notices that would be mailed: (recipient, context)."""
    sent = []

    def dispatch(_task, to, template, context, category):
        assert (template, category) == ("vault_notice", "vault")
        sent.append((to[0], context))

    monkeypatch.setattr(outbound, "dispatch", dispatch)
    return sent


def events(mails):
    return [(to, context["event"]) for to, context in mails]


@pytest.fixture
def clock(monkeypatch):
    """The seconds the vault counts in (common.now), movable."""
    class Clock:
        now = 1_800_000_000

        def forward(self, seconds):
            self.now += seconds

    moved = Clock()
    for module in (keys, activity, __import__("progeo.vault.audit", fromlist=["audit"])):
        monkeypatch.setattr(module, "now", lambda: moved.now)
    return moved


@pytest.fixture
def alice(mails):
    """Enrolled and unlocked in her browser - with a mail address for the notices."""
    return h.client(email="alice.ahorn@progeo.com")


def other_browser(client, **changes) -> Client:
    """The same user with the same master password - somewhere else."""
    other = Client(client.user, client.password)
    for name, value in changes.items():
        setattr(other, name, value)
    return other


# ============================================================================== known devices


def test_the_browser_the_vault_was_set_up_in_is_known(alice, mails):
    assert mails == []
    assert alice.activity == {"new_device": False, "last_unlock": None, "failed_unlocks": 0}
    (device,) = VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk)
    assert device.client == "portal"
    # Only the hash of the id the browser keeps.
    assert device.device_hash == hashlib.sha256(b64u_bytes(alice.device)).hexdigest()
    assert alice.device not in str(list(VaultAudit.objects.using(h.DB).values_list("detail", flat=True)))


def test_an_unlock_from_another_browser_is_mailed_once(alice, mails):
    other = other_browser(alice, kind="extension")
    assert other.unlock().status_code == 200
    assert other.activity["new_device"] is True
    ((to, context),) = mails
    assert to == "alice.ahorn@progeo.com"
    assert (context["event"], context["account"], context["extension"]) == ("new_device", to, True)
    assert context["ip"] == "127.0.0.1" and context["vault_url"].endswith("/vault/")
    assert entries(action=Action.UNLOCKED)[-1].detail["new_device"] is True
    # From then on it is a known browser.
    assert other.unlock().status_code == 200
    assert other.activity["new_device"] is False
    assert len(mails) == 1
    assert VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk).count() == 2


def test_a_client_that_names_no_device_is_new_every_time(alice, mails):
    """Leaving the id out is not the quiet way in."""
    other = other_browser(alice, device=None)
    assert other.unlock().status_code == 200
    assert other.unlock().status_code == 200
    assert events(mails) == [("alice.ahorn@progeo.com", "new_device")] * 2
    assert VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk).count() == 1
    assert VaultSession.objects.using(h.DB).filter(user_id=alice.user.pk, device__isnull=True).count() == 2


@pytest.mark.parametrize("device", ["", "kurz", "A" * 44, 4711, ["A" * 43]])
def test_a_malformed_device_is_refused(alice, device):
    response = alice.call("post", "keys/unlock/", {"auth_key": alice.auth_key(), "device": device}, session=False)
    assert code(response) == (400, "invalid_format")


def test_a_wrong_master_password_makes_no_browser_known(alice, mails):
    other = other_browser(alice)
    assert other.unlock("falsch").status_code == 403
    assert mails == []
    assert VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk).count() == 1
    # The try is in the audit log with the browser it came from.
    (failed,) = entries(action=Action.UNLOCK_FAILED)
    assert failed.detail["device"] == hashlib.sha256(b64u_bytes(other.device)).hexdigest()[:activity.SHORT]


def test_one_users_browser_is_not_known_for_another(alice, mails):
    bob = h.client(email="bernd.buche@progeo.com")
    bob.device = alice.device
    assert bob.unlock().status_code == 200
    assert events(mails) == [("bernd.buche@progeo.com", "new_device")]


def test_a_new_master_password_forgets_every_other_browser(alice, mails):
    other = other_browser(alice)
    assert other.unlock().status_code == 200
    assert alice.change_password("Ein-neues-Hauptpasswort-2027").status_code == 200
    assert events(mails)[1:] == [("alice.ahorn@progeo.com", "password_changed")]
    (device,) = VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk)
    assert device.device_hash == hashlib.sha256(b64u_bytes(alice.device)).hexdigest()
    # Whoever knew the old one and learns the new one is announced again.
    other.password = alice.password
    assert other.unlock().status_code == 200
    assert events(mails)[2:] == [("alice.ahorn@progeo.com", "new_device")]
    # ... the browser the password was changed in is not.
    alice.lock()
    assert alice.unlock().status_code == 200
    assert len(mails) == 3


def test_a_reset_is_mailed_and_forgets_the_browsers(alice, mails):
    alice.user.set_password("Login-Passwort-0815")
    alice.user.save(using=h.DB)
    assert alice.call("post", "keys/reset/", {"password": "Login-Passwort-0815"}).status_code == 200
    ((to, context),) = mails
    assert (to, context["event"], context["by_admin"], context["ip"]) == (
        "alice.ahorn@progeo.com", "keys_reset", False, "127.0.0.1")
    assert not VaultDevice.objects.using(h.DB).filter(user_id=alice.user.pk).exists()


def test_a_reset_by_an_administrator_is_mailed_to_the_user(alice, mails):
    admin = Client(h.member(h.ADMIN, email="anton.admin@progeo.com"), h.MASTER_PASSWORD)
    assert admin.call("post", f"admin/users/{alice.user.pk}/reset/").status_code == 200
    ((to, context),) = mails
    assert (to, context["event"], context["by_admin"]) == ("alice.ahorn@progeo.com", "keys_reset", True)
    # Not the administrator's address and browser: the user's vault was not used from there.
    assert (context["ip"], context["browser"]) == ("", "")


def test_the_lock_after_wrong_master_passwords_is_mailed(clock, alice, mails):
    other = other_browser(alice)
    for _ in range(10):
        assert other.unlock("falsch").status_code == 403
        clock.forward(301)
    ((to, context),) = mails
    assert (to, context["event"], context["minutes"]) == ("alice.ahorn@progeo.com", "unlock_locked", 15)


def test_a_notice_that_cannot_be_mailed_does_not_break_the_unlock(alice, monkeypatch):
    def broken(*args):
        raise RuntimeError("no broker")

    monkeypatch.setattr(outbound, "dispatch", broken)
    assert other_browser(alice).unlock().status_code == 200


# ============================================================================== the own activity


def test_an_unlock_tells_about_the_one_before_and_the_wrong_tries_since(clock, alice):
    alice.api.credentials(HTTP_USER_AGENT=FIREFOX)
    alice.lock()
    assert alice.unlock().status_code == 200
    first = clock.now
    clock.forward(3600)
    other = other_browser(alice)
    assert other.unlock("falsch").status_code == 403
    assert other.unlock("auch falsch").status_code == 403
    assert other.unlock().status_code == 200
    assert other.activity == {
        "new_device": True, "failed_unlocks": 2,
        "last_unlock": {"time": first, "ip": "127.0.0.1", "client": "portal", "browser": "Firefox 133 · Windows",
                        "this_device": False},
    }
    # The next one in the first browser: the other one's unlock, no wrong tries since.
    alice.lock()
    assert alice.unlock().status_code == 200
    assert alice.activity["failed_unlocks"] == 0
    assert alice.activity["last_unlock"]["time"] == clock.now
    assert alice.activity["last_unlock"]["this_device"] is False


def test_the_own_activity_lists_the_unlocked_sessions(clock, alice):
    clock.forward(60)
    other = other_browser(alice, kind="extension")
    other.api.credentials(HTTP_USER_AGENT=FIREFOX)
    assert other.unlock().status_code == 200
    sessions = other.ok("get", "activity/")["sessions"]
    assert [(session["client"], session["browser"], session["current"]) for session in sessions] == [
        ("extension", "Firefox 133 · Windows", True), ("portal", None, False)]
    assert sessions[0]["ip"] == "127.0.0.1" and sessions[0]["created_at"] == clock.now
    # A session that ran out is none.
    clock.forward(16 * 60)
    assert other.unlock().status_code == 200
    assert [session["current"] for session in other.ok("get", "activity/")["sessions"]] == [True]


def test_the_own_activity_shows_what_the_user_did_and_what_was_done_to_them(alice):
    bob = h.client()
    vault = h.shared_vault(bob, (alice, "reader"))
    item = alice.create_item(alice.personal_vault(), META, SECRET)
    alice.item(item)
    listed = alice.ok("get", "activity/")["entries"]
    assert [entry["action"] for entry in listed] == [
        "item_secret_read", "item_created", "member_added", "unlocked", "vault_created", "keys_enrolled"]
    assert listed[2]["user_id"] == bob.user.pk and listed[2]["vault_id"] == vault
    assert (listed[3]["this_device"], listed[3]["client"]) == (True, "portal")
    assert listed[0]["item_id"] == item
    # Nothing of anyone else: bob's own entries are not alice's.
    assert all(alice.user.pk in (entry["user_id"], entry["target_user_id"]) for entry in listed)
    assert len(bob.ok("get", "activity/")["entries"]) == 5


def test_the_own_activity_pages_back(alice):
    for _ in range(3):
        alice.create_item(alice.personal_vault(), META, SECRET)
    first = alice.ok("get", "activity/?limit=2")
    assert [entry["action"] for entry in first["entries"]] == ["item_created", "item_created"]
    rest = alice.ok("get", f"activity/?limit=10&before={first['next_before']}")
    assert [entry["action"] for entry in rest["entries"]] == ["item_created", "unlocked", "vault_created", "keys_enrolled"]
    assert rest["next_before"] is None
    assert code(alice.call("get", "activity/?limit=viele")) == (400, "invalid_format")


def test_the_own_activity_needs_the_unlocked_vault(alice):
    alice.lock()
    assert code(alice.call("get", "activity/")) == (403, "vault_locked")


@pytest.mark.parametrize("user_agent, shown", [
    (FIREFOX, "Firefox 133 · Windows"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 "
     "Edg/131.0.0.0", "Edge 131 · Windows"),
    ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
     "Chrome 131 · Linux"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 "
     "Safari/605.1.15", "Safari 18 · macOS"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 "
     "Mobile/15E148 Safari/604.1", "Safari 18 · iOS"),
    ("curl/8.9.1", "curl/8.9.1"),
    ("x" * 300, "x" * 60),
    ("", ""),
])
def test_a_browser_is_named_as_a_person_knows_it(user_agent, shown):
    assert activity.describe_agent(user_agent) == shown


# ============================================================================== alarms


def fetch(client, item_id):
    """The secret as the server hands it out - the reference client would
    ask for the vault's key next, and after an alarm the vault is locked."""
    response = client.call("get", f"items/{item_id}/")
    assert response.status_code == 200 and response.json()["secret"], response.content
    return response


def some_items(client, count, vault=None):
    vault = vault or client.personal_vault()
    return [client.create_item(vault, {**META, "name": f"Zugang {number}"}, SECRET) for number in range(count)]


@override_settings(VAULT_BULK_READ_ITEMS=3)
def test_many_secrets_in_a_short_time_raise_an_alarm(alice, mails):
    admin = h.member(h.ADMIN, email="anton.admin@progeo.com")
    h.member(email="uwe.unbeteiligt@progeo.com")
    first, second, third = some_items(alice, 3)
    for item_id in (first, second, first, first):
        fetch(alice, item_id)
    # Two different ones so far - the same one again and again is no theft.
    assert mails == [] and not entries(action=Action.ALERT_BULK_READ)
    # The one that raises the alarm is still answered: a refusal would tell.
    fetch(alice, third)
    (alert,) = entries(action=Action.ALERT_BULK_READ)
    assert (alert.user_id, alert.detail) == (alice.user.pk, {"items": 3, "seconds": 600, "sessions_ended": 1})
    assert sorted(events(mails)) == [("alice.ahorn@progeo.com", "bulk_read"), (admin.email, "bulk_read")]
    assert mails[0][1]["items"] == 3 and mails[0][1]["minutes"] == 10 and mails[0][1]["locked"] is True
    # The unlocked sessions are over: a stolen one is worth nothing now.
    assert not VaultSession.objects.using(h.DB).filter(user_id=alice.user.pk).exists()
    assert code(alice.call("get", f"items/{first}/")) == (403, "vault_locked")


@override_settings(VAULT_BULK_READ_ITEMS=2)
def test_the_alarm_is_raised_once_per_stretch_of_time(clock, alice, mails):
    items = some_items(alice, 4)
    fetch(alice, items[0]), fetch(alice, items[1])
    assert alice.unlock().status_code == 200
    fetch(alice, items[2])
    assert len(entries(action=Action.ALERT_BULK_READ)) == 1 and len(mails) == 1
    assert VaultSession.objects.using(h.DB).filter(user_id=alice.user.pk).exists()
    # Later it starts anew - what was fetched before no longer counts.
    clock.forward(601)
    assert alice.unlock().status_code == 200
    fetch(alice, items[3])
    assert len(entries(action=Action.ALERT_BULK_READ)) == 1
    fetch(alice, items[0])
    assert len(entries(action=Action.ALERT_BULK_READ)) == 2 and len(mails) == 2


@override_settings(VAULT_BULK_READ_ITEMS=2)
def test_one_users_fetches_do_not_count_for_another(alice, mails):
    bob = h.client()
    vault = h.shared_vault(alice, (bob, "reader"))
    first, second = some_items(alice, 2, vault)
    fetch(alice, first), fetch(bob, second)
    assert mails == []


@override_settings(VAULT_BULK_READ_ITEMS=2, VAULT_ALARM_LOCKS=False)
def test_an_alarm_can_leave_the_sessions_open(alice, mails):
    for item_id in some_items(alice, 2):
        fetch(alice, item_id)
    assert mails[0][1]["locked"] is False
    assert entries(action=Action.ALERT_BULK_READ)[0].detail["sessions_ended"] == 0
    assert alice.ok("get", "vaults/")


@override_settings(VAULT_BULK_READ_ITEMS=0)
def test_the_alarm_for_many_secrets_can_be_switched_off(alice, mails):
    for item_id in some_items(alice, 5):
        alice.item(item_id)
    assert mails == [] and not entries(action=Action.ALERT_BULK_READ)


def test_the_secret_of_a_decoy_raises_an_alarm_at_once(alice, mails):
    admin = h.member(h.ADMIN, email="anton.admin@progeo.com")
    vault = alice.personal_vault()
    decoy = alice.create_item(vault, {**META, "name": "Bank"}, SECRET, decoy=True)
    assert VaultItem.objects.using(h.DB).get(pk=decoy).decoy is True
    alice.items(vault), alice.lookup("https://portal.progeo.com/")
    assert mails == []
    fetch(alice, decoy)
    (alert,) = entries(action=Action.ALERT_DECOY_READ)
    assert (alert.user_id, str(alert.item_id), alert.detail) == (alice.user.pk, decoy, {"sessions_ended": 1})
    assert sorted(events(mails)) == [("alice.ahorn@progeo.com", "decoy_read"), (admin.email, "decoy_read")]
    assert code(alice.call("get", "vaults/")) == (403, "vault_locked")


def test_a_decoy_raises_its_alarm_once_per_stretch_of_time(clock, alice, mails):
    """How its owner gets rid of it: open it (alarm), unlock again, delete it."""
    decoy = alice.create_item(alice.personal_vault(), META, SECRET, decoy=True)
    fetch(alice, decoy)
    assert alice.unlock().status_code == 200
    fetch(alice, decoy)
    assert len(mails) == 1 and len(entries(action=Action.ALERT_DECOY_READ)) == 1
    assert alice.call("delete", f"items/{decoy}/").status_code == 200
    # Another decoy is its own alarm, and so is the same one later.
    second = alice.create_item(alice.personal_vault(), META, SECRET, decoy=True)
    fetch(alice, second)
    assert alice.unlock().status_code == 200
    clock.forward(601)
    assert alice.unlock().status_code == 200
    fetch(alice, second)
    assert len(mails) == 3


def test_no_answer_tells_which_item_is_a_decoy(alice):
    """Whoever got into the vault must not be able to step around it."""
    vault = alice.personal_vault()
    created = alice.call("post", f"vaults/{vault}/items/", {**alice.item_body(vault, META, SECRET), "decoy": True})
    assert created.status_code == 201
    item_id = created.json()["id"]
    plain = alice.create_item(vault, META, SECRET)
    answers = [created, alice.call("get", f"vaults/{vault}/items/"), alice.call("get", f"vaults/{vault}/"),
               alice.call("post", "lookup/", {"tags": alice.item_body(vault, META, SECRET)["lookup_tags"]}),
               alice.call("get", "activity/"), alice.call("get", f"items/{plain}/")]
    for answer in answers:
        assert "decoy" not in answer.content.decode()
    assert "decoy" not in str(entries(item_id=item_id)[0].detail)


@pytest.mark.parametrize("decoy", ["true", 1, None, [True]])
def test_a_decoy_is_true_or_false(alice, decoy):
    vault = alice.personal_vault()
    response = alice.call("post", f"vaults/{vault}/items/", {**alice.item_body(vault, META, SECRET), "decoy": decoy})
    assert code(response) == (400, "invalid_format")


@override_settings(VAULT_ALARM_LOCKS=False)
def test_a_changed_decoy_stays_one(alice, mails):
    decoy = alice.create_item(alice.personal_vault(), META, SECRET, decoy=True)
    assert alice.update_item(decoy, {**META, "name": "Neu"}, SECRET).status_code == 200
    assert VaultItem.objects.using(h.DB).get(pk=decoy).decoy is True


def test_a_decoy_in_a_shared_vault_is_mailed_to_its_managers_too(alice, mails):
    bob = h.client(email="bernd.buche@progeo.com")
    carla = h.client(email="carla.clematis@progeo.com")
    vault = h.shared_vault(alice, (bob, "reader"), (carla, "editor"))
    decoy = alice.create_item(vault, META, SECRET, decoy=True)
    fetch(bob, decoy)
    # Bob's account, and alice as the vault's manager - not the other members.
    assert sorted(events(mails)) == [("alice.ahorn@progeo.com", "decoy_read"), ("bernd.buche@progeo.com", "decoy_read")]
    assert all(context["account"] == "bernd.buche@progeo.com" for _to, context in mails)
    # Bob's sessions end, alice's do not.
    assert code(bob.call("get", "vaults/")) == (403, "vault_locked")
    assert alice.ok("get", "vaults/")


# ============================================================================== the mail


@pytest.mark.parametrize("language", emailhelper.LANGUAGES)
@pytest.mark.parametrize("event", ["new_device", "unlock_locked", "password_changed", "keys_reset", "bulk_read",
                                   "decoy_read"])
def test_every_notice_renders_in_every_language(event, language):
    context = {"event": event, "account": "alice.ahorn@progeo.com", "when": "08.12.2026 14:03", "ip": "192.0.2.7",
               "browser": "Firefox 133 · Windows", "vault_url": "https://dashboard.progeo.com/vault/",
               "minutes": 15, "items": 23, "locked": True, "extension": True, "by_admin": True}
    rendered = emailhelper.render_mail("vault_notice", context, language=language)
    assert rendered["language"] == language
    text = " ".join(rendered["text"].split())
    for value in ("alice.ahorn@progeo.com", "08.12.2026 14:03", "192.0.2.7", "Firefox 133 · Windows",
                  "https://dashboard.progeo.com/vault/"):
        assert value in text
    assert rendered["subject"] and "{" not in rendered["subject"] + text
    # Each event has its own subject.
    other = emailhelper.render_mail("vault_notice", {**context, "event": "unknown"}, language=language)
    assert other["subject"] != rendered["subject"]
