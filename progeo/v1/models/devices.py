"""Devices (controllers, sensors), their commands, noise profiles and sensor
mappings, the measure points on the Lageplans and the device SMS log."""

import auto_prefetch
from django.conf import settings
from django.contrib.auth.models import User
from django.contrib.postgres.fields import ArrayField
from django.db import models
from django.utils import timezone

from progeo.v1.models.base import KEY_LEN, ProgeoModel
from progeo.v1.models.locations import ProgeoLageplan, ProgeoLocation


class ProgeoDevice(ProgeoModel, auto_prefetch.Model):

    class DeviceType(models.TextChoices):
        IMEI = "imei", "imei"
        SMARTBOX = "smartbox", "smartbox"
        NODE = "node", "node"
        RELAY = "relay", "relay"
        ROOT = "root", "root"
        LEGACY = "legacy", "legacy"
        # A smartex io climate sensor (formerly "lorawan"): LoRaWAN radio or
        # RS485 at an M5 (model "RS485", see device_overview.device_model_of).
        # The value is shown as is in the device lists.
        SMARTEX_IO = "smartex io", "smartex io"

    class Resistance(models.IntegerChoices):
        DEFAULT_100K = 136  # 100K = 0x88
        RES_10K = 72        # 10K  = 0x48
        RES_1k = 40         # 1K   = 0x28
        RES_100 = 24        # 100  = 0x18
        OFF = 8             # Off  = 0x08

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, null=True, blank=True)
    created = models.DateTimeField(auto_now_add=True)
    raw_hash = models.CharField(max_length=KEY_LEN, null=False, unique=True)
    type = models.CharField(max_length=20, choices=DeviceType.choices, null=True, blank=True)
    hardware = models.CharField(max_length=100, null=True, blank=True)
    version = models.CharField(max_length=50, null=True, blank=True)
    chip_id = models.CharField(max_length=50, null=True, blank=True)
    mac = models.CharField(max_length=50, null=True, blank=True)
    project_id = models.IntegerField(null=True, blank=True)
    device_ip = models.CharField(max_length=50, null=True, blank=True)

    has_internet = models.BooleanField(default=False)
    data_interval = models.IntegerField(default=3600)
    pull_resistance = models.IntegerField(default=Resistance.DEFAULT_100K, choices=Resistance)
    # When the controller last polled its commands (ProgeoDeviceCommand,
    # GET/POST /v1/device/<project_id>/sample/cc/ - helper/device_commands.py).
    last_command_poll = models.DateTimeField(null=True, blank=True)
    # The flash bundle the controller runs, as it reports it ("bundle" in its
    # messages) - where a remote update starts (helper/firmware_update.py).
    firmware_bundle = models.CharField(max_length=100, null=True, blank=True)
    # The measure point (sensor_order) of the device's first pair: the sensors
    # of a location can be split over devices (e.g. dm 301-558 on a second
    # one), each counting its pairs from 1 - see sensor_order_of. Set by the
    # Lageplan wizard's import (helper/cad_import.py).
    first_sensor_order = models.IntegerField(default=1)
    # Number of sensors the controller measures - part of its configuration
    # like data_interval / pull_resistance. The legacy GPRS controllers get it
    # in their answer (v1/legacy/gprs_state.py); None: not configured.
    sensor_count = models.IntegerField(null=True, blank=True)
    # Staff set it in the device overview: the next measurement the device
    # sends mails every staff user and clears it again
    # (helper/measurement_notice.py). Not writable through DeviceSerializer -
    # only POST /v1/device/<pk>/notify_on_measurements/ (staff) sets it.
    notify_on_measurements = models.BooleanField(default=False)

    def sensor_order_of(self, pair_index: int, at=None) -> int | None:
        """sensor_order of the measure point the 0-based pair `pair_index` of
        this device's measurements belongs to - for a measurement of time `at`
        (None: now). first_sensor_order + pair_index, unless a sensor mapping
        (ProgeoSensorMapping, helper/sensor_mapping.py) was valid then: its
        number, None for an input no sensor is wired to."""
        return self.sensor_map().order_of(pair_index, at)

    def sensor_map(self):
        """The device's SensorMap (helper/sensor_mapping.py) - read once per
        instance from the device's database; set_sensor_map() hands in one
        read for many devices at once."""
        cached = getattr(self, "_sensor_map", None)
        if cached is None:
            from progeo.helper.sensor_mapping import load_maps

            cached = load_maps(self._state.db or "default", [self])[self.pk]
            self._sensor_map = cached
        return cached

    def set_sensor_map(self, sensor_map):
        self._sensor_map = sensor_map

    @property
    def display_name(self):
        """Name shown in the frontend: the custom name (mac) if set, else the
        hardware name (e.g. "7067_S1" of a smartex io sensor), else raw_hash."""
        return self.mac or self.hardware or self.raw_hash or str(self.pk)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id} 🔧 {self.hardware or 'Unknown'} ({self.mac or 'No MAC'}) - {self.raw_hash}"


