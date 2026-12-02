"""Locations (projects) with their Lageplans, the readiness scoreboard and
the screen review."""

import math

import auto_prefetch
from django.conf import settings
from django.contrib.auth.models import User
from django.db import models, transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django.utils import timezone

from progeo.helper.cacher import forget_location_answers
from progeo.v1.models.accounts import Account
from progeo.v1.models.base import (
    HEAT_LIMITATION_BARRIER_MIN_POINTS,
    HEAT_LIMITATION_KINDS,
    HEAT_LIMITATION_MAX_POINTS,
    HEAT_LIMITATION_MIN_POINTS,
    HEAT_LIMITATION_NAME_MAX,
    ProgeoModel,
)

# ==============================================================================================


class ProgeoLocation(ProgeoModel, auto_prefetch.Model):
    class PROJECT_TYPE_CHOICES(models.IntegerChoices):
        UNKNOWN = 0, "Unknown"
        SMARTEX_DM = 1, "smartex® dm"  # formerly "smartex"
        GEOLOGGER = 2, "geologger"
        SMARTEX_IS = 3, "smartex® is"  # formerly "DFH"
        DEVELOPMENT = 4, "Development"
        VERSUCH = 5, "Versuchsprojekte"
        # 6 was "LoRaWan" - those projects are smartex io now (migration 0089).
        SMARTEX_MX_PEEL = 7, "smartex® mx-PEEL"
        SMARTEX_MX_VA = 8, "smartex® mx-va"
        SMARTEX_MX_AL = 9, "smartex® mx-al"
        # Climate sensors (humidity/temperature per device, no samples): the
        # LoRaWAN radio sensors and the RS485 sensors of an M5, both through
        # the ingest /v1/device/lorawan/<project_id>/.
        SMARTEX_IO = 10, "smartex® io"
        SMARTEX_VT = 11, "smartex® vt"
        SONSTIGE = 99, "Sonstige"

    account = models.ForeignKey(Account, on_delete=models.CASCADE, null=True, blank=True)
    name = models.CharField(max_length=255, null=True, blank=True)
    plz = models.CharField(max_length=10, null=True, blank=True)
    address = models.CharField(max_length=255, null=True, blank=True)
    city = models.CharField(max_length=100, null=True, blank=True)
    manager = models.CharField(max_length=100, null=True, blank=True)
    telefon = models.CharField(max_length=100, null=True, blank=True)
    mail = models.EmailField(max_length=100, null=True, blank=True)
    country = models.CharField(max_length=100, null=True, blank=True)
    # ProGeo®-side site manager ("Objektleitung ProGeo®" in the mockup) -
    # a plain text field like `manager`, not a ProgeoAccess/staff relation.
    contact_person = models.CharField(max_length=100, null=True, blank=True)

    # Link to this object's Airtable project record. Stored as a plain URL
    # only - the Airtable integration (progeo/helper/airtable.py) is
    # read-only today (imports Airtable -> local dump), so nothing here
    # pushes to or syncs with Airtable automatically.
    airtable_url = models.URLField(max_length=255, null=True, blank=True)

    # The project number - the portal's URLs use it (/project/<project_id>/
    # opens the project's main location, see helper/project_portal.py). Not
    # unique: duplicates and locations without one exist (merge_duplicate_
    # locations, relink_locations, the "unknown" project database) - those
    # are opened by pk (/location/<pk>/). Indexed: every legacy transmission
    # looks its location up by it (executor.ingest_db) - without the index a
    # full scan of the wide table each time.
    project_id = models.IntegerField(null=True, blank=True, db_index=True)
    project_type = models.IntegerField(choices=PROJECT_TYPE_CHOICES, default=PROJECT_TYPE_CHOICES.UNKNOWN, null=True, blank=True)
    # The customer's own project number (free text, not ours - that is
    # project_id). Only staff and customer admins see and edit it
    # (account_members.sees_customer_project_nr); the location searches match it.
    customer_project_nr = models.CharField(max_length=16, null=True, blank=True)

    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)

    alarm_threshold = models.IntegerField(blank=True, default=100)
    alarm_priority = models.IntegerField(blank=True, default=0)
    alarm_integration_depth = models.IntegerField(blank=True, default=1)
    alarm_umfeld = models.IntegerField(blank=True, default=0)
    alarm_distance = models.IntegerField(blank=True, default=0)
    alarm_timeout = models.IntegerField(blank=True, default=0)
    alarm_m_status = models.IntegerField(blank=True, default=0)

    # Potentialausgleich (PE) switched into the measuring circuit - part of
    # the Einstellungen/Systemeinstellungen screen, no measurement logic
    # depends on this yet.
    pe_geschaltet = models.BooleanField(default=False, blank=True)

    # Rain check: the hourly fetch_rain_events task reads the precipitation
    # at the location's coordinates and stores it as ProgeoRainEvent rows
    # (helper/weather.py) - shown next to the alarms on the alarm timeline.
    rain_check_enabled = models.BooleanField(default=False, blank=True)

    # Notifications (alarm, offline, online - mail, SMS, messenger) are
    # created and logged as usual but not sent while this is set: staff
    # switch the locations on one after another (device statistics page).
    # Checked in the outbound path (helper/outbound.notifications_withheld,
    # always against "default"); the staff test notification ignores it.
    notifications_disabled = models.BooleanField(default=True, blank=True)

    # Staff review of stale / never-measured locations (/map/, device
    # statistics): True = may be purged (a later script deletes them),
    # False = reviewed and kept, None = not reviewed. Only the flag - nothing
    # is deleted by setting it.
    purgeable = models.BooleanField(null=True, default=None, blank=True)

    # "Is the location ready?" (helper/location_readiness.py): 0-100, 100 =
    # every check of the checklist passed; the checks behind it and when they
    # ran. None: never checked. Recalculated by the location_readiness
    # command / nightly task and whenever staff open /checklist/location/.
    readiness_score = models.PositiveSmallIntegerField(null=True, blank=True)
    readiness_checks = models.JSONField(null=True, blank=True)
    readiness_at = models.DateTimeField(null=True, blank=True)

    # The location's language ("de" / "en" / "nl", "" = German): the mails to people
    # newly invited to it (helper/location_invites.py) are written in it, and
    # their account starts with it. Set on the Einstellungen tab.
    class Language(models.TextChoices):
        GERMAN = "de", "Deutsch"
        ENGLISH = "en", "English"
        DUTCH = "nl", "Nederlands"

    language = models.CharField(max_length=8, choices=Language.choices, blank=True, default="")

    # Statistics of the project's own database (all locations of a project
    # share it, so they carry the same values) - refreshed daily by
    # refresh_project_db_stats (helper/project_db_stats.py).
    db_size_bytes = models.BigIntegerField(null=True, blank=True)
    db_measurement_count = models.IntegerField(null=True, blank=True)
    db_stats_at = models.DateTimeField(null=True, blank=True)

    # Parent-location support: allows location hierarchy. Merged projects
    # (helper/location_merge.py): the main project is the parent of the
    # projects merged into it.
    parent_location = models.ForeignKey(
        'self',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='child_locations'
    )
    # When this project was merged into its parent_location: its devices
    # (with their measurements and alarms), plans, measure points and access
    # rules moved there - it stays as an empty, hidden shell (staff only).
    # None for a part of an older merge that moved nothing (a group).
    merged_at = models.DateTimeField(
        null=True, blank=True,
        help_text="Merged into its parent_location (devices moved there) - hidden from customers",
    )
    # Its sensor numbers in the main project: + merge_shift (behind the main
    # project's own). Fixed when the merge starts, so a merge run again after
    # an interruption numbers the rest the same way.
    merge_shift = models.IntegerField(
        null=True, blank=True, help_text="Sensor numbers in the main project = own + merge_shift",
    )

    def get_lageplans(self):
        """
        Get lageplans for this location.
        If this location has children, returns empty (use parent's lageplans).
        If this location is a child, returns its own lageplans.
        Efficiently handles hierarchy to avoid N+1 queries.
        """
        if self.child_locations.exists():
            return ProgeoLageplan.objects.none()
        return ProgeoLageplan.objects.filter(location=self)

    def get_connected_models(self):
        """
        Override to include child locations' connected models if this is a parent.
        This allows efficient loading of all devices/measurements for a location hierarchy.
        """
        connected = []

        # Get this location's devices/measurements
        if hasattr(self, 'progeomeasurement_set'):
            connected.append(('progeomeasurement_set', ProgeoMeasurement))
        if hasattr(self, 'progeodevice_set'):
            connected.append(('progeodevice_set', ProgeoDevice))

        # If this location has children, also include their devices/measurements
        # Use select_related/prefetch_related to avoid N+1 queries
        if self.child_locations.exists():
            connected.append(('child_locations', ProgeoLocation))

        return connected

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        parent_info = f" (Parent of {self.child_locations.count()} locations)" if self.child_locations.exists() else ""
        return f"{_id} 📍 {self.project_id or 'XXXX'} - {self.name or 'Unknown'}{parent_info}"


