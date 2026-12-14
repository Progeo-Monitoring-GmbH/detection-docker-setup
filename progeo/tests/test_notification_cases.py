"""Staged notifications (helper/notification_cases.py, docs/notifications.md):
offline detection per device, stages and the send window, "wieder online"
without mail loops, alarm reminders at any hour, the acknowledge and
unsubscribe links, bounces and the staff monitoring API."""
from datetime import timedelta

import pytest
from django.utils import timezone

from progeo.helper import bounces, notifications, outbound
from progeo.helper import notification_cases as nc
from progeo.tests import factories as f
from progeo.tests.mailfakes import FakeSMTP, body_of, fake_smtp  # noqa: F401
from progeo.v1.models import (
    EMail,
    NotificationCase,
    NotificationCaseEvent,
    NotificationOptOut,
    OutboundMessage,
    ProgeoAccess,
    ProgeoAlarm,
    ProgeoEscalation,
    UserProfile,
)

pytestmark = pytest.mark.usefixtures("fake_smtp")

TIMEOUT = ProgeoAccess.NotifiTypes.TIMEOUT
ALARM = ProgeoAccess.NotifiTypes.ALARM


def at(hour, minute=0, days=0):
    """Europe/Berlin wall-clock time `days` from today."""
    day = nc.local(timezone.now()).date() + timedelta(days=days)
    return nc.window_start_on(day) + timedelta(hours=hour - 9, minutes=minute)


@pytest.fixture(autouse=True)
def live(monkeypatch):
    """Not the first run any more (no baseline mute) and a fixed "now" - also
    for OutboundMessage.created, which note_bounce compares with the case's
    last contact (with the real clock the suite failed before nine).

    Django caches a field's default function (Field._get_default, a cached
    property): patching `default` only works until the first row anywhere in
    the run was created - the cached function itself is replaced."""
    nc.mark_baseline_done()
    clock = {"now": at(10)}
    monkeypatch.setattr(nc, "_now", lambda: clock["now"])
    monkeypatch.setattr(OutboundMessage._meta.get_field("created"), "_get_default", lambda: clock["now"])
    return clock


@pytest.fixture
def site():
    location = f.make_location(f.make_account(), name="Halle Nord", project_id=4711, mail="halle@progeo.com")
    device = f.make_device(location, mac="Dach Nord", hardware="smartex dm")
    return location, device


def _subscriber(location, email, type=TIMEOUT, **fields):
    user = f.make_user(email=email, first_name="Kai")
    f.make_access(location, user, type=type, **fields)
    return user


def _seen(device, when):
    return f.make_measurement(device, pairs=[1], fetched_at=when)


def _case(location, kind="offline"):
    return NotificationCase.objects.using(f.DB).filter(location_id=location.pk, kind=kind).order_by("-pk").first()


def _originals():
    return sorted(m["To"] for m in FakeSMTP.parsed())


# ---------------------------------------------------------------------------- time

def test_window_is_nine_to_ten_pm_berlin():
    assert not nc.in_window(at(8, 59))
    assert nc.in_window(at(9))
    assert nc.in_window(at(21, 59))
    assert not nc.in_window(at(22))
    assert not nc.in_window(at(0, 37))


def test_offline_stages_start_at_the_next_window_start():
    night = NotificationCase(kind="offline", opened_at=at(0, 50))
    assert nc.due_at(night, 1) == at(9)
    assert nc.due_at(night, 2) == at(9, days=3)
    assert nc.due_at(night, 4) == at(9, days=14)
    assert nc.due_at(night, 5) is None
    morning = NotificationCase(kind="offline", opened_at=at(10))
    assert nc.due_at(morning, 1) == at(9, days=1)


# ---------------------------------------------------------------------------- offline detection

