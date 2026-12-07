"""Measurements of the devices and the rain events of the locations."""

import math

import auto_prefetch
from django.contrib.postgres.fields import ArrayField
from django.db import models

from progeo.helper.json_encoder import LegacyJSONEncoder
from progeo.v1.models.accounts import UserProfile
from progeo.v1.models.base import ProgeoModel
from progeo.v1.models.devices import ProgeoDevice
from progeo.v1.models.locations import ProgeoLocation


class ProgeoMeasurement(ProgeoModel, auto_prefetch.Model):
    @staticmethod
    def shows_archived(user) -> bool:
        """Whether `user` sees archived measurements: staff (staff or
        superuser, is_staff_admin) unless they hid them (UserProfile.
        hide_archived_measurements); nobody else."""
        from progeo.helper.location_access import is_staff_admin

        if not is_staff_admin(user):
            return False
        try:
            return not user.profile.hide_archived_measurements
        except UserProfile.DoesNotExist:
            return True

    @classmethod
    def for_account(cls, account, using=None, user=None):
        """The measurements `user` (or, without one, any user of `account`)
        may see - archived ones only for staff who show them (shows_archived)."""
        queryset = cls.objects
        if using:
            queryset = queryset.using(using)
        if not cls.shows_archived(user):
            queryset = queryset.filter(archived=False)
        if user and (user.is_staff or user.is_superuser):
            return queryset
        if not account:
            return queryset.none()
        if user:
            # Single-access users (ProgeoAccess only) see just their locations.
            from progeo.helper.location_access import location_q

            return queryset.filter(location_q(user, account, "device__location__"))
        return queryset.filter(device__location__account=account)

    @classmethod
    def get_for_account(cls, account, measurement_id, using=None, user=None):
        return cls.for_account(account, using=using, user=user).filter(pk=measurement_id).first()

    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE)
    project_id = models.IntegerField(null=True, blank=True)
    is_watching = models.BooleanField(default=False)
    # Hidden from everyone but staff (for_account / shows_archived) - e.g. test
    # or faulty measurements that must not reach the customer, kept for us.
    # db_default: rows inserted outside the ORM (copies between databases,
    # raw SQL) get False too, and the yearly partitions inherit it.
    archived = models.BooleanField(default=False, db_default=False)
    humidity = models.FloatField(null=True, blank=True)
    temperature = models.FloatField(null=True, blank=True)
    # Battery level in percent (LoRaWAN "upload_battery" messages).
    battery = models.FloatField(null=True, blank=True)
    resistance_idc = models.FloatField(null=True, blank=True)
    # Battery voltage in V (IMEI/Dragino payload "battery"). Replaces the
    # former resistance_vdc - that resistance is the IMEI sample
    # (get_resistance_vdc).
    battery_v = models.FloatField(null=True, blank=True)
    # The two values a controller sends per sensor, one list each (index =
    # sensor_order - 1); the sample pairs (alarm values) are derived:
    # |wirk - eigen| (get_pairs). Non-pair data (IMEI resistances) stays in
    # raw_data["samples"] - the former samples column was migrated into the
    # two (0043_heat_limitations_escalations_drop_samples).
    eigenpotenzial = ArrayField(models.IntegerField(), null=True, blank=True)
    wirkpotenzial = ArrayField(models.IntegerField(), null=True, blank=True)
    raw_data = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)
    # last_fetched (receive time) is the measurement time and the partition
    # key of the yearly partitions in the project databases; last_updated is
    # the device's own clock (m_date), kept to deduplicate imports.

    @staticmethod
    def _coerce_numeric_samples(raw_samples):
        if isinstance(raw_samples, list):
            values = []
            for value in raw_samples:
                try:
                    values.append(int(float(value)))
                except (TypeError, ValueError):
                    continue
            return values

        if isinstance(raw_samples, str):
            values = []
            for value in raw_samples.split(","):
                item = value.strip()
                if not item:
                    continue
                try:
                    values.append(int(float(item)))
                except (TypeError, ValueError):
                    continue
            return values

        return []

    @staticmethod
    def normalize_samples(raw_samples):
        """Parse samples (list or comma-separated string) into numbers for storage.

        Integral values are stored as int, everything else as float, so the
        JSON column holds `[0, 12.5, ...]` instead of `["0", "12.5", ...]`.
        Non-numeric entries are dropped, as in `_coerce_numeric_samples`.
        """
        if isinstance(raw_samples, str):
            raw_samples = raw_samples.replace('"', '').split(",")
        if not isinstance(raw_samples, (list, tuple)):
            return []

        values = []
        for value in raw_samples:
            if isinstance(value, str):
                value = value.strip()
                if not value:
                    continue
            try:
                number = float(value)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(number):
                continue
            values.append(int(number) if number.is_integer() else number)
        return values

    @staticmethod
    def without_samples(raw_data):
        """raw_data minus the samples a device payload carried - they are
        stored once, in eigenpotenzial / wirkpotenzial (set_potentials)."""
        if not isinstance(raw_data, dict):
            return raw_data
        cleaned = {key: value for key, value in raw_data.items() if key != "samples"}
        if isinstance(cleaned.get("measure"), dict):
            cleaned["measure"] = {key: value for key, value in cleaned["measure"].items() if key != "samples"}
        return cleaned

    def evaluate(self, alarm_threshold):
        pairs = self.get_pairs()
        _idx, _value = None, None
        for idx, sample in enumerate(pairs):
            value = int(sample)
            if value > alarm_threshold and (_value is None or value > _value):
                _idx, _value = idx, value
        return _idx, _value

    def evaluate_all(self, alarm_threshold, limit: int | None = None, *, thresholds=None):
        """Return (idx, value) for every sensor whose pair value exceeds the threshold.

        `idx` is the 0-based pair index; callers convert it to a sensor order.
        `thresholds` optionally overrides the threshold by pair index. With
        `limit` only the strongest `limit` sensors are kept - the result stays
        in pair order. Without it every one counts: the alarm records them
        all (a Verdachtsstelle each) - capped at the first ten in pair order,
        the strongest sensors of a large device were lost (project 4161).
        """
        pairs = self.get_pairs()
        result = []
        for idx, sample in enumerate(pairs):
            value = int(sample)
            threshold = thresholds.get(idx, alarm_threshold) if thresholds else alarm_threshold
            if threshold is not None and value > threshold:
                result.append((idx, value))
        if limit is not None and len(result) > limit:
            strongest = sorted(result, key=lambda pair: (-pair[1], pair[0]))[:limit]
            result = sorted(strongest)
        return result

    def potentials(self, raw=False):
        """(eigenpotenzial, wirkpotenzial) per sensor - what every read of a
        measurement's values builds on: the stored lists, else split from the
        samples its payload carried (raw_data, [eigen, wirk, ...] - an
        unpaired last sample leaves eigen one value longer). Cleaned by the
        device's active Störungsprofil (or the one the request views,
        helper/noise_profiles.noise_view) unless `raw`. The lists can be the
        stored ones: read them, don't change them."""
        eigen, wirk = self._stored_potentials()
        if raw or not eigen:
            return eigen, wirk
        from progeo.helper.noise_profiles import mask_for

        mask = mask_for(self._state.db, self.device_id)
        return mask.clean(eigen, wirk) if mask is not None else (eigen, wirk)

    @staticmethod
    def pair_values(eigen, wirk):
        """|wirk - eigen| per sensor - the value alarms and heatmaps go by."""
        return [abs(w - e) for e, w in zip(eigen, wirk, strict=False)]

    def get_pairs(self, raw=False):
        return self.pair_values(*self.potentials(raw=raw))

    def set_potentials(self, values):
        """Store interleaved pair values [eigen, wirk, eigen, wirk, ...] (already
        cut to the declared points) as eigenpotenzial / wirkpotenzial. An
        unpaired last value is dropped."""
        values = self._coerce_numeric_samples(values)
        paired = values[: len(values) - len(values) % 2]
        self.eigenpotenzial = paired[0::2]
        self.wirkpotenzial = paired[1::2]

    def get_potentials(self, raw=False):
        """Per sensor: "eigenpotenzial", "wirkpotenzial" (potentials(), cleaned
        unless `raw`) and "pairs" = |wirk - eigen| (the alarm values, get_pairs)."""
        eigen, wirk = self.potentials(raw=raw)
        return {
            "eigenpotenzial": eigen[: len(wirk)],
            "wirkpotenzial": wirk,
            "pairs": self.pair_values(eigen, wirk),
        }

    @staticmethod
    def interleaved(eigen, wirk):
        """potentials() as the one list [eigen, wirk, eigen, wirk, ...] the
        API and the device payloads use (an unpaired last eigen stays)."""
        values = [value for pair in zip(eigen, wirk, strict=False) for value in pair]
        values.extend(eigen[len(wirk):])
        return values

    def get_sample_values(self, raw=False):
        """potentials() as the interleaved list [eigen, wirk, ...] - for the
        callers that work on it."""
        return self.interleaved(*self.potentials(raw=raw))

    def _stored_potentials(self):
        eigen, wirk = self.eigenpotenzial, self.wirkpotenzial
        if eigen is not None and wirk is not None:
            if len(eigen) == len(wirk):
                return eigen, wirk
            pairs = min(len(eigen), len(wirk))
            return eigen[:pairs], wirk[:pairs]

        raw_data = self.raw_data if isinstance(self.raw_data, dict) else {}
        measure_data = raw_data.get("measure")
        samples = self._coerce_numeric_samples(measure_data.get("samples")) if isinstance(measure_data, dict) else []
        if not samples:
            samples = self._coerce_numeric_samples(raw_data.get("samples"))
        return samples[0::2], samples[1::2]

    def get_resistance_vdc(self):
        """VDC resistance (Ohm) of an IMEI measurement - its first sample
        (raw_data["samples"]), else the first resistance row's; None without
        one."""
        raw_data = self.raw_data if isinstance(self.raw_data, dict) else {}
        samples = raw_data.get("samples")
        rows = raw_data.get("resistance_rows")
        if isinstance(samples, list) and samples:
            value = samples[0]
        elif isinstance(rows, list) and rows and isinstance(rows[0], dict):
            value = rows[0].get("r_vdc_ohm")
        else:
            return None
        try:
            value = float(value)
        except (TypeError, ValueError):
            return None
        return value if math.isfinite(value) else None

    def __str__(self):
        _id = f"[{self.pk}] "
        _device = f"Device {self.device.mac}" if self.device else "Unknown Device"
        _samples = self.get_sample_values(raw=True) if self.eigenpotenzial is None else f"E{self.eigenpotenzial} W{self.wirkpotenzial}"

        return f"{_id} 📊 {_device} - {self.project_id} | {self.last_fetched}: {_samples}"


