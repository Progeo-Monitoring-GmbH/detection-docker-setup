"""rules-6: corrupt data ("Daten beschädigt") - indicators from the raw rows of a device, before
the grid, numpy only.

The cell medians of the grid hide what gives a fault away - an exact repetition, a single
reading of exactly 0, a row of the wrong length. raw_quality() looks at the rows as stored
(store.load_device_series: N x S float32, NaN where a row has no such pair) and sets per grid
cell and sensor a flag of each kind (KINDS):

- frozen: the sensor's raw EP/WP pair exactly the same in consecutive rows for frozen_hours
  (24 h) or longer - counting the time with rows, a gap is no freeze - while the device keeps
  sending changing readings of other sensors (rows with another sensor changing: at least
  frozen_others_share of the run's rows), on a sensor that moves otherwise (outside its long
  runs its reading changes in at least frozen_min_change_rate - half - of the rows; fewer than
  _MIN_OUTSIDE such rows: unknown, not flagged) - stuck at the top of the range (EP or WP >= the
  ceiling, below) or at |WP - EP| >= the noise floor. A dry sensor below the floor sits on the
  same quantised value for weeks, and a wet one at a 1 kOhm pulldown for days, flickering by one
  mV now and then (projects 5838, 4091): no fault. (`saturation`, 250, is no limit there: such
  wet sensors read 200-300 mV.)
- stuck_ceiling: EP AND WP both at or above the ceiling in every row for frozen_hours (24 h)
  or longer (the time with rows) - stuck, even on a sensor never seen moving (project 5959,
  sensor 324: 1048/1048 all along). A leak raises WP against EP, it never pins both there.
- glitch: EP or WP jumps to exactly 0 - from at least glitch_min_level and back to it - or to
  the ceiling and above - from at most glitch_back_frac of it and back - for at most
  glitch_max_rows rows: contact / ADC faults. The ceiling, the top of the device's range:
  limit_mv (the M5's 1000 mV reference, readingUnit.ts UREF_MV; its stuck readings show 1048,
  project 5959), or ceiling_frac of the window's ceiling_percentile (99.9th) reading where that
  is higher - older smartboxes read up to about 2100 mV (project 5725); a single outlier does
  not move it.
- range: EP or WP below minus the sensor's noise floor or above range_max_mv - physically
  impossible. A quiet sensor around 0 mV reads -1 now and then (ADC offset, project 6001): noise,
  no fault. 1000 mV is the top of the M5's divider, but older smartboxes report up to about
  2100 mV (project 5725): the limit is the 12-bit ADC's full scale. A device with readings above
  it in at least range_scale_share of its rows reads on another scale (smartex is, projects 8094,
  8100: EP 0, WP 2000 .. 9000 all along): no upper limit there.
- identical: in one row at least identical_share of the device's pairs (and at least
  identical_min_sensors) show exactly the same EP/WP pair, all of them having jumped there (by
  at least identical_jump mV, |dEP| + |dWP| against the row before) from pairs that differed
  (in the row before, fewer than identical_share of them shared one) - a transmission error
  copying one value. Sensors sitting on the same idle value anyway, or toggling together
  between two quantised idle states (project 4091), do not count; nor does a sensor whose
  |WP - EP| stays inside its noise floor (before and after the jump) or that jumped by less
  than its floor: quiet sensors dropping together from a few mV to (0, 0) or (2, 2) (projects
  4113, 5919), a whole quiet device halving its readings for a row (5790: (14, 17) -> (7, 9))
  copied no value worth the name.
- length: a short stretch (at most length_max_hours, not at the window's edge) of rows with
  another number of pairs than expected - the device's declared one (sensor_count) where rows
  have it, else the window's most frequent one: the pairs missing in a short row, the surplus
  ones of a long row. A lasting change is a re-provisioning, no fault.

Gaps (cells without any row) are no fault of a sensor: gap_share (quality_features) is a feature
and adds to the corrupt score only above gap_tolerance (scoring.corrupt_score).

quality_features(): the corrupt features of an event - per sensor the share of its cells
flagged (weighted, not "any flag"), over the event's span and over its rise (onset .. peak);
rise_cover() per sensor, for splitting the corrupt sensors off an event (pipeline.detect).
corrupt_groups(): runs of flagged cells, per sensor, grouped like the edges - the candidates of
"corrupt" events that need no edge at all (a sensor stuck for days)."""

