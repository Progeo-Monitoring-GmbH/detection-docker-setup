"""Who may see a location and is notified about it (ProgeoAccess), the
access index in "default" and the staff favorites."""

import auto_prefetch
from django.conf import settings
from django.contrib.auth.models import User
from django.db import models
from django.utils import timezone

from progeo.v1.models.base import ProgeoModel
from progeo.v1.models.locations import ProgeoLocation


class ProgeoAccess(ProgeoModel, auto_prefetch.Model):

    # A bitmask. EMAIL_AND_SMS predates combinable bits and means EMAIL | SMS;
    # the frontend saves combinations of EMAIL / SMS / MESSENGER instead.
    class NotifiTrans(models.IntegerChoices):
        SILENT = 0
        EMAIL = 1
        SMS = 2
        EMAIL_AND_SMS = 4
        MESSENGER = 8

    class NotifiTypes(models.IntegerChoices):
        SILENT = 0
        ALARM = 1
        TIMEOUT = 2
        NEWS = 4

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="notifications", blank=True)
    user = models.ForeignKey(User, on_delete=models.CASCADE, null=True)
    transport = models.IntegerField(choices=NotifiTrans.choices, null=True, blank=True)
    type = models.IntegerField(choices=NotifiTypes.choices, null=True, blank=True)
    # Objektleitung assignment (Einstellungen tab). Usually a ProGeo staff
    # user, but can be a customer account created from just an email address.
    objektleitung = models.BooleanField(default=False, blank=True)
    # May see the site photos (Baustellenfotos) of this location - staff
    # always do (helper/site_photos.py). Only staff set it.
    site_photos = models.BooleanField(default=False, blank=True)

    def check_has_email(self):
        user_email = self.user.email if self.user else None
        if not user_email:
            return False
        return self._as_int(self.transport) == self.NotifiTrans.EMAIL and bool(user_email)

    def check_has_mobile(self):
        user_mobile = self.user_mobile() if self.user else None
        if not user_mobile:
            return False
        return self._as_int(self.transport) == self.NotifiTrans.SMS and bool(user_mobile)

    def user_mobile(self):
        """Mobile number of the rule's user (from UserProfile), or None."""
        if not self.user:
            return None
        profile = getattr(self.user, "profile", None)
        return profile.mobile if profile is not None else None

    @staticmethod
    def _as_int(value):
        """Coerce an IntegerChoices member or raw int/None to a plain int."""
        if isinstance(value, int):
            return value
        return getattr(value, "value", 0) or 0

    def unpack_transport(self):
        value = self._as_int(self.transport)
        if value == 0:
            return {"SILENT": 1}

        return {
            "EMAIL": 1 if value & 1 else 0,
            "SMS": 1 if value & 2 else 0,
            "EMAIL_AND_SMS": 1 if value & 4 else 0,
            "MESSENGER": 1 if value & 8 else 0,
        }

    def unpack_type(self):
        value = self._as_int(self.type)
        if value == 0:
            return {"SILENT": 1}

        return {
            "ALARM": 1 if value & 1 else 0,
            "TIMEOUT": 1 if value & 2 else 0,
            "NEWS": 1 if value & 4 else 0,
        }

    def return_active(self, data, as_string=True):
        result = {k: 1 for k, v in data.items() if v}
        if as_string:
            return ", ".join(result.keys())
        return result

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return (f"{_id} ProgeoAccess: User={self.user}, Location={self.location}, "
                f"Transport={self.return_active(self.unpack_transport())}, Type={self.return_active(self.unpack_type())}")


class ProgeoAccessIndex(models.Model):
    """Which user holds ProgeoAccess rows for which location - kept in
    "default", while the rows themselves live in the location's project
    database (PROJECT_DB_SPLIT). Lets the single-access lookup
    (helper/location_access.py) ask only the databases of these locations
    instead of every project database. A candidate list, never a grant:
    the rows are always confirmed where they live, so a stale entry hides
    nothing and shows nothing. Maintained by the ProgeoAccess signals,
    rebuilt by `manage.py access_index --rebuild`."""

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="+")
    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="+")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["user", "location"], name="progeo_accessindex_user_location"),
        ]

    def __str__(self):
        return f"ProgeoAccessIndex: User={self.user_id}, Location={self.location_id}"


class ProgeoFavoriteLocation(models.Model):
    """A location a staff user pinned as favorite - shown in the favorites
    bar at the top of the frontend, at most max_for(user) per user
    (FAVORITES_MAX, staff and superusers FAVORITES_MAX_STAFF). Kept in
    "default" next to the locations."""

    FAVORITES_MAX = 10
    FAVORITES_MAX_STAFF = 25

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="+")
    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="+")
    created = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["created", "id"]
        constraints = [
            models.UniqueConstraint(fields=["user", "location"], name="progeo_favorite_user_location"),
        ]

    def __str__(self):
        return f"⭐ User={self.user_id}, Location={self.location_id}"

    @classmethod
    def max_for(cls, user):
        """How many favorites `user` may pin."""
        if getattr(user, "is_staff", False) or getattr(user, "is_superuser", False):
            return cls.FAVORITES_MAX_STAFF
        return cls.FAVORITES_MAX


class ProgeoRecentLocation(models.Model):
    """A location a user opened - the quick filter "recently visited" next to
    the favorites bar: one row per user and location, `visited` moved on with
    every visit, only the RECENT_MAX newest kept. In "default" with the
    locations."""

    RECENT_MAX = 50

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="+")
    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="+")
    visited = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["-visited", "-id"]
        constraints = [
            models.UniqueConstraint(fields=["user", "location"], name="progeo_recent_user_location"),
        ]
        indexes = [models.Index(fields=["user", "-visited"], name="progeo_recent_user_visited")]

    def __str__(self):
        return f"🕘 User={self.user_id}, Location={self.location_id}, {self.visited:%Y-%m-%d %H:%M}"
