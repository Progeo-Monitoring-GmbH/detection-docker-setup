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
