"""Shared base of the progeo models: key length, the module permissions,
the abstract base classes and the runtime configuration (SystemConfig)."""

import datetime
from enum import Enum

import auto_prefetch
from django.conf import settings
from django.db import connections, models
from django.utils import timezone

from progeo.helper.cacher import search_clear_cache

# ==============================================================================================

KEY_LEN = 64

OPTIONS = [(0, "icontains"), (1, "contains"), (2, "exact")]

ROTATION = [(0, "monthly"), (1, "quarter"), (2, "half"), (3, "yearly")]

MODULE_PERMISSION_DEFINITIONS = (
    ("module_navbar_enabled", "Can access navbar module"),
    ("module_locations_enabled", "Can access locations module"),
    ("module_locations_edit", "Can edit locations module"),
    ("module_locations_delete", "Can delete locations module"),
    ("module_locations_django_edit", "Can edit locations in Django"),
    ("module_locations_django_delete", "Can delete locations in Django"),
    ("module_devices_enabled", "Can access devices module"),
    ("module_devices_edit", "Can edit devices module"),
    ("module_devices_delete", "Can delete devices module"),
    ("module_devices_provision", "Can provision new devices"),
    ("module_devices_commands", "Can send device commands and read device configs"),
    ("module_measurements_enabled", "Can access measurements module"),
    ("module_imei_enabled", "Can access IMEI module"),
    ("module_backup_enabled", "Can access backup module"),
    ("module_backup_delete", "Can delete backup module"),
    ("module_docker_enabled", "Can access Docker module"),
    ("module_admin_enabled", "Can access admin module"),
    ("module_admin_staff_enabled", "Can access staff management"),
    ("module_admin_insights", "Can access insights module"),
    ("module_admin_screen_review", "Can access screen review"),
    # The floating "Report a bug" button for anyone (staff with the screen
    # review have it anyway): a screenshot with a comment into the review.
    ("module_bugreport_enabled", "Can report bugs: a screenshot of the page with a comment (floating button)"),
    ("module_admin_panel", "Can access admin panel"),
    ("module_testsuite_enabled", "Can access testsuite module"),
    ("module_profile_mail_edit", "Can edit profile mail module"),
    ("module_profile_qr_code", "Can show the QR code with the own login token in the profile"),
    ("module_notifications_enabled", "Can access notifications module"),
    ("module_notifications_edit", "Can edit notifications module"),
    ("module_notifications_add", "Can add notifications module"),
    ("module_interface_enabled", "Can access interface module"),
    ("module_interface_smtp_enabled", "Can access SMTP interface module"),
    ("module_interface_modbus_enabled", "Can access Modbus interface module"),
    ("module_interface_sms_enabled", "Can access SMS interface module"),
    ("module_interface_smtp_edit", "Can edit smtp interface module"),
    ("module_interface_modbus_edit", "Can edit modbus interface module"),
    ("module_interface_sms_edit", "Can edit sms interface module"),
    ("module_demo_enabled", "Can access demo view"),
    ("module_customer_admin_enabled", "Can manage the users of their own account (customer admin)"),
    ("module_locations_selectable", "Can select locations in the overview (assign users, merge projects)"),
    ("module_locations_mergable", "Can merge locations into one project (overview)"),
    ("module_admin_storage", "Admin panel: host storage"),
    ("module_admin_lageplan_export", "Admin panel: Lageplan export"),
    ("module_admin_logs", "Admin panel: log viewer"),
    ("module_user_add", "Can create users"),
    ("module_user_invitable", "Can invite users and give them access"),
    ("module_user_disability", "Can deactivate and reactivate users"),
    ("module_user_erasability", "Can delete users"),
    ("module_user_revokable", "Can revoke the access of users"),
    ("module_user_copy_permissions", "Can copy user permissions"),
    ("module_escalations_enabled", "Can access escalations module"),
    ("module_reports_enabled", "Can access reports module"),
    ("module_alarms_enabled", "Can access alarms module"),
    ("module_admin_thresholds", "Can fine-tune the alarm thresholds (fine_tune_thresholds)"),
    ("module_manusensor_enabled", "Can re-measure dm sensors on site (manuSensor app)"),
    ("module_heatmap_advanced", "Can see the full heatmaps (heat, frames, peaks) - otherwise only the Verdachtsstellen"),
    ("module_status_timeseries_enabled", "Can see the Zeitreihe tab of the status page"),
    ("module_status_sus_leaks_enabled", "Can see the Verdachtsstellen panel of the status page"),
    # The LUA Flasher app (progeo/flasher, docs/specs/lua_flasher.md).
    ("module_flasher_enabled", "Can use the LUA Flasher app: routers and device profiles, store router credentials"),
    ("module_routers_credentials", "Can read the router credentials of the LUA Flasher app"),
    # The parts of the Android app (it shows what the user holds - the
    # backend endpoints keep their own permissions, module_flasher_enabled).
    ("module_app_smartex_enabled", "App: smartex devices"),
    ("module_app_m5_enabled", "App: M5 devices"),
    ("module_app_router_enabled", "App: routers"),
    ("module_app_control_enabled", "App: control"),
    ("module_app_bugreport_enabled", "App: report bugs"),
    # The password manager (progeo/vault, docs/specs/password_manager.md) - held
    # for real, staff included (holds_permission); in no default set.
    ("module_vault_enabled", "Can use the password manager: own vault and the vaults shared with them"),
    ("module_vault_share", "Can create shared vaults in the password manager and share them with users"),
    ("module_vault_admin", "Can administer the password manager: members of all vaults and the audit log, never contents"),
)