class ProgeoLageplan(ProgeoModel, auto_prefetch.Model):
    """
    Lageplan (site plan) data for a location.
    A location can have multiple lageplans (e.g., different versions, floors, etc.).
    """

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name='lageplans')

    # File and naming
    lageplan = models.FileField(upload_to=settings.UPLOAD_REL_DIR, max_length=255, null=True, blank=True)
    name = models.CharField(max_length=255, null=True, blank=True, help_text="Optional name/version of this lageplan")

    # Positioning offsets
    offset_x = models.IntegerField(null=True, blank=True, help_text="X offset in pixels")
    offset_y = models.IntegerField(null=True, blank=True, help_text="Y offset in pixels")

    # Scaling factors
    scale_x = models.FloatField(default=1, blank=True, help_text="Scale factor for X axis")
    scale_y = models.FloatField(default=1, blank=True, help_text="Scale factor for Y axis")

    # Flip/mirror transformations
    flip_x = models.BooleanField(default=False, help_text="Flip/mirror horizontally")
    flip_y = models.BooleanField(default=False, help_text="Flip/mirror vertically")

    # Geographic offsets (for coordinate system adjustments)
    offset_latitude = models.FloatField(null=True, blank=True, help_text="Latitude offset for georeferencing")
    offset_longitude = models.FloatField(null=True, blank=True, help_text="Longitude offset for georeferencing")

    # Metric scale: positions in meters are measured from the reference point
    # (in pixels of the original image, x right / y down) with x to the right
    # and y up - see helper/plan_meters.py. Set with the alignment wizard's
    # reference point and two-point calibration.
    reference_x = models.FloatField(null=True, blank=True, help_text="Reference point x (image pixels)")
    reference_y = models.FloatField(null=True, blank=True, help_text="Reference point y (image pixels)")
    meters_per_pixel = models.FloatField(null=True, blank=True, help_text="Meters per image pixel")

    # Heat limitations: the areas of the plan the heatmap's heat field is
    # limited to (outside them it is cut off; each area a field of its own),
    # cut-outs (no heat in them) and hard borders (lines the heat doesn't
    # cross) - drawn by staff in the Lageplan wizard.
    # [{"id": str, "name": str, "points": [[x, y], ...], "kind"?: "cutout" |
    # "barrier"}] (no kind: an area), positions normalized to the plan image
    # (0..1, y downwards) like the measure points; see clean_heat_limitation.
    heat_limitations = models.JSONField(default=list, blank=True)
    # The heatmap's kernel width (σ, normalized like the measure points) for
    # this plan - set by staff on the heatmap; None: "Auto σ" (from the
    # sensor spacing, heatmapChart.ts computeAutoSigma).
    heat_sigma = models.FloatField(null=True, blank=True, help_text="Heatmap kernel width; empty: automatic")
    # The heatmap's "Potenzierungsfaktor" for this plan - set by staff on the
    # heatmap, applied to everyone's: the colours at heat^exponent, so only
    # the peaks keep theirs. None: 1 (linear).
    heat_exponent = models.FloatField(null=True, blank=True, help_text="Heatmap colour exponent; empty: 1 (linear)")

    # The range a stored σ may take (the frontend clamps to the same).
    HEAT_SIGMA_MIN = 0.005
    HEAT_SIGMA_MAX = 0.3
    # The range of the exponent (frontend: HEAT_EXPONENT_MIN/MAX).
    HEAT_EXPONENT_MIN = 1.0
    HEAT_EXPONENT_MAX = 10.0

    # Metadata
    is_active = models.BooleanField(default=True, help_text="Whether this is the active/current lageplan")
    # The plan's place among the location's plans (ORDER) - set in the
    # Lageplan wizard; new plans go last. The first is the main plan: measure
    # points without a plan show on it.
    position = models.PositiveIntegerField(default=0, db_default=0, help_text="Order among the location's lageplans")

    # How a location's plans are listed everywhere (also which is the main
    # plan): by position - plans never reordered keep active first, newest first.
    ORDER = ("position", "-is_active", "-id")

    class Meta:
        base_manager_name = "prefetch_manager"

    @staticmethod
    def clean_heat_limitation(data):
        """(area, error) - a heat limitation as stored: name (stripped, at
        most HEAT_LIMITATION_NAME_MAX characters), its kind (one of
        HEAT_LIMITATION_KINDS, stored only when not "area") and
        HEAT_LIMITATION_MIN_POINTS (a hard border: HEAT_LIMITATION_BARRIER_MIN_POINTS)
        to HEAT_LIMITATION_MAX_POINTS points [x, y] within the plan (0..1).
        The id is left to the caller."""
        if not isinstance(data, dict):
            return None, "area must be an object"
        kind = data.get("kind") or "area"
        if kind not in HEAT_LIMITATION_KINDS:
            return None, f"kind must be one of {', '.join(HEAT_LIMITATION_KINDS)}"
        least = HEAT_LIMITATION_BARRIER_MIN_POINTS if kind == "barrier" else HEAT_LIMITATION_MIN_POINTS
        name = data.get("name") or ""
        if not isinstance(name, str):
            return None, "name must be a string"
        name = name.strip()
        if len(name) > HEAT_LIMITATION_NAME_MAX:
            return None, f"name is limited to {HEAT_LIMITATION_NAME_MAX} characters"
        raw_points = data.get("points")
        if not isinstance(raw_points, list):
            return None, "points must be a list of [x, y]"
        if not least <= len(raw_points) <= HEAT_LIMITATION_MAX_POINTS:
            what = "a hard border" if kind == "barrier" else "an area"
            return None, f"{what} needs {least} to {HEAT_LIMITATION_MAX_POINTS} points"
        points = []
        for point in raw_points:
            try:
                x, y = (float(value) for value in point)
            except (TypeError, ValueError):
                return None, "points must be a list of [x, y]"
            if not (math.isfinite(x) and math.isfinite(y) and 0 <= x <= 1 and 0 <= y <= 1):
                return None, "points must lie on the plan (0..1)"
            points.append([round(x, 6), round(y, 6)])
        return {"name": name, "points": points, **({"kind": kind} if kind != "area" else {})}, None

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        name_part = f" - {self.name}" if self.name else ""
        active_marker = " ✓" if self.is_active else ""
        return f"{_id} 📐 Location {self.location.name}{name_part}{active_marker}"