class ProgeoDeviceCommand(auto_prefetch.Model):
    """A command for a controller: queued in the frontend, handed out on its
    next poll of sample/cc ({"command": ..., "id": pk, "payload": ...}) and
    confirmed by the controller with {"results": [{"id": pk, "ok": ...}]}
    (helper/device_commands.py).

    Payloads and results can hold customer data (wifi credentials, the whole
    config.lua), so they are never stored in plain text: `payload_encrypted`
    is kept only until the controller took the command, `result_encrypted`
    only for RESULT_TTL. `summary` is the redacted payload for the history
    (set_params: values of SAFE_PARAMS only; update: path, size and hash)."""

    class Command(models.TextChoices):
        MEASURE = "measure", "measure"
        IDENTIFY = "identify", "identify"
        RESTART = "restart", "restart"
        UPDATE = "update", "update"
        GET_CONFIG = "get_config", "get_config"
        SET_PARAMS = "set_params", "set_params"
        LOGS = "logs", "logs"
        # A step of a remote firmware update (helper/firmware_update.py).
        UPGRADE = "upgrade", "upgrade"
        # The location's alarm thresholds (helper/device_thresholds.py).
        SET_THRESHOLDS = "set_thresholds", "set_thresholds"

    class Status(models.TextChoices):
        PENDING = "pending", "pending"        # queued, not taken yet
        SENT = "sent", "sent"                 # handed out, no result yet
        SUCCESS = "success", "success"
        FAILED = "failed", "failed"
        TIMEOUT = "timeout", "timeout"        # sent, no result within ANSWER_TIMEOUT
        EXPIRED = "expired", "expired"        # not taken within PENDING_TTL
        CANCELLED = "cancelled", "cancelled"

    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, related_name="commands")
    command = models.CharField(max_length=20, choices=Command.choices)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.PENDING)
    created = models.DateTimeField(auto_now_add=True)
    sent_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    # Users are mirrored into every project database (project_dbs.mirrored_models).
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    summary = models.JSONField(default=dict, blank=True)
    payload_encrypted = models.TextField(blank=True, default="")
    result_encrypted = models.TextField(blank=True, default="")
    # "upgrade": the files the server made for the controller (its migrated
    # device_config.lua) - downloaded after the command was taken, so kept
    # longer than the payload: until the update finished.
    files_encrypted = models.TextField(blank=True, default="")
    # Short error text of a failed command (cut to ERROR_MAX_LEN).
    error = models.CharField(max_length=500, blank=True, default="")

    class Meta:
        base_manager_name = "prefetch_manager"
        indexes = [models.Index(fields=["device", "status"], name="progeo_devcmd_device_status")]

    @property
    def has_result(self):
        return bool(self.result_encrypted)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        return f"{_id} 📡 {self.command} ({self.status}) - device {self.device_id}"


