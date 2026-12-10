"""A customer asking ProGeo to analyse a leak case: /v1/location/<pk>/help-request/
(helper/help_requests.py) - an escalation of the existing system, the team
told by mail, nothing of the escalation shown to the customer."""
import pytest

from progeo.helper import emailhelper, help_requests
from progeo.tests import factories as f
from progeo.v1.models import ProgeoEscalation, ProgeoEscalationEntry

STAFF_ADDRESS = "team@progeo.com"


def _url(location):
    return f"/v1/location/{location.pk}/help-request/"


@pytest.fixture
def world(api_client, settings):
    settings.NOTIFY_STAFF_ADDRESS = STAFF_ADDRESS
    account = f.make_account()
    location = f.make_location(account, project_id=4721, name="Lagerhalle Birkenweg")
    customer = f.make_user(first_name="Jorien", last_name="Vandermolen", email="jorien.vandermolen@progeo.com",
                           perms=("module_locations_enabled",), accounts=[account])
    api_client.force_authenticate(user=customer)
    return {"account": account, "location": location, "customer": customer}


@pytest.fixture
def mails(monkeypatch):
    """The team mails: (recipients, template, context, rest) per request."""
    from progeo.helper import outbound

    sent = []
    monkeypatch.setattr(outbound, "dispatch", lambda _task, to, template, context, *rest: sent.append(
        (to, template, context, rest)))
    return sent


def _ask(api_client, location, text="Wasser tropft im Treppenhaus", **fields):
    return api_client.post(_url(location), {"text": text, **fields}, format="json")


def test_a_customer_without_access_is_refused(api_client, world, mails):
    stranger = f.make_user(perms=("module_locations_enabled",), accounts=[f.make_account()])
    api_client.force_authenticate(user=stranger)

    response = _ask(api_client, world["location"])

    assert response.status_code in (400, 403, 404)
    assert not ProgeoEscalation.objects.using(f.DB).filter(location=world["location"]).exists()
    assert mails == []


def test_a_customer_opens_an_escalation_and_the_team_is_told(api_client, world, mails):
    view = {"view": "roof", "range": "7d", "at": "2026-12-07T12:00:00+00:00", "bogus": 1}

    response = _ask(api_client, world["location"], view_state=view)

    assert response.status_code == 200, response.content
    body = response.json()
    # Only the id - no escalation data for the customer.
    assert set(body) <= {"success", "id", "created"}
    assert body["created"] is True
    escalation = ProgeoEscalation.objects.using(f.DB).get(pk=body["id"])
    assert escalation.project_id == 4721
    assert escalation.created_by_id == world["customer"].pk
    assert escalation.view_state == {"view": "roof", "range": "7d", "at": "2026-12-07T12:00:00+00:00"}
    [entry] = ProgeoEscalationEntry.objects.using(f.DB).filter(escalation=escalation)
    assert (entry.kind, entry.text, entry.author_id) == ("created", "Wasser tropft im Treppenhaus",
                                                         world["customer"].pk)

    [(to, template, context, rest)] = mails
    assert (to, template, rest) == ([STAFF_ADDRESS], "escalation_help_request", ("escalation", "de"))
    assert context["request"]["name"] == "Jorien Vandermolen"
    assert context["request"]["role"] == "Kunde"
    assert context["escalation_url"].endswith(f"/escalations/{escalation.pk}")
    mail = emailhelper.render_mail("escalation_help_request", context)
    assert mail["subject"] == "Neue Analyse-Anfrage: 4721 · Lagerhalle Birkenweg"
    assert "Wasser tropft im Treppenhaus" in mail["text"]


def test_an_open_escalation_gets_the_message_instead_of_a_duplicate(api_client, world, mails):
    first = _ask(api_client, world["location"]).json()
    # Another location of the same project.
    sibling = f.make_location(world["account"], project_id=4721)

    assert api_client.get(_url(sibling)).json()["open"] is True
    second = _ask(api_client, sibling, text="Jetzt auch im Keller").json()

    assert (second["id"], second["created"]) == (first["id"], False)
    assert ProgeoEscalation.objects.using(f.DB).filter(project_id=4721).count() == 1
    entries = ProgeoEscalationEntry.objects.using(f.DB).filter(escalation_id=first["id"])
    assert [(entry.kind, entry.text) for entry in entries] == [
        ("created", "Wasser tropft im Treppenhaus"), ("comment", "Jetzt auch im Keller"),
    ]
    assert [context["request"]["created"] for _to, _template, context, _rest in mails] == [True, False]


