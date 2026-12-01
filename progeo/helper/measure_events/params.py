"""Constants and default parameters of the measure_events detector."""

CLASSES = ("leak", "step", "box", "spike", "overlay", "none", "corrupt")
# rules-2: + climate features (dew point, day/night cycle); the scores are those of rules-1.
# rules-3: dew point outdoors (Open-Meteo) as main source, the device's as second one
# (device_dew_*), the event's own cells left out of the day/night features.
# rules-4: the daily (day/night) cycle of every sensor is estimated and taken out before the
# edge search (diurnal.py), the minimum rise grows with the daily amplitude (c_daily), events
# recurring at 24 h spacing that return within hours score "none" (scoring.daily_score), the grid
# is anchored at the step (cells like the export window's), and long histories are scanned in
# calendar months (pipeline.scan_windows).
# rules-5: |WP - EP| below the noise floor (25 at 100 kOhm) is background noise: such sensors
# take part in disturbances only; spikes need 3 sensors at once (spike_min_sensors).
# rules-6: class "corrupt" (Daten beschädigt): indicators of corrupt data from the raw rows
# (quality.py - frozen values, jumps to 0 / to the top and back, impossible values, identical
# pairs on many sensors, wrong row lengths, gaps), the corrupt features and score, and corrupt
# events from runs of flagged cells that need no edge (quality.corrupt_groups).
# rules-7: the sensors of an event are linked by their place (link.py) - an edge group splits
# into the parts on the same measuring line (MPLE) or near each other on the plan, recruits
# join only when linked; the potential funnel (funnel.py) raises the leak score
# (scoring.score); the positions are the plan's normalized ones of the location's points.
# rules-8: the funnel no longer raises the leak score (over all projects boxes and spikes were
# funnels as often as leaks - a feature shown, no score); funnel_score needs the centre to rise
# the most (funnel_near_max) and |funnel_outer| small - far sensors falling are no local event.
DETECTOR_VERSION = "rules-8"
RATING_LEVELS = (0, 25, 50, 75, 100)

# rules-5: the noise floor of a device follows its pulldown (ProgeoDevice.pull_resistance). The
# readings are millivolts of a voltage divider - 1000 mV over the sensor in series with the
# pulldown (frontend readingUnit.ts mvToOhm, helper/device_provisioning.py default_threshold_mv) -
# so a lower pulldown gives lower values and damps the noise too (user, 2026-12-01: "scale
# cautiously").
DEFAULT_PULLDOWN_OHM = 100_000
# Deliberately conservative and tunable: the square root (not the divider's almost linear
# scaling, which would give 2.5 mV at 10 kOhm) and a minimum (noise_floor_min).
PULLDOWN_EXPONENT = 0.5


def floor_for_pulldown(pulldown_ohm: float | None, floor_at_default: float, floor_min: float) -> float:
    """The noise floor (|WP - EP|, mV) at a pulldown of `pulldown_ohm`, given the floor at the
    default 100 kOhm: max(floor_min, floor_at_default * (R / 100k) ** PULLDOWN_EXPONENT) -
    25 at 100k, 15 (the minimum; 7.9 unclamped) at 10k, 1k and 100 Ohm. None (pulldown off / unknown):
    the floor at 100 kOhm."""
    if not pulldown_ohm:
        return float(floor_at_default)
    scaled = floor_at_default * (pulldown_ohm / DEFAULT_PULLDOWN_OHM) ** PULLDOWN_EXPONENT
    return float(max(floor_min, scaled))