def test_detection_opens_a_case_but_mails_nothing_at_night(site, live):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))
    live["now"] = at(0, 50)

    nc.detect_offline(f.DB, now=at(0, 50))
    nc.process(now=at(0, 50))

    case = _case(location)
    assert case.stage == 0 and case.next_contact_at == at(9)
    assert list(case.devices) == [str(device.pk)]
    assert FakeSMTP.sent == []


def test_stage_one_at_nine_with_links_and_list_unsubscribe(site, live):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com")
    _subscriber(location, "alarm-only@progeo.com", type=ALARM)
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))

    live["now"] = at(9)
    nc.process(now=at(9))

    assert _originals() == ["halle@progeo.com", "rudi.radau@progeo.com"]
    message = FakeSMTP.parsed()[0]
    assert "Störung des Monitoringsystems" in message["Subject"]
    text = body_of(message)
    assert "Kenntnisnahme bestätigen: https://dashboard.progeo.com/notification/" in text
    assert "Diese Benachrichtigungen abbestellen: https://dashboard.progeo.com/notification/" in text
    assert "Dach Nord" in text
    assert message["List-Unsubscribe"].startswith("<https://dashboard.progeo.com/api/auth-support/notifications/one-click/")
    assert message["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    # The tokens never land in the mail log.
    assert all("/notification/" not in row.message for row in EMail.objects.using(f.DB).filter(location=location))
    case = _case(location)
    assert case.stage == 1 and case.next_contact_at == at(9, days=3)
    assert OutboundMessage.objects.using(f.DB).filter(case_id=case.pk).count() == 2


def test_baseline_run_opens_muted_cases(site):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))

    nc.detect_offline(f.DB, now=at(0, 50), baseline=True)
    nc.process(now=at(9))

    assert nc.phase(_case(location)) == "muted"
    assert FakeSMTP.sent == []


def test_never_seen_and_long_dead_devices_open_no_case(site):
    location, device = site
    _seen(device, at(10, days=-90))
    f.make_device(location)  # never sent anything

    nc.detect_offline(f.DB, now=at(10))

    assert _case(location) is None


def test_per_device_detection_collects_devices_of_one_location(site):
    location, first = site
    second = f.make_device(location)
    _seen(first, at(1, days=-1))
    _seen(second, at(9, 30))

    nc.detect_offline(f.DB, now=at(10))
    assert list(_case(location).devices) == [str(first.pk)]

    nc.detect_offline(f.DB, now=at(18))
    case = _case(location)
    assert sorted(case.devices) == sorted([str(first.pk), str(second.pk)])
    assert case.events.filter(kind="devices").exists()


# ---------------------------------------------------------------------------- back online

def _offline_case_with_stage_one(site, live):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    live["now"] = at(9)
    nc.process(now=at(9))
    FakeSMTP.sent = []
    return location, device


def test_back_online_after_the_stability_wait_mails_who_was_told(site, live):
    location, device = _offline_case_with_stage_one(site, live)
    _subscriber(location, "new-subscriber@progeo.com")
    _seen(device, at(11))

    nc.detect_offline(f.DB, now=at(11, 50))
    assert _case(location).is_open and _case(location).back_since is not None
    nc.detect_offline(f.DB, now=at(13, 50))
    case = _case(location)
    assert not case.is_open and case.resolution == "back_online" and case.online_mail_due

    nc.process(now=at(14))
    assert _originals() == ["halle@progeo.com", "rudi.radau@progeo.com"]
    assert "wieder aufgenommen" in FakeSMTP.parsed()[0]["Subject"]
    assert not _case(location).online_mail_due


def test_online_mail_waits_for_the_window(site, live):
    location, device = _offline_case_with_stage_one(site, live)
    _seen(device, at(19))
    nc.detect_offline(f.DB, now=at(19, 50))
    nc.detect_offline(f.DB, now=at(22, 50))

    nc.process(now=at(23))
    assert FakeSMTP.sent == [] and _case(location).online_mail_due
    nc.process(now=at(9, days=1))
    assert len(FakeSMTP.sent) == 2


