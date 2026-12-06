"""The staff "Zeitstrahl" of the notification cases (/staff/?tab=notifications,
view "Zeitstrahl", GET /v1/notification-case/activity/): what the cases did
lately - their protocol, all cases, newest first (the feed) - and how many
cases were open over the last days (the load plot).

Read only. What the open cases send next (the planned stages, the Gantt rows)
comes from notification_timeline, so both views use the sender's own rules.
"""
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db.models import Q

from progeo.helper import notification_cases as cases
from progeo.helper.notification_timeline import iso

DB = cases.DB
# The feed and the load plot look back this far.
DAYS = 7
# One bar of the load plot: 0-6, 6-12, 12-18, 18-24 Berlin time.
BUCKET_HOURS = 6
# The feed's entries at most - the newest; the page names the total.
EVENT_LIMIT = 400
# "devices" / "alarms" (the case's devices or alarms changed) are noise in a feed of all cases.
NOISE_KINDS = ("devices", "alarms")


def _bucket_start(now):
    """The start of the bucket holding `now` (0, 6, 12 or 18 o'clock Berlin
    time), in the convention of the database fields (naive with USE_TZ off)."""
    local_now = cases.local(now)
    return local_now.replace(hour=local_now.hour - local_now.hour % BUCKET_HOURS, minute=0, second=0, microsecond=0)


def _authors(ids) -> dict:
    """{user id: name} of the staff who muted or closed a case."""
    ids = {pk for pk in ids if pk}
    if not ids:
        return {}
    users = get_user_model().objects.using(DB).filter(pk__in=ids)
    return {user.pk: (user.get_full_name() or user.username) for user in users}


def _serialize_event(entry, authors) -> dict:
    case = entry.case
    data = entry.data if isinstance(entry.data, dict) else {}
    return {
        "id": entry.pk,
        "kind": entry.kind,
        "at": iso(entry.created),
        "text": entry.text,
        "case_id": case.pk,
        "case_kind": case.kind,
        "case_open": case.is_open,
        "location_id": case.location_id,
        "project_id": case.project_id,
        "location_name": case.location_name,
        "stage": data.get("stage") if isinstance(data.get("stage"), int) else None,
        "recipients": int(data.get("recipients") or 0),
        "withheld": "withheld" in data,
        "author": authors.get(entry.author_id),
    }


def recent_events(now, days=DAYS, limit=EVENT_LIMIT) -> tuple[list[dict], int]:
    """The protocol of every case of the last `days`, newest first, at most
    `limit` entries - and how many there are in all."""
    from progeo.v1.models import NotificationCaseEvent

    rows = (
        NotificationCaseEvent.objects.using(DB)
        .filter(created__gte=now - timedelta(days=days))
        .exclude(kind__in=NOISE_KINDS)
    )
    total = rows.count()
    entries = list(rows.select_related("case").order_by("-created", "-id")[:limit])
    authors = _authors(entry.author_id for entry in entries)
    return [_serialize_event(entry, authors) for entry in entries], total


def load(now, days=DAYS) -> list[dict]:
    """The open cases per BUCKET_HOURS of the last `days`, oldest first: per
    bucket the cases of each kind open at any time in it, and the escalations
    in it. The last bucket ends now."""
    from progeo.v1.models import NotificationCase, NotificationCaseEvent

    step = timedelta(hours=BUCKET_HOURS)
    count = days * 24 // BUCKET_HOURS
    first = _bucket_start(now) - step * (count - 1)
    spans = list(
        NotificationCase.objects.using(DB)
        .filter(opened_at__lt=now)
        .filter(Q(resolved_at__isnull=True) | Q(resolved_at__gt=first))
        .values_list("kind", "opened_at", "resolved_at")
    )
    escalations = list(
        NotificationCaseEvent.objects.using(DB)
        .filter(kind=NotificationCaseEvent.Kind.ESCALATED, created__gte=first)
        .values_list("created", flat=True)
    )
    buckets = []
    for index in range(count):
        start = first + step * index
        end = min(start + step, now)
        open_cases = [kind for kind, opened, resolved in spans if opened < end and (resolved is None or resolved > start)]
        buckets.append({
            "start": iso(start),
            "offline": open_cases.count(NotificationCase.Kind.OFFLINE),
            "alarm": open_cases.count(NotificationCase.Kind.ALARM),
            "escalations": sum(1 for created in escalations if start <= created < end),
        })
    return buckets


def activity(now) -> dict:
    events, total = recent_events(now)
    return {
        "now": iso(now),
        "days": DAYS,
        "bucket_hours": BUCKET_HOURS,
        "events": events,
        "events_total": total,
        "load": load(now),
        # Offline stages go out only inside this window (Berlin time); alarms at any hour.
        "window": {"start_hour": settings.NOTIFY_WINDOW_START_HOUR, "end_hour": settings.NOTIFY_WINDOW_END_HOUR},
    }