class ProgeoNoiseProfile(auto_prefetch.Model):
    """A Störungsprofil of a device: per sensor (index = sensor_order - 1,
    like eigenpotenzial / wirkpotenzial) the noise floor of EP and WP. Cleaned
    values are max(0, value - mask) (helper/noise_profiles.NoiseMask); the
    measurements themselves are never changed.

    Staff create a profile on the Analyse tab from the minimum EP / WP of a
    period (mask values editable by hand) and switch it active. Only one
    profile per device is active - the last one activated (activated_at); it
    cleans every display and the alarm evaluation from then on (no
    re-evaluation of the past)."""

    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, related_name="noise_profiles")
    name = models.CharField(max_length=100)
    mask_e = ArrayField(models.IntegerField(), default=list, blank=True)
    mask_w = ArrayField(models.IntegerField(), default=list, blank=True)
    # sum(mask_e) / sum(mask_w) - kept with the masks (save).
    sum_e = models.BigIntegerField(default=0)
    sum_w = models.BigIntegerField(default=0)
    # The period the masks were computed from, and how many measurements it held.
    source_from = models.DateTimeField(null=True, blank=True)
    source_to = models.DateTimeField(null=True, blank=True)
    source_count = models.IntegerField(default=0)
    is_active = models.BooleanField(default=False)
    activated_at = models.DateTimeField(null=True, blank=True)
    created = models.DateTimeField(auto_now_add=True)
    updated = models.DateTimeField(auto_now=True)
    # Users are mirrored into every project database (project_dbs.mirrored_models).
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        base_manager_name = "prefetch_manager"
        indexes = [models.Index(fields=["device", "is_active"], name="progeo_noise_device_active")]
        constraints = [
            models.UniqueConstraint(
                fields=["device"], condition=models.Q(is_active=True), name="progeo_noise_one_active_per_device"
            )
        ]

    def save(self, *args, **kwargs):
        self.sum_e = sum(self.mask_e or [])
        self.sum_w = sum(self.mask_w or [])
        update_fields = kwargs.get("update_fields")
        if update_fields is not None and {"mask_e", "mask_w"} & set(update_fields):
            kwargs["update_fields"] = {*update_fields, "sum_e", "sum_w"}
        return super().save(*args, **kwargs)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        active = " (aktiv)" if self.is_active else ""
        return f"{_id} 🔇 {self.name}{active} - device {self.device_id}"


class ProgeoSensorMapping(models.Model):
    """Which sensor (sensor_order) each input of a device measures, from
    `valid_from` on - the ground truth where first_sensor_order + position - 1
    is wrong (a skipped input, a gap filled later). Read from the Klemmliste
    or set by hand to correct it (helper/sensor_mapping.py). A new version
    starts at its valid_from: measurements before keep the version valid
    then - nothing in the past is reinterpreted.

    `positions`: {"<input, 1-based>": sensor_order}; an input not listed has
    no sensor (its values are left out, it never alarms). None: back to the
    formula. `manual`: the inputs set by hand - a later Klemmliste keeps them
    (and names the conflict)."""

    class Origin(models.TextChoices):
        KLEMMLISTE = "klemmliste", "Klemmliste"
        MANUAL = "manual", "Von Hand"
        FORMULA = "formula", "Formel (erster Sensor + Eingang)"
        MERGE = "merge", "Zusammenführung"

    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, related_name="sensor_mappings")
    valid_from = models.DateTimeField(default=timezone.now)
    positions = models.JSONField(null=True, blank=True)
    manual = models.JSONField(default=list, blank=True)
    origin = models.CharField(max_length=16, choices=Origin.choices)
    source_name = models.CharField(max_length=255, blank=True, default="")
    # A user id (users are mirrored, but a mapping must survive a deleted user).
    created_by_id = models.IntegerField(null=True, blank=True)
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["device_id", "valid_from", "id"]
        indexes = [models.Index(fields=["device", "valid_from"], name="progeo_sensormap_device_from")]

    def __str__(self):
        return f"🔢 device {self.device_id} from {self.valid_from:%Y-%m-%d %H:%M} ({self.origin})"