class ProgeoQA(models.Model):
    """Quality assurance: a readiness check of a location that went from
    failed to passed (helper/readiness_qa.py) - the scoreboard's score gains.
    At most one per location and check, ever: fixing the same check again
    (after breaking it) gains nothing. `user` is the staff member credited -
    the last one who changed the location before the check noticed the fix;
    None when no staff member did (the row still uses up the check).

    No foreign key to the location: the points stay when it is deleted - its
    project and name are kept as they were."""

    location_id = models.IntegerField()
    account_id = models.IntegerField(null=True, blank=True)
    project_id = models.IntegerField(null=True, blank=True)
    location_name = models.CharField(max_length=255, blank=True, default="")
    # location_readiness.CHECKS key.
    check_key = models.CharField(max_length=64)
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="qa_awards")
    # What the check is worth in the location's score (0-100) when it passed.
    points = models.FloatField()
    score_before = models.IntegerField(null=True, blank=True)
    # None: the location was never checked (a purgeable mark, PURGEABLE_KEY).
    score_after = models.IntegerField(null=True, blank=True)
    created = models.DateTimeField(default=timezone.now, db_index=True)
    # When the credited user was told (toast) - None: not yet.
    notified_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["created"]
        constraints = [
            models.UniqueConstraint(fields=["location_id", "check_key"], name="progeo_qa_once_per_location_check"),
        ]
        indexes = [models.Index(fields=["user", "notified_at"], name="progeo_qa_user_notified")]

    def __str__(self):
        return f"QA {self.project_id or self.location_id} {self.check_key} +{self.points:.1f} ({self.user_id or '-'})"


