"""Constants and default parameters of the measure_events detector."""

CLASSES = ("leak", "step", "box", "spike", "overlay", "none")
# rules-2: + climate features (dew point, day/night cycle); the scores are those of rules-1.
# rules-3: dew point outdoors (Open-Meteo) as main source, the device's as second one
# (device_dew_*), the event's own cells left out of the day/night features.
DETECTOR_VERSION = "rules-3"
RATING_LEVELS = (0, 25, 50, 75, 100)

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
}
