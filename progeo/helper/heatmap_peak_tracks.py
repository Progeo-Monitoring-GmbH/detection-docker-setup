"""The stored maxima of a plan (ProgeoHeatmapPeaks) as heatmap v2 shows
them: the snapshots of one configuration in a period, and their tracks
summed up - where a maximum stayed, how long, how far it stood out and
which measure events it led to (heatmap_peak_events).
"""
from collections import Counter

from progeo.helper.heatmap_peak_events import STREAK_MIN
from progeo.helper.heatmap_slices import ms

#: What the page gets of a stored maximum.
PEAK_FIELDS = ("track", "rank", "x_m", "y_m", "value", "z", "edge", "sensor", "sensor_name", "event")


def snapshot_rows(rows):
    """[{"at", "since", "runs", "peaks"}] of the snapshots `rows` (ascending), times in epoch ms."""
    return [
        {"at": ms(row.at), "since": ms(row.since), "runs": row.runs,
         "peaks": [{key: peak.get(key) for key in PEAK_FIELDS} for peak in row.peaks]}
        for row in rows
    ]


def tracks_of(rows):
    """The tracks of the snapshots `rows` (ascending), the most conspicuous
    first: {"track", "first", "last" (epoch ms), "count" (snapshots),
    "x_m", "y_m" (mean position), "max_z", "max_value", "best_rank",
    "sensor", "sensor_name" (its most frequent point), "edge_share",
    "streak" (longest run of conspicuous snapshots), "events",
    "conspicuous" (an event, or a streak long enough for one)}."""
    found = {}
    for row in rows:
        at = ms(row.at)
        for peak in row.peaks:
            if peak.get("track") is not None:
                found.setdefault(peak["track"], []).append((at, peak))
    tracks = []
    for track, items in found.items():
        peaks = [peak for _at, peak in items]
        zs = [peak["z"] for peak in peaks if peak.get("z") is not None]
        sensors = Counter((peak["sensor"], peak.get("sensor_name")) for peak in peaks if peak.get("sensor") is not None)
        sensor, name = sensors.most_common(1)[0][0] if sensors else (None, None)
        events = sorted({peak["event"] for peak in peaks if peak.get("event")})
        streak = max(peak.get("streak", 0) for peak in peaks)
        tracks.append({
            "track": track,
            "first": items[0][0],
            "last": items[-1][0],
            "count": len(items),
            "x_m": sum(peak["x_m"] for peak in peaks) / len(peaks),
            "y_m": sum(peak["y_m"] for peak in peaks) / len(peaks),
            "max_z": max(zs) if zs else None,
            "max_value": max(peak["value"] for peak in peaks),
            "best_rank": min(peak["rank"] for peak in peaks),
            "sensor": sensor,
            "sensor_name": name,
            "edge_share": sum(1 for peak in peaks if peak.get("edge")) / len(peaks),
            "streak": streak,
            "events": events,
            "conspicuous": bool(events) or streak >= STREAK_MIN,
        })
    tracks.sort(key=lambda t: (not t["conspicuous"], t["max_z"] is None, -(t["max_z"] or 0), t["track"]))
    return tracks