DEFAULT_PARAMS = {
    "step_min": 30,
    "gap_hours": 24,
    "baseline_days": 3,
    "edge_cells": 6,
    "k_noise": 6.0,
    # a sensor joins an edge group with a rising step above k_member * noise (candidates.recruit_members)
    "k_member": 3.0,
    "min_height": 3.0,
    "group_cells": 4,
    # rules-7 (link.py): sensors within this many sensor spacings on the plan are linked; a
    # group covering this share of the device's placed sensors stays whole (an area rising)
    "link_spacings": 2.5,
    "link_whole_share": 0.5,
    "peak_days": 2,
    "complete_days": 5,
    "return_frac": 0.2,
    "spike_max_cells": 2,
    "saturation": 250,
    "window_before_cells": 144,
    "window_after_cells": 336,
    "match_overlap": 0.34,
    # rules-5: |WP - EP| below noise_floor (at the default pulldown, 100 kOhm - floor_for_pulldown
    # for others) is noise. The class is decided on all founders; a leak, step or overlay keeps
    # only its sensors reaching the floor - with more than floor_max_below_share of its founders
    # below it, it is a background disturbance (pipeline.detect)
    "noise_floor": 25.0,
    # the lowest floor at a low pulldown (floor_for_pulldown), mV - conservative, tunable (user: 15)
    "noise_floor_min": 15.0,
    "floor_max_below_share": 0.5,
    # a spike needs this many sensors at once
    "spike_min_sensors": 3,
    # rules-4 - daily cycle (diurnal.py): the profile of a cell is the median of the sensor's
    # deviation from its day level in the same 30-min slot over +-diurnal_days days (at least
    # diurnal_min_days of them); it is taken out where its amplitude (max - min over the day)
    # exceeds diurnal_k_lo * noise, fully from diurnal_k_hi * noise on.
    "diurnal_days": 7,
    "diurnal_min_days": 4,
    "diurnal_k_lo": 3.0,
    "diurnal_k_hi": 6.0,
    # ... and only a smooth profile: its largest slot-to-slot step over its amplitude below
    # diurnal_sharp_hi (fully below diurnal_sharp_lo) - a daily box is no day/night cycle
    "diurnal_sharp_lo": 0.25,
    "diurnal_sharp_hi": 0.5,
    # a founding edge rises more than c_daily times the daily swing taken out (weight * the
    # profile's amplitude): the day-to-day variation left grows with it (diurnal.py docstring:
    # the spread of the rest, or 0.5 x the swing, let sunny days of 2149 through as leaks)
    "c_daily": 1.0,
    # daily_recurrence: similar rising edges (height within a factor recurrence_ratio) of the
    # event's sensors at onset + k * 24 h +- recurrence_tol_h, k = -3 .. -1, 1 .. 7 (the window)
    "recurrence_tol_h": 2.0,
    "recurrence_ratio": 3.0,
    # an event returning within daily_max_h hours that recurs daily scores "none"
    "daily_max_h": 18.0,
    # pipeline.scan_windows: a history is detected month by month, each month read with
    # chunk_lead_days before and chunk_post_days after. The baseline and the daily profile need
    # 10 days before, the return (window_after_cells) and the profile 14 after; the month before
    # also steadies the noise estimate (grid.noise_scale is per window: with 10 days only, a
    # sensor's noise flipped between 1 and 1.48 from month to month and lost borderline events)
    "chunk_lead_days": 31,
    "chunk_post_days": 14,
    # rules-6 - corrupt data (quality.py). The top of the measurement range (the ceiling): the M5's
    # reference voltage (frontend readingUnit.ts UREF_MV), or ceiling_frac of the window's
    # ceiling_percentile reading where that is higher (older smartboxes: about 2100 mV)
    "limit_mv": 1000.0,
    "ceiling_frac": 0.98,
    "ceiling_percentile": 99.9,
    # frozen: the same raw EP/WP pair for frozen_hours (with rows) or longer while other sensors
    # change in at least frozen_others_share of the run's rows, on a sensor changing in at least
    # frozen_min_change_rate of its other rows - at EP/WP >= the ceiling or |WP - EP| >= the floor
    "frozen_hours": 24.0,
    "frozen_others_share": 0.5,
    "frozen_min_change_rate": 0.5,
    # glitch: EP or WP exactly 0 (from / back to >= glitch_min_level mV) or >= the ceiling (from /
    # back to <= glitch_back_frac of it) for at most glitch_max_rows rows
    "glitch_max_rows": 3,
    "glitch_min_level": 50.0,
    "glitch_back_frac": 0.5,
    # range: EP or WP below minus the noise floor or above range_max_mv (the 12-bit ADC's full scale - older
    # smartboxes report up to about 2100 mV, project 5725)
    "range_max_mv": 4095.0,
    # a device above range_max_mv in at least this share of its rows reads on another scale
    # (smartex is: EP 0, WP 2000 .. 9000) - no upper limit for it
    "range_scale_share": 0.05,
    # identical: >= identical_share of the row's pairs (and >= identical_min_sensors) jumped (by
    # >= identical_jump mV, |dEP| + |dWP|) to exactly the same EP/WP pair - sensors staying inside
    # the noise floor (|WP - EP|, before and after) or jumping by less than it do not count
    "identical_share": 0.5,
    "identical_min_sensors": 4,
    "identical_jump": 10.0,
    # length: rows with another number of pairs than declared (sensor_count) for at most
    # length_max_hours - longer is a re-provisioning
    "length_max_hours": 6.0,
    # a sensor whose rise (onset .. peak) is flagged for at least this share is split off an
    # event as corrupt (pipeline.detect); the rest is scored anew
    "corrupt_sensor_share": 0.5,
    # corrupt events without an edge (quality.corrupt_groups): runs of flagged cells (gaps up to
    # corrupt_merge_cells bridged) spanning corrupt_min_cells cells, or on corrupt_min_sensors
    # sensors at once
    "corrupt_merge_cells": 4,
    "corrupt_min_cells": 12,
    "corrupt_min_sensors": 3,
    # cells without data count for the corrupt score above this share of the event's cells
    "gap_tolerance": 0.2,
}