from dataclasses import dataclass, field

import numpy as np

from .candidates import Edge, Group, group_edges

KINDS = ("frozen", "stuck_ceiling", "glitch", "range", "identical", "length")
QUALITY_KEYS = ("corrupt_share", "corrupt_rise", *(f"corrupt_{kind}" for kind in KINDS), "gap_share")

_SENSOR_CHUNK = 64
_ROW_CHUNK = 4096
# rows outside a sensor's long runs needed to tell whether it moves otherwise (frozen)
_MIN_OUTSIDE = 48


@dataclass
class Quality:
    """Flags per kind (KINDS -> cells x S bool) on the cells of the device's grid; valid: the
    cells holding a row (the grid's)."""

    flags: dict
    valid: np.ndarray
    _any: np.ndarray | None = field(default=None, repr=False)
    _cumulated: dict = field(default_factory=dict, repr=False)

    @property
    def bad(self) -> np.ndarray:
        """cells x S: flagged by any kind."""
        if self._any is None:
            stack = list(self.flags.values())
            self._any = np.logical_or.reduce(stack) if stack else np.zeros((len(self.valid), 0), bool)
        return self._any

    def fractions(self, kind: str, sensors, cells, stop) -> np.ndarray:
        """Per sensor the share of its cells with data in [own cell, stop] flagged by `kind`
        ("bad": any kind) - from the flags cumulated over the cells (once per kind), so an
        event costs a difference per sensor, not a slice and a mean: the same numbers (whole
        counts divided as bool.mean() divides them)."""
        if kind not in self._cumulated:
            flags = self.bad if kind == "bad" else self.flags[kind]
            if "valid" not in self._cumulated:
                self._cumulated["valid"] = np.concatenate(([0], np.cumsum(self.valid, dtype=np.int64)))
            counted = flags & self.valid[:, None]
            self._cumulated[kind] = np.concatenate((np.zeros((1, flags.shape[1]), np.int32),
                                                    np.cumsum(counted, axis=0, dtype=np.int32)))
        held, flagged = self._cumulated["valid"], self._cumulated[kind]
        n = len(self.valid)
        sensors = np.asarray(sensors, dtype=np.int64)
        first = np.maximum(np.asarray(cells, dtype=np.int64), 0)
        last = np.maximum(int(stop), first)  # _cell_range
        a, b = np.minimum(first, n), np.minimum(last + 1, n)  # the slice [first:last + 1]
        count = held[b] - held[a]
        out = np.zeros(len(sensors))
        some = count > 0
        out[some] = (flagged[b[some], sensors[some]] - flagged[a[some], sensors[some]]) / count[some]
        return out

    def counts(self) -> dict:
        """Flagged (cell, sensor) pairs per kind - for diagnostics."""
        return {kind: int(flags.sum()) for kind, flags in self.flags.items()}


