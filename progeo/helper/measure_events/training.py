"""The training data's rules shared by the backend and the training code (ml/) - numpy only, no
Django (docs/specs/measure_events_nn.md):

- the evaluation set: a fixed, random tenth of the events, decided by a hash of (project, event),
  so the same in Python, in the database (training_stats.with_evaluation) and in every export -
  never trained on, rated by EVALUATION_REVIEWERS reviewers to measure their agreement;
- the target and the weight of a rating level (rating_target): "Definitiv" (100) and
  "Ausgeschlossen" (0) count fully, 50 ("unsure") hardly; a class not rated is unknown, not 0;
- the training targets of a sensor from its reviewers' levels (sensor_target)."""

import hashlib
import math

from .params import CLASSES, RATING_LEVELS

# An event belongs to the evaluation set when the first two hex digits of
# md5("<project_id>:<event_id>") sort below this: 26 of 256 = 10.2 % of the events.
EVALUATION_PREFIX = "1a"
# Reviewers an evaluation event should get (the agreement between them is measured).
EVALUATION_REVIEWERS = 2

# The goals the staff page measures the training data against (training_stats): from these on the
# baseline's numbers mean something (docs/specs/measure_events_nn.md, phase 1).
LEAK_SENSORS_GOAL = 300  # sensors with a leak rating
LEAK_DEFINITE_GOAL = 50  # of them "Definitiv"
EVALUATION_GOAL = 100  # evaluation events rated by EVALUATION_REVIEWERS

# Weight of a level in the training loss - the ends are sure, 50 says "unsure".
LEVEL_WEIGHTS = {0: 1.0, 25: 0.5, 50: 0.1, 75: 0.5, 100: 1.0}
assert set(LEVEL_WEIGHTS) == set(RATING_LEVELS)


def evaluation_key(project_id: int, event_id: int) -> str:
    """The text hashed for the evaluation set - training_stats.with_evaluation builds the same in SQL."""
    return f"{int(project_id)}:{int(event_id)}"


def in_evaluation_set(project_id: int, event_id: int) -> bool:
    digest = hashlib.md5(evaluation_key(project_id, event_id).encode(), usedforsecurity=False).hexdigest()
    return digest[:len(EVALUATION_PREFIX)] < EVALUATION_PREFIX


def rating_target(level: int) -> tuple[float, float]:
    """(target 0..1, weight) of a rating level (params.RATING_LEVELS)."""
    if level not in LEVEL_WEIGHTS:
        raise ValueError(f"invalid rating level: {level}")
    return level / 100, LEVEL_WEIGHTS[level]


def sensor_target(levels_by_reviewer: list[dict]) -> dict:
    """{class: (target, weight)} of one sensor from its reviewers' ratings ([{class: level}]):
    per class the weighted mean of the reviewers' targets that rated it; the weight is their
    mean weight, lowered by their spread (two reviewers 0 and 100 on a class: weight 0). Classes
    nobody rated are left out - unknown, not negative."""
    out = {}
    for klass in CLASSES:
        rated = [rating_target(given[klass]) for given in levels_by_reviewer if klass in given]
        if not rated:
            continue
        total = sum(weight for _, weight in rated)
        target = sum(value * weight for value, weight in rated) / total
        spread = math.sqrt(sum(weight * (value - target) ** 2 for value, weight in rated) / total)
        # the spread of two levels at most 0.5 apart: 1 - 2 * spread runs from 1 (agreement) to 0
        out[klass] = (target, (total / len(rated)) * max(0.0, 1 - 2 * spread))
    return out
