"""The progeo models, split by domain (docs/todo/domain_apps.md).

Still one Django app: the modules are part of the "progeo" package, so the
app label, the table names and the migrations stay as they were. Import the
models from here (`from progeo.v1.models import ProgeoLocation`).
"""

# isort: off
# In dependency order: locations imports devices and measurements at its end.
from progeo.v1.models.base import (
    ADMIN_PANEL_PERMISSIONS,
    CUSTOMER_ADMIN_PERMISSION,
    DEFAULT_STAFF_PERMISSIONS,
    DEFAULT_USER_PERMISSIONS,
    HEAT_LIMITATION_BARRIER_MIN_POINTS,
    HEAT_LIMITATION_KINDS,
    HEAT_LIMITATION_MAX_POINTS,
    HEAT_LIMITATION_MIN_POINTS,
    HEAT_LIMITATION_NAME_MAX,
    KEY_LEN,
    MODULE_PERMISSION_CODES,
    MODULE_PERMISSION_DEFINITIONS,
    OPTIONS,
    ROTATION,
    USER_PERMISSIONS,
    Durations,
    ProgeoModel,
    ProgeoPolyModel,
    RootModel,
    SystemConfig,
)
from progeo.v1.models.accounts import (
    AccessRequest,
    Account,
    DemoSession,
    LimitedToken,
    LoginLink,
    LoginPattern,
    Messenger,
    MigrationInvite,
    ProgeoActivity,
    TwoFactorDevice,
    UserModulePermissions,
    UserProfile,
)
from progeo.v1.models.locations import (
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoQA,
    ProgeoReadinessSnapshot,
    ScreenReviewMark,
    ScreenReviewNote,
)
from progeo.v1.models.devices import (
    DeviceSms,
    ProgeoDevice,
    ProgeoDeviceCommand,
    ProgeoMeasurePoint,
    ProgeoNoiseProfile,
    ProgeoSensorMapping,
    ProgeoSettingChange,
)
from progeo.v1.models.measurements import (
    ProgeoCouplingRun,
    ProgeoMeasurement,
    ProgeoRainEvent,
)
from progeo.v1.models.outdoor_climate import ProgeoOutdoorClimate
from progeo.v1.models.heatmap_peaks import ProgeoHeatmapPeaks
from progeo.v1.models.measure_events import (
    EventOrigin,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
    ProgeoMeasureEventScan,
)
from progeo.v1.models.alarms import (
    AlarmDailyReport,
    ProgeoAlarm,
    ProgeoEscalation,
    ProgeoEscalationEntry,
)
from progeo.v1.models.access import (
    ProgeoAccess,
    ProgeoAccessIndex,
    ProgeoFavoriteLocation,
    ProgeoRecentLocation,
)
from progeo.v1.models.notifications import (
    EMail,
    EmailSuppression,
    NotificationCase,
    NotificationCaseEvent,
    NotificationOptOut,
    NotificationToken,
    OutboundMessage,
)
from progeo.v1.models.backups import (
    Backup,
    MfSLog,
)
from progeo.v1.models.geobase import GeobaseEvent
from progeo.v1.models.site_photos import ProgeoSitePhoto
from progeo.v1.models.nodes import (
    ProgeoNode,
    ProgeoSyncObject,
)
# isort: on

__all__ = [
    "ADMIN_PANEL_PERMISSIONS",
    "CUSTOMER_ADMIN_PERMISSION",
    "DEFAULT_STAFF_PERMISSIONS",
    "DEFAULT_USER_PERMISSIONS",
    "HEAT_LIMITATION_BARRIER_MIN_POINTS",
    "HEAT_LIMITATION_KINDS",
    "HEAT_LIMITATION_MAX_POINTS",
    "HEAT_LIMITATION_MIN_POINTS",
    "HEAT_LIMITATION_NAME_MAX",
    "KEY_LEN",
    "MODULE_PERMISSION_CODES",
    "MODULE_PERMISSION_DEFINITIONS",
    "OPTIONS",
    "ROTATION",
    "USER_PERMISSIONS",
    "AccessRequest",
    "Account",
    "AlarmDailyReport",
    "Backup",
    "DemoSession",
    "DeviceSms",
    "Durations",
    "EMail",
    "EmailSuppression",
    "EventOrigin",
    "GeobaseEvent",
    "LimitedToken",
    "LoginLink",
    "LoginPattern",
    "Messenger",
    "MfSLog",
    "MigrationInvite",
    "NotificationCase",
    "NotificationCaseEvent",
    "NotificationOptOut",
    "NotificationToken",
    "OutboundMessage",
    "ProgeoAccess",
    "ProgeoAccessIndex",
    "ProgeoActivity",
    "ProgeoAlarm",
    "ProgeoCouplingRun",
    "ProgeoDevice",
    "ProgeoDeviceCommand",
    "ProgeoEscalation",
    "ProgeoEscalationEntry",
    "ProgeoFavoriteLocation",
    "ProgeoHeatmapPeaks",
    "ProgeoLageplan",
    "ProgeoLocation",
    "ProgeoMeasureEvent",
    "ProgeoMeasureEventIndex",
    "ProgeoMeasureEventReview",
    "ProgeoMeasureEventScan",
    "ProgeoMeasurePoint",
    "ProgeoMeasurement",
    "ProgeoModel",
    "ProgeoNode",
    "ProgeoNoiseProfile",
    "ProgeoOutdoorClimate",
    "ProgeoPolyModel",
    "ProgeoQA",
    "ProgeoRainEvent",
    "ProgeoReadinessSnapshot",
    "ProgeoRecentLocation",
    "ProgeoSensorMapping",
    "ProgeoSettingChange",
    "ProgeoSitePhoto",
    "ProgeoSyncObject",
    "RootModel",
    "ScreenReviewMark",
    "ScreenReviewNote",
    "SystemConfig",
    "TwoFactorDevice",
    "UserModulePermissions",
    "UserProfile",
]


# Signal receivers: mirroring users/accounts/locations/devices into the
# project databases, remembering chat logins (UserProfile.matrix_connected_at),
# staff changes of locations for the readiness scoreboard (readiness_qa),
# a node server's changes to hand to its root server (node_signals).
from progeo.helper import (  # noqa: F401
    matrix_accounts,
    node_signals,
    permission_version,
    project_db_signals,
    readiness_qa,
    setting_changes,
)
