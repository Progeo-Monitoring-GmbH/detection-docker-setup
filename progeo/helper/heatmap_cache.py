"""Cache of the heatmap's stepped frames (heatmap_frames.step_frames) in
blocks of a day - the status page's whole history.

The whole history of a large location takes seconds to compute (tens of
thousands of measurements of hundreds of sensors) and is asked for on every
visit of its status page (and by the login warm-up). Only its newest part
changes: the frames are kept per block of BLOCK_SECONDS (whole days, so
windows with other starts share them - see _origin), and a request computes
just the blocks that changed - normally today's.

Which blocks changed: per block the count, the highest pk and the pk sum of the
measurements the request reads - its own queryset, so the user's view of the
measurements is part of it: a block with archived measurements has other
counts for staff who show them than for a customer (other entries); without
any, both read the same rows and share the entry. A new measurement
raises both, an archived or deleted one lowers the count, a moved one
(corrected time, a device moved to another location) changes the counts of
its blocks. What doesn't show in them - stored values changed in place -
calls forget_database() (the geobase and Dragino imports).

What else the frames depend on is part of the key (config): the database, the
location, the profile, the step, the block grid, the devices' sensor
mapping and the noise masks the request reads with (a staff member's raw /
test-profile view gets its own entries).

Access: the cache is only read inside the views, after their permission
checks and the location lookup (_find_location: the user's own locations
only) - the key holds no user input but the validated parameters, and the
cached frames nothing user-specific. A user who can't open the location never
reaches it.

Without a cache (Redis down) every block is a miss: computed, as before.
"""
import hashlib
import pickle
import zlib

from django.db import connections
from django.db.models import Q

from progeo.helper import heatmap_frames
from progeo.helper.basics import wlog
from progeo.helper.safe_cache import cache_add, cache_get, cache_get_many, cache_set, cache_set_many

BLOCK_SECONDS = 24 * 60 * 60
# Long enough for a location visited now and then; a block nobody asks for
# just expires.
TTL_SECONDS = 3 * 24 * 60 * 60
VERSION = 1
_PREFIX = f"progeo:heatmap:v{VERSION}"


def _generation_key(db_name):
    return f"{_PREFIX}:gen:{db_name}"


def _new_generation():
    import uuid

    return uuid.uuid4().hex[:12]


def forget_database(db_name):
    """Drop the cached frames of every location of `db_name` - after stored
    measurement values changed in place (the counts don't show it)."""
    cache_set(_generation_key(db_name), _new_generation(), None)


def _generation(db_name):
    """The generation of `db_name`'s entries. A lost one (flushed, evicted)
    starts a new one - never an old value again, whose entries a
    forget_database() had dropped."""
    key = _generation_key(db_name)
    generation = cache_get(key)
    if generation:
        return generation
    fresh = _new_generation()
    cache_add(key, fresh, None)
    # Another request may have started one first: theirs counts.
    return cache_get(key) or fresh


def block_seconds(step):
    """The block length for frames of `step` seconds - a whole number of
    frames - or None: not cached (a step that doesn't divide a day)."""
    if step >= BLOCK_SECONDS:
        return step
    return BLOCK_SECONDS if BLOCK_SECONDS % step == 0 else None


def _config_hash(db_name, location_id, starts, kind, profile, step, origin):
    """What the frames depend on besides the measurements (see the module doc)."""
    from progeo.helper.noise_profiles import mask_for

    masks = tuple(
        (device_id, getattr(mask_for(db_name, device_id), "interleaved", None))
        for device_id in sorted(starts)
    )
    config = repr((
        connections[db_name].settings_dict.get("NAME"), db_name, location_id, kind, profile, step,
        origin.isoformat(), sorted(starts.items()), masks,
    ))
    return hashlib.sha1(config.encode()).hexdigest()[:20]


def _fingerprints(rows, origin, block):
    """{block number: (count, highest pk, sum of the pks)} of the measurements
    `rows` - blocks of `block` seconds from `origin`, grouped in the
    database. The sum tells two different sets of the same size and newest
    measurement apart (a block cut by another window's start or end)."""
    from django.db.models import Count, DurationField, ExpressionWrapper, F, FloatField, Max, Sum, Value
    from django.db.models.functions import Extract, Floor

    since = ExpressionWrapper(F("last_fetched") - Value(origin), output_field=DurationField())
    numbers = (
        rows.order_by()
        .annotate(block_number=Floor(ExpressionWrapper(Extract(since, "epoch") / block, output_field=FloatField())))
        .values("block_number")
        .annotate(count=Count("pk"), highest=Max("pk"), total=Sum("pk"))
    )
    return {int(row["block_number"]): (row["count"], row["highest"], row["total"]) for row in numbers}