def test_flapping_device_reopens_at_its_stage_without_a_new_first_notice(site, live):
    location, device = _offline_case_with_stage_one(site, live)
    _seen(device, at(11))
    nc.detect_offline(f.DB, now=at(11, 50))
    nc.detect_offline(f.DB, now=at(13, 50))
    nc.process(now=at(14))
    assert len(FakeSMTP.sent) == 2  # the "wieder online" mail
    FakeSMTP.sent = []

    # Offline again the next day: same case, stage 1 stays, reminder on schedule.
    nc.detect_offline(f.DB, now=at(20, days=1))
    case = _case(location)
    assert case.is_open and case.stage == 1
    assert case.next_contact_at == at(9, days=3)
    assert case.events.filter(kind="reopened").exists()
    nc.process(now=at(9, days=2))
    assert FakeSMTP.sent == []

    # Back again: no second "wieder online" mail within the cooldown.
    _seen(device, at(10, days=2))
    nc.detect_offline(f.DB, now=at(10, 50, days=2))
    nc.detect_offline(f.DB, now=at(12, 50, days=2))
    assert not _case(location).is_open and not _case(location).online_mail_due


# ---------------------------------------------------------------------------- stages

def test_reminders_add_the_objektleitung_and_end_in_an_escalation(site, live):
    location, _device = _offline_case_with_stage_one(site, live)
    lead = f.make_user(email="lead@progeo.com", staff=True)
    f.make_access(location, lead, type=0, objektleitung=True)

    for days, expected in ((3, ["halle@progeo.com", "rudi.radau@progeo.com"]),
                           (7, ["halle@progeo.com", "rudi.radau@progeo.com", "lead@progeo.com"])):
        FakeSMTP.sent = []
        nc.detect_offline(f.DB, now=at(8, 50, days=days))
        nc.process(now=at(9, days=days))
        # _originals() is sorted - the recipients, not their order.
        assert _originals() == sorted(expected)
        assert "Erinnerung" in FakeSMTP.parsed()[0]["Subject"]

    FakeSMTP.sent = []
    nc.detect_offline(f.DB, now=at(8, 50, days=14))
    nc.process(now=at(9, days=14))
    case = _case(location)
    assert FakeSMTP.sent == [] and case.stage == 4 and case.next_contact_at is None
    escalation = ProgeoEscalation.objects.using(f.DB).get(pk=case.escalation_id)
    assert escalation.location_id == location.pk and escalation.assigned_to_id == lead.pk


def test_offline_mails_respect_the_hourly_budget(site, live, settings):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    settings.OUTBOUND_LIMITS = {**settings.OUTBOUND_LIMITS, "mail_global_hour": 2}

    result = nc.process(now=at(9))

    assert result["deferred"] == 1 and FakeSMTP.sent == []
    assert _case(location).stage == 0


def test_a_stage_that_reaches_nobody_marks_the_case_unreachable(site, live):
    location, device = site
    location.mail = None
    location.save(using=f.DB)
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))

    nc.process(now=at(9))

    case = _case(location)
    assert case.stage == 1 and case.unreachable_since is not None
    assert case.events.filter(kind="unreachable").exists()


def test_a_bounced_stage_mail_reaches_its_case(site, live):
    location, device = site
    location.mail = None
    location.save(using=f.DB)
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    live["now"] = at(9)
    nc.process(now=at(9))
    row = OutboundMessage.objects.using(f.DB).get(case_id=_case(location).pk)

    bounces.apply_bounce({"message_id": row.message_id,
                          "entries": [{"recipient": "rudi.radau@progeo.com", "hard": True, "reason": "5.1.1"}]})

    case = _case(location)
    assert case.events.filter(kind="bounce").exists()
    assert case.unreachable_since is not None


# ---------------------------------------------------------------------------- location switch

def _disable(location):
    location.notifications_disabled = True
    location.save(using=f.DB, update_fields=["notifications_disabled"])


