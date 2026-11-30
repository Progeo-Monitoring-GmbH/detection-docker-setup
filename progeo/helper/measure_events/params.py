"""Constants and default parameters of the measure_events detector."""

CLASSES = ("leak", "step", "box", "spike", "overlay", "none")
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
DETECTOR_VERSION = "rules-5"
RATING_LEVELS = (0, 25, 50, 75, 100)

# rules-5: the readings are millivolts of a voltage divider - UREF_MV over the sensor in series
# with the device's pulldown (frontend readingUnit.ts mvToOhm, helper/device_provisioning.py
# default_threshold_mv): mV = UREF_MV * R_pulldown / (R_sensor + R_pulldown).
UREF_MV = 1000.0
DEFAULT_PULLDOWN_OHM = 100_000


def floor_for_pulldown(pulldown_ohm: float | None, floor_at_default: float) -> float:
    """The noise floor (|WP - EP|, mV) at a pulldown of `pulldown_ohm`, given the floor at the
    default 100 kOhm. ASSUMPTION (to be confirmed): the floor is a level of the sensor (a
    resistance), not of the ADC - the same sensor resistance reads as UREF_MV * R_pd / (R + R_pd),
    almost linear in R_pd for resistances this high (25 mV at 100 kOhm = 3.9 MOhm: 2.56 mV at 10k,
    0.26 at 1k, 0.03 at 100 Ohm; floor * R_pd / 100k gives 2.5 / 0.25 / 0.025). Applying it to the
    difference WP - EP is the same approximation. None (pulldown off / unknown): the floor at
    100 kOhm."""
    if not pulldown_ohm or floor_at_default <= 0 or floor_at_default >= UREF_MV:
        return float(floor_at_default)
    sensor_ohm = DEFAULT_PULLDOWN_OHM * (UREF_MV / floor_at_default - 1)
    return UREF_MV * pulldown_ohm / (sensor_ohm + pulldown_ohm)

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
    "peak_days": 2,
    "complete_days": 5,
    "return_frac": 0.2,
    "spike_max_cells": 2,
    "saturation": 250,
    "window_before_cells": 144,
    "window_after_cells": 336,
    "match_overlap": 0.34,
    # rules-5: |WP - EP| below noise_floor (at the default pulldown, 100 kOhm - floor_for_pulldown
    # for others) is noise; a sensor founds or joins a leak, step or overlay only if it reaches
    # it, a disturbance (a spike, or returned with fall_sharpness >= floor_box_fall) keeps all
    "noise_floor": 25.0,
    "floor_box_fall": 0.5,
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
}
