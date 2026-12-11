"""POST /v1/device/sample/query/: every legacy sender writes the pseudo
password 4711 as the second value of "Y". A request without it is refused,
nothing stored, logged as an error, and the active superusers are mailed at
once - further ones within the cooldown only logged (v1/legacy/query_guard.py)."""

from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from progeo.helper import outbound
from progeo.helper.emailhelper import render_mail
from progeo.tests import factories as f
from progeo.tests.test_device_legacy_query import LEGACY_SAMPLE_Y
from progeo.v1.legacy import query_guard
from progeo.v1.models import Account, LimitedToken, ProgeoMeasurement

pytestmark = pytest.mark.django_db

URL = "/v1/device/sample/query/"


def _with(second):
    values = LEGACY_SAMPLE_Y.split(",")
    values[1] = second
    return ",".join(values)


@pytest.fixture
def guard(monkeypatch, settings):
    """Own cache; the mails dispatched [(recipients, template, context, category)] and the errors logged."""
    from django.core.cache import cache

    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                                   "LOCATION": "legacy-query-guard"}}
    cache.clear()
    mails, errors = [], []
    monkeypatch.setattr(outbound, "dispatch", lambda task, *args: mails.append(args))
    monkeypatch.setattr(query_guard, "elog", lambda *msg, **kwargs: errors.append(" ".join(map(str, msg))))
    return mails, errors


@pytest.fixture
def token():
    return LimitedToken.objects.using(f.DB).create(
        raw_hash=f.unique("guard-tok"), raw_data={}, account_id=Account.objects.using(f.DB).get(pk=1).pk,
        purpose="Legacy Data-Crawl", valid_until=timezone.now() - timedelta(days=400),
    )


@pytest.fixture
def superusers():
    return [f.make_user(is_superuser=True, email=f"{f.unique('super')}@progeo.com") for _ in range(2)]


@pytest.fixture
def not_notified():
    """Staff (not superusers), an inactive superuser and one without address get nothing."""
    return [
        f.make_user(staff=True, email=f"{f.unique('staff')}@progeo.com"),
        f.make_user(is_superuser=True, is_active=False, email=f"{f.unique('gone')}@progeo.com"),
        f.make_user(is_superuser=True, email=""),
    ]


def _post(token, y, **extra):
    data = {"token": token.raw_hash} if y is None else {"Y": y, "token": token.raw_hash}
    return APIClient().post(URL, data, **extra)


def _stored():
    return ProgeoMeasurement.objects.using(f.DB).count()


def _recipients(mails):
    return {to[0] for to, *_ in mails}


@pytest.mark.parametrize("data, expected", [
    ("5709,4711,25", "4711"),
    ("5709, 4711 ,25", "4711"),
    (["5709", "4711"], "4711"),
    ("5709,4777,25", "4777"),
    ("5709", ""),
    ("", ""),
    (None, ""),
])
def test_the_pseudo_password_is_the_second_value(data, expected):
    assert query_guard.pseudo_password(data) == expected


def test_a_request_with_4711_is_stored_without_a_notice(guard, token, superusers):
    mails, errors = guard
    before = _stored()

    response = _post(token, _with("4711"))

    assert response.status_code == 200, response.content
    assert _stored() == before + 1
    assert mails == [] and errors == []


@pytest.mark.parametrize("second", ["4777", "0", "", "4711x"])
def test_a_request_without_4711_is_refused_and_the_superusers_are_mailed(guard, token, superusers, not_notified,
                                                                        second):
    mails, errors = guard
    before = _stored()

    response = _post(token, _with(second), REMOTE_ADDR="203.0.113.7", HTTP_USER_AGENT="curl/8.0")

    # Answered like any unusable payload - nothing about the check.
    assert response.status_code == 400
    assert response.json()["reason"] == "Invalid legacy data"
    assert _stored() == before
    assert len(errors) == 1 and "legacy query refused" in errors[0] and "203.0.113.7" in errors[0]
    assert all(len(to) == 1 for to, *_ in mails)  # one mail each
    recipients = _recipients(mails)
    assert {user.email for user in superusers} <= recipients
    assert not recipients & {user.email for user in not_notified}
    _to, template, context, category = mails[0]
    assert (template, category) == ("legacy_query_rejected", "security")
    assert context["ip"] == "203.0.113.7" and context["user_agent"] == "curl/8.0"
    assert context["received"] == (second or "(keiner)")
    assert context["token"] == f"{token.pk} (Legacy Data-Crawl)"
    # The token itself goes nowhere: not in the log, not in the mail.
    assert token.raw_hash not in str(mails) and token.raw_hash not in errors[0]


def test_a_request_without_y_is_refused_too(guard, token, superusers):
    mails, errors = guard

    assert _post(token, None).status_code == 400
    assert len(errors) == 1
    assert mails and mails[0][2]["received"] == "(keiner)" and mails[0][2]["payload"] == "(leer)"


def test_a_flood_mails_once_and_logs_every_request(guard, token, superusers):
    mails, errors = guard

    for _ in range(5):
        assert _post(token, _with("4777")).status_code == 400

    assert len(errors) == 5
    assert len(mails) == len(query_guard.superuser_emails())  # one round only


def test_after_the_cooldown_the_next_one_mails_again(guard, token, superusers):
    from django.core.cache import cache

    mails, _errors = guard
    _post(token, _with("4777"))
    first = len(mails)
    cache.delete(query_guard.NOTICE_CACHE_KEY)  # the cooldown is over

    _post(token, _with("4777"))

    assert first and len(mails) == 2 * first


def test_an_overlong_value_is_cut_in_log_and_mail(guard, token, superusers):
    mails, errors = guard

    _post(token, _with("x" * 5000))

    assert len(mails[0][2]["received"]) < 300 and "5000 characters" in mails[0][2]["received"]
    assert len(mails[0][2]["payload"]) < 300
    assert len(errors[0]) < 600


def test_the_notice_names_what_was_received():
    rendered = render_mail("legacy_query_rejected", {
        "received": "4777", "ip": "203.0.113.7", "user_agent": "curl/8.0", "token": "12 (Legacy Data-Crawl)",
        "payload": "5709,4777,25", "received_at": "11.12.2026 20:15", "cooldown_minutes": 10,
    })

    assert rendered["subject"] == "Sicherheit: Legacy-Anfrage ohne 4711 abgewiesen"
    for value in ("4777", "203.0.113.7", "12 (Legacy Data-Crawl)", "11.12.2026 20:15", "10 Minuten"):
        assert value in rendered["text"]
    assert "<strong>203.0.113.7</strong>" in rendered["html"]
