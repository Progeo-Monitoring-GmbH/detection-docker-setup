"""The heatmap's frames: which sensor each pair of a measurement is
(device_starts, sensor_values), its value by heat profile (HEAT_PROFILES) and
the measurements of a period grouped into frames of a step (step_frames,
FrameMatrix).

Used by the location views (heatmap, charts, exports) and by
helper/heatmap_cache.py, which keeps the stepped frames in blocks of a day.
Nothing here checks access: the callers pass the measurements the requesting
user may see."""
from datetime import timedelta

import numpy as np
from django.db.models import Q

from progeo.helper.device_kinds import kind_q
from progeo.helper.noise_profiles import mask_for
from progeo.helper.sensor_mapping import SensorMap, load_maps
from progeo.v1.models import ProgeoDevice


def device_starts(location, db_name, kind=None, pulldowns=None):
    """{device pk: SensorMap} of the location's devices: which sensor each
    pair of their measurements is - first_sensor_order + pair (the sensors of
    a location can be split over devices), or the sensor mapping valid when
    the measurement was taken (helper/sensor_mapping.py). One query each.
    `pulldowns` (a dict) gets {device pk: pull_resistance} from the same query."""
    rows = (
        ProgeoDevice.objects.using(db_name)
        .filter(kind_q(kind), location=location)
        .values_list("pk", "first_sensor_order", "pull_resistance")
    )
    devices = []
    for pk, first, pulldown in rows:
        devices.append((pk, first))
        if pulldowns is not None:
            pulldowns[pk] = pulldown
    return load_maps(db_name, devices)


#: The heatmap's value per sensor (?profile=): |WP - EP| (the alarm value,
#: get_pairs - the default), WP, EP or WP + EP.
HEAT_PROFILES = ("diff", "wp", "ep", "sum")


def profile_values(measurement, profile):
    """The values of a measurement's pairs for a heat profile (HEAT_PROFILES)."""
    eigen, wirk = measurement.potentials()
    if profile == "diff":
        return measurement.pair_values(eigen, wirk)
    if profile == "wp":
        return wirk
    if profile == "ep":
        return eigen[: len(wirk)]
    return [e + w for e, w in zip(eigen, wirk, strict=False)]


#: From this many stored pairs on a measurement goes through numpy
#: (_profile_array, FrameMatrix) - below, plain dicts are faster.
_NUMPY_MIN_PAIRS = 32


def _is_wide(measurement):
    """Whether the measurement has stored potentials of _NUMPY_MIN_PAIRS sensors or more."""
    eigen, wirk = measurement.eigenpotenzial, measurement.wirkpotenzial
    return eigen is not None and wirk is not None and min(len(eigen), len(wirk)) >= _NUMPY_MIN_PAIRS


def _profile_array(measurement, profile):
    """profile_values of a wide measurement (_is_wide) as an int64 array,
    computed on arrays - the cleaning by the noise profile included, as
    ProgeoMeasurement.potentials / NoiseMask.clean: the same values."""
    eigen, wirk = measurement.eigenpotenzial, measurement.wirkpotenzial
    pairs = min(len(eigen), len(wirk))
    eigen = np.asarray(eigen[:pairs], dtype=np.int64)
    wirk = np.asarray(wirk[:pairs], dtype=np.int64)
    mask = mask_for(measurement._state.db, measurement.device_id)
    if mask is not None:
        for values, floors in zip((eigen, wirk), mask.arrays(), strict=True):
            covered = min(pairs, len(floors))  # sensors past the mask stay as they are
            part, floor = values[:covered], floors[:covered]
            values[:covered] = np.where(part > floor, part - floor, 0)
    if profile == "diff":
        return np.abs(wirk - eigen)
    if profile == "wp":
        return wirk
    if profile == "ep":
        return eigen
    return eigen + wirk


def sensor_values(measurement, starts, profile="diff"):
    """{sensor_order: value} of a measurement's pairs (by `profile`, see
    HEAT_PROFILES): `starts` (device_starts) maps each device's pairs - by
    the mapping valid at the measurement's time; a plain number is the
    device's first sensor (pair i is sensor first + i)."""
    entry = starts.get(measurement.device_id)
    values = profile_values(measurement, profile)
    if isinstance(entry, SensorMap):
        return entry.values(values, measurement.last_fetched)
    first = entry or 1
    return {first + index: value for index, value in enumerate(values)}


def aligned_series(frames, carry=True):
    """[{sensor: value}, ...] (one per timestamp) -> {sensor: values aligned
    with the timestamps}. A frame without a value of a sensor (with the
    sensors split over devices, a measurement holds only its device's) keeps
    the sensor's previous value with `carry`, else None - and None before
    the sensor's first value."""
    data = {}
    for sensor in sorted({sensor for frame in frames for sensor in frame}):
        values, last = [], None
        for frame in frames:
            if sensor in frame:
                last = frame[sensor]
                values.append(last)
            else:
                values.append(last if carry else None)
        data[sensor] = values
    return data