class ProgeoSettingChange(models.Model):
    """A change of a setting the measurements are shown against: the
    location's alarm_threshold or a device's pull_resistance - from then on
    the plots read differently, so the Zeitreihe and the Analyse page draw a
    vertical line at `changed_at`. Recorded by a pre_save signal whenever
    the stored value changes (helper/setting_changes.py); lives in the
    location's project database, next to its measurements.

    `device_id` / `changed_by_id` are plain ids: a device moved to another
    project database (project_db_move) and a deleted user must not take the
    history with them."""

    class Field(models.TextChoices):
        ALARM_THRESHOLD = "alarm_threshold", "Alarm threshold"
        PULL_RESISTANCE = "pull_resistance", "Pull resistance"

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="setting_changes")
    # The device of a pull_resistance change; None for the location's threshold.
    device_id = models.IntegerField(null=True, blank=True)
    field = models.CharField(max_length=32, choices=Field.choices)
    old_value = models.FloatField(null=True, blank=True)
    new_value = models.FloatField(null=True, blank=True)
    changed_at = models.DateTimeField(default=timezone.now)
    # The user of the request that saved it; None: a task, command or device.
    changed_by_id = models.IntegerField(null=True, blank=True)

    class Meta:
        ordering = ["location_id", "changed_at", "id"]
        indexes = [models.Index(fields=["location", "changed_at"], name="progeo_settingchange_loc_at")]

    def __str__(self):
        return f"⚙ location {self.location_id} {self.field}: {self.old_value} -> {self.new_value} ({self.changed_at:%Y-%m-%d %H:%M})"


class ProgeoMeasurePoint(ProgeoModel, auto_prefetch.Model):
    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="points", null=True, blank=True)
    lageplan = models.ForeignKey(ProgeoLageplan, on_delete=models.CASCADE, related_name="lageplaene", null=True, blank=True)
    # The device measuring at this point - set when the sensors are placed by
    # hand (Lageplan wizard), e.g. one smartex io sensor per point. CAD points
    # (sensor_order indexes the pairs of one device) are all connected to that
    # device if it was picked at the import, else null. No
    # database constraint: a device can move to another location (and
    # project database) while the point stays behind.
    device = models.ForeignKey(
        ProgeoDevice, on_delete=models.SET_NULL, related_name="measure_points",
        null=True, blank=True, db_constraint=False,
    )
    # Zone/area label (e.g. "Hauptdach", "Garage") - filled in by hand or by
    # the parse_lageplan_labels command, which OCRs the Lageplan's legend
    # table.
    name = models.CharField(max_length=100, null=True, blank=True)
    sensor_order = models.IntegerField(null=False)
    x = models.FloatField(null=False, blank=False)
    y = models.FloatField(null=False, blank=False)
    nx = models.FloatField(null=False, blank=False)
    ny = models.FloatField(null=False, blank=False)
    grid_x = models.IntegerField(null=False, blank=True)
    grid_y = models.IntegerField(null=False, blank=True)
    # A smartex dm sensor is a band line from x/y (nx/ny) to its end, in the
    # same frame - null for point sensors (CAD import, docker/cad_factory/cad_reader.py).
    x_end = models.FloatField(null=True, blank=True)
    y_end = models.FloatField(null=True, blank=True)
    nx_end = models.FloatField(null=True, blank=True)
    ny_end = models.FloatField(null=True, blank=True)
    last_value = models.FloatField(null=True, blank=True)
    threshold = models.FloatField(null=True, blank=True)
    disabled = models.BooleanField(default=False)

    def __str__(self):
        _id = f"[{self.pk}] " if settings.DEBUG else ""
        _location = f"Location {self.location.address}" if self.location else "Unknown Location"
        return f"{_id} 📍 {_location} - Sensor #{self.sensor_order} ({self.nx}, {self.ny})"


class DeviceSms(models.Model):
    """SMS a M5 device handed to the backend (helper/device_sms.py). Lives in
    "default": it makes a repeated `ref` idempotent for REF_TTL and the device
    limit counts its `sent` rows."""

    device_hash = models.CharField(max_length=64, db_index=True)
    # Device-chosen id of the SMS; a retry with the same ref gets the stored result.
    ref = models.CharField(max_length=64)
    created = models.DateTimeField(default=timezone.now, db_index=True)
    kind = models.CharField(max_length=8)
    to = models.CharField(max_length=32)
    status_code = models.PositiveSmallIntegerField()
    # Whether the SMS was handed to Esendex (not for dry run / errors).
    sent = models.BooleanField(default=False)
    response = models.JSONField(default=dict)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["device_hash", "ref"], name="unique_devicesms_device_ref")]

    def __str__(self):
        return f"{self.device_hash} {self.kind} {self.ref} => {self.to} ({self.status_code})"
