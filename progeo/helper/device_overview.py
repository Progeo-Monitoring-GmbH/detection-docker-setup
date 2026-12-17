"""Device overview of one location (/v1/status/location_devices/): how a
device's hash is built, whether it is online, and the counts behind the
overview's tiles."""
import re
import statistics
from collections import defaultdict
from datetime import timedelta

from django.utils import timezone

# "<project_id>-<nn>" - what device provisioning hands out
# (device_provisioning.next_device_hash), e.g. "1312-01".
PROJECT_HASH_RE = re.compile(r"^\d+-\d+$")

# A device is online while its last sign of life is at most two send
# intervals (plus this grace) old - one missed message is no outage yet.
ONLINE_GRACE = timedelta(minutes=10)
DEFAULT_INTERVAL = 3600

HASH_KINDS = ("project", "mac", "legacy")


def hash_kind(raw_hash) -> str:
    """"project": the new "<project_id>-<nn>" pattern; "mac": controller
    network devices ("mac:<mac>", StatusViewSet.list_connected); "legacy":
    everything else (old free-form hashes)."""
    raw_hash = (raw_hash or "").strip()
    if PROJECT_HASH_RE.match(raw_hash):
        return "project"
    if raw_hash.lower().startswith("mac:"):
        return "mac"
    return "legacy"


def device_model(hardware):
    """The precise model of a device ("smartex dm"): provisioning stores it
    in device.hardware. None if hardware names no known model (e.g. the
    "7067_S1" of a smartex io sensor) - the overview then shows device.type."""
    from progeo.helper.device_provisioning import MODELS, ascii_model
    from progeo.helper.dragino import DRAGINO_HARDWARE

    model = ascii_model(hardware).lower()
    # Third-party sensors are no provisioning model, but still a known one.
    known_models = [*MODELS, DRAGINO_HARDWARE]
    return next((known for known in known_models if known.lower() == model), None) if model else None


# devEui of an RS485 climate sensor at an M5: "<M5 hash>-RS<address>"
# (PLATFORM_RS485_HASH + address in the M5's config.py, device_provisioning), stored
# upper-case as raw_hash.
RS485_HASH_RE = re.compile(r"-RS\d+$", re.IGNORECASE)
RS485_MODEL = "RS485"


def rs485_parent_hash(raw_hash):
    """The hash of the M5 an RS485 sensor hangs on ("1312-01-RS2" ->
    "1312-01"), None for any other device."""
    raw_hash = (raw_hash or "").strip()
    match = RS485_HASH_RE.search(raw_hash)
    return raw_hash[: match.start()] if match else None


def device_model_of(device):
    """device_model of a device row: "RS485" for an RS485 sensor of an M5 (a
    smartex io sensor, told apart from the LoRaWAN radio ones by its hash),
    else the model its hardware names."""
    if RS485_HASH_RE.search((device.raw_hash or "").strip()):
        return RS485_MODEL
    return device_model(device.hardware)


def device_label(device) -> str:
    """The full name of a device for pickers: its custom name (mac) if set,
    its model (device_model_of; a smartex io radio sensor "smartex io", else
    the hardware name) and its hash - e.g. "Dach Nord · smartex dm · 1312-01"
    or "smartex dm · 1312-01". Parts that repeat one another are left out."""
    from progeo.v1.models import ProgeoDevice

    model = device_model_of(device)
    if model is None and getattr(device, "type", None) == ProgeoDevice.DeviceType.SMARTEX_IO:
        model = ProgeoDevice.DeviceType.SMARTEX_IO.label
    model = model or (device.hardware or "").strip() or None
    parts = []
    for part in ((device.mac or "").strip(), model, (device.raw_hash or "").strip()):
        if part and part.lower() not in (seen.lower() for seen in parts):
            parts.append(part)
    return " · ".join(parts) or f"#{device.pk}"


def online_limit(data_interval, hardware=None) -> timedelta:
    """How old a device's last sign of life may be while it is online: two
    send intervals plus ONLINE_GRACE - longer for sensors that often skip a
    message (a Dragino: helper/dragino_alarms.py)."""
    from progeo.helper.dragino_alarms import silent_hint_after

    interval = data_interval if data_interval and data_interval > 0 else DEFAULT_INTERVAL
    limit = timedelta(seconds=2 * interval) + ONLINE_GRACE
    return max(limit, silent_hint_after(hardware) or limit)


def is_online(last_seen, data_interval, now, hardware=None) -> bool:
    if last_seen is None:
        return False
    return now - last_seen <= online_limit(data_interval, hardware)


def device_stats(rows, pinged) -> dict:
    """Counts over the overview's device rows (each with hash_kind, online,
    last_seen_at and ping). `ping` is None unless `pinged`."""
    hash_kinds = dict.fromkeys(HASH_KINDS, 0)
    online = never_seen = 0
    ping = {"reachable": 0, "unreachable": 0, "no_ip": 0} if pinged else None
    for row in rows:
        hash_kinds[row["hash_kind"]] += 1
        online += bool(row["online"])
        never_seen += row["last_seen_at"] is None
        if ping is not None:
            # None: no (private IPv4) address to ping.
            ping["no_ip" if row["ping"] is None else "reachable" if row["ping"] else "unreachable"] += 1
    return {
        "total": len(rows),
        "online": online,
        "offline": len(rows) - online,
        "never_seen": never_seen,
        "hash_kinds": hash_kinds,
        "ping": ping,
    }


