"""The DRF serializers of the progeo models, split by domain like
progeo.v1.models. Import from here (`from progeo.v1.serializers import
LocationSerializer`).
"""

from progeo.v1.serializers.access import (
    ProgeoAccessSerializer,
)
from progeo.v1.serializers.accounts import (
    AccountSerializer,
    ProgeoTokenObtainPairSerializer,
    TwoFactorRequired,
)
from progeo.v1.serializers.alarms import (
    AlarmDailyReportSerializer,
    ProgeoAlarmSerializer,
    ProgeoEscalationEntrySerializer,
    ProgeoEscalationSerializer,
    user_label,
)
from progeo.v1.serializers.backups import (
    BackupSerializer,
)
from progeo.v1.serializers.base import (
    EmptySerializer,
    FileSerializer,
    LogFileSerializer,
    ProgeoBaseSerializer,
)
from progeo.v1.serializers.devices import (
    DeviceSerializer,
    ProgeoMeasurePointSerializer,
)
from progeo.v1.serializers.locations import (
    LAGEPLAN_ORDER,
    LocationSerializer,
    MinimalLocationSerializer,
    ProgeoLageplanSerializer,
    ProgeoLocationMinSerializer,
    first_measurement_at,
    location_activity,
    location_prefetches,
    prepare_locations,
    with_measurement_stats,
)
from progeo.v1.serializers.measurements import (
    ProgeoMeasurementSerializer,
    ProgeoRainEventSerializer,
)
from progeo.v1.serializers.notifications import (
    EMailSerializer,
)

__all__ = [
    "LAGEPLAN_ORDER",
    "AccountSerializer",
    "AlarmDailyReportSerializer",
    "BackupSerializer",
    "DeviceSerializer",
    "EMailSerializer",
    "EmptySerializer",
    "FileSerializer",
    "LocationSerializer",
    "LogFileSerializer",
    "MinimalLocationSerializer",
    "ProgeoAccessSerializer",
    "ProgeoAlarmSerializer",
    "ProgeoBaseSerializer",
    "ProgeoEscalationEntrySerializer",
    "ProgeoEscalationSerializer",
    "ProgeoLageplanSerializer",
    "ProgeoLocationMinSerializer",
    "ProgeoMeasurePointSerializer",
    "ProgeoMeasurementSerializer",
    "ProgeoRainEventSerializer",
    "ProgeoTokenObtainPairSerializer",
    "TwoFactorRequired",
    "first_measurement_at",
    "location_activity",
    "location_prefetches",
    "prepare_locations",
    "user_label",
    "with_measurement_stats",
]