def test_without_an_escalation_nothing_is_open(api_client, world):
    response = api_client.get(_url(world["location"]))

    assert response.status_code == 200
    assert response.json()["open"] is False


@pytest.mark.parametrize("text", ["", "   ", None, "x" * (help_requests.MESSAGE_MAX + 1)])
def test_the_message_is_required_and_limited(api_client, world, mails, text):
    response = api_client.post(_url(world["location"]), {"text": text}, format="json")

    assert response.status_code == 400
    assert not ProgeoEscalation.objects.using(f.DB).filter(location=world["location"]).exists()
    assert mails == []


def test_requests_are_rate_limited(api_client, world, mails, monkeypatch):
    monkeypatch.setattr(help_requests, "REQUESTS_PER_WINDOW", 2)

    assert _ask(api_client, world["location"]).status_code == 200
    assert _ask(api_client, world["location"]).status_code == 200
    assert _ask(api_client, world["location"]).status_code == 429
    assert len(mails) == 2


def test_customers_still_cannot_read_escalations(api_client, world, mails):
    _ask(api_client, world["location"])

    assert api_client.get("/v1/escalation/").status_code == 403


# -- feedback to the customer -----------------------------------------------------

ESCALATION_URL = "/v1/escalation/"


@pytest.fixture
def staff():
    return f.make_user(staff=True, first_name="Tamme", last_name="Okkerse", perms=("module_escalations_enabled",))


def _customer_escalation(api_client, world):
    """An escalation the customer (Dutch) opened, a second customer
    (English) wrote to - returns its id; the client stays the second one."""
    from progeo.v1.models import UserProfile

    UserProfile.objects.using(f.DB).create(user_id=world["customer"].pk, language="nl")
    escalation_id = _ask(api_client, world["location"]).json()["id"]
    second = f.make_user(first_name="Hollis", last_name="Brantwood", email="hollis.brantwood@progeo.com",
                         perms=("module_locations_enabled",), accounts=[world["account"]])
    UserProfile.objects.using(f.DB).create(user_id=second.pk, language="en")
    api_client.force_authenticate(user=second)
    _ask(api_client, world["location"], text="Auch bei uns nass")
    return escalation_id


def _status(api_client, world):
    api_client.force_authenticate(user=world["customer"])
    response = api_client.get(_url(world["location"]))
    assert response.status_code == 200, response.content
    return response.json()


def _customer_mails(mails):
    return [(to, context) for to, template, context, _rest in mails if template == "escalation_customer_update"]


def test_closing_a_customer_escalation_needs_a_text_for_the_customer(api_client, world, mails, staff):
    escalation_id = _customer_escalation(api_client, world)
    api_client.force_authenticate(user=staff)

    refused = api_client.post(f"{ESCALATION_URL}{escalation_id}/close/", {"text": "  "}, format="json")

    assert refused.status_code == 400
    assert "closing text" in refused.json()["reason"]
    assert ProgeoEscalation.objects.using(f.DB).get(pk=escalation_id).status == "open"
    assert _customer_mails(mails) == []