# Held for real - staff included (holds_permission): the buttons they unlock
# are hidden in the frontend without them, the endpoints refuse.
USER_PERMISSIONS = (
    "module_user_add", "module_user_invitable", "module_user_disability",
    "module_user_erasability", "module_user_revokable",
)
ADMIN_PANEL_PERMISSIONS = ("module_admin_storage", "module_admin_lageplan_export", "module_admin_logs")

# The customer admin - the role between staff and normal users: manages the
# users of their own account(s) on /staff/ (users table only) and grants
# permissions they hold - never this one, which only staff (and superusers)
# set. Customers see the name: it was "mini admin" until migration 0077.
CUSTOMER_ADMIN_PERMISSION = "module_customer_admin_enabled"

# Descriptions are defined once above; the default sets below just select codes from it.
_PERMISSION_LABELS = dict(MODULE_PERMISSION_DEFINITIONS)


def _select_permissions(*codes):
    return tuple((code, _PERMISSION_LABELS[code]) for code in codes)


DEFAULT_USER_PERMISSIONS = _select_permissions(
    "module_navbar_enabled",
    "module_locations_enabled",
    "module_measurements_enabled",
    "module_notifications_enabled",
    "module_profile_mail_edit",
    "module_status_timeseries_enabled",
    "module_status_sus_leaks_enabled",
)

DEFAULT_STAFF_PERMISSIONS = _select_permissions(
    "module_navbar_enabled",
    "module_locations_enabled",
    "module_locations_edit",
    "module_locations_delete",
    "module_devices_enabled",
    "module_devices_edit",
    "module_devices_delete",
    "module_measurements_enabled",
    "module_backup_enabled",
    "module_profile_mail_edit",
    "module_notifications_enabled",
    "module_notifications_edit",
    "module_notifications_add",
    "module_interface_enabled",
    "module_interface_smtp_enabled",
    "module_interface_modbus_enabled",
    "module_interface_sms_enabled",
    "module_interface_smtp_edit",
    "module_interface_modbus_edit",
    "module_interface_sms_edit",
    "module_heatmap_advanced",
    "module_status_timeseries_enabled",
    "module_status_sus_leaks_enabled",
)

MODULE_PERMISSION_CODES = tuple(code for code, _ in MODULE_PERMISSION_DEFINITIONS)

# ProgeoLageplan.heat_limitations: points per area and length of its name.
HEAT_LIMITATION_MIN_POINTS = 3
# Its kinds: an area the heat is limited to, a cut-out (no heat in it) and a
# hard border (a line the heat doesn't cross) - which needs only 2 points.
HEAT_LIMITATION_KINDS = ("area", "cutout", "barrier")
HEAT_LIMITATION_BARRIER_MIN_POINTS = 2
HEAT_LIMITATION_MAX_POINTS = 200
HEAT_LIMITATION_NAME_MAX = 100