def test_a_disabled_location_gets_its_stages_and_alarm_but_nothing_is_sent(site, live):
    """notifications_disabled: cases, stages and the EMail/OutboundMessage
    rows are created as usual - only nothing leaves (fake_smtp also fails the
    test on any network post), and the stage is not "unreachable"."""
    from progeo.v1.models import UserProfile

    location, device = site
    _disable(location)
    _subscriber(location, "rudi.radau@progeo.com")
    sms_user = _subscriber(location, "sms@progeo.com", type=ALARM,
                           transport=ProgeoAccess.NotifiTrans.EMAIL_AND_SMS)
    UserProfile.objects.using(f.DB).update_or_create(user_id=sms_user.pk, defaults={"mobile": "+49 170 1234567"})

    # Offline, stage 1 at nine ...
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    live["now"] = at(9)
    nc.process(now=at(9))
    # ... and an alarm.
    counts = notifications.notify_alarm(f.make_alarm(device, value=180, triggered_ago=f.minutes(5)), location, f.DB)

    assert FakeSMTP.sent == []
    assert counts == {"mails": 0, "sms": 0, "messenger": 0}
    rows = OutboundMessage.objects.using(f.DB).filter(location_id=location.pk)
    assert set(rows.values_list("status", flat=True)) == {OutboundMessage.Status.WITHHELD}
    assert {"halle@progeo.com", "rudi.radau@progeo.com", "sms@progeo.com", "+491701234567"} <= set(
        rows.values_list("recipient", flat=True))
    assert EMail.objects.using(f.DB).filter(location=location, withheld=True, sent=False).count() >= 3
    assert rows.filter(channel=OutboundMessage.Channel.SMS).exists()
    for kind in ("offline", "alarm"):
        case = _case(location, kind)
        assert case.stage == 1 and case.unreachable_since is None
        stage = case.events.get(kind="stage")
        assert "nicht versendet" in stage.text and stage.data["withheld"]
        assert not case.events.filter(kind="unreachable").exists()
        assert case.notified == []


def test_switching_a_location_on_sends_the_next_stage(site, live):
    location, device = site
    _disable(location)
    _subscriber(location, "rudi.radau@progeo.com")
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    live["now"] = at(9)
    nc.process(now=at(9))
    assert FakeSMTP.sent == []

    location.notifications_disabled = False
    location.save(using=f.DB, update_fields=["notifications_disabled"])
    case = _case(location)
    live["now"] = case.next_contact_at
    nc.process(now=case.next_contact_at)

    assert _originals() == ["halle@progeo.com", "rudi.radau@progeo.com"]
    assert _case(location).stage == 2


# ---------------------------------------------------------------------------- alarms

def test_alarm_reminders_go_out_at_night_until_acknowledged(site, live):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com", type=ALARM)
    alarm = f.make_alarm(device, value=180, triggered_ago=f.minutes(5))
    notifications.notify_alarm(alarm, location, f.DB)
    assert len(FakeSMTP.sent) == 1
    case = _case(location, "alarm")
    night = at(3, days=1)
    case.opened_at = night - timedelta(hours=5)
    case.next_contact_at = night - timedelta(hours=1)
    case.save(using=f.DB)
    FakeSMTP.sent = []

    nc.process(now=night)

    assert "Erinnerung: Alarm nicht quittiert" in FakeSMTP.parsed()[0]["Subject"]
    assert _case(location, "alarm").stage == 2