class ScreenReviewNote(models.Model):
    """A review comment on a screenshot of the app (helper/screen_review.py,
    the e2e_screenshots command, /review/screens/): what to do (`action`)
    with what - an arrow from A to B, an area, or the whole screen (note).
    `geometry` is in the screenshot's pixels (= CSS pixels of the page):
    arrow {x1, y1, x2, y2}, area {x, y, w, h}, note None. A "general" note
    belongs to the whole run (image ""). `scope`: where else the comment
    applies; `done_at`: worked off - left out of the next PROMPT.md."""

    class Kind(models.TextChoices):
        ARROW = "arrow", "Arrow"
        AREA = "area", "Area"
        NOTE = "note", "Note"

    class Action(models.TextChoices):
        MOVE = "move", "Move"
        SELECT = "select", "Select"
        REMOVE = "remove", "Remove"
        BIGGER = "bigger", "Bigger"
        SMALLER = "smaller", "Smaller"
        # A question / something to check - not necessarily a change.
        QUESTION = "question", "Question"
        # About the whole run or the review tool, not one screen (image "").
        GENERAL = "general", "General"

    class Scope(models.TextChoices):
        SCREEN = "screen", "This screen only"
        DEVICE = "device", "All screens of this device"
        ALL = "all", "Everywhere"

    # The run's folder (media/uploads/e2e/<run>/) and the image's file name.
    run = models.CharField(max_length=32, db_index=True)
    image = models.CharField(max_length=200)
    kind = models.CharField(max_length=8, choices=Kind.choices)
    action = models.CharField(max_length=8, choices=Action.choices)
    comment = models.TextField(blank=True, default="")
    geometry = models.JSONField(null=True, blank=True)
    scope = models.CharField(max_length=8, choices=Scope.choices, default=Scope.SCREEN)
    author = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created = models.DateTimeField(default=timezone.now)
    updated = models.DateTimeField(default=timezone.now)
    done_at = models.DateTimeField(null=True, blank=True)
    done_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        ordering = ["run", "image", "created", "pk"]

    def __str__(self):
        return f"{self.run}/{self.image}: {self.action} {self.kind}"