def _origin(time_from, step):
    """(origin of the blocks, whether the window's start is part of the
    key). Blocks count from a fixed day when the window's start lies on its
    step grid - windows that start elsewhere (the moving recent window of
    the status page) share them; else from the window's start."""
    from datetime import datetime

    epoch = datetime(2000, 1, 1, tzinfo=time_from.tzinfo)
    offset = (time_from - epoch).total_seconds()
    if offset == int(offset) and int(offset) % step == 0:
        return epoch, False
    return time_from, True


def _pack(part):
    return zlib.compress(pickle.dumps(part, protocol=5), 1)


def _unpack(data):
    # Only ever what _pack wrote into our own Redis - no user data.
    return pickle.loads(zlib.decompress(data))


def step_frames(queryset, time_from, time_to, step, starts, profile, *, db_name, location_id, kind):
    """heatmap_frames.step_frames(queryset, time_from, time_to, step, starts,
    profile) - (timestamps, {sensor: values}, number of measurements) - with
    the blocks that didn't change from the cache. `queryset`: the measurements
    the requesting user may see (the view checked the location's access)."""
    block = block_seconds(step)
    if block is None:
        return heatmap_frames.step_frames(queryset, time_from, time_to, step, starts, profile)
    rows = queryset.filter(last_fetched__gte=time_from, last_fetched__lte=time_to)
    origin, own = _origin(time_from, step)
    # Frame index (from time_from) of the first frame of block 0.
    shift = int((origin - time_from).total_seconds()) // step
    frames_per_block = block // step
    fingerprints = _fingerprints(rows, origin, block)
    generation = _generation(db_name)
    config = _config_hash(db_name, location_id, starts, kind, profile, step, time_from if own else origin)
    keys = {
        number: f"{_PREFIX}:{generation}:{config}:{number}:{count}:{highest}:{total}"
        for number, (count, highest, total) in fingerprints.items()
    }
    cached = cache_get_many(keys.values())
    parts = {}
    for number, key in keys.items():
        if key in cached:
            try:
                parts[number] = _unpack(cached[key])
            except Exception as error:  # noqa: BLE001 - unreadable entry (other version): computed again
                wlog(f"heatmap cache: unreadable entry {key}: {error!r}")
    missing = sorted(number for number in keys if number not in parts)
    if missing:
        condition = Q()
        for start, stop in _runs(missing):
            begin = origin + _seconds(start * block)
            end = origin + _seconds((stop + 1) * block)
            condition |= Q(last_fetched__gte=begin, last_fetched__lt=end)
        matrix, narrow, _total = heatmap_frames.fill_frames(rows.filter(condition), time_from, step, starts, profile)
        matrix.merge(narrow)
        fresh = {
            number: matrix.export(shift + number * frames_per_block, shift + (number + 1) * frames_per_block)
            for number in missing
        }
        parts.update(fresh)
        cache_set_many(
            {keys[number]: _pack(part) for number, part in fresh.items()
             if _closed(origin + _seconds((number + 1) * block))},
            TTL_SECONDS,
        )
    matrix = heatmap_frames.FrameMatrix.from_parts(
        [(shift + number * frames_per_block, parts[number]) for number in sorted(parts)]
    )
    order = sorted(matrix.rows)
    total = sum(count for count, _highest, _sum in fingerprints.values())
    return heatmap_frames.frame_timestamps(time_from, step, order), matrix.series(order), total


# A block still receiving measurements is not stored: an ingest saves a new
# measurement first without its potentials (tasks.py) - the same count and pk.
_OPEN_MARGIN_SECONDS = 15 * 60


def _closed(end):
    """Whether a block ending at `end` gets no new measurements any more. DB
    times are naive Berlin times (USE_TZ=False); a container clock in UTC
    only makes this later, never earlier."""
    from datetime import datetime

    from django.utils import timezone

    now = timezone.now() if end.tzinfo else datetime.now()
    return end <= now - _seconds(_OPEN_MARGIN_SECONDS)


def _runs(numbers):
    """[[first, last]] of the consecutive runs in the sorted `numbers`."""
    runs = []
    for number in numbers:
        if runs and runs[-1][1] == number - 1:
            runs[-1][1] = number
        else:
            runs.append([number, number])
    return runs


def _seconds(value):
    from datetime import timedelta

    return timedelta(seconds=value)