def test_acknowledge_link_acknowledges_the_alarms_and_ends_the_reminders(site, api_client):
    location, device = site
    user = _subscriber(location, "rudi.radau@progeo.com", type=ALARM)
    alarm = f.make_alarm(device, value=180, triggered_ago=f.minutes(5))
    notifications.notify_alarm(alarm, location, f.DB)
    case = _case(location, "alarm")
    token = nc.create_token(case, "rudi.radau@progeo.com", user.pk)

    check = api_client.post("/api/auth-support/notifications/check/", {"token": token}, format="json")
    assert check.status_code == 200 and check.data["kind"] == "alarm" and check.data["state"] == "open"
    response = api_client.post("/api/auth-support/notifications/acknowledge/", {"token": token}, format="json")

    assert response.status_code == 200 and response.data["state"] == "resolved"
    alarm.refresh_from_db(using=f.DB)
    assert alarm.status == ProgeoAlarm.Status.QUITTIERT and alarm.evaluated_by_id == user.pk
    case.refresh_from_db(using=f.DB)
    assert case.resolution == "acknowledged" and case.acknowledged_via == "link"


def test_acknowledge_in_the_portal_closes_the_case(site):
    location, device = site
    _subscriber(location, "rudi.radau@progeo.com", type=ALARM)
    alarm = f.make_alarm(device, value=180, triggered_ago=f.minutes(5))
    notifications.notify_alarm(alarm, location, f.DB)
    ProgeoAlarm.objects.using(f.DB).filter(pk=alarm.pk).update(status=ProgeoAlarm.Status.QUITTIERT)

    nc.sync_alarm_cases(f.DB, location.pk)

    assert _case(location, "alarm").resolution == "acknowledged"


def test_offline_acknowledge_is_noted_but_reminders_go_on(site, live, api_client):
    location, _device = _offline_case_with_stage_one(site, live)
    case = _case(location)
    token = nc.create_token(case, "rudi.radau@progeo.com")

    response = api_client.post("/api/auth-support/notifications/acknowledge/", {"token": token}, format="json")

    assert response.status_code == 200 and response.data["state"] == "open"
    case.refresh_from_db(using=f.DB)
    assert case.acknowledged_at is not None and case.is_open and case.next_contact_at == at(9, days=3)


def test_invalid_or_expired_tokens_are_refused(site, api_client):
    location, _device = site
    case = NotificationCase.objects.using(f.DB).create(kind="offline", location_id=location.pk)
    token = nc.create_token(case, "rudi.radau@progeo.com")
    case.tokens.update(expires_at=nc._now() - timedelta(minutes=1))

    for value in (token, "nonsense"):
        response = api_client.post("/api/auth-support/notifications/check/", {"token": value}, format="json")
        assert response.status_code == 400


# ---------------------------------------------------------------------------- unsubscribe

def test_unsubscribe_clears_the_type_bit_but_keeps_the_access(site, api_client):
    location, _device = site
    user = _subscriber(location, "rudi.radau@progeo.com", type=ALARM | TIMEOUT)
    case = NotificationCase.objects.using(f.DB).create(kind="offline", location_id=location.pk)
    token = nc.create_token(case, "rudi.radau@progeo.com", user.pk)

    response = api_client.post("/api/auth-support/notifications/unsubscribe/", {"token": token}, format="json")

    assert response.status_code == 200 and response.data["unsubscribed"] is True
    rule = ProgeoAccess.objects.using(f.DB).get(location=location, user_id=user.pk)
    assert rule.type == ALARM
    assert NotificationOptOut.objects.using(f.DB).filter(address="rudi.radau@progeo.com", kind="offline").exists()
    assert case.events.filter(kind="unsubscribed").exists()


def test_contact_mail_opt_out_keeps_it_off_the_next_stage(site, live, api_client):
    location, _device = _offline_case_with_stage_one(site, live)
    case = _case(location)
    token = nc.create_token(case, "halle@progeo.com")

    response = api_client.post(f"/api/auth-support/notifications/one-click/{token}/",
                               {"List-Unsubscribe": "One-Click"})
    assert response.status_code == 200

    nc.detect_offline(f.DB, now=at(8, 50, days=3))
    nc.process(now=at(9, days=3))
    assert _originals() == ["rudi.radau@progeo.com"]