def step_frames(queryset, time_from, time_to, step, starts, profile="diff"):
    """The measurements of [time_from, time_to] grouped into frames of `step`
    seconds (counted from time_from): per frame - at its start time - and
    sensor the value farthest from zero (`profile`, see HEAT_PROFILES), so a
    short spike can't fall between two frames.
    Frames without measurements are left out. Sensors are keyed by
    sensor_order (sensor_values, `starts`: device_starts). Returns
    (timestamps, {sensor: values aligned with timestamps}, number of measurements).

    The whole history of a large location (the status page's) is tens of
    thousands of measurements of hundreds of sensors: a wide measurement
    (_is_wide) goes into a numpy matrix of the frames (FrameMatrix) with a
    few array operations instead of a dict per sensor, a narrow one into a
    dict per frame as before - the same result, in a fraction of the time.
    The status page's whole history goes through helper/heatmap_cache.py,
    which caches these frames in blocks of a day."""
    matrix, narrow, total = fill_frames(
        queryset.filter(last_fetched__gte=time_from, last_fetched__lte=time_to), time_from, step, starts, profile,
    )
    order = sorted(matrix.rows)
    timestamps = frame_timestamps(time_from, step, order)
    if not matrix.layouts:
        # Only narrow measurements (few sensors): the dicts as they are.
        return timestamps, aligned_series([narrow.get(matrix.rows[index], {}) for index in order]), total
    matrix.merge(narrow)
    return timestamps, matrix.series(order), total


def frame_timestamps(time_from, step, indexes):
    """The start times (seconds) of the frames `indexes` (counted from time_from)."""
    return [(time_from + timedelta(seconds=index * step)).timestamp() for index in indexes]


