"""Customers asking ProGeo to analyse a leak case - the status page's
"Analyse durch ProGeo anfordern" (LocationHelpMixin, POST
/v1/location/<pk>/help-request/).

A request is an escalation of the existing system (ProgeoEscalation, staff
work on it under /escalations/): opened by the customer, the message its
first protocol entry, the status page as they saw it kept as its view_state.
At most one escalation per project is open - a request while one is open
(opened by staff, the notification flow or an earlier request) adds the
message to it as a comment instead of opening a duplicate.

The ProGeo team is told right away by mail (NOTIFY_STAFF_ADDRESS - the
address of the notification flow's "Eskalation an das Team" digest).
Escalations stay staff data: the customer only learns the request went
through and whether one is open (GET).
"""
from datetime import timedelta

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from progeo.helper.basics import ilog

# Escalations, like the locations they point to, live in "default".
DB = "default"
# The longest message a customer can send.
MESSAGE_MAX = 2000
# At most this many requests (new or added) per user within RATE_WINDOW.
REQUESTS_PER_WINDOW = 5
RATE_WINDOW = timedelta(hours=1)
# Marks the protocol entries written by a customer's request.
HELP_REQUEST = "help_request"


def _escalation_models():
    from progeo.v1.models import ProgeoEscalation, ProgeoEscalationEntry

    return ProgeoEscalation, ProgeoEscalationEntry


def main_location(location):
    """The location's row in "default" (escalations point there) - None when
    it has none."""
    from progeo.v1.models import ProgeoLocation

    return ProgeoLocation.objects.using(DB).filter(pk=location.pk).first()


def open_escalation(location):
    """The open escalation of the location's project (or of the location
    itself without a project number) - None without one."""
    ProgeoEscalation, _entry = _escalation_models()
    same_project = Q(location_id=location.pk)
    if location.project_id is not None:
        same_project |= Q(project_id=location.project_id)
    return ProgeoEscalation.objects.using(DB).exclude(status=ProgeoEscalation.Status.CLOSED).filter(
        same_project).order_by("created").first()


def rate_limited(user, now=None) -> bool:
    """Whether the user sent REQUESTS_PER_WINDOW requests within RATE_WINDOW."""
    _escalation, ProgeoEscalationEntry = _escalation_models()
    since = (now or timezone.now()) - RATE_WINDOW
    return ProgeoEscalationEntry.objects.using(DB).filter(
        author_id=user.pk, created__gte=since, data__help_request=True,
    ).count() >= REQUESTS_PER_WINDOW


def title_of(location) -> str:
    """The escalation's title (staff read it): "Analyse-Anfrage: 7011 Halle"."""
    number = location.project_id if location.project_id is not None else f"#{location.pk}"
    return f"Analyse-Anfrage: {number} {location.name or ''}".strip()[:200]


def _append(escalation, user, text, view_state):
    _escalation, ProgeoEscalationEntry = _escalation_models()
    with transaction.atomic(using=DB):
        ProgeoEscalationEntry.objects.using(DB).create(
            escalation=escalation, kind=ProgeoEscalationEntry.Kind.COMMENT, author_id=user.pk, text=text,
            data={HELP_REQUEST: True, **({"view_state": view_state} if view_state else {})},
        )
        escalation.updated = timezone.now()
        fields = ["updated"]
        if view_state and not escalation.view_state:
            escalation.view_state = view_state
            fields.append("view_state")
        escalation.save(using=DB, update_fields=fields)


def submit(location, user, text: str, view_state):
    """(escalation, created): the message of `user` as a new escalation of
    the location (its row in "default"), or added to the project's open one."""
    ProgeoEscalation, ProgeoEscalationEntry = _escalation_models()
    existing = open_escalation(location)
    if existing is None:
        title = title_of(location)
        try:
            with transaction.atomic(using=DB):
                escalation = ProgeoEscalation.objects.using(DB).create(
                    location_id=location.pk, project_id=location.project_id, title=title,
                    created_by_id=user.pk, view_state=view_state,
                )
                ProgeoEscalationEntry.objects.using(DB).create(
                    escalation=escalation, kind=ProgeoEscalationEntry.Kind.CREATED, author_id=user.pk,
                    text=text, data={"title": title, HELP_REQUEST: True},
                )
            ilog(f"[help_requests] Escalation {escalation.pk} opened by user {user.pk} for location {location.pk}")
            return escalation, True
        except IntegrityError:
            # Opened at the same moment (the unique constraints): add to that one.
            existing = open_escalation(location)
            if existing is None:
                raise
    _append(existing, user, text, view_state)
    ilog(f"[help_requests] User {user.pk} added a request to escalation {existing.pk}")
    return existing, False


def mail_context(escalation, location, user, text, created) -> dict:
    from progeo.helper.emailhelper import portal_url

    return {
        "request": {
            "created": created,
            "project": f"{location.project_id if location.project_id is not None else '-'} · {location.name or ''}",
            "name": user.get_full_name() or user.username,
            "email": user.email or "",
            "role": "Staff" if (user.is_staff or user.is_superuser) else "Kunde",
            "message": text,
        },
        "escalation_url": portal_url(f"/escalations/{escalation.pk}"),
    }


def notify_team(escalation, location, user, text, created) -> bool:
    """Mail the request to the ProGeo team (NOTIFY_STAFF_ADDRESS) in the
    background - False without an address."""
    from progeo.helper import outbound
    from progeo.tasks import send_template_mail_task

    address = (getattr(settings, "NOTIFY_STAFF_ADDRESS", "") or "").strip()
    if not address:
        return False
    outbound.dispatch(
        send_template_mail_task, [address], "escalation_help_request",
        mail_context(escalation, location, user, text, created), "escalation", "de",
    )
    return True
