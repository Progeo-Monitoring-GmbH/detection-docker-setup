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

Feedback to the customer - no migration, the protocol entries' `data` marks it:
- an entry a customer wrote with the button: data["from_customer"] (and
  data["help_request"], also on a staff user's) - an escalation with one, or
  opened by a customer, is a customer escalation (is_customer_escalation);
- staff answer such an escalation with a comment marked "An Kunden senden"
  (data["to_customer"]) or close it with a closing text (required there,
  marked to_customer too): the requesting customers (customer_recipients)
  get it by mail in their own language (notify_customers);
- the status page shows the customer escalation's state and the latest
  to_customer text (customer_status) - never internal comments, assignees
  or staff names.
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
# Marks the protocol entries written with the button (by anyone) ...
HELP_REQUEST = "help_request"
# ... by a customer (not staff) ...
FROM_CUSTOMER = "from_customer"
# ... and the staff texts that went to the customer (reply, closing text).
TO_CUSTOMER = "to_customer"
# A closed customer escalation stays on the status page this long.
CLOSED_SHOWN = timedelta(days=30)
# The status page's words for the escalation's status.
CUSTOMER_STATUS = {"open": "in_progress", "in_progress": "in_progress", "waiting": "waiting", "closed": "closed"}


def is_customer(user) -> bool:
    """A customer: neither staff nor superuser."""
    return user is not None and not (user.is_staff or user.is_superuser)


def _entry_marks(user) -> dict:
    return {HELP_REQUEST: True, **({FROM_CUSTOMER: True} if is_customer(user) else {})}


def is_customer_escalation(escalation, entries=None) -> bool:
    """Whether a customer opened the escalation or wrote to it with the
    button. `entries`: its protocol, if already loaded (else asked)."""
    if is_customer(escalation.created_by):
        return True
    if entries is not None:
        return any((entry.data or {}).get(FROM_CUSTOMER) for entry in entries)
    return escalation.entries.filter(**{f"data__{FROM_CUSTOMER}": True}).exists()


def _customer_escalations():
    """Escalations a customer opened or wrote to (ORM filter of is_customer_escalation)."""
    ProgeoEscalation, _entry = _escalation_models()
    return ProgeoEscalation.objects.using(DB).filter(
        Q(created_by__is_staff=False, created_by__is_superuser=False)
        | Q(**{f"entries__data__{FROM_CUSTOMER}": True})
    ).distinct()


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
            data={**_entry_marks(user), **({"view_state": view_state} if view_state else {})},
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
                    text=text, data={"title": title, **_entry_marks(user)},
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


# ---------------------------------------------------------------------------- feedback to the customer

def customer_recipients(escalation) -> list:
    """The customers who asked: the creator and every customer who wrote
    with the button - active, not staff, with a mail address; each once."""
    from django.contrib.auth.models import User

    _escalation, ProgeoEscalationEntry = _escalation_models()
    ids = set(
        ProgeoEscalationEntry.objects.using(DB)
        .filter(escalation=escalation, **{f"data__{FROM_CUSTOMER}": True})
        .exclude(author_id=None).values_list("author_id", flat=True)
    )
    if escalation.created_by_id:
        ids.add(escalation.created_by_id)
    return list(
        User.objects.using(DB).filter(pk__in=ids, is_active=True, is_staff=False, is_superuser=False)
        .exclude(email="").order_by("pk")
    )


def notify_customers(escalation, kind: str, text: str) -> int:
    """Mail a staff text to the requesting customers - `kind` "reply" (a
    comment sent to the customer) or "closed" (the closing text) - each in
    their own language (send_template_mail picks the recipient's profile
    language), with a link to the status page. Returns the mails queued."""
    from progeo.helper import outbound
    from progeo.helper.emailhelper import location_portal_path, portal_url
    from progeo.tasks import send_template_mail_task

    location = escalation.location
    context = {
        "kind": kind,
        "project_nr": escalation.project_id if escalation.project_id is not None else "-",
        "project_name": location.name or "",
        "text": text,
        "status_url": portal_url(location_portal_path(location)),
    }
    recipients = customer_recipients(escalation)
    for user in recipients:
        outbound.dispatch(
            send_template_mail_task, [user.email], "escalation_customer_update",
            {**context, "first_name": user.first_name or ""}, "escalation",
        )
    if recipients:
        ilog(f"[help_requests] Escalation {escalation.pk}: {kind} mailed to {len(recipients)} customer(s)")
    return len(recipients)


def _shown_escalation(location, now):
    """The customer escalation the status page tells about: the project's
    open one (if a customer's), else the latest closed one of the last
    CLOSED_SHOWN - not while a newer escalation is open."""
    ProgeoEscalation, _entry = _escalation_models()
    current = open_escalation(location)
    if current is not None:
        return current if is_customer_escalation(current) else None
    same_project = Q(location_id=location.pk)
    if location.project_id is not None:
        same_project |= Q(project_id=location.project_id)
    return (
        _customer_escalations().filter(same_project, status=ProgeoEscalation.Status.CLOSED,
                                       closed_at__gte=now - CLOSED_SHOWN)
        .order_by("-closed_at").first()
    )


def iso_or_none(value):
    return value.isoformat() if value else None


def customer_status(location, now=None):
    """What the status page shows of the customer escalation (None without
    one): {status (in_progress / waiting / closed), requested_at, closed_at,
    last_reply: {text, at} | None} - only texts sent to the customer."""
    _escalation, ProgeoEscalationEntry = _escalation_models()
    escalation = _shown_escalation(location, now or timezone.now())
    if escalation is None:
        return None
    entries = ProgeoEscalationEntry.objects.using(DB).filter(escalation=escalation)
    asked = entries.filter(**{f"data__{FROM_CUSTOMER}": True}).order_by("created", "id").first()
    reply = entries.filter(**{f"data__{TO_CUSTOMER}": True}).exclude(text="").order_by("-created", "-id").first()
    return {
        "status": CUSTOMER_STATUS.get(escalation.status, "in_progress"),
        "requested_at": iso_or_none(asked.created if asked else escalation.created),
        "closed_at": iso_or_none(escalation.closed_at) if escalation.status == "closed" else None,
        "last_reply": {"text": reply.text, "at": iso_or_none(reply.created)} if reply else None,
    }