# -- measure timeline (/v1/status/location_measure_timeline/) -------------------
# Devices of a location must not measure at the same time - their measurements
# would overlap and disturb each other. The timeline answers the receive time
# (= end of a measurement) and sensor count of each measurement; the frontend
# derives the duration (sensors / 16 * 3 s, measureTimelineModel.ts) and the overlaps.

# A MUX board has 16 sensors and takes about 3 s: a measurement of n sensors
# lasts n / 16 * 3 s and ends at its receive time (measureTimelineModel.ts
# draws the same).
SENSORS_PER_MUX = 16
SECONDS_PER_MUX = 3


def measure_seconds(sensors) -> float:
    return sensors / SENSORS_PER_MUX * SECONDS_PER_MUX


def measure_overlaps(measurements):
    """Where measurements of different devices ran at the same time.
    `measurements`: (device_id, start, end) with start/end in seconds (any
    epoch). Returns [(start, end, index_a, index_b)] - one per overlapping
    pair, the overlap's span and the two measurements' indexes in
    `measurements` (index_a started first). Touching ones (one ends as the
    next starts) and those of one device don't overlap. A sweep by start:
    each measurement against those still running - few at a time."""
    order = sorted(range(len(measurements)), key=lambda index: (measurements[index][1], measurements[index][2]))
    running = []
    pairs = []
    for index in order:
        device, start, end = measurements[index]
        if end <= start:
            continue
        running = [other for other in running if measurements[other][2] > start]
        for other in running:
            if measurements[other][0] != device:
                pairs.append((start, min(end, measurements[other][2]), other, index))
        running.append(index)
    return pairs


def merged_seconds(spans) -> float:
    """The time covered by `spans` ((start, end) in seconds), overlaps counted once."""
    total = 0.0
    current_start = current_end = None
    for start, end in sorted(spans):
        if current_end is None or start > current_end:
            if current_end is not None:
                total += current_end - current_start
            current_start, current_end = start, end
        else:
            current_end = max(current_end, end)
    if current_end is not None:
        total += current_end - current_start
    return total


# The receive time is the end of a measurement only when it was sent right
# away. A controller that lost its connection sends its buffered measurements
# in one go later - they arrive within a second and would all "overlap". Such
# a measurement is "delayed": its receive delay (last_fetched - last_updated,
# the device's clock) exceeds the device's usual one (its median - a clock
# that runs off by a constant drops out) by more than DELAY_LIMIT seconds.
DELAY_LIMIT = 60


def delayed_flags(rows):
    """Per row (device_id, last_fetched, sensors, last_updated): whether it
    arrived later than its device usually sends (DELAY_LIMIT over the
    device's median receive delay among `rows`). Without a device time: not
    delayed."""
    lags = defaultdict(list)
    for device_id, fetched, _sensors, updated in rows:
        if updated is not None:
            lags[device_id].append((fetched - updated).total_seconds())
    usual = {device_id: statistics.median(values) for device_id, values in lags.items()}
    return [
        updated is not None and (fetched - updated).total_seconds() - usual[device_id] > DELAY_LIMIT
        for device_id, fetched, _sensors, updated in rows
    ]


# How far back the timeline reaches, and the most one request may span (the
# frontend loads a year in chunks, so the page updates on the way).
TIMELINE_MAX_DAYS = 366
TIMELINE_CHUNK_DAYS = 31


def measure_timeline(db_name, device_ids, start, end) -> dict:
    """{device_id: [[receive time (epoch ms), sensor count], ...]} of the
    devices' measurements received in [start, end) - only those with sensor
    values (eigenpotenzial): a measurement without any (a battery or climate
    reading) drives no MUX board and overlaps nothing. Archived measurements
    count too: they were measured all the same. Buffered ones (delayed_flags,
    against the device's usual delay within the range) are left out: their
    receive time is not when they ran. The (device_id, last_fetched) index of
    the yearly partitions serves the range."""
    from progeo.v1.models import ProgeoMeasurement

    series = {device_id: [] for device_id in device_ids}
    rows = list(
        ProgeoMeasurement.objects.using(db_name)
        .filter(
            device_id__in=device_ids,
            last_fetched__gte=start,
            last_fetched__lt=end,
            eigenpotenzial__len__gt=0,
        )
        .order_by("last_fetched")
        .values_list("device_id", "last_fetched", "eigenpotenzial__len", "last_updated")
        .iterator(chunk_size=5000)
    )
    for (device_id, fetched, sensors, _updated), delayed in zip(rows, delayed_flags(rows), strict=True):
        if delayed:
            continue
        # Naive without USE_TZ: settings.TIME_ZONE, not the process's zone.
        if timezone.is_naive(fetched):
            fetched = timezone.make_aware(fetched)
        series[device_id].append([round(fetched.timestamp() * 1000), sensors])
    return series