def _cell_index(ts, origin, step_min):
    ts = np.asarray(ts).astype("datetime64[m]")
    return ((ts - np.datetime64(origin, "m")) // np.timedelta64(int(step_min), "m")).astype(np.int64)


def _rows_to_cells(rows, starts, cells, n_cells):
    """Row flags (N x C bool) -> cell flags (n_cells x C): a cell is flagged if any of its rows is."""
    out = np.zeros((n_cells, rows.shape[1]), dtype=bool)
    if len(starts):
        out[cells] = np.logical_or.reduceat(rows, starts, axis=0)
    return out


def _runs(mask):
    """(starts, ends) of the True runs of a 1-D bool array, ends exclusive."""
    padded = np.concatenate(([False], mask, [False])).astype(np.int8)
    change = np.diff(padded)
    return np.flatnonzero(change == 1), np.flatnonzero(change == -1)


def _changed_rows(ep, wp):
    """Per row (from the second on): whether any sensor's pair - present in both rows - changed."""
    changed = np.zeros(max(len(ep) - 1, 0), dtype=bool)
    for first in range(0, ep.shape[1], _SENSOR_CHUNK):
        e, w = ep[:, first:first + _SENSOR_CHUNK], wp[:, first:first + _SENSOR_CHUNK]
        with np.errstate(invalid="ignore"):
            both = np.isfinite(e[1:]) & np.isfinite(e[:-1]) & np.isfinite(w[1:]) & np.isfinite(w[:-1])
            changed |= (both & ((e[1:] != e[:-1]) | (w[1:] != w[:-1]))).any(axis=1)
    return changed


def _ceiling(ep, wp, params):
    """The top of the device's range (module docstring): limit_mv, or ceiling_frac of the
    ceiling_percentile reading (of the possible ones, 0 .. range_max_mv) if that is higher. The
    readings are integers: counted per mV, chunk by chunk (no sorted copy of the rows)."""
    top = int(params["range_max_mv"])
    counts = np.zeros(top + 1, dtype=np.int64)
    for values in (ep, wp):
        for first in range(0, values.shape[1], _SENSOR_CHUNK):
            part = values[:, first:first + _SENSOR_CHUNK]
            with np.errstate(invalid="ignore"):
                possible = part[(part >= 0) & (part <= top)]
            counts += np.bincount(possible.astype(np.int64), minlength=top + 1)[:top + 1]
    total = int(counts.sum())
    if not total:
        return float(params["limit_mv"])
    rank = float(params["ceiling_percentile"]) / 100 * total
    reading = int(np.searchsorted(np.cumsum(counts), rank, side="left"))
    return max(float(params["limit_mv"]), float(params["ceiling_frac"]) * reading)


def _may_freeze(hours, ep, wp, min_hours):
    """The sensors _frozen has to look at one by one - a cheap, exact pre-check (the per-sensor
    loop took ~0.2 s per window): a run of the same pair whose time with data is `min_hours` or
    longer spans that long at least, so it holds every row of a whole block of min_hours / 2
    (blocks counted from the first row): a sensor with a value in every row and no block in
    which its pair stays the same cannot have one. Sensors with gaps in their rows (a run goes
    on across them) are always looked at, and all of them when a block holds no row (a run
    may bridge it, sparse rows count their gaps)."""
    sensors = ep.shape[1]
    if not min_hours > 0 or not len(hours):
        return list(range(sensors))
    block = np.floor(hours / (min_hours / 2)).astype(np.int64)
    starts = np.flatnonzero(np.diff(block, prepend=block[0] - 1))
    if len(starts) < block[-1] - block[0] + 1:
        return list(range(sensors))
    out = []
    for first in range(0, sensors, _SENSOR_CHUNK):
        e, w = ep[:, first:first + _SENSOR_CHUNK], wp[:, first:first + _SENSOR_CHUNK]
        full = (np.isfinite(e) & np.isfinite(w)).all(axis=0)
        still = (np.minimum.reduceat(e, starts, axis=0) == np.maximum.reduceat(e, starts, axis=0)) \
            & (np.minimum.reduceat(w, starts, axis=0) == np.maximum.reduceat(w, starts, axis=0))
        out.extend(first + np.flatnonzero(~full | still.any(axis=0)))
    return [int(s) for s in out]


def _frozen(hours, ep, wp, cell, n_cells, floor, top, params):
    """frozen flags (n_cells x S): runs of the same raw pair (module docstring)."""
    rows, sensors = ep.shape
    out = np.zeros((n_cells, sensors), dtype=bool)
    if rows < 2:
        return out
    # rows (r >= 1) in which another sensor changed, cumulated: a run's sensor itself never changes
    others = np.concatenate(([0], np.cumsum(_changed_rows(ep, wp))))
    min_hours, share = float(params["frozen_hours"]), float(params["frozen_others_share"])
    min_rate = float(params["frozen_min_change_rate"])

    def time_with_data(idx):
        """Cumulated hours of the rows idx with data: a gap in the rows (longer than 3 usual
        intervals) does not count."""
        dt = np.diff(hours[idx])
        cap = max(3 * float(np.median(dt)), params["step_min"] / 60)
        return np.concatenate(([0.0], np.cumsum(np.where(dt <= cap, dt, 0.0))))

    every_row = np.arange(rows)
    every_covered = None  # time_with_data of all rows - the same for every sensor with a value in each
    for s in _may_freeze(hours, ep, wp, min_hours):
        e, w = ep[:, s], wp[:, s]
        finite = np.isfinite(e) & np.isfinite(w)
        full = bool(finite.all())
        idx = every_row if full else np.flatnonzero(finite)
        if len(idx) < 2:
            continue
        ev, wv = (e, w) if full else (e[idx], w[idx])
        same = (ev[1:] == ev[:-1]) & (wv[1:] == wv[:-1])
        starts, ends = _runs(same)  # run of same flags j..k-1: rows idx[j] .. idx[k]
        if not len(starts):
            continue
        if full:
            every_covered = time_with_data(idx) if every_covered is None else every_covered
            covered = every_covered
        else:
            covered = time_with_data(idx)
        long = (covered[ends] - covered[starts]) >= min_hours
        if not long.any():
            continue
        # how often the sensor's reading changes outside its long runs (too few rows: unknown)
        outside = len(same) - int((ends - starts)[long].sum())
        if outside < _MIN_OUTSIDE or int((~same).sum()) < min_rate * outside:
            continue  # a still sensor (or one never seen moving): no stuck one
        at_limit = np.maximum(ev[starts], wv[starts]) >= top
        notable = at_limit | (np.abs(wv[starts] - ev[starts]) >= floor[s])
        first, last = idx[starts], idx[ends]
        span = np.maximum(last - first, 1)
        varying = (others[last] - others[first]) >= share * span
        for a, b in zip(first[long & notable & varying], last[long & notable & varying], strict=True):
            out[cell[a]:cell[b] + 1, s] = True
    return out


def _stuck_ceiling(hours, ep, wp, cell, n_cells, top, params):
    """stuck_ceiling flags (n_cells x S): EP and WP both at or above the ceiling `top` in every
    row for frozen_hours or longer (the time with rows) - module docstring."""
    sensors = ep.shape[1]
    out = np.zeros((n_cells, sensors), dtype=bool)
    min_hours = float(params["frozen_hours"])
    for first in range(0, sensors, _SENSOR_CHUNK):
        part = slice(first, first + _SENSOR_CHUNK)
        with np.errstate(invalid="ignore"):
            high = (ep[:, part] >= top) & (wp[:, part] >= top)
        for offset in np.flatnonzero(high.any(axis=0)):
            s = first + int(offset)
            idx = np.flatnonzero(np.isfinite(ep[:, s]) & np.isfinite(wp[:, s]))
            if len(idx) < 2:
                continue
            dt = np.diff(hours[idx])
            cap = max(3 * float(np.median(dt)), params["step_min"] / 60)
            covered = np.concatenate(([0.0], np.cumsum(np.where(dt <= cap, dt, 0.0))))
            starts, ends = _runs(high[idx, offset])  # rows idx[j] .. idx[k - 1] at the ceiling
            for j, k in zip(starts, ends, strict=True):
                if covered[k - 1] - covered[j] >= min_hours:
                    out[cell[idx[j]]:cell[idx[k - 1]] + 1, s] = True
    return out


def _glitches(values, top, params):
    """Row flags (N x C) of short jumps to exactly 0 or to the top of the range (`top`) and back."""
    rows = len(values)
    out = np.zeros(values.shape, dtype=bool)
    longest = int(params["glitch_max_rows"])
    with np.errstate(invalid="ignore"):
        cases = (
            (values == 0, values >= float(params["glitch_min_level"])),
            (values >= top, values <= float(params["glitch_back_frac"]) * top),
        )
    for fault, normal in cases:
        if not fault.any():
            continue
        for length in range(1, longest + 1):
            if rows < length + 2:
                break
            # rows i .. i + length - 1 faulty, i - 1 and i + length normal (i = 1 .. rows - length - 1)
            run = normal[:rows - length - 1].copy()
            for k in range(length):
                run &= fault[1 + k:rows - length + k]
            run &= normal[length + 1:]
            for k in range(length):
                out[1 + k:rows - length + k] |= run
    return out


def _small_integers(values) -> bool:
    """float32 values that are all whole numbers (NaN aside) below 2**22 in size - differences
    and sums of two of them are exact in float32."""
    if values.dtype != np.float32:
        return False
    with np.errstate(invalid="ignore"):
        return bool(not (np.abs(values) >= 2 ** 22).any() and np.array_equal(np.rint(values), values, equal_nan=True))


def _identical(ep, wp, floor, params):
    """Row flags (N x S) of the identical pairs (module docstring); floor: per sensor (S,)."""
    rows, sensors = ep.shape
    out = np.zeros((rows, sensors), dtype=bool)
    if rows < 2 or sensors < int(params["identical_min_sensors"]):
        return out
    share = float(params["identical_share"])
    jump = np.maximum(float(params["identical_jump"]), floor)[None, :]  # at least the noise floor
    minimum = int(params["identical_min_sensors"])
    top = int(params["range_max_mv"]) + 1
    # one code per pair that jumped (0 .. top**2 - 1, impossible readings clipped into it); every
    # other sensor its own sentinel far below any code - never equal to a code or to another one
    unique = np.iinfo(np.int64).min + np.arange(sensors, dtype=np.int64)
    positions = np.arange(sensors)
    # the readings as stored are whole mV: then float32 holds the differences and sums exactly
    # (as float64 would) - half the memory traffic, the threshold compared in float64 anyway
    working = np.float32 if _small_integers(ep) and _small_integers(wp) else np.float64
    for first in range(1, rows, _ROW_CHUNK):
        stop = min(first + _ROW_CHUNK, rows)
        e, w = ep[first:stop].astype(working, copy=False), wp[first:stop].astype(working, copy=False)
        pe, pw = ep[first - 1:stop - 1], wp[first - 1:stop - 1]
        with np.errstate(invalid="ignore"):
            # only sensors leaving the noise band - |WP - EP|, before or after the jump (NaN: not loud)
            loud = np.fmax(np.abs(w - e), np.abs(pw - pe)) >= floor[None, :]
            moved = np.abs(e - pe)
            moved += np.abs(w - pw)
            # a pair missing now or before moved NaN: never jumped
            jumped = loud & (moved >= jump)
        # only a row with that many jumped pairs can hold that many equal ones (the others carry
        # their own sentinel): the rest is not sorted
        rows_jumped = np.flatnonzero(jumped.sum(axis=1) >= minimum)
        if not len(rows_jumped):
            continue
        e, w, pe, pw = e[rows_jumped], w[rows_jumped], pe[rows_jumped], pw[rows_jumped]
        jumped = jumped[rows_jumped]
        present = np.isfinite(e) & np.isfinite(w)
        values = np.clip(np.nan_to_num(e), 0, top - 1).astype(np.int64) * top \
            + np.clip(np.nan_to_num(w), 0, top - 1).astype(np.int64)
        code = np.where(jumped, values, unique[None, :])
        ordered = np.sort(code, axis=1)
        new_run = np.ones(ordered.shape, dtype=bool)
        new_run[:, 1:] = ordered[:, 1:] != ordered[:, :-1]
        run_start = np.maximum.accumulate(np.where(new_run, positions[None, :], 0), axis=1)
        length = positions[None, :] - run_start + 1
        best = length.argmax(axis=1)
        count = length[np.arange(len(length)), best]
        hit = (count >= minimum) & (count >= share * present.sum(axis=1))
        mode = ordered[np.arange(len(ordered)), best]
        for r in np.flatnonzero(hit):
            sharing = np.flatnonzero(code[r] == mode[r])
            # "normally they differ": in the row before, those sensors did not share one pair
            # already (idle sensors toggling between two quantised states together, 4091)
            before = pe[r, sharing].astype(np.float64) * top + pw[r, sharing]
            before = before[np.isfinite(before)]
            _, counts = np.unique(before, return_counts=True)
            if not len(counts) or counts.max() < share * len(sharing):
                out[first + rows_jumped[r], sharing] = True
    return out


def _length(hours, ep, wp, starts, cells, n_cells, pairs, params):
    """length flags (n_cells x S): short stretches of rows with another number of pairs
    (module docstring). pairs: the declared number (None: unknown)."""
    rows, sensors = ep.shape
    lengths = np.zeros(rows, dtype=np.int64)
    for first in range(0, sensors, _SENSOR_CHUNK):
        part = slice(first, first + _SENSOR_CHUNK)
        lengths += (np.isfinite(ep[:, part]) & np.isfinite(wp[:, part])).sum(axis=1)
    if pairs and (lengths == int(pairs)).any():
        usual = int(pairs)
    else:
        values, counts = np.unique(lengths, return_counts=True)
        usual = int(values[np.argmax(counts)])  # the most frequent number of pairs (ties: the smaller)
    # rows deviating from it: a short stretch only (a lasting change is a re-provisioning), and not
    # one touching the window's edge (it may go on beyond)
    deviating = np.zeros(rows, dtype=bool)
    run_starts, run_ends = _runs(lengths != usual)
    longest = float(params["length_max_hours"])
    for a, b in zip(run_starts, run_ends, strict=True):
        if a > 0 and b < rows and hours[b] - hours[a - 1] <= longest:
            deviating[a:b] = True
    out = np.zeros((n_cells, sensors), dtype=bool)
    if not deviating.any():
        return out
    for first in range(0, sensors, _SENSOR_CHUNK):
        part = slice(first, first + _SENSOR_CHUNK)
        present = np.isfinite(ep[:, part]) & np.isfinite(wp[:, part])
        expected = (np.arange(first, first + present.shape[1]) < usual)[None, :]
        out[:, part] = _rows_to_cells((present != expected) & deviating[:, None], starts, cells, n_cells)
    return out


def raw_quality(ts, ep, wp, origin, n_cells, params, floor, pairs=None) -> Quality:
    """The flags of the rows ts/ep/wp (N, N x S; sorted by time) on the grid of `n_cells` cells of
    params["step_min"] from `origin` (the grid's first cell, grid.resample). floor: the noise
    floor per sensor (S,); pairs: the device's declared number of pairs (sensor_count; None:
    unknown)."""
    ts = np.asarray(ts).astype("datetime64[m]")
    ep, wp = np.asarray(ep), np.asarray(wp)
    if ep.ndim == 1:
        ep, wp = ep[:, None], wp[:, None]
    sensors = ep.shape[1]
    empty = {kind: np.zeros((n_cells, sensors), dtype=bool) for kind in KINDS}
    valid = np.zeros(n_cells, dtype=bool)
    if not len(ts) or not n_cells:
        return Quality(empty, valid)
    if len(ts) > 1 and (ts[1:] < ts[:-1]).any():
        order = np.argsort(ts, kind="stable")
        ts, ep, wp = ts[order], ep[order], wp[order]
    cell = _cell_index(ts, origin, params["step_min"])
    inside = (cell >= 0) & (cell < n_cells)
    if not inside.all():
        ts, ep, wp, cell = ts[inside], ep[inside], wp[inside], cell[inside]
    if not len(ts):
        return Quality(empty, valid)
    valid[cell] = True
    starts = np.concatenate(([0], np.flatnonzero(np.diff(cell)) + 1))
    cells = cell[starts]
    hours = (ts - ts[0]) / np.timedelta64(1, "h")
    floor = np.broadcast_to(np.asarray(floor, dtype=np.float64), (sensors,))

    top = _ceiling(ep, wp, params)
    flags = {"frozen": _frozen(hours, ep, wp, cell, n_cells, floor, top, params),
             "stuck_ceiling": _stuck_ceiling(hours, ep, wp, cell, n_cells, top, params)}
    glitch = np.zeros((n_cells, sensors), dtype=bool)
    out_of_range = np.zeros((n_cells, sensors), dtype=bool)
    high = float(params["range_max_mv"])
    with np.errstate(invalid="ignore"):
        above = ((ep > high) | (wp > high)).any(axis=1).mean()
    if above >= float(params["range_scale_share"]):
        high = np.inf  # another scale (smartex is): only negative readings are impossible
    for first in range(0, sensors, _SENSOR_CHUNK):
        part = slice(first, first + _SENSOR_CHUNK)
        e, w = ep[:, part], wp[:, part]
        low = -floor[None, part]  # a few mV below 0 is the ADC's offset in the noise
        glitch[:, part] = _rows_to_cells(_glitches(e, top, params) | _glitches(w, top, params), starts, cells, n_cells)
        with np.errstate(invalid="ignore"):
            impossible = (e < low) | (e > high) | (w < low) | (w > high)
        out_of_range[:, part] = _rows_to_cells(impossible, starts, cells, n_cells)
    flags["glitch"], flags["range"] = glitch, out_of_range
    flags["identical"] = _rows_to_cells(_identical(ep, wp, floor, params), starts, cells, n_cells)
    flags["length"] = _length(hours, ep, wp, starts, cells, n_cells, pairs, params)
    return Quality(flags, valid)


def _cell_range(start, stop):
    start = max(int(start), 0)
    return start, max(int(stop), start)


def rise_cover(quality: Quality, sensors, cells, peak) -> np.ndarray:
    """Per sensor the share of its rise - its own onset cell to the cell before the peak `peak`
    (at least the onset cell) - flagged by any kind. The peak itself is left out: a leak reaching
    the ceiling stays there exactly (frozen) from its peak on - its rise is clean."""
    return quality.fractions("bad", [int(s) for s in sensors], [int(c) for c in cells], int(peak) - 1)


def quality_features(quality: Quality | None, sensors, cells, peak, stop) -> dict:
    """The corrupt features (QUALITY_KEYS) of `sensors` (own onset `cells`), weighted per sensor:
    corrupt_share the mean over the sensors of the share of their cells (with data) flagged by
    any kind from the onset to `stop` (the event's span), corrupt_<kind> by that kind,
    corrupt_rise the same over the rise (onset .. `peak`) - scoring.corrupt_score takes this one:
    a flag counts only where it covers the rise; gap_share the share of the span's cells without
    any row (within the device's data). All NaN without quality (old events: no evidence)."""
    if quality is None or not len(sensors):
        return dict.fromkeys(QUALITY_KEYS, float("nan"))
    sensors, cells = [int(s) for s in sensors], [int(c) for c in cells]
    out = {"corrupt_share": float(quality.fractions("bad", sensors, cells, stop).mean()),
           "corrupt_rise": float(rise_cover(quality, sensors, cells, peak).mean())}
    for kind in KINDS:
        out[f"corrupt_{kind}"] = float(quality.fractions(kind, sensors, cells, stop).mean())
    held = np.flatnonzero(quality.valid)
    gap = float("nan")
    if len(held):
        first, last = _cell_range(min(cells), stop)
        first, last = max(first, int(held[0])), min(last, int(held[-1]))
        if last >= first:
            gap = float(1 - quality.valid[first:last + 1].mean())
    out["gap_share"] = gap
    return out


@dataclass
class CorruptRun:
    group: Group
    end: int  # last flagged cell of the group's runs


def corrupt_groups(quality: Quality, params: dict, clip: int = 0) -> list[CorruptRun]:
    """Candidates of corrupt events from the flags alone: per sensor the runs of flagged cells
    (gaps of up to corrupt_merge_cells cells bridged), grouped like edges (their first cells
    within group_cells of the group's onset - candidates.group_edges). A group is kept if one of
    its runs spans corrupt_min_cells cells or more (a sensor stuck for hours), or if it holds
    corrupt_min_sensors sensors (a fault on many at once) - a single short glitch on one sensor
    founds no event. clip: runs going on at this cell start there (the scan window's core: a
    long fault is reported by every window it reaches into, the parts joined afterwards -
    pipeline.join_corrupt, store.save_events)."""
    bad = quality.bad
    merge = int(params["corrupt_merge_cells"])
    starts_of, ends_of = [], {}
    for s in np.flatnonzero(bad.any(axis=0)):
        cells = np.flatnonzero(bad[:, s])
        breaks = np.flatnonzero(np.diff(cells) > merge + 1)
        firsts = cells[np.concatenate(([0], breaks + 1))]
        lasts = cells[np.concatenate((breaks, [len(cells) - 1]))]
        for first, last in zip(firsts, lasts, strict=True):
            if first < clip <= last:
                first = clip
            starts_of.append(Edge(int(s), int(first), 1, float(last - first + 1)))
            ends_of[(int(s), int(first))] = int(last)
    out = []
    for group in group_edges(starts_of, params):
        lengths = [ends_of[(s, c)] - c + 1 for s, c in zip(group.sensors, group.cells, strict=True)]
        if max(lengths) >= int(params["corrupt_min_cells"]) or len(group.sensors) >= int(params["corrupt_min_sensors"]):
            end = max(ends_of[(s, c)] for s, c in zip(group.sensors, group.cells, strict=True))
            out.append(CorruptRun(group, end))
    return out