def test_closing_a_customer_escalation_mails_every_requesting_customer_in_their_language(
        api_client, world, mails, staff):
    escalation_id = _customer_escalation(api_client, world)
    api_client.force_authenticate(user=staff)

    closed = api_client.post(f"{ESCALATION_URL}{escalation_id}/close/", {"text": "Dachablauf war verstopft"},
                             format="json")

    assert closed.status_code == 200, closed.content
    sent = _customer_mails(mails)
    assert [to for to, _context in sent] == [["jorien.vandermolen@progeo.com"], ["hollis.brantwood@progeo.com"]]
    rendered = [
        emailhelper.render_mail("escalation_customer_update", context, language=emailhelper.recipient_language(to))
        for to, context in sent
    ]
    assert [mail["language"] for mail in rendered] == ["nl", "en"]
    assert rendered[0]["subject"] == "Analyse afgerond: 4721 Lagerhalle Birkenweg"
    assert rendered[1]["subject"] == "Analysis completed: 4721 Lagerhalle Birkenweg"
    assert all("Dachablauf war verstopft" in mail["text"] for mail in rendered)
    assert sent[0][1]["status_url"].endswith("/status")
    # The status page: closed, with the closing text.
    request = _status(api_client, world)["request"]
    assert request["status"] == "closed"
    assert request["closed_at"]
    assert request["last_reply"]["text"] == "Dachablauf war verstopft"


def test_internal_comments_send_nothing_and_stay_off_the_status_page(api_client, world, mails, staff):
    escalation_id = _customer_escalation(api_client, world)
    api_client.force_authenticate(user=staff)
    api_client.post(f"{ESCALATION_URL}{escalation_id}/assign/", {"assigned_to": staff.pk}, format="json")

    response = api_client.post(f"{ESCALATION_URL}{escalation_id}/comment/", {"text": "Intern: Kunde schwierig"},
                               format="json")

    assert response.status_code == 200
    assert _customer_mails(mails) == []
    body = _status(api_client, world)
    assert body["open"] is True
    assert body["request"]["status"] == "in_progress"
    assert body["request"]["last_reply"] is None
    assert body["request"]["closed_at"] is None
    assert "Intern" not in str(body) and "Okkerse" not in str(body) and "Tamme" not in str(body)


def test_a_reply_to_the_customer_is_mailed_and_shown(api_client, world, mails, staff):
    escalation_id = _customer_escalation(api_client, world)
    api_client.force_authenticate(user=staff)
    api_client.post(f"{ESCALATION_URL}{escalation_id}/status/", {"status": "waiting"}, format="json")

    response = api_client.post(f"{ESCALATION_URL}{escalation_id}/comment/",
                               {"text": "Bitte Foto der Decke schicken", "to_customer": True}, format="json")

    assert response.status_code == 200, response.content
    entry = response.json()["escalation"]["entries"][-1]
    assert entry["data"] == {"to_customer": True}
    assert response.json()["escalation"]["customer"] is True
    sent = _customer_mails(mails)
    assert len(sent) == 2
    assert all(context["kind"] == "reply" and context["text"] == "Bitte Foto der Decke schicken"
               for _to, context in sent)
    request = _status(api_client, world)["request"]
    assert request["status"] == "waiting"
    assert request["last_reply"]["text"] == "Bitte Foto der Decke schicken"


def test_staff_only_escalations_are_unchanged(api_client, world, mails, staff):
    superuser = f.make_user(is_superuser=True)
    api_client.force_authenticate(user=superuser)
    escalation = api_client.post(ESCALATION_URL, {"location": world["location"].pk, "title": "Wartung"},
                                 format="json").json()["escalation"]
    assert escalation["customer"] is False

    refused = api_client.post(f"{ESCALATION_URL}{escalation['id']}/comment/",
                              {"text": "Hallo", "to_customer": True}, format="json")
    closed = api_client.post(f"{ESCALATION_URL}{escalation['id']}/close/", {}, format="json")

    assert refused.status_code == 400
    assert closed.status_code == 200
    assert _customer_mails(mails) == []
    assert _status(api_client, world)["request"] is None


def test_an_old_closed_customer_escalation_is_no_longer_shown(api_client, world, mails, staff):
    from datetime import timedelta

    from django.utils import timezone

    escalation_id = _customer_escalation(api_client, world)
    api_client.force_authenticate(user=staff)
    api_client.post(f"{ESCALATION_URL}{escalation_id}/close/", {"text": "Erledigt"}, format="json")
    ProgeoEscalation.objects.using(f.DB).filter(pk=escalation_id).update(
        closed_at=timezone.now() - help_requests.CLOSED_SHOWN - timedelta(days=1))

    assert _status(api_client, world)["request"] is None