class ProgeoRainEvent(models.Model):
    """A continuous stretch of rain at a location: [start, end) in whole
    hours with the precipitation summed over it (mm). Stored by the hourly
    fetch_rain_events task for locations with rain_check_enabled
    (helper/weather.py) - in the location's project database, next to its
    alarms, which the alarm timeline shows it with."""

    location = models.ForeignKey(ProgeoLocation, on_delete=models.CASCADE, related_name="rain_events")
    start = models.DateTimeField()
    end = models.DateTimeField()
    amount = models.FloatField(help_text="Precipitation over the event in mm")
    created = models.DateTimeField(auto_now_add=True)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["location", "start"]
        constraints = [
            models.UniqueConstraint(fields=["location", "start"], name="progeo_rain_event_location_start"),
        ]

    def __str__(self):
        return f"🌧 Location={self.location_id} {self.start:%Y-%m-%d %H:%M} {self.duration_hours}h {self.amount:.1f}mm"

    @property
    def duration_hours(self):
        return round((self.end - self.start).total_seconds() / 3600, 2)


class ProgeoCouplingRun(models.Model):
    """An Ankopplungsmessung (Job 1) of a geologger section: the logger's
    check that its electrodes couple to the ground - kept apart from the
    measurements, which hold the Dichtungskontrolle (Job 2; the runs of a
    cycle averaged, legacy/geobase/imports.py), and shown on its own tab.
    Lists like ProgeoMeasurement's (index = sensor_order - 1, µV): Ohne ->
    eigenpotenzial, Mit -> wirkpotenzial; raw_data holds the run's Stempel
    info, Differenz, missing / unknown electrodes and the source file."""

    device = models.ForeignKey(ProgeoDevice, on_delete=models.CASCADE, related_name="coupling_runs")
    # The run's Stempel (logger clock, naive like every time here).
    measured = models.DateTimeField()
    eigenpotenzial = ArrayField(models.IntegerField(), default=list, blank=True)
    wirkpotenzial = ArrayField(models.IntegerField(), default=list, blank=True)
    raw_data = models.JSONField(default=dict, blank=True, encoder=LegacyJSONEncoder)
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-measured", "-id"]
        # No unique constraint: a device moved onto another (project_db_move)
        # must not collide - the import skips a run it has (device + time).
        indexes = [models.Index(fields=["device", "-measured"], name="progeo_coupling_device_time")]

    def __str__(self):
        return f"Ankopplung device={self.device_id} {self.measured:%Y-%m-%d %H:%M:%S}"
