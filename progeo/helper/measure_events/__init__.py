"""Detection of disturbances vs. leaks in sensor measurement series (numpy only, no Django)."""

from .params import CLASSES, DEFAULT_PARAMS, DETECTOR_VERSION, RATING_LEVELS
from .pipeline import DetectedEvent, detect

__all__ = ["CLASSES", "DEFAULT_PARAMS", "DETECTOR_VERSION", "RATING_LEVELS", "DetectedEvent", "clean_ratings", "detect"]


def clean_ratings(ratings):
    """Validate a {class: percent} rating and return it as {class: int}."""
    if not ratings:
        raise ValueError("no ratings")
    cleaned = {}
    for klass, level in ratings.items():
        if klass not in CLASSES:
            raise ValueError(f"unknown class: {klass}")
        if level not in RATING_LEVELS:
            raise ValueError(f"invalid rating level: {level}")
        cleaned[klass] = int(level)
    return cleaned