def fill_frames(rows, time_from, step, starts, profile):
    """(FrameMatrix, {row: {sensor: value}} of the narrow measurements,
    number of measurements) of the measurements `rows`, in frames of `step`
    seconds counted from time_from - step_frames' grouping."""
    fields = ("id", "device_id", "last_fetched", "eigenpotenzial", "wirkpotenzial")
    # raw_data (the payload, often far larger than the potentials) only for
    # the measurements that need it: those without stored potentials.
    sources = (
        rows.filter(eigenpotenzial__isnull=False, wirkpotenzial__isnull=False).only(*fields),
        rows.filter(Q(eigenpotenzial__isnull=True) | Q(wirkpotenzial__isnull=True)).only(*fields, "raw_data"),
    )
    matrix = FrameMatrix(starts)
    narrow = {}  # row -> {sensor: value} of the narrow measurements
    total = 0
    for source in sources:
        for measurement in source.iterator(chunk_size=2000):
            total += 1
            index = int((measurement.last_fetched - time_from).total_seconds() // step)
            row = matrix.row(index)
            if _is_wide(measurement):
                matrix.add(row, measurement, _profile_array(measurement, profile))
                continue
            frame = narrow.setdefault(row, {})
            for sensor, value in sensor_values(measurement, starts, profile).items():
                if sensor not in frame or abs(value) > abs(frame[sensor]):
                    frame[sensor] = value
    return matrix, narrow, total


class FrameMatrix:
    """step_frames' frames as a numpy matrix (frame row x sensor column):
    per cell the value farthest from zero so far (the first one on a tie)."""

    def __init__(self, starts):
        self.starts = starts
        self.rows = {}  # frame index -> row
        self.columns = {}  # sensor_order -> column
        self.layouts = {}  # (device, mapping version, first, pairs) -> (pair indexes, columns)
        self.values = np.zeros((512, 64), dtype=np.int64)
        self.has = np.zeros((512, 64), dtype=bool)

    def row(self, index):
        """The row of frame `index` - a frame with a measurement is there
        even without a value."""
        row = self.rows.get(index)
        if row is None:
            row = self.rows[index] = len(self.rows)
            if row >= self.values.shape[0]:
                self.values = np.vstack([self.values, np.zeros_like(self.values)])
                self.has = np.vstack([self.has, np.zeros_like(self.has)])
        return row

    def column(self, sensor):
        column = self.columns.get(sensor)
        if column is None:
            column = self.columns[sensor] = len(self.columns)
            if column >= self.values.shape[1]:
                self.values = np.hstack([self.values, np.zeros_like(self.values)])
                self.has = np.hstack([self.has, np.zeros_like(self.has)])
        return column

    def _layout(self, measurement, pairs):
        """(pair indexes, columns) of the measurement's sensors - which sensor
        each pair is, as sensor_values / SensorMap.values."""
        entry = self.starts.get(measurement.device_id)
        if isinstance(entry, SensorMap):
            positions, first = entry.positions_at(measurement.last_fetched), entry.first or 1
        else:
            positions, first = None, entry or 1
        key = (measurement.device_id, id(positions), first, pairs)
        layout = self.layouts.get(key)
        if layout is None:
            if positions is None:
                sensors = {first + pair: pair for pair in range(pairs)}
            else:
                # A later input of the same sensor wins, as in the dict.
                sensors = {positions[pair + 1]: pair for pair in range(pairs) if pair + 1 in positions}
            layout = self.layouts[key] = (
                np.fromiter(sensors.values(), dtype=np.intp, count=len(sensors)),
                np.fromiter((self.column(sensor) for sensor in sensors), dtype=np.intp, count=len(sensors)),
            )
        return layout

    def add(self, row, measurement, pairs):
        """A measurement's pair values (_profile_array) into its frame's row."""
        pair_indexes, cols = self._layout(measurement, len(pairs))
        if not len(cols):
            return
        new = pairs[pair_indexes]
        better = ~self.has[row, cols] | (np.abs(new) > np.abs(self.values[row, cols]))
        if better.all():
            self.values[row, cols] = new
            self.has[row, cols] = True
        elif better.any():
            self.values[row, cols[better]] = new[better]
            self.has[row, cols[better]] = True

    def add_value(self, row, sensor, value):
        column = self.column(sensor)
        if not self.has[row, column] or abs(value) > abs(int(self.values[row, column])):
            self.values[row, column] = value
            self.has[row, column] = True

    def merge(self, narrow):
        """The narrow measurements' frames ({row: {sensor: value}}, fill_frames) in."""
        for row, frame in narrow.items():
            for sensor, value in frame.items():
                self.add_value(row, sensor, value)

    def export(self, first, stop):
        """The frames with an index in [first, stop) as a compact part
        (helper/heatmap_cache.py stores it): {"indexes": frame indexes - first,
        "sensors", "values", "has"} - only the sensors with a value there."""
        indexes = sorted(index for index in self.rows if first <= index < stop)
        rows = np.fromiter((self.rows[index] for index in indexes), dtype=np.intp, count=len(indexes))
        has = self.has[rows, : len(self.columns)]
        used = np.flatnonzero(has.any(axis=0)) if len(indexes) else np.empty(0, dtype=np.intp)
        by_column = {column: sensor for sensor, column in self.columns.items()}
        values = self.values[rows][:, used]
        # Readings are small: int32 halves what the cache holds.
        if values.size and np.iinfo(np.int32).min <= values.min() and values.max() <= np.iinfo(np.int32).max:
            values = values.astype(np.int32)
        return {
            "indexes": np.asarray(indexes, dtype=np.int64) - first,
            "sensors": np.fromiter((by_column[column] for column in used), dtype=np.int64, count=len(used)),
            "values": values,
            "has": has[:, used],
        }

    @classmethod
    def from_parts(cls, parts):
        """A matrix of exported parts [(first index, part)] - each frame in one
        part only. Built at once (a whole history: hundreds of parts)."""
        matrix = cls({})
        parts = [(first, part) for first, part in parts if len(part["indexes"])]
        if not parts:
            return matrix
        indexes = np.concatenate([first + part["indexes"] for first, part in parts])
        sensors = np.unique(np.concatenate([part["sensors"] for _first, part in parts]))
        matrix.values = np.zeros((len(indexes), max(len(sensors), 1)), dtype=np.int64)
        matrix.has = np.zeros(matrix.values.shape, dtype=bool)
        matrix.rows = dict(zip(indexes.tolist(), range(len(indexes)), strict=True))
        matrix.columns = dict(zip(sensors.tolist(), range(len(sensors)), strict=True))
        row = 0
        for _first, part in parts:
            count = len(part["indexes"])
            if len(part["sensors"]):
                cols = np.searchsorted(sensors, part["sensors"])
                matrix.values[row:row + count, cols] = part["values"]
                matrix.has[row:row + count, cols] = part["has"]
            row += count
        return matrix

    def series(self, order):
        """{sensor: values of the frames `order`}, carried as in
        aligned_series: a frame without a value of a sensor keeps its
        previous one, None before its first."""
        if not order or not self.columns:
            return {}
        selected = np.fromiter((self.rows[index] for index in order), dtype=np.intp, count=len(order))
        values = self.values[selected, : len(self.columns)]
        has = self.has[selected, : len(self.columns)]
        # Per cell the row of the sensor's last value up to it (-1: none yet).
        source_row = np.where(has, np.arange(len(order))[:, None], -1)
        np.maximum.accumulate(source_row, axis=0, out=source_row)
        data = {}
        for sensor in sorted(self.columns):
            column = self.columns[sensor]
            rows_of = source_row[:, column]
            before = int(np.count_nonzero(rows_of < 0))
            series = values[rows_of[before:], column].tolist()
            data[sensor] = [None] * before + series if before else series
        return data
