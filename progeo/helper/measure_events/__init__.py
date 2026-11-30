"""Detection of disturbances vs. leaks in sensor measurement series (numpy only, no Django)."""

CLASSES = ("leak", "step", "box", "spike", "overlay", "none")
DETECTOR_VERSION = "rules-1"
RATING_LEVELS = (0, 25, 50, 75, 100)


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
