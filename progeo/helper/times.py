"""The two small time helpers many modules need for their answers and
comparisons. Variants with a meaning of their own stay where they are:
flasher/common.iso (local offset), notification_timeline.iso (Berlin),
werk/common.iso and readiness_qa._iso (UTC)."""

from django.utils import timezone


def iso(value):
    """An optional date or datetime as ISO text, exactly as it is stored (no
    time zone conversion) - None stays None."""
    return value.isoformat() if value else None


def naive(value):
    """An aware datetime as naive local time - what the measurement tables
    hold; a naive one as it is."""
    return timezone.make_naive(value) if timezone.is_aware(value) else value