def test_last_recipient_leaving_is_flagged_for_staff(site, live):
    location, _device = site
    location.mail = None
    location.save(using=f.DB)
    user = _subscriber(location, "rudi.radau@progeo.com")
    case = NotificationCase.objects.using(f.DB).create(kind="offline", location_id=location.pk)
    row = nc.find_token(nc.create_token(case, "rudi.radau@progeo.com", user.pk))

    assert nc.unsubscribe(row) == {"already": False, "recipients_left": False}

    assert nc.send_staff_digest(now=at(9)) is True
    assert _originals() == ["kontakt@progeo.com"]
    assert nc.send_staff_digest(now=at(15)) is False  # once a day


# ---------------------------------------------------------------------------- staff API

def test_staff_monitoring_lists_mutes_and_closes(site, live, api_client):
    location, device = site
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    case = _case(location)

    api_client.force_authenticate(user=f.make_user())
    assert api_client.get("/v1/notification-case/").status_code == 403
    assert api_client.get("/v1/notification-case/open-count/").status_code == 403

    api_client.force_authenticate(user=f.make_user(staff=True))
    listed = api_client.get("/v1/notification-case/?state=open&kind=offline").data["cases"]
    assert any(row["id"] == case.pk and row["phase"] == "detected" for row in listed)
    summary = api_client.get("/v1/notification-case/summary/").data
    assert summary["counts"]["offline"]["open"] >= 1
    # The tab's number: the open cases of every kind, as the summary counts them.
    open_before = api_client.get("/v1/notification-case/open-count/").data["open"]
    assert open_before == sum(counts["open"] for counts in summary["counts"].values())

    muted = api_client.post(f"/v1/notification-case/{case.pk}/mute/", {"days": 2}, format="json").data["case"]
    assert muted["muted"] is True and muted["phase"] == "muted"
    unmuted = api_client.post(f"/v1/notification-case/{case.pk}/unmute/").data["case"]
    assert unmuted["muted"] is False
    closed = api_client.post(f"/v1/notification-case/{case.pk}/close/", {"text": "Rückbau"}, format="json")
    assert closed.data["case"]["state"] == "resolved" and closed.data["case"]["resolution"] == "manual"
    assert api_client.get("/v1/notification-case/open-count/").data["open"] == open_before - 1
    detail = api_client.get(f"/v1/notification-case/{case.pk}/").data["case"]
    assert [event["kind"] for event in detail["events"]] == ["opened", "muted", "unmuted", "resolved"]


def test_activity_feeds_the_protocol_and_the_load_plot(site, api_client):
    from progeo.helper import notification_activity as activity

    location, _device = site
    now = at(14)  # its bucket: 12-18 o'clock, the last of 28
    case = NotificationCase.objects.using(f.DB).create(
        kind="offline", location_id=location.pk, project_id=4711, location_name="Halle Nord",
        opened_at=now - timedelta(hours=30))  # yesterday 08:00
    # Open from 14:00 to 17:00 three days ago: one bucket.
    NotificationCase.objects.using(f.DB).create(
        kind="alarm", location_id=location.pk, location_name="Halle Nord", opened_at=now - timedelta(hours=72),
        state="resolved", resolved_at=now - timedelta(hours=69))
    # Closed before the plot starts: nowhere.
    NotificationCase.objects.using(f.DB).create(
        kind="alarm", location_id=location.pk, opened_at=now - timedelta(days=12),
        state="resolved", resolved_at=now - timedelta(days=10))
    staff = f.make_user(staff=True, first_name="Anna", last_name="Beispiel")
    for kind, hours_ago, data, author in [
        ("opened", 30, {}, None), ("stage", 29, {"stage": 1, "recipients": 2}, None), ("devices", 28, {}, None),
        ("muted", 2, {}, staff.pk), ("escalated", 1, {}, None), ("stage", 8 * 24, {"stage": 1}, None),
    ]:
        NotificationCaseEvent.objects.using(f.DB).create(
            case=case, kind=kind, created=now - timedelta(hours=hours_ago), data=data, author_id=author)

    events, total = activity.recent_events(now)
    # Newest first; the noise ("devices") and what is older than 7 days left out.
    assert [entry["kind"] for entry in events] == ["escalated", "muted", "stage", "opened"] and total == 4
    assert events[1]["author"] == "Anna Beispiel"
    assert events[2]["stage"] == 1 and events[2]["recipients"] == 2
    assert events[2]["location_name"] == "Halle Nord" and events[2]["case_kind"] == "offline"
    assert activity.recent_events(now, limit=1)[0][0]["kind"] == "escalated"

    buckets = activity.load(now)
    assert len(buckets) == 28
    # The offline case from yesterday's 06-12 bucket on.
    assert [bucket["offline"] for bucket in buckets[-7:]] == [0, 1, 1, 1, 1, 1, 1]
    assert [index for index, bucket in enumerate(buckets) if bucket["alarm"]] == [len(buckets) - 13]
    assert buckets[-1]["escalations"] == 1 and sum(bucket["escalations"] for bucket in buckets) == 1

    api_client.force_authenticate(user=f.make_user())
    assert api_client.get("/v1/notification-case/activity/").status_code == 403
    api_client.force_authenticate(user=staff)
    answer = api_client.get("/v1/notification-case/activity/").data
    assert answer["bucket_hours"] == 6 and len(answer["load"]) == 28 and answer["window"]["start_hour"] == 9