class Durations(Enum):
    HALF_HOUR = datetime.timedelta(minutes=30)
    HOUR = datetime.timedelta(hours=1)
    HALF_DAY = datetime.timedelta(hours=12)
    DAY = datetime.timedelta(days=1)
    FOREVER = datetime.timedelta(weeks=5200)

    @staticmethod
    def get_value_from_str(name):
        if name == "half_hour":
            return Durations.HALF_HOUR
        if name == "hour":
            return Durations.HOUR
        if name == "half_day":
            return Durations.HALF_DAY
        if name == "forever":
            return Durations.FOREVER

        return Durations.DAY

    def __str__(self):
        return str(self)


# ==============================================================================================

class RootModel(auto_prefetch.Model):
    class Meta:
        abstract = True
        base_manager_name = "prefetch_manager"

    last_fetched = models.DateTimeField(null=True, blank=True)
    last_updated = models.DateTimeField(null=True, blank=True)

    def set_last_fetched(self, **kwargs):
        self.last_fetched = timezone.now()

    def set_last_updated(self, **kwargs):
        self.last_updated = timezone.now()

    def reset_lasts(self, **kwargs):
        self.last_fetched = None
        self.last_updated = None

    def was_updated(self, **kwargs):
        last_updated = kwargs.get("last_updated", self.last_updated)
        last_fetched = kwargs.get("last_fetched", self.last_fetched)
        if last_updated:
            if last_fetched:
                return last_updated + datetime.timedelta(hours=1) > last_fetched
            try:
                return last_updated + datetime.timedelta(hours=1) > self.activated_since
            except AttributeError:
                return True
            except TypeError:
                return True
        return False

    def save(self, *args, **kwargs):
        if kwargs.pop("clear_lasts", None):
            self.reset_lasts()
        if kwargs.pop("last_fetched", True):
            self.set_last_fetched()
        if kwargs.pop("last_updated", None):
            self.set_last_updated()

        return super().save(*args, **kwargs)

    def get_class_name(self):
        pass

    def get_connected_models(self):
        return []

    def get_base(self, _model):
        return f"/v1/{_model._meta.object_name.lower()}/"


class ProgeoModel(RootModel):
    class Meta:
        abstract = True
        base_manager_name = "prefetch_manager"

    def get_class_name(self):
        return self._meta.object_name.lower()

    def save(self, clear_cache=False, *args, **kwargs):
        if clear_cache and hasattr(self, "account") and self.account:
            search_clear_cache(f"/v1/{self.get_class_name()}/*")

            for conn_model_name, _ in self.get_connected_models():
                _model = getattr(self, conn_model_name)
                if _model:
                    _base = self.get_base(_model)
                    search_clear_cache(f"{_base}{_model.id}/*")
                    search_clear_cache(_base)

        return super().save(*args, **kwargs)

    def delete(self, using, *args, **kwargs):
        super().delete(*args, using=using, **kwargs)


class ProgeoPolyModel(RootModel):

    def get_class_name(self):
        _name = self.polymorphic_ctype.name.lower()
        return _name.split(" ")[-1]

    def get_poly_class_name(self, clean_char="_"):
        return self.polymorphic_ctype.name.lower().replace(" ", clean_char)

    def delete(self, using, *args, **kwargs):
        """ Custom delete, because django-polymorphic implementation doesn't handle multi-database support very well..."""
        db_connection = connections[using]
        poly = self.get_poly_class_name(clean_char="")
        clazz = self.get_class_name()
        with db_connection.cursor() as cursor:
            cursor.execute(f"DELETE FROM progeo_{poly} WHERE {clazz}_ptr_id = {self.pk}")
            cursor.execute(f"DELETE FROM progeo_{clazz} WHERE id = {self.pk}")

    def save(self, clear_cache=False, *args, **kwargs):
        if clear_cache and hasattr(self, "account") and self.account:
            search_clear_cache(f"/v1/{self.get_class_name()}/*")

            for conn_model_name, _ in self.get_connected_models():
                _model = getattr(self, conn_model_name)
                if _model:
                    _base = self.get_base(_model)
                    search_clear_cache(f"{_base}{_model.id}/*")
                    search_clear_cache(_base)

        return super().save(*args, **kwargs)


class SystemConfig(ProgeoModel, auto_prefetch.Model):
    """Runtime-editable system configuration (key -> JSON value).

    Used for the "Schnittstelle" settings (SMTP server, Modbus) that are
    normally env-based but should be editable at runtime from the UI. Env
    vars remain the fallback until a config row is saved.
    """
    key = models.CharField(max_length=64, unique=True)
    value = models.JSONField(default=dict, blank=True)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id} ⚙️ {self.key}"