class ScreenReviewMark(models.Model):
    """A screenshot of a run marked as reviewed (/review/screens/, key "r") -
    one per run and image, for the whole team; the gallery can hide them."""

    run = models.CharField(max_length=32, db_index=True)
    image = models.CharField(max_length=200)
    reviewed_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["run", "image"], name="progeo_screen_review_mark_once")]

    def __str__(self):
        return f"{self.run}/{self.image} reviewed"


class ProgeoReadinessSnapshot(models.Model):
    """The mean readiness score of all locations on one day (one row per
    day, updated during the day) - the scoreboard's "overall" line."""

    day = models.DateField(unique=True)
    mean_score = models.FloatField()
    locations = models.IntegerField()
    updated = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["day"]

    def __str__(self):
        return f"{self.day}: {self.mean_score:.1f} ({self.locations})"


@receiver(post_save, sender=ProgeoLageplan)
@receiver(post_delete, sender=ProgeoLageplan)
def _forget_cached_lageplans(sender, using, **kwargs):
    # The cached location answers carry the plans in ORDER - without this a
    # plan reordered, added, aligned or removed in the wizard showed in its old
    # state on /analyse etc. for up to DEFAULT_TIME_OUT. After the commit, so
    # a request in between cannot cache the old state again. QuerySet.update()
    # sends no signal - its callers forget the answers themselves.
    transaction.on_commit(forget_location_answers, using=using)


# Used only at runtime (ProgeoLocation.get_connected_models) - imported last:
# both modules import ProgeoLocation from here.
from progeo.v1.models.devices import ProgeoDevice  # noqa: E402 - imported last, see above
from progeo.v1.models.measurements import ProgeoMeasurement  # noqa: E402 - imported last, see above