@pytest.mark.parametrize("flags", [{"staff": True}, {"is_superuser": True}], ids=["staff", "superuser"])
def test_staff_list_and_toggle_the_location_switch(site, live, api_client, flags):
    location, device = site
    _disable(location)
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))
    url = f"/v1/notification-location/{location.pk}/toggle/"

    api_client.force_authenticate(user=f.make_user())
    assert api_client.get("/v1/notification-location/").status_code == 403
    assert api_client.post(url, {"disabled": False}, format="json").status_code == 403

    api_client.force_authenticate(user=f.make_user(**flags))
    listed = api_client.get("/v1/notification-location/").data
    row = next(row for row in listed["locations"] if row["id"] == location.pk)
    assert row["notifications_disabled"] is True and row["open_cases"] == 1 and row["project_id"] == 4711
    assert listed["counts"]["disabled"] >= 1

    assert api_client.post(url, {"disabled": "maybe"}, format="json").data["success"] is False
    toggled = api_client.post(url, {"disabled": False}, format="json").data
    assert toggled["location"]["notifications_disabled"] is False
    location.refresh_from_db(using=f.DB)
    assert location.notifications_disabled is False
    assert all(row["id"] != location.pk for row in api_client.get("/v1/notification-location/").data["locations"])
    assert any(row["id"] == location.pk
               for row in api_client.get("/v1/notification-location/?state=enabled").data["locations"])
    switched = _case(location).events.get(kind="switched")
    assert switched.data == {"disabled": False} and "aktiviert" in switched.text
    summary = api_client.get("/v1/notification-case/summary/").data
    assert summary["locations"]["enabled"] >= 1 and "withheld_last_day" in summary
    # The case list and detail carry the location's switch (the striped rows of the staff panel).
    case = _case(location)
    listed = api_client.get("/v1/notification-case/?state=open").data["cases"]
    assert next(row for row in listed if row["id"] == case.pk)["notifications_disabled"] is False
    _disable(location)
    assert api_client.get(f"/v1/notification-case/{case.pk}/").data["case"]["notifications_disabled"] is True
    assert api_client.post("/v1/notification-location/999999/toggle/", {"disabled": True},
                           format="json").status_code == 404


def test_the_location_api_cannot_change_the_switch(site, api_client):
    location, _device = site
    _disable(location)
    from progeo.v1.serializers import LocationSerializer

    serializer = LocationSerializer(location, data={"notifications_disabled": False}, partial=True)
    assert serializer.is_valid()
    serializer.save()
    location.refresh_from_db(using=f.DB)
    assert location.notifications_disabled is True


def test_suppressed_addresses_still_count_as_not_reached(site, live):
    location, device = site
    location.mail = None
    location.save(using=f.DB)
    _subscriber(location, "rudi.radau@progeo.com")
    bounces.record_bounce("rudi.radau@progeo.com", hard=True, reason="5.1.1")
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))

    nc.process(now=at(9))

    assert _case(location).unreachable_since is not None
    assert outbound.suppressed(["rudi.radau@progeo.com"]) == {"rudi.radau@progeo.com"}


def test_offline_case_for_a_dead_rs485_sensor(site):
    """A climate sensor on the M5 (RS485) that stops reporting is its own
    outage - named as such, so nobody looks for a missing leak measurement."""
    from progeo.v1.models import ProgeoDevice

    location, device = site
    sensor = f.make_device(location, raw_hash="4711-01-RS1", hardware="4711_S1", data_interval=900,
                           type=ProgeoDevice.DeviceType.SMARTEX_IO)
    _seen(device, at(0, 40))  # the M5 itself is online
    f.make_measurement(sensor, humidity=50.0, fetched_at=at(16, days=-1))

    nc.detect_offline(f.DB, now=at(0, 50))

    case = _case(location)
    assert list(case.devices) == [str(sensor.pk)]
    assert case.events.get(kind="opened").text == "Offline: RS485 · 4711-01-RS1"


def test_an_alarm_message_names_the_strongest_sensors_and_counts_the_rest():
    """An alarm records every over-threshold sensor - a large device can have
    dozens; the message names the ten strongest, each once."""
    first = ProgeoAlarm(sensor_max_values=[{"sensor_id": n, "max_value": 100 + n} for n in range(1, 13)])
    second = ProgeoAlarm(sensor_max_values=[{"sensor_id": 3, "max_value": 400}, {"sensor_id": 20, "max_value": 90}])

    text = nc._sensor_summary([first, second])

    assert text.startswith("S3 (400), S12 (112), S11 (111)")
    assert text.endswith(" +3")
    assert text.count("S3 ") == 1


# ---------------------------------------------------------------------------- languages

def test_an_english_stage_mail_of_an_unnamed_object_has_no_german_in_it(site, live):
    """The case context is language-neutral: an object without a name is
    named by its number in the recipient's language, not as "Objekt 4711"."""
    location, device = site
    location.name = ""
    location.save(using=f.DB)
    user = _subscriber(location, "rudi.radau@progeo.com")
    UserProfile.objects.using(f.DB).update_or_create(user_id=user.pk, defaults={"language": "en"})
    _seen(device, at(16, days=-1))
    nc.detect_offline(f.DB, now=at(0, 50))

    live["now"] = at(9)
    nc.process(now=at(9))

    message = next(m for m in FakeSMTP.parsed() if m["To"] == "rudi.radau@progeo.com")
    assert message["Subject"] == f"Project 4711 - monitoring system fault - case {nc._case_number(_case(location))}"
    html = message.get_body(("html",)).get_content()
    assert "If the button does not work, open this link:" in html
    assert "Objekt" not in html and "Falls der Button" not in html


@pytest.mark.parametrize("language, unknown", [("de", "unbekannt"), ("en", "unknown"), ("nl", "onbekend")])
def test_an_unknown_time_is_named_in_the_mail_language(language, unknown):
    from progeo.helper.emailhelper import render_mail

    context = {"project_nr": 4711, "project_name": "", "case_id": "4711-20261214",
               "last_measurement_at": nc.fmt(None, unknown=""),
               "devices": [{"label": "Dach Nord", "last_seen": nc.fmt(None, unknown="")}]}

    text = render_mail("disconnect_project", context, language=language)["text"]

    assert text.count(unknown) == 2
    assert language == "de" or "unbekannt" not in text
